/**
 * Performance in Download my data (programme phase 6 D22), for hr-export/export.service.ts.
 *
 * THE RULE: a file holds what its reader could open on screen now, never more. Every entry is read through the view of the entry
 * page as that reader (the person themselves, or the HR person preparing the file), so an unpublished rating is not in it, and
 * without hr:config neither is a published one when the workspace keeps those from hr:view. Anonymous feedback has no author in any
 * edition, and HR's edition leaves out anonymous feedback the person wrote, which would name them as its author.
 */
import {
  HR_IMPROVEMENT_OUTCOME_LABELS,
  HR_IMPROVEMENT_PLAN_STATUS_LABELS,
  HR_PERF_CHECK_IN_LABELS,
  HR_PERF_ENTRY_STATE_LABELS,
  HR_PERF_SHEET_STATUS_LABELS,
  type HrPerfEntryView,
  type HrPerfReviewContent,
  type HrPerfSelfContent
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { mayConfigure, type HrPerfActor } from "./core.js";
import { perfEntryFor } from "./entry-view.js";
import { getPerfPlan } from "./plans.service.js";
import { loadRecords, type PerfRecord } from "./records.js";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

export const PERF_EXPORT_KEYS = {
  perfReviews: ["cycle", "period", "status", "reviewer", "goals", "selfReviewOn", "selfReview", "reviewOn", "review", "finalRating", "publishedOn", "acknowledgedOn", "comment"],
  perfGoals: ["cycle", "goal", "description", "measure", "category", "weight", "dueOn"],
  perfGoalChanges: ["cycle", "status", "askedOn", "reason", "before", "after", "decidedOn", "note"],
  perfCheckIns: ["cycle", "goal", "on", "by", "progress", "status", "comment"],
  perfFeedback: ["cycle", "from", "strengths", "improvements"],
  perfFeedbackWritten: ["cycle", "about", "status", "strengths", "improvements"],
  improvementPlans: ["startsOn", "endsOn", "status", "manager", "reason", "targets", "support", "notes", "readOn", "outcome", "outcomeNote"]
} as const;
/** In HR's edition only. The person never learns that these exist. */
export const PERF_EXPORT_HR_KEYS = ["promotion", "ratingChanges", "hrNotes"] as const;
export type PerfExportKey = keyof typeof PERF_EXPORT_KEYS;
export type PerfExport = Record<PerfExportKey, { rows: Row[]; note: string | null }>;

const day = (at: string | null) => at?.slice(0, 10) ?? null;
const lines = (parts: ReadonlyArray<string | null | undefined>) => parts.filter((p) => p !== null && p !== undefined && p.trim() !== "").join("\n") || null;
const colon = (name: string, text: string | null | undefined) => (text?.trim() ? `${name}: ${text}` : null);

type Written = Pick<HrPerfSelfContent, "goals" | "competencies"> & Partial<Pick<HrPerfSelfContent, "highlights" | "support"> & Pick<HrPerfReviewContent, "strengths" | "improvements" | "development">>;

/** The parts of a review as text, one line per goal and competency. */
function contentText(view: HrPerfEntryView, content: Written): string | null {
  const titleOf = new Map([...(view.sheet?.goals ?? []).map((g) => [g.id, g.title] as const), ...view.competencies.map((c) => [c.id, c.name] as const)]);
  const line = (id: string, rating: number | null | undefined, comment: string) => {
    const level = rating ? (view.scale.levels[rating - 1]?.label ?? String(rating)) : null;
    return lines([level, comment]) === null ? null : `${titleOf.get(id) ?? "Goal"}: ${[level, comment].filter(Boolean).join(". ")}`;
  };
  const rated = [...content.goals.map((g) => line(g.goalId, g.rating, g.comment)), ...content.competencies.map((c) => line(c.competencyId, c.rating, ""))];
  return lines([...rated, colon("Highlights", content.highlights), colon("Support", content.support), colon("Strengths", content.strengths), colon("To improve", content.improvements), colon("Development", content.development)]);
}

const promotionText = (promotion: HrPerfReviewContent["promotion"]) => (promotion.suggested ? lines(["Suggested", promotion.note]) : "Not suggested");

function reviewRow(view: HrPerfEntryView): Row {
  const { result, self, review } = view;
  return {
    cycle: view.cycle.name,
    period: `${view.cycle.periodStart} to ${view.cycle.periodEnd}`,
    status: HR_PERF_ENTRY_STATE_LABELS[view.state],
    reviewer: view.reviewer?.name ?? null,
    goals: view.sheet ? HR_PERF_SHEET_STATUS_LABELS[view.sheet.status] : null,
    selfReviewOn: day(self?.submittedAt ?? null),
    selfReview: self ? contentText(view, self.content) : null,
    reviewOn: day(review?.submittedAt ?? null),
    review: review ? contentText(view, review.content) : null,
    promotion: review?.content.promotion ? promotionText(review.content.promotion) : null,
    finalRating: result?.finalLabel ?? null,
    publishedOn: day(result?.publishedAt ?? null),
    acknowledgedOn: day(result?.acknowledgedAt ?? null),
    comment: result?.acknowledgementComment || null,
    ratingChanges: lines(view.ratingChanges.map((r) => `${day(r.at)}: ${r.from} to ${r.to}. ${r.reason}`)),
    hrNotes: lines((view.hrNotes ?? []).map((n) => `${day(n.at)}: ${n.reason}`))
  };
}

const titles = (goals: ReadonlyArray<{ title: string; weight: number | null }>) => lines(goals.map((g) => `${g.title} (${g.weight ?? 0}%)`));

function rowsOf(view: HrPerfEntryView): Pick<Record<PerfExportKey, Row[]>, "perfReviews" | "perfGoals" | "perfGoalChanges" | "perfCheckIns" | "perfFeedback"> {
  const cycle = view.cycle.name;
  const goals = view.sheet?.goals ?? [];
  return {
    perfReviews: [reviewRow(view)],
    perfGoals: goals.map((g) => ({ cycle, goal: g.title, description: g.description || null, measure: g.measure, category: g.category, weight: g.weight, dueOn: g.dueOn })),
    perfGoalChanges: (view.sheet?.changes ?? []).map((c) => ({ cycle, status: c.status, askedOn: day(c.requestedAt), reason: c.reason, before: titles(c.before), after: titles(c.after), decidedOn: day(c.decidedAt), note: c.note || null })),
    perfCheckIns: goals.flatMap((g) => g.checkIns.map((c) => ({ cycle, goal: g.title, on: day(c.at), by: c.by?.name ?? null, progress: c.progress, status: HR_PERF_CHECK_IN_LABELS[c.status], comment: c.comment || null }))),
    perfFeedback: (view.peers?.answers ?? []).map((a) => ({ cycle, from: a.by?.name ?? "Not shown: this feedback was anonymous", strengths: a.strengths, improvements: a.improvements }))
  };
}

/** Feedback the person wrote about others. HR's edition: only where everybody involved could see who wrote it. */
async function written(userId: string, self: boolean): Promise<Row[]> {
  const rows = await prisma.hrPerfPeerRequest.findMany({ where: { authorId: userId }, select: { entryId: true, status: true, strengths: true, improvements: true }, orderBy: { id: "asc" } });
  const records = new Map((await loadRecords(prisma, { id: { in: rows.map((r) => r.entryId) } })).map((r) => [r.entry.id, r]));
  return rows.flatMap((r) => {
    const record = records.get(r.entryId);
    if (!record || (!self && (record.cycle.config.peer?.anonymous !== false || r.status !== "SUBMITTED"))) return [];
    return [{ cycle: record.cycle.name, about: record.person.name, status: r.status === "SUBMITTED" ? "Sent" : "Not sent", strengths: r.strengths, improvements: r.improvements }];
  });
}

async function plans(reader: HrPerfActor, userId: string, self: boolean): Promise<Row[]> {
  const where = { userId, ...(self ? { status: { not: "DRAFT" } } : {}) };
  const rows = await prisma.hrImprovementPlan.findMany({ where, select: { id: true }, orderBy: [{ startsOn: "asc" }, { id: "asc" }] });
  const views = await Promise.all(rows.map((r) => getPerfPlan(reader, r.id)));
  return views.map((v) => ({
    startsOn: v.startsOn,
    endsOn: v.endsOn,
    status: HR_IMPROVEMENT_PLAN_STATUS_LABELS[v.status],
    manager: v.manager?.name ?? null,
    reason: v.plan.reason || null,
    targets: lines(v.plan.targets.map((t) => Object.values(t).filter((x) => typeof x === "string").join(": "))),
    support: v.plan.support || null,
    notes: lines(v.notes.map((n) => `${n.reviewDate}: ${HR_PERF_CHECK_IN_LABELS[n.progress]}. ${n.note}`)),
    readOn: day(v.readAt),
    outcome: v.outcome === null ? null : HR_IMPROVEMENT_OUTCOME_LABELS[v.outcome],
    outcomeNote: v.outcomeNote || null
  }));
}

const PLANS_HIDDEN = "Improvement plans are not listed: that needs access to HR settings.";
const byStart = (a: PerfRecord, b: PerfRecord) => a.cycle.periodStart.localeCompare(b.cycle.periodStart) || a.entry.id.localeCompare(b.entry.id);

/** Every key, for a workspace that never used the module as for one that switched it off: the right of access outlives both. */
export async function perfSubjectExport(asked: HrPerfActor, userId: string): Promise<PerfExport> {
  const self = asked.id === userId;
  // A copy of one's own data does not depend on what the role may open.
  const reader = self ? { ...asked, deniedModules: undefined } : asked;
  const records = (await loadRecords(prisma, { userId })).sort(byStart);
  const views = await Promise.all(records.map((r) => perfEntryFor(reader, r)));
  const parts = views.flatMap((v) => (v ? [rowsOf(v)] : []));
  const all = (key: keyof ReturnType<typeof rowsOf>) => ({ rows: parts.flatMap((p) => p[key]), note: null });
  const seesPlans = self || mayConfigure(reader);
  return {
    perfReviews: all("perfReviews"),
    perfGoals: all("perfGoals"),
    perfGoalChanges: all("perfGoalChanges"),
    perfCheckIns: all("perfCheckIns"),
    perfFeedback: all("perfFeedback"),
    perfFeedbackWritten: { rows: await written(userId, self), note: null },
    improvementPlans: seesPlans ? { rows: await plans(reader, userId, self), note: null } : { rows: [], note: PLANS_HIDDEN }
  };
}
