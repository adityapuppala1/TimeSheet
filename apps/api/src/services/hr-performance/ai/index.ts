/**
 * The three performance helpers (programme phase 6 D20), each behind its own switch, the module and the workspace's AI master switch
 * and budget. They help with wording: nothing here stores, rates, compares or proposes a rating, and nothing reads one.
 *
 * WHAT IS READ is listed in the `select`s below, and hr-documents-ai-boundary.test.ts pins that no score, final rating, peer
 * feedback, calibration or plan is among it. A self review and a draft review come as one JSON column, so each is reduced to its
 * texts in one place (textsOf) before anything else sees it.
 */
import { HR_PERF_CHECK_IN_LABELS, hrPerfGoalWordingRequestSchema, type HrPerfCheckInStatus, type HrPerfCommentDraft, type HrPerfGapList, type HrPerfGoal, type HrPerfGoalWording, type HrPerfSourceKind } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { draftHrReviewComment, findHrReviewGaps, wordHrGoal } from "../../ai.service.js";
import { isHrProviderStop } from "../../hr-ai-provider.js";
import { hrPerformanceAiOn, type HrPerformanceAi } from "../../hr-organisation/ai-features.js";
import { hrNameRemover } from "../../hr-performance-prompt.js";
import { perfWorkFacts } from "../work-facts.js";

/** What the caller's access check hands over: the person's id, the cycle's period and whether the self review was submitted. */
export interface PerfAiSubject {
  entryId: string;
  userId: string;
  periodStart: string;
  periodEnd: string;
  selfDone: boolean;
  /** Names of the scale's levels: a draft must not use them. They are never sent. */
  levels: readonly string[];
}

async function assertOn(feature: keyof HrPerformanceAi): Promise<void> {
  if (!(await hrPerformanceAiOn())[feature]) throw new AppError(403, "This help from AI is switched off for this workspace.", { code: "HR_AI_OFF" });
}

/** The answer, or the one 502: a provider's own words can quote the prompt, so only the error's code is logged. */
async function answered<T>(work: Promise<T | null>, message: string): Promise<T> {
  const answer = await work.catch((error: unknown) => {
    if (isHrProviderStop(error)) throw error;
    console.warn(`[hr-performance] AI failed: ${errorCodeOf(error)}`);
    return null;
  });
  if (answer === null) throw new AppError(502, message, { code: "HR_AI_FAILED" });
  return answer;
}

export async function suggestPerfGoalWording(body: unknown, userId: string): Promise<HrPerfGoalWording> {
  const request = hrPerfGoalWordingRequestSchema.parse(body);
  await assertOn("goalWording");
  return answered(wordHrGoal(request, userId), "No wording could be suggested. Try again in a moment.");
}

interface Texts {
  comments: Map<string, string>;
  highlights: string;
}
/** The words of a stored self or manager review. Everything else in it is left behind here. */
function textsOf(content: unknown): Texts {
  const { goals, highlights } = (content ?? {}) as { goals?: Array<{ goalId: string; comment: string }>; highlights?: string };
  return { comments: new Map((goals ?? []).map((g) => [g.goalId, g.comment])), highlights: highlights ?? "" };
}

/** Names of everybody with an account, so a colleague named in a check-in is not sent either. */
async function nameRemover(): Promise<(text: string) => string> {
  const people = await prisma.user.findMany({ where: { isAgent: false }, select: { name: true } });
  return hrNameRemover(people.map((p) => p.name));
}

async function approvedGoals(entryId: string): Promise<HrPerfGoal[]> {
  const sheet = await prisma.hrPerfSheet.findUnique({ where: { entryId }, select: { status: true, sentGoals: true } });
  return sheet?.status === "APPROVED" && Array.isArray(sheet.sentGoals) ? (sheet.sentGoals as unknown as HrPerfGoal[]) : [];
}

interface Source {
  kind: HrPerfSourceKind;
  goalId: string | null;
  label: string;
  text: string;
}
const CHECK_INS_READ = 40;

