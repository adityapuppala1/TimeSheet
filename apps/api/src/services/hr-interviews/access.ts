/**
 * Who may do what with an interview (programme phase 4 D8 to D10).
 *   Its job's team: through the job (hr-hiring/access.ts), read or work.
 *   Its interviewers: through their HrInterviewer row, the whole of their access. Taken off, or deactivated: the 404 of an unknown id.
 * WHO READS FEEDBACK. "read" of the job, or an interviewer the others' of the same interview. Over both: whoever still owes feedback on
 * this application sees nobody else's, of any round, whatever their role.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { loadHrApplicationFor, lockHrApplicationFor, type HrJobNeed } from "../hr-hiring/access.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { assertModule } from "../module-access.service.js";
import { SYSTEM_ACCOUNT_DOMAIN } from "../workspace-metrics.js";

type Tx = Prisma.TransactionClient;
export type HrInterviewRecord = Prisma.HrInterviewGetPayload<object>;

export const hrInterviewNotFound = () => new AppError(404, "This interview was not found.", { code: "HR_INTERVIEW_NOT_FOUND" });
export const hrInterviewInvalid = (message: string) => new AppError(422, message, { code: "HR_INTERVIEW_INVALID" });
export const hrInterviewState = (message: string) => new AppError(409, message, { code: "HR_INTERVIEW_STATE" });

/** An unknown or erased application is an unknown interview. */
const asInterview = (error: unknown): never => {
  throw error instanceof AppError && error.statusCode === 404 ? hrInterviewNotFound() : error;
};

/** For the job's team. */
export async function loadHrInterviewFor(viewer: HrViewer, id: string, need: HrJobNeed, db: Tx = prisma) {
  const interview = await db.hrInterview.findUnique({ where: { id } });
  if (interview?.id !== id) throw hrInterviewNotFound();
  const context = await loadHrApplicationFor(viewer, interview.applicationId, need, db).catch(asInterview);
  return { interview, ...context };
}

/** The job, the application and the interview, locked in that order, with the caller's access checked again. */
export async function lockHrInterviewFor(tx: Tx, viewer: HrViewer, id: string, need: HrJobNeed) {
  const before = await tx.hrInterview.findUnique({ where: { id }, select: { applicationId: true } });
  if (!before) throw hrInterviewNotFound();
  const context = await lockHrApplicationFor(tx, viewer, before.applicationId, need).catch(asInterview);
  return { interview: (await lockHrInterview(tx, id))!, ...context };
}

/** The row alone: feedback needs nothing else. The order of the locks stays: nothing before it is taken afterwards. */
export async function lockHrInterview(tx: Tx, id: string): Promise<HrInterviewRecord | null> {
  await tx.$queryRaw`SELECT id FROM \`HrInterview\` WHERE id = ${id} FOR UPDATE`;
  return tx.hrInterview.findUnique({ where: { id } });
}

/** For one of its interviewers, while active. Nobody else, whatever they may see of the job. */
export async function assertHrInterviewer(db: Tx, interview: HrInterviewRecord | null, userId: string): Promise<HrInterviewRecord> {
  if (!interview) throw hrInterviewNotFound();
  const [seat, person, application] = await Promise.all([
    db.hrInterviewer.findUnique({ where: { interviewId_userId: { interviewId: interview.id, userId } }, select: { userId: true } }),
    db.user.findFirst({ where: { id: userId, ...HR_ORG_PERSON_WHERE }, select: { id: true } }),
    db.hrApplication.findUnique({ where: { id: interview.applicationId }, select: { erasedAt: true } })
  ]);
  // An exact match on purpose: the id columns ignore case.
  if (seat?.userId !== userId || person?.id !== userId || application?.erasedAt !== null) throw hrInterviewNotFound();
  return interview;
}

export async function loadHrInterviewForInterviewer(viewer: HrViewer, id: string): Promise<HrInterviewRecord> {
  assertModule(viewer, "hiring.my_interviews");
  const interview = await prisma.hrInterview.findUnique({ where: { id } });
  return assertHrInterviewer(prisma, interview?.id === id ? interview : null, viewer.id);
}

/* ---------- Feedback ---------- */

export interface HrSeat {
  interviewId: string;
  userId: string;
}
export type HrScorecardRecord = Omit<Prisma.HrScorecardGetPayload<object>, "notes">;
export const hrSeatKey = (interviewId: string, userId: string) => `${interviewId}|${userId}`;

