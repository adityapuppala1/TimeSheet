/**
 * Scorecards (programme phase 4 D8 to D11): one per interviewer and interview, a row per version. A draft and its rough notes are the
 * writer's alone; submitting locks it and deletes the notes. There is no total, average, order or comparison of ratings: tests pin it.
 *
 * WHO SEES WHAT is decided in access.ts, once. Every read of somebody else's feedback, and of a résumé, is audited before it leaves.
 * LOCKS: writing holds the interview row, so a submission and a cancellation, or two submissions, run one after the other.
 */
import { Prisma } from "@prisma/client";
import {
  hrRatings,
  hrRecommendations,
  hrScorecardDraftSchema,
  hrScorecardReopenSchema,
  hrScorecardSubmitSchema,
  permissions,
  type HrApplicationInterviews,
  type HrInterviewMode,
  type HrInterviewPack,
  type HrMyScorecard,
  type HrRating,
  type HrRecommendation,
  type HrScorecardContent,
  type HrScorecardView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { hrForbidden, loadHrApplicationFor } from "../hr-hiring/access.js";
import { hrHiringAiOn } from "../hr-hiring/ai/index.js";
import { hrHeadlineOf, hrStringsOf } from "../hr-hiring/application-views.js";
import { hrResumeFileName, readHrApplicationResume } from "../hr-hiring/files.js";
import { hideHrContact } from "../hr-hiring/redact.js";
import { hrShownPerson } from "../hr-hiring/shown-person.js";
import { addHrApplicationEvent } from "../hr-hiring/timeline.js";
import { hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import {
  assertHrInterviewer,
  hrInterviewInvalid,
  hrInterviewNotFound,
  hrInterviewState,
  hrSeatKey,
  latestHrScorecards,
  loadHrInterviewForInterviewer,
  lockHrInterview,
  lockHrInterviewFor,
  owesHrFeedback,
  type HrInterviewRecord,
  type HrScorecardRecord
} from "./access.js";
import { hrInterviewView, hrInterviewViews, notErasedHrInterviews } from "./interview-views.js";
import { askForHrFeedback, tellRecruiterOfFeedback } from "./notices.js";
import { hrInterviewPlanOf } from "./plan.js";

type Tx = Prisma.TransactionClient;
interface StoredSkill {
  skill: string;
  notCovered: boolean;
  rating: HrRating | null;
  evidence: string;
}

const ENTITY = "HrInterview";
const invalid = (message: string) => new AppError(422, message, { code: "HR_SCORECARD_INVALID" });
const locked = () => new AppError(409, "This feedback was sent, so it can no longer be changed. HR can open it again.", { code: "HR_SCORECARD_LOCKED" });
const nameKey = (text: string) => text.trim().toLocaleLowerCase("en");

/* ---------- Reading ---------- */

const skillsIn = (value: unknown): StoredSkill[] => (Array.isArray(value) ? (value as StoredSkill[]) : []);

const contentOf = (card: HrScorecardRecord): HrScorecardContent => ({
  skills: skillsIn(card.skills).map((s) => ({ skill: s.skill, rating: hrRatings.find((r) => r === s.rating) ?? null, evidence: s.evidence })),
  strengths: card.strengths ?? "",
  concerns: card.concerns ?? "",
  recommendation: hrRecommendations.find((r) => r === card.recommendation) as HrRecommendation,
  submittedAt: card.submittedAt!.toISOString()
});

/** Submitted feedback of these interviews, by the time of its last version. The caller has checked D10. */
export async function submittedHrFeedback(interviews: readonly HrInterviewRecord[], exceptUserId: string | null = null): Promise<HrScorecardView[]> {
  const rows = await prisma.hrScorecard.findMany({ where: { interviewId: { in: interviews.map((i) => i.id) }, ...(exceptUserId === null ? {} : { interviewerId: { not: exceptUserId } }) }, orderBy: [{ version: "desc" }] });
  const people = await loadHrOrgPeople(prisma, rows.flatMap((r) => [r.interviewerId, r.reopenedById]));
  const seats = [...new Set(rows.map((r) => hrSeatKey(r.interviewId, r.interviewerId)))];
  const views = seats.flatMap((seat): HrScorecardView[] => {
    const versions = rows.filter((r) => hrSeatKey(r.interviewId, r.interviewerId) === seat);
    const [shown, ...replaced] = versions.filter((r) => r.submittedAt !== null);
    if (!shown) return [];
    return [
      {
        ...contentOf(shown),
        interviewId: shown.interviewId,
        round: interviews.find((i) => i.id === shown.interviewId)?.roundName ?? "",
        interviewer: hrOrgPersonOf(people, shown.interviewerId),
        beingCorrected: versions[0].submittedAt === null,
        earlier: replaced.map((r) => ({ ...contentOf(r), reopenedBy: hrOrgPersonOf(people, r.reopenedById), reopenedReason: r.reopenedReason ?? "" }))
      }
    ];
  });
  return views.sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
}

const auditRead = (viewer: HrHiringActor, applicationId: string, views: readonly HrScorecardView[]) =>
  auditTx(prisma, viewer.id, "hr.feedback_read", "HrApplication", applicationId, { applicationId, interviewIds: [...new Set(views.map((v) => v.interviewId))], counts: { scorecards: views.length } }, ipOf(viewer));

/** The interview part of a candidate's page. */
export async function getHrApplicationInterviews(viewer: HrHiringActor, applicationId: string): Promise<HrApplicationInterviews> {
  const { application, job, access } = await loadHrApplicationFor(viewer, applicationId, "read");
  const [rows, plan, moduleOn, owes, offers] = await Promise.all([
    prisma.hrInterview.findMany({ where: { applicationId: application.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    hrInterviewPlanOf(prisma, job),
    isHrmsModuleOn("hiring"),
    owesHrFeedback(prisma, application.id, viewer.id),
    prisma.hrOffer.count({ where: { openKey: application.id, status: "SENT" } })
  ]);
  const views = await hrInterviewViews(viewer, rows);
  const feedback = owes ? null : await submittedHrFeedback(rows);
  if (feedback !== null && feedback.length > 0) await auditRead(viewer, application.id, feedback);
  const running = moduleOn && application.status === "ACTIVE";
  const latest = (roundId: string) => {
    const theirs = views.filter((v) => v.round.id === roundId);
    return theirs.find((v) => v.state === "UPCOMING" || v.state === "HELD") ?? theirs[0] ?? null;
  };
  return {
    rounds: plan.rounds.map((r) => ({ round: { id: r.id, name: r.name }, minutes: r.minutes, mode: r.mode as HrInterviewMode, interview: latest(r.id) })),
    feedback,
    can: { schedule: running && access.work && job.status !== "CLOSED" && offers === 0, reopenFeedback: running && may(viewer, permissions.HR_CONFIG) }
  };
}

/** The latest version as its writer edits it, with a line for every skill of the interview. */
async function myScorecard(interview: HrInterviewRecord, userId: string): Promise<HrMyScorecard> {
  const [card, before] = await prisma.hrScorecard.findMany({ where: { interviewId: interview.id, interviewerId: userId }, orderBy: { version: "desc" }, take: 2, omit: { notes: false } });
  const stored = skillsIn(card?.skills);
  return {
    skills: hrStringsOf(interview.skills).map((skill) => stored.find((s) => nameKey(s.skill) === nameKey(skill)) ?? { skill, notCovered: false, rating: null, evidence: "" }),
    strengths: card?.strengths ?? "",
    concerns: card?.concerns ?? "",
    recommendation: hrRecommendations.find((r) => r === card?.recommendation) ?? null,
    notes: card?.notes ?? "",
    submittedAt: card?.submittedAt?.toISOString() ?? null,
    reopenedReason: card && !card.submittedAt ? (before?.reopenedReason ?? null) : null
  };
}

/** While the interview is not cancelled, the application is in progress and their own feedback is missing (D8). */
async function mayReadResume(interview: HrInterviewRecord, userId: string): Promise<boolean> {
  if (interview.status === "CANCELLED") return false;
  const [application, cards] = await Promise.all([prisma.hrApplication.findUnique({ where: { id: interview.applicationId }, select: { status: true } }), latestHrScorecards(prisma, [interview.id])]);
  return application?.status === "ACTIVE" && !cards.get(hrSeatKey(interview.id, userId))?.submittedAt;
}

export async function getHrInterviewPack(viewer: HrHiringActor, id: string): Promise<HrInterviewPack> {
  const interview = await loadHrInterviewForInterviewer(viewer, id);
  const application = await prisma.hrApplication.findUniqueOrThrow({ where: { id: interview.applicationId }, select: { id: true, candidateId: true, currentTitle: true, currentCompany: true, experienceYears: true } });
  const [view, mine, person, owes, ai, moduleOn, readable, file] = await Promise.all([
    hrInterviewView(viewer, interview.id),
    myScorecard(interview, viewer.id),
    hrShownPerson(viewer, application),
    owesHrFeedback(prisma, interview.applicationId, viewer.id),
    hrHiringAiOn(),
    isHrmsModuleOn("hiring"),
    mayReadResume(interview, viewer.id),
    prisma.hrCandidateFile.findUnique({ where: { currentKey: interview.applicationId }, select: { mime: true, sizeBytes: true } })
  ]);
  const name = hideHrContact(person.name);
  const others = owes || mine.submittedAt === null ? null : await submittedHrFeedback([interview], viewer.id);
  if (others !== null && others.length > 0) await auditRead(viewer, application.id, others);
  const open = interview.status === "SCHEDULED" && mine.submittedAt === null;
  return {
    interview: { ...view, candidateName: name },
    guidance: interview.guidance,
    candidate: { name, headline: hideHrContact(hrHeadlineOf(application)), experienceYears: application.experienceYears },
    resume: readable && file ? { fileName: hrResumeFileName(name, file.mime), sizeBytes: file.sizeBytes, mime: file.mime } : null,
    mine,
    others,
    can: { save: open && moduleOn, submit: view.can.giveFeedback, suggestQuestions: open && moduleOn && ai.questions, tidyNotes: open && moduleOn && ai.notes }
  };
}

/** The file for an interviewer. Audited before a byte leaves; if that fails, nothing leaves. */
export async function downloadHrInterviewResume(actor: HrHiringActor, id: string): Promise<{ bytes: Buffer; mime: string; fileName: string }> {
  const interview = await loadHrInterviewForInterviewer(actor, id);
  if (!(await mayReadResume(interview, actor.id))) throw hrInterviewNotFound();
  const resume = await readHrApplicationResume(interview.applicationId);
  if (!resume) throw hrInterviewNotFound();
  try {
    const application = await prisma.hrApplication.findUniqueOrThrow({ where: { id: interview.applicationId }, select: { id: true, candidateId: true } });
    const { name } = await hrShownPerson(actor, application);
    await auditTx(prisma, actor.id, "hr.resume_opened", "HrApplication", application.id, { jobId: interview.jobId, interviewId: interview.id, fileId: resume.id }, ipOf(actor));
    return { bytes: resume.buffer, mime: resume.mime, fileName: hrResumeFileName(hideHrContact(name), resume.mime) };
  } catch (error) {
    resume.buffer.fill(0);
    throw error;
  }
}

/* ---------- Writing ---------- */

/** Puts what was sent in the order and the spelling of the interview's own skills. `whole`: every skill is there. */
function skillsOf(interview: HrInterviewRecord, sent: readonly StoredSkill[], whole: boolean): StoredSkill[] {
  const own = hrStringsOf(interview.skills);
  const strange = sent.some((s) => !own.some((skill) => nameKey(skill) === nameKey(s.skill)));
  const twice = new Set(sent.map((s) => nameKey(s.skill))).size !== sent.length;
  if (strange || twice || (whole && sent.length !== own.length)) throw invalid("The skills of this interview have changed. Reload the page, then try again.");
  return own.flatMap((skill) => sent.filter((s) => nameKey(s.skill) === nameKey(skill)).map((s) => ({ skill, notCovered: s.notCovered, rating: s.rating, evidence: s.evidence })));
}

/** The interview, locked, its interviewer checked again, and the latest version, which must not be submitted. */
async function openCard(tx: Tx, actor: HrHiringActor, id: string) {
  const interview = await assertHrInterviewer(tx, await lockHrInterview(tx, id), actor.id);
  if (interview.status !== "SCHEDULED") throw hrInterviewState("This interview did not take place, so it needs no feedback.");
  const card = (await latestHrScorecards(tx, [interview.id])).get(hrSeatKey(interview.id, actor.id));
  if (card?.submittedAt) throw locked();
  return { interview, card };
}

const cardData = (skills: StoredSkill[], input: { strengths: string; concerns: string; recommendation: string | null }) => ({
  skills: skills as unknown as Prisma.InputJsonValue,
  strengths: input.strengths || null,
  concerns: input.concerns || null,
  recommendation: input.recommendation
});

const store = (tx: Tx, interview: HrInterviewRecord, card: HrScorecardRecord | undefined, userId: string, data: ReturnType<typeof cardData> & { notes: string | null; submittedAt?: Date }) =>
  card
    ? tx.hrScorecard.update({ where: { id: card.id }, data, select: { version: true } })
    : tx.hrScorecard.create({ data: { interviewId: interview.id, interviewerId: userId, version: 1, ...data }, select: { version: true } });

export async function saveHrScorecardDraft(actor: HrHiringActor, id: string, body: unknown): Promise<HrInterviewPack> {
  const input = hrScorecardDraftSchema.parse(body);
  await loadHrInterviewForInterviewer(actor, id);
  await assertHrmsModuleEnabled("hiring");
  await hrOrgTransaction(async (tx) => {
    const { interview, card } = await openCard(tx, actor, id);
    await store(tx, interview, card, actor.id, { ...cardData(skillsOf(interview, input.skills, false), input), notes: input.notes || null });
    await auditTx(tx, actor.id, "hr.feedback_saved", ENTITY, interview.id, { applicationId: interview.applicationId, status: "DRAFT" }, ipOf(actor));
  });
  return getHrInterviewPack(actor, id);
}

/** Possible while the module is off (D1), and after the application ended: what somebody saw is still worth keeping. */
export async function submitHrScorecard(actor: HrHiringActor, id: string, body: unknown): Promise<HrInterviewPack> {
  const input = hrScorecardSubmitSchema.parse(body);
  const given = await hrOrgTransaction(async (tx) => {
    const { interview, card } = await openCard(tx, actor, id);
    const now = new Date();
    if (interview.startsAt > now) throw new AppError(422, "You can send your feedback once the interview has started.", { code: "HR_SCORECARD_EARLY" });
    const { version } = await store(tx, interview, card, actor.id, { ...cardData(skillsOf(interview, input.skills, true), input), notes: null, submittedAt: now });
    await addHrApplicationEvent(tx, interview.applicationId, "FEEDBACK_GIVEN", actor.id, interview.roundName, now);
    await auditTx(tx, actor.id, "hr.feedback_submitted", ENTITY, interview.id, { applicationId: interview.applicationId, version, status: "SUBMITTED" }, ipOf(actor));
    return interview;
  });
  runInBackground(tellRecruiterOfFeedback(given, actor.id), "hr-interviews");
  return getHrInterviewPack(actor, id);
}

/** hr:config, never one's own (D11). The submitted version stays readable until the new one replaces it. */
export async function reopenHrScorecard(actor: HrHiringActor, id: string, body: unknown): Promise<HrApplicationInterviews> {
  const { interviewerId, reason } = hrScorecardReopenSchema.parse(body);
  if (!may(actor, permissions.HR_CONFIG)) throw hrForbidden();
  await assertHrmsModuleEnabled("hiring");
  const { interview, job } = await hrOrgTransaction(async (tx) => {
    const { interview, application, job } = await lockHrInterviewFor(tx, actor, id, "read");
    if (interviewerId === actor.id) throw new AppError(403, "Somebody else has to open your own feedback again.", { code: "HR_SCORECARD_OWN" });
    if (application.status !== "ACTIVE") throw hrInterviewState("Feedback can be opened again only while the person is in progress.");
    const card = (await latestHrScorecards(tx, [interview.id])).get(hrSeatKey(interview.id, interviewerId));
    if (!card) throw hrInterviewInvalid("This interviewer has not given feedback.");
    if (card.submittedAt === null) throw hrInterviewState("This feedback is already open.");
    const now = new Date();
    await tx.hrScorecard.update({ where: { id: card.id }, data: { reopenedAt: now, reopenedById: actor.id, reopenedReason: reason }, select: { id: true } });
    await tx.hrScorecard.create({
      data: { interviewId: interview.id, interviewerId, version: card.version + 1, skills: card.skills as Prisma.InputJsonValue, strengths: card.strengths, concerns: card.concerns, recommendation: card.recommendation },
      select: { id: true }
    });
    // Asked now; the daily reminders start tomorrow.
    await tx.hrInterviewer.updateMany({ where: { interviewId: interview.id, userId: interviewerId }, data: { reminders: 0, remindedAt: now, askedAt: now } });
    await addHrApplicationEvent(tx, application.id, "FEEDBACK_REOPEN", actor.id, interview.roundName, now);
    await auditTx(tx, actor.id, "hr.feedback_reopened", ENTITY, interview.id, { applicationId: application.id, interviewerId, version: card.version }, ipOf(actor));
    return { interview, job };
  });
  runInBackground(askForHrFeedback(interview, job, interviewerId, "REOPENED"), "hr-interviews");
  return getHrApplicationInterviews(actor, interview.applicationId);
}

/** How many interviews wait for this person's feedback now, and whether they ever interviewed: for the menu. */
export async function hrInterviewerFacts(viewer: Pick<HrViewer, "id">): Promise<{ interviews: boolean; feedbackDue: number }> {
  const seats = await prisma.hrInterviewer.findMany({ where: { userId: viewer.id }, select: { interviewId: true } });
  if (seats.length === 0) return { interviews: false, feedbackDue: 0 };
  const held = await prisma.hrInterview.findMany({ where: await notErasedHrInterviews({ id: { in: seats.map((s) => s.interviewId) }, status: "SCHEDULED", endsAt: { lte: new Date() } }), select: { id: true } });
  const cards = await latestHrScorecards(prisma, held.map((h) => h.id));
  return { interviews: true, feedbackDue: held.filter((h) => !cards.get(hrSeatKey(h.id, viewer.id))?.submittedAt).length };
}