async function sourcesOf(subject: PerfAiSubject): Promise<Source[]> {
  const { entryId } = subject;
  const [goals, checkIns, self, facts] = await Promise.all([
    approvedGoals(entryId),
    prisma.hrPerfCheckIn.findMany({ where: { entryId }, select: { goalId: true, progress: true, status: true, comment: true, createdAt: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: CHECK_INS_READ }),
    subject.selfDone ? prisma.hrPerfReview.findUnique({ where: { entryId_kind: { entryId, kind: "SELF" } }, select: { content: true } }) : null,
    perfWorkFacts(subject.userId, subject.periodStart, subject.periodEnd)
  ]);
  const titleOf = new Map(goals.map((g) => [g.id, g.title]));
  const own = textsOf(self?.content);
  const onTime = facts.onTimeRate === null ? "" : `, ${facts.onTimeRate}% of those with a date on time`;
  return [
    ...goals.map((g): Source => ({ kind: "GOAL", goalId: g.id, label: g.title, text: `Goal: ${g.title}. Measured by: ${g.measure}. ${g.description}` })),
    ...checkIns
      .filter((c) => titleOf.has(c.goalId))
      .map((c): Source => {
        const on = c.createdAt.toISOString().slice(0, 10);
        const standing = HR_PERF_CHECK_IN_LABELS[c.status as HrPerfCheckInStatus];
        return { kind: "CHECK_IN", goalId: c.goalId, label: `Check-in of ${on}`, text: `Check-in of ${on} on "${titleOf.get(c.goalId)}": ${c.progress ?? 0}% done, ${standing}. ${c.comment ?? ""}` };
      }),
    ...goals.flatMap((g): Source[] => {
      const text = own.comments.get(g.id)?.trim();
      return text ? [{ kind: "SELF_REVIEW", goalId: g.id, label: `Self review: ${g.title}`, text: `The person on "${g.title}": ${text}` }] : [];
    }),
    ...(own.highlights.trim() ? [{ kind: "SELF_REVIEW" as const, goalId: null, label: "Self review: highlights", text: own.highlights }] : []),
    { kind: "WORK_FACTS", goalId: null, label: "Work facts", text: `${facts.ticketsClosed} tickets closed${onTime}; ${facts.approvedHours} approved hours.` }
  ];
}

/** Sentences with their sources, for the reviewer to edit. Nothing is stored. */
export async function draftPerfComment(subject: PerfAiSubject, userId: string): Promise<HrPerfCommentDraft> {
  await assertOn("comment");
  const [sources, withoutNames] = await Promise.all([sourcesOf(subject), nameRemover()]);
  const sentences = await answered(draftHrReviewComment(sources.map((s) => withoutNames(s.text)), subject.levels, userId), "No draft could be written. Try again, or write the comment yourself.");
  return { sentences: sentences.map((s) => ({ text: s.text, sources: s.sources.map((i) => ({ kind: sources[i].kind, goalId: sources[i].goalId, label: sources[i].label })) })) };
}

/** What the reviewer's own draft leaves out, as codes. */
export async function findPerfGaps(subject: PerfAiSubject, userId: string): Promise<HrPerfGapList> {
  await assertOn("gaps");
  const [goals, review, withoutNames] = await Promise.all([
    approvedGoals(subject.entryId),
    prisma.hrPerfReview.findUnique({ where: { entryId_kind: { entryId: subject.entryId, kind: "MANAGER" } }, select: { content: true } }),
    nameRemover()
  ]);
  const { comments } = textsOf(review?.content);
  const written = goals.flatMap((g) => {
    const comment = comments.get(g.id)?.trim();
    return comment ? [{ goalId: g.id, title: withoutNames(g.title), measure: withoutNames(g.measure), dueOn: g.dueOn ?? "", comment: withoutNames(comment) }] : [];
  });
  if (written.length === 0) return { goals: [] };
  return answered(findHrReviewGaps(written, userId), "Your comments could not be checked. Try again in a moment.");
}