/** The latest version of each interviewer's feedback, by hrSeatKey. */
export async function latestHrScorecards(db: Tx, interviewIds: readonly string[]): Promise<Map<string, HrScorecardRecord>> {
  if (interviewIds.length === 0) return new Map();
  const rows = await db.hrScorecard.findMany({ where: { interviewId: { in: [...interviewIds] } }, orderBy: { version: "asc" } });
  return new Map(rows.map((r) => [hrSeatKey(r.interviewId, r.interviewerId), r]));
}

/** Of interviews that are neither cancelled nor missed: the seats whose feedback is not in, a reopened one included. */
export async function missingHrFeedback(db: Tx, where: Prisma.HrInterviewWhereInput, userId?: string): Promise<Array<HrSeat & { applicationId: string }>> {
  const interviews = await db.hrInterview.findMany({ where: { AND: [where, { status: "SCHEDULED" }] }, select: { id: true, applicationId: true } });
  const ids = interviews.map((i) => i.id);
  const [seats, cards] = await Promise.all([
    db.hrInterviewer.findMany({ where: { interviewId: { in: ids }, ...(userId === undefined ? {} : { userId }) }, select: { interviewId: true, userId: true } }),
    latestHrScorecards(db, ids)
  ]);
  const applicationOf = new Map(interviews.map((i) => [i.id, i.applicationId]));
  return seats.filter((s) => !cards.get(hrSeatKey(s.interviewId, s.userId))?.submittedAt).map((s) => ({ ...s, applicationId: applicationOf.get(s.interviewId) ?? "" }));
}

const IDS_AT_ONCE = 500;
/**
 * The missing feedback somebody is still waiting for: of `applications` in progress, by interviewers who are still here. For counts and
 * lists. Starts from the applications, so it does not grow with the interviews of the past. Never for D10: owesHrFeedback.
 */
export async function wantedHrFeedback(db: Tx, where: Prisma.HrInterviewWhereInput, applications: Prisma.HrApplicationWhereInput, userId?: string): Promise<Array<HrSeat & { applicationId: string }>> {
  const running = await db.hrApplication.findMany({ where: { AND: [applications, { status: "ACTIVE", erasedAt: null }] }, select: { id: true } });
  if (running.length === 0) return [];
  const missing: Array<HrSeat & { applicationId: string }> = [];
  // In parts, so that no statement carries the ids of every application in progress.
  for (let from = 0; from < running.length; from += IDS_AT_ONCE) {
    const applicationId = { in: running.slice(from, from + IDS_AT_ONCE).map((r) => r.id) };
    missing.push(...(await missingHrFeedback(db, { AND: [where, { applicationId }] }, userId)));
  }
  if (missing.length === 0) return [];
  const here = new Set((await db.user.findMany({ where: { id: { in: [...new Set(missing.map((m) => m.userId))] }, ...HR_ORG_PERSON_WHERE }, select: { id: true } })).map((u) => u.id));
  return missing.filter((m) => here.has(m.userId));
}

/**
 * The interviewers whose feedback is overdue, one row a seat: wantedHrFeedback for `feedbackDueAt` up to now, joined in one read. `jobIds`:
 * of these jobs only.
 */
export async function overdueHrFeedback(db: Tx, now: Date, jobIds?: readonly string[]): Promise<Array<{ userId: string }>> {
  if (jobIds?.length === 0) return [];
  const ofJobs = jobIds === undefined ? Prisma.empty : Prisma.sql`AND i.jobId IN (${Prisma.join([...jobIds])})`;
  return db.$queryRaw<Array<{ userId: string }>>`
    SELECT s.userId FROM \`HrInterview\` i
    JOIN \`HrApplication\` a ON a.id = i.applicationId AND a.status = 'ACTIVE' AND a.erasedAt IS NULL
    JOIN \`HrInterviewer\` s ON s.interviewId = i.id
    JOIN \`User\` u ON u.id = s.userId AND u.status = 'ACTIVE' AND u.deletedAt IS NULL AND u.isAgent = 0 AND u.email NOT LIKE ${`%${SYSTEM_ACCOUNT_DOMAIN}`}
    WHERE i.status = 'SCHEDULED' AND i.feedbackDueAt <= ${now} ${ofJobs}
      AND NOT EXISTS (
        SELECT 1 FROM \`HrScorecard\` c WHERE c.interviewId = i.id AND c.interviewerId = s.userId AND c.submittedAt IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM \`HrScorecard\` d WHERE d.interviewId = c.interviewId AND d.interviewerId = c.interviewerId AND d.version > c.version))`;
}

/** Whether this person still owes feedback on the application: then others' feedback is hidden from them (D10), also once the
 * person was rejected or withdrew. */
export async function owesHrFeedback(db: Tx, applicationId: string, userId: string): Promise<boolean> {
  return (await missingHrFeedback(db, { applicationId }, userId)).length > 0;
}
