/**
 * What an offer or an interview ahead stops elsewhere (programme phase 4 D21, D23), for hr-hiring/ and hr-offers/. Every check runs
 * under the locks of its caller: the job, and the application where one is named.
 */
import type { Prisma } from "@prisma/client";
import { HR_FIRM_OFFER_STATUSES } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { hrToday } from "../hr-positions/position-shared.js";

type Tx = Prisma.TransactionClient;
const FIRM = { in: [...HR_FIRM_OFFER_STATUSES] };

const hasOffer = (message: string) => new AppError(409, message, { code: "HR_APPLICATION_HAS_OFFER" });
export const hrJobFull = () => new AppError(409, "Every opening of this job is filled or offered. Ask for more openings with a new requisition.", { code: "HR_JOB_FULL" });

/** An interview that has not ended yet: ended in the same step, a cancellation would be mailed unasked. One with feedback took place, also
 *  before its planned end, and can't be cancelled any more. */
export async function assertNoUpcomingHrInterview(db: Tx, applicationId: string, now: Date): Promise<void> {
  const ahead = await db.hrInterview.findMany({ where: { applicationId, status: "SCHEDULED", endsAt: { gt: now } }, select: { id: true } });
  if (ahead.length === 0) return;
  const given = await db.hrScorecard.findMany({ where: { interviewId: { in: ahead.map((i) => i.id) }, submittedAt: { not: null } }, select: { interviewId: true } });
  if (ahead.some((i) => !given.some((g) => g.interviewId === i.id))) {
    throw new AppError(409, "This person has an interview ahead. Cancel it first, so that you can choose who is told.", { code: "HR_APPLICATION_HAS_INTERVIEW" });
  }
}

export async function assertNoFirmHrOffer(db: Tx, applicationId: string): Promise<void> {
  if ((await db.hrOffer.count({ where: { openKey: applicationId, status: FIRM } })) > 0) throw hasOffer("This person has an offer that is not finished. Withdraw the offer first.");
}

/** Before an application ends. */
export async function assertHrApplicationFree(db: Tx, applicationId: string, now: Date): Promise<void> {
  await assertNoFirmHrOffer(db, applicationId);
  await assertNoUpcomingHrInterview(db, applicationId, now);
}

/** An offer nobody was asked about ends with its application, without a word to anybody. */
export async function withdrawHrDraftOfferTx(tx: Tx, applicationId: string, actorId: string, now: Date): Promise<string | null> {
  const draft = await tx.hrOffer.findUnique({ where: { openKey: applicationId }, select: { id: true, status: true, version: true } });
  if (draft?.status !== "DRAFT") return null;
  await tx.$queryRaw`SELECT id FROM \`HrOffer\` WHERE id = ${draft.id} FOR UPDATE`;
  await tx.hrOffer.update({ where: { id: draft.id }, data: { status: "WITHDRAWN", openKey: null, seen: { increment: 1 }, updatedById: actorId }, select: { id: true } });
  await tx.hrOfferEvent.create({ data: { offerId: draft.id, kind: "WITHDRAWN", at: now, byId: actorId, version: draft.version }, select: { id: true } });
  return draft.id;
}

export async function assertHrJobWithoutOffer(db: Tx, jobId: string): Promise<void> {
  if ((await db.hrOffer.count({ where: { jobId, status: FIRM } })) > 0) throw new AppError(409, "Somebody has an offer for this job that is not finished. Withdraw the offer first.", { code: "HR_JOB_HAS_OFFER" });
}

/** Hired plus offered (SENT, and still open to an answer), without this application's own. Call it with the job locked. */
export async function assertHrOpeningLeft(db: Tx, job: { id: string; openings: number }, applicationId: string): Promise<void> {
  const [hired, offered] = [
    await db.hrApplication.count({ where: { jobId: job.id, status: "HIRED", id: { not: applicationId } } }),
    await db.hrOffer.count({ where: { jobId: job.id, status: "SENT", expiresOn: { gte: hrToday() }, applicationId: { not: applicationId } } })
  ];
  if (hired + offered >= job.openings) throw hrJobFull();
}

/** Out of Hired: not while the person this application's offer brought in is still joining, or has joined. */
export async function assertNotJoiningHr(db: Tx, applicationId: string): Promise<void> {
  const accepted = await db.hrOffer.findMany({ where: { applicationId, status: "ACCEPTED", preJoinerId: { not: null } }, select: { preJoinerId: true } });
  if (accepted.length === 0) return;
  const joining = await db.hrPreJoiner.count({ where: { id: { in: accepted.flatMap((o) => o.preJoinerId ?? []) }, status: { not: "WITHDRAWN" } } });
  if (joining > 0) throw hasOffer("This person accepted an offer. Withdraw them in Onboarding first.");
}

/** Applications with an open offer or an interview ahead: the next step is arranged, so nobody waits for us. */
export async function hrArrangedApplications(db: Tx, now: Date, applicationIds?: readonly string[]): Promise<Set<string>> {
  const among = applicationIds === undefined ? {} : { applicationId: { in: [...applicationIds] } };
  const [offers, interviews] = await Promise.all([
    db.hrOffer.findMany({ where: { openKey: { not: null }, ...among }, select: { applicationId: true } }),
    db.hrInterview.findMany({ where: { status: "SCHEDULED", endsAt: { gt: now }, ...among }, select: { applicationId: true } })
  ]);
  return new Set([...offers, ...interviews].map((r) => r.applicationId));
}
