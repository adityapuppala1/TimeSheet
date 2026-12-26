/**
 * Arranging interviews (programme phase 4 D6, D7). A person decides everything: arranging never moves the stage, and an interview that
 * took place is known by its end time alone.
 *
 * LOCKS: the job, the application, the interview (access.ts). Two arrangements of one round meet at the unique openKey. The clash is a
 * warning only, so two at once may both pass. Mail leaves after the commit; what became of the candidate's is written on the row it was
 * about, unless that has changed since. Audits hold ids, codes, statuses and field names.
 */
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import {
  HR_INTERVIEW_FUTURE_DAYS,
  HR_INTERVIEW_PAGE_SIZE,
  HR_INTERVIEW_PAST_DAYS,
  HR_NO_SHOW_LABELS,
  hrInterviewCancelSchema,
  hrInterviewCreateSchema,
  hrInterviewListStates,
  hrInterviewNoShowSchema,
  hrInterviewRemindSchema,
  hrInterviewUpdateSchema,
  hrStrictObject,
  type HrInterviewCreateInput,
  type HrInterviewList,
  type HrInterviewListState,
  type HrInterviewView,
  type HrMyInterviews
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { contactHrJobs, loadHrApplicationFor, lockHrApplicationFor, visibleHrJobs, type HrApplicationRecord, type HrJobRecord } from "../hr-hiring/access.js";
import { HR_DAY_MS } from "../hr-hiring/job-shared.js";
import { addHrApplicationEvent } from "../hr-hiring/timeline.js";
import { assertHrOrgPeople, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { hrInterviewInvalid, hrInterviewState, loadHrInterviewFor, lockHrInterviewFor, missingHrFeedback, wantedHrFeedback, type HrInterviewRecord } from "./access.js";
import { instantOf, whenText } from "./clock.js";
import { hrInterviewView, hrInterviewViews, notErasedHrInterviews } from "./interview-views.js";
import { askForHrFeedback, tellHrCandidateOfInterview, tellHrInterviewers } from "./notices.js";
import { hrInterviewPlanAtOpening, hrInterviewPlanOf } from "./plan.js";
import { getHrInterviewOfferSettings } from "./settings.js";

type Tx = Prisma.TransactionClient;
type Meeting = Omit<HrInterviewCreateInput, "roundId">;

const ENTITY = "HrInterview";
const HOUR_MS = 60 * 60 * 1000;
const changedMeanwhile = () => new AppError(409, "Somebody else changed this interview first. Reload it and look again.", { code: "HR_INTERVIEW_CHANGED" });
const roundTaken = () => new AppError(409, "This round already has an interview. Change that one, or cancel it first.", { code: "HR_INTERVIEW_EXISTS" });
const offerSent = () => new AppError(409, "This person has an offer to answer. Withdraw the offer before you arrange an interview.", { code: "HR_APPLICATION_HAS_OFFER" });
const clash = (who: string) => new AppError(409, `${who} already has an interview at this time.`, { code: "HR_INTERVIEW_CLASH" });

/* ---------- Checking ---------- */

function timesOf(meeting: Pick<Meeting, "startsAt" | "timeZone" | "minutes">, now: Date): { startsAt: Date; endsAt: Date } {
  const startsAt = instantOf(meeting.startsAt, meeting.timeZone);
  if (startsAt === null) throw hrInterviewInvalid("The clocks change at this time, so it does not exist. Choose another time.");
  if (startsAt.getTime() < now.getTime() - HR_INTERVIEW_PAST_DAYS * HR_DAY_MS) throw hrInterviewInvalid(`An interview can be recorded up to ${HR_INTERVIEW_PAST_DAYS} days after it took place.`);
  if (startsAt.getTime() > now.getTime() + HR_INTERVIEW_FUTURE_DAYS * HR_DAY_MS) throw hrInterviewInvalid(`Choose a time in the next ${HR_INTERVIEW_FUTURE_DAYS} days.`);
  return { startsAt, endsAt: new Date(startsAt.getTime() + meeting.minutes * 60_000) };
}

function assertArrangeable(application: HrApplicationRecord, job: HrJobRecord): void {
  if (application.status !== "ACTIVE") throw hrInterviewState("Only somebody in progress can be interviewed.");
  if (job.status === "CLOSED") throw hrInterviewState("This job is closed, so no interview can be arranged.");
}

/**
 * Who of these has another interview then. The candidate's other interviews count only where the caller may see contact details:
 * anywhere else the answer would tell that this person also applied there (shown-person.ts).
 */
async function clashOf(tx: Tx, actor: HrViewer, application: HrApplicationRecord, interviewerIds: readonly string[], at: { startsAt: Date; endsAt: Date }, exceptId: string | null): Promise<string | null> {
  const same: Prisma.HrInterviewWhereInput = { status: "SCHEDULED", startsAt: { lt: at.endsAt }, endsAt: { gt: at.startsAt }, ...(exceptId === null ? {} : { id: { not: exceptId } }) };
  const others = await tx.hrInterview.findMany({ where: same, select: { id: true, applicationId: true, jobId: true } });
  if (others.length === 0) return null;
  const busy = await tx.hrInterviewer.findMany({ where: { interviewId: { in: others.map((o) => o.id) }, userId: { in: [...interviewerIds] } }, select: { userId: true } });
  if (busy.length > 0) {
    const people = await loadHrOrgPeople(tx, busy.map((b) => b.userId));
    return [...people.values()].map((p) => p.name).sort((a, b) => a.localeCompare(b)).join(" and ");
  }
  const theirs = await tx.hrApplication.findMany({ where: { id: { in: others.map((o) => o.applicationId) }, candidateId: application.candidateId }, select: { jobId: true } });
  if (theirs.length === 0) return null;
  const known = await tx.hrJob.count({ where: { AND: [contactHrJobs(actor), { id: { in: theirs.map((t) => t.jobId) } }] } });
  return known > 0 ? "The candidate" : null;
}

const meetingData = (m: Meeting, at: { startsAt: Date; endsAt: Date }, feedbackDueHours: number) => ({
  ...at,
  timeZone: m.timeZone,
  mode: m.mode,
  link: m.link || null,
  place: m.place || null,
  note: m.note || null,
  feedbackDueAt: new Date(at.endsAt.getTime() + feedbackDueHours * HOUR_MS)
});

/** What the timeline says: the round and the time, never the link or the place. */
const lineOf = (i: Pick<HrInterviewRecord, "roundName" | "startsAt" | "endsAt" | "timeZone">) => `${i.roundName}. ${whenText(i.startsAt, i.endsAt, i.timeZone)}`;

/** Written only while the row is still the one the email was about. */
async function recordTold(i: HrInterviewRecord, told: boolean): Promise<void> {
  await prisma.hrInterview.updateMany({ where: { id: i.id, version: i.version }, data: { candidateTold: told, ...(told ? { candidateInvited: i.status === "SCHEDULED" } : {}) } });
}

/* ---------- Arranging and changing ---------- */

export async function createHrInterview(actor: HrHiringActor, applicationId: string, body: unknown): Promise<HrInterviewView> {
  const { roundId, ...meeting } = hrInterviewCreateSchema.parse(body);
  await loadHrApplicationFor(actor, applicationId, "work");
  await assertHrmsModuleEnabled("hiring");
  const now = new Date();
  const at = timesOf(meeting, now);
  const { row, job, candidateId } = await hrOrgTransaction(
    async (tx) => {
      const { application, job } = await lockHrApplicationFor(tx, actor, applicationId, "work");
      assertArrangeable(application, job);
      if ((await tx.hrOffer.count({ where: { openKey: application.id, status: "SENT" } })) > 0) throw offerSent();
      const round = (await hrInterviewPlanOf(tx, job)).rounds.find((r) => r.id === roundId);
      if (!round) throw hrInterviewInvalid("Choose a round of this job's interview plan.");
      if (round.skills.length === 0) throw hrInterviewInvalid("This round has no skill to rate. Add one to the job's interview plan first.");
      const openKey = `${application.id}:${round.id}`;
      if ((await tx.hrInterview.count({ where: { openKey } })) > 0) throw roundTaken();
      await assertHrOrgPeople(tx, meeting.interviewerIds);
      const who = meeting.allowClash ? null : await clashOf(tx, actor, application, meeting.interviewerIds, at, null);
      if (who !== null) throw clash(who);
      // A job opened before there were plans keeps from now on the one its interviews are arranged from.
      if (job.interviewPlan === null) await tx.hrJob.update({ where: { id: job.id }, data: await hrInterviewPlanAtOpening(tx, job), select: { id: true } });
      const { feedbackDueHours } = await getHrInterviewOfferSettings(tx);
      const created = await tx.hrInterview.create({
        data: {
          applicationId: application.id,
          jobId: job.id,
          roundId: round.id,
          openKey,
          roundName: round.name,
          guidance: round.guidance,
          skills: round.skills,
          status: "SCHEDULED",
          ...meetingData(meeting, at, feedbackDueHours),
          createdById: actor.id
        }
      });
      await tx.hrInterviewer.createMany({ data: meeting.interviewerIds.map((userId) => ({ interviewId: created.id, userId })) });
      await addHrApplicationEvent(tx, application.id, "INTERVIEW_SET", actor.id, lineOf(created), now);
      await auditTx(tx, actor.id, "hr.interview_arranged", ENTITY, created.id, { applicationId: application.id, jobId: job.id, roundId: round.id, interviewerIds: meeting.interviewerIds }, ipOf(actor));
      return { row: created, job, candidateId: application.candidateId };
    },
    (names) => (names.some((n) => n.includes("openKey")) ? roundTaken() : null)
  );
  if (row.startsAt > now) {
    runInBackground(tellHrInterviewers(row, job, meeting.interviewerIds, "SET"), "hr-interviews");
    if (meeting.tellCandidate) await recordTold(row, await tellHrCandidateOfInterview(actor, row, job, candidateId, "SET"));
  }
  return hrInterviewView(actor, row.id);
}

/** Feedback that was submitted, a reopened one included, freezes what the interview was. */
async function assertNoFeedback(tx: Tx, interviewId: string, message: string): Promise<void> {
  if ((await tx.hrScorecard.count({ where: { interviewId, submittedAt: { not: null } } })) > 0) throw hrInterviewState(message);
}

export async function updateHrInterview(actor: HrHiringActor, id: string, body: unknown): Promise<HrInterviewView> {
  const { seen, ...meeting } = hrInterviewUpdateSchema.parse(body);
  await loadHrInterviewFor(actor, id, "work");
  await assertHrmsModuleEnabled("hiring");
  const now = new Date();
  const at = timesOf(meeting, now);
  const done = await hrOrgTransaction(
    async (tx) => {
      const { interview, application, job } = await lockHrInterviewFor(tx, actor, id, "work");
      if (interview.version !== seen) throw changedMeanwhile();
      if (interview.status === "CANCELLED") throw hrInterviewState("This interview was cancelled. Arrange a new one.");
      assertArrangeable(application, job);
      await assertNoFeedback(tx, interview.id, "Feedback was given, so this interview can no longer be changed.");
      if ((await tx.hrOffer.count({ where: { openKey: application.id, status: "SENT" } })) > 0) throw offerSent();
      const before = (await tx.hrInterviewer.findMany({ where: { interviewId: interview.id }, select: { userId: true } })).map((s) => s.userId);
      const added = meeting.interviewerIds.filter((u) => !before.includes(u));
      const removed = before.filter((u) => !meeting.interviewerIds.includes(u));
      const { feedbackDueHours } = await getHrInterviewOfferSettings(tx);
      const data = meetingData(meeting, at, feedbackDueHours);
      const changed = [
        // When feedback is due follows from the time and the settings: no change of its own.
        ...(Object.keys(data) as (keyof typeof data)[]).filter((k) => k !== "feedbackDueAt" && !isDeepStrictEqual(data[k], interview[k])),
        ...(added.length + removed.length > 0 ? ["interviewers"] : [])
      ];
      if (changed.length === 0 && interview.status === "SCHEDULED") return null;
      await assertHrOrgPeople(tx, added);
      const who = meeting.allowClash ? null : await clashOf(tx, actor, application, meeting.interviewerIds, at, interview.id);
      if (who !== null) throw clash(who);
      if (removed.length > 0) {
        // Only drafts are left: a submitted one was refused above.
        await tx.hrScorecard.deleteMany({ where: { interviewId: interview.id, interviewerId: { in: removed } } });
        await tx.hrInterviewer.deleteMany({ where: { interviewId: interview.id, userId: { in: removed } } });
      }
      if (added.length > 0) await tx.hrInterviewer.createMany({ data: added.map((userId) => ({ interviewId: interview.id, userId })) });
      // Another time, another due time: the reminders start again.
      const moved = interview.status !== "SCHEDULED" || at.endsAt.getTime() !== interview.endsAt.getTime();
      if (moved) await tx.hrInterviewer.updateMany({ where: { interviewId: interview.id }, data: { reminders: 0, remindedAt: null, askedAt: null } });
      const row = await tx.hrInterview.update({
        where: { id: interview.id },
        data: {
          ...(moved ? { ...data, recruiterRemindedAt: null } : { ...data, feedbackDueAt: interview.feedbackDueAt }),
          status: "SCHEDULED",
          openKey: `${application.id}:${interview.roundId}`,
          noShow: null,
          candidateTold: null,
          sequence: { increment: 1 },
          version: { increment: 1 },
          updatedById: actor.id
        }
      });
      await addHrApplicationEvent(tx, application.id, "INTERVIEW_MOVED", actor.id, lineOf(row), now);
      await auditTx(tx, actor.id, "hr.interview_changed", ENTITY, interview.id, { applicationId: application.id, jobId: job.id, changed, from: interview.status, to: "SCHEDULED", addedIds: added, removedIds: removed }, ipOf(actor));
      return { row, before: interview, job, candidateId: application.candidateId, added, removed };
    },
    (names) => (names.some((n) => n.includes("openKey")) ? roundTaken() : null)
  );
  if (done) await tellOfChange(actor, done, meeting, now);
  return hrInterviewView(actor, id);
}

interface Changed {
  row: HrInterviewRecord;
  before: HrInterviewRecord;
  job: HrJobRecord;
  candidateId: string;
  added: string[];
  removed: string[];
}

async function tellOfChange(actor: HrHiringActor, { row, before, job, candidateId, added, removed }: Changed, meeting: Meeting, now: Date): Promise<void> {
  // Whoever was taken off gets a cancellation of what their calendar holds.
  if (before.startsAt > now) runInBackground(tellHrInterviewers({ ...before, sequence: row.sequence }, job, removed, "OFF"), "hr-interviews");
  if (row.startsAt <= now) return;
  runInBackground(tellHrInterviewers(row, job, added, "SET"), "hr-interviews");
  runInBackground(tellHrInterviewers(row, job, meeting.interviewerIds.filter((u) => !added.includes(u)), "MOVED"), "hr-interviews");
  if (meeting.tellCandidate) await recordTold(row, await tellHrCandidateOfInterview(actor, row, job, candidateId, before.candidateInvited ? "MOVED" : "SET"));
}

/** Possible while the module is off (D1). */
export async function cancelHrInterview(actor: HrHiringActor, id: string, body: unknown): Promise<HrInterviewView> {
  const { seen, tellCandidate, note } = hrInterviewCancelSchema.parse(body);
  const now = new Date();
  const { row, job, candidateId, interviewerIds } = await hrOrgTransaction(async (tx) => {
    const { interview, application, job } = await lockHrInterviewFor(tx, actor, id, "work");
    if (interview.version !== seen) throw changedMeanwhile();
    if (interview.status !== "SCHEDULED") throw hrInterviewState("This interview is not arranged any more.");
    await assertNoFeedback(tx, interview.id, "Feedback was given, so this interview can no longer be cancelled.");
    const row = await endHrInterviewTx(tx, interview, { status: "CANCELLED", cancelNote: note || null, updatedById: actor.id });
    await addHrApplicationEvent(tx, application.id, "INTERVIEW_OFF", actor.id, note ? `${lineOf(row)}\n${note}` : lineOf(row), now);
    await auditTx(tx, actor.id, "hr.interview_cancelled", ENTITY, interview.id, { applicationId: application.id, jobId: job.id, from: "SCHEDULED", to: "CANCELLED" }, ipOf(actor));
    const seats = await tx.hrInterviewer.findMany({ where: { interviewId: interview.id }, select: { userId: true } });
    return { row, job, candidateId: application.candidateId, interviewerIds: seats.map((s) => s.userId) };
  });
  if (row.startsAt > now) {
    runInBackground(tellHrInterviewers(row, job, interviewerIds, "OFF"), "hr-interviews");
    if (tellCandidate) await recordTold(row, await tellHrCandidateOfInterview(actor, row, job, candidateId, "OFF"));
  }
  return hrInterviewView(actor, id);
}

/** Not arranged any more: the round is free, and what nobody sent goes. The caller holds the row. */
export async function endHrInterviewTx(tx: Tx, interview: HrInterviewRecord, data: { status: "CANCELLED" | "NO_SHOW"; cancelNote?: string | null; noShow?: string; updatedById?: string }): Promise<HrInterviewRecord> {
  await tx.hrScorecard.deleteMany({ where: { interviewId: interview.id, submittedAt: null } });
  return tx.hrInterview.update({ where: { id: interview.id }, data: { ...data, openKey: null, candidateTold: null, sequence: { increment: 1 }, version: { increment: 1 } } });
}

/** Possible while the module is off (D1). Nobody is mailed: everybody was there, or knows. */
export async function noShowHrInterview(actor: HrHiringActor, id: string, body: unknown): Promise<HrInterviewView> {
  const { seen, who } = hrInterviewNoShowSchema.parse(body);
  const now = new Date();
  await hrOrgTransaction(async (tx) => {
    const { interview, application, job } = await lockHrInterviewFor(tx, actor, id, "work");
    if (interview.version !== seen) throw changedMeanwhile();
    if (interview.status !== "SCHEDULED") throw hrInterviewState("This interview is not arranged any more.");
    if (interview.startsAt > now) throw hrInterviewState("This interview has not started yet. Cancel it instead.");
    await assertNoFeedback(tx, interview.id, "Feedback was given, so this interview took place.");
    await endHrInterviewTx(tx, interview, { status: "NO_SHOW", noShow: who, updatedById: actor.id });
    await addHrApplicationEvent(tx, application.id, "NO_SHOW", actor.id, `${interview.roundName}. ${HR_NO_SHOW_LABELS[who]}.`, now);
    await auditTx(tx, actor.id, "hr.interview_no_show", ENTITY, interview.id, { applicationId: application.id, jobId: job.id, from: "SCHEDULED", to: "NO_SHOW", cause: who }, ipOf(actor));
  });
  return hrInterviewView(actor, id);
}

/** By hand, once a day each. The conditional update claims it, so two at once send one. */
export async function remindHrInterviewer(actor: HrHiringActor, id: string, body: unknown): Promise<HrInterviewView> {
  const { interviewerId } = hrInterviewRemindSchema.parse(body);
  const { interview, job } = await loadHrInterviewFor(actor, id, "work");
  await assertHrmsModuleEnabled("hiring");
  const now = new Date();
  if (interview.status !== "SCHEDULED" || interview.endsAt > now) throw hrInterviewState("Feedback can be asked for once the interview has ended.");
  const missing = await missingHrFeedback(prisma, { id: interview.id }, interviewerId);
  if (missing.length === 0) throw hrInterviewState("This interviewer has nothing to send.");
  const { count } = await prisma.hrInterviewer.updateMany({
    where: { interviewId: interview.id, userId: interviewerId, OR: [{ askedAt: null }, { askedAt: { lte: new Date(now.getTime() - HR_DAY_MS) } }] },
    data: { askedAt: now }
  });
  if (count === 0) throw new AppError(409, "They were reminded in the last 24 hours. Try again tomorrow.", { code: "HR_FEEDBACK_REMINDED" });
  await auditTx(prisma, actor.id, "hr.feedback_reminded", ENTITY, interview.id, { applicationId: interview.applicationId, interviewerId }, ipOf(actor));
  runInBackground(askForHrFeedback(interview, job, interviewerId, "ASKED"), "hr-interviews");
  return hrInterviewView(actor, id);
}

/* ---------- Lists: by time alone ---------- */

const listQuery = hrStrictObject({
  state: z.enum(hrInterviewListStates, "Choose one of the listed states.").optional(),
  jobId: z.string().max(191).optional(),
  page: z.string().regex(/^[1-9]\d{0,4}$/, "Choose a page from 1.").optional()
});

/** Of an interview and of an application alike. {}: every job. */
type OfJobs = { jobId?: { in: string[] } };

async function jobScope(jobs: Prisma.HrJobWhereInput): Promise<OfJobs> {
  if (Object.keys(jobs).length === 0) return {};
  const rows = await prisma.hrJob.findMany({ where: jobs, select: { id: true } });
  return { jobId: { in: rows.map((r) => r.id) } };
}

async function stateWhere(state: HrInterviewListState, scope: { AND: Array<OfJobs | { jobId: string }> }, now: Date): Promise<Prisma.HrInterviewWhereInput> {
  if (state === "UPCOMING") return { status: "SCHEDULED", endsAt: { gt: now } };
  if (state === "PAST") return { OR: [{ status: { not: "SCHEDULED" } }, { endsAt: { lte: now } }] };
  if (state === "ALL") return {};
  const missing = await wantedHrFeedback(prisma, { endsAt: { lte: now } }, scope);
  return { id: { in: [...new Set(missing.map((m) => m.interviewId))] } };
}

export async function listHrInterviews(viewer: HrViewer, query: unknown): Promise<HrInterviewList> {
  const input = listQuery.parse(query);
  const page = Number(input.page ?? "1");
  const state = input.state ?? "UPCOMING";
  const now = new Date();
  const scope = { AND: [await jobScope(visibleHrJobs(viewer)), input.jobId ? { jobId: input.jobId } : {}] };
  const where = await notErasedHrInterviews({ AND: [scope, await stateWhere(state, scope, now)] });
  const order = state === "UPCOMING" || state === "FEEDBACK" ? "asc" : "desc";
  const [total, rows] = await Promise.all([
    prisma.hrInterview.count({ where }),
    prisma.hrInterview.findMany({ where, orderBy: [{ startsAt: order }, { id: order }], skip: (page - 1) * HR_INTERVIEW_PAGE_SIZE, take: HR_INTERVIEW_PAGE_SIZE })
  ]);
  return { items: await hrInterviewViews(viewer, rows, now), total, page };
}

const MINE_PAST_DAYS = 90;
const MINE_PAST_MAX = 50;

/** Everything this person was put on, whatever they may see of the job. */
export async function listMyHrInterviews(viewer: HrViewer): Promise<HrMyInterviews> {
  const now = new Date();
  const seats = await prisma.hrInterviewer.findMany({ where: { userId: viewer.id }, select: { interviewId: true } });
  if (seats.length === 0) return { toGive: [], upcoming: [], past: [] };
  const mine = await notErasedHrInterviews({ id: { in: seats.map((s) => s.interviewId) } });
  const held = { AND: [mine, { endsAt: { lte: now } }] };
  const applications = await prisma.hrInterview.findMany({ where: held, select: { applicationId: true }, distinct: ["applicationId"] });
  const owed = (await wantedHrFeedback(prisma, held, { id: { in: applications.map((a) => a.applicationId) } }, viewer.id)).map((m) => m.interviewId);
  const upcomingWhere: Prisma.HrInterviewWhereInput = { status: "SCHEDULED", endsAt: { gt: now } };
  const [toGive, upcoming, past] = await Promise.all([
    prisma.hrInterview.findMany({ where: { id: { in: owed } }, orderBy: [{ startsAt: "asc" }, { id: "asc" }] }),
    prisma.hrInterview.findMany({ where: { AND: [mine, upcomingWhere] }, orderBy: [{ startsAt: "asc" }, { id: "asc" }] }),
    prisma.hrInterview.findMany({
      where: { AND: [mine, { NOT: upcomingWhere }, { id: { notIn: owed }, startsAt: { gte: new Date(now.getTime() - MINE_PAST_DAYS * HR_DAY_MS) } }] },
      orderBy: [{ startsAt: "desc" }, { id: "desc" }],
      take: MINE_PAST_MAX
    })
  ]);
  return { toGive: await hrInterviewViews(viewer, toGive, now), upcoming: await hrInterviewViews(viewer, upcoming, now), past: await hrInterviewViews(viewer, past, now) };
}
