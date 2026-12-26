/**
 * Erasing, merging and exporting what interviews and offers hold about one candidate (programme phase 4 D30). Dates, states, reasons and
 * versions stay for the numbers; every text, rating and figure goes. Called inside the caller's transaction, under its locks:
 * the person and their applications, then each interview, then each offer (hr-approval-requests/subjects.ts).
 */
import type { Prisma } from "@prisma/client";
import { eraseHrSignaturesTx } from "../hr-connectors/life.js";
import { hrInterviewModes, HR_INTERVIEW_MODE_LABELS } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { HR_DAY_MS } from "../hr-hiring/job-shared.js";
import { lockHrInterview, type HrInterviewRecord } from "../hr-interviews/access.js";
import { submittedHrFeedback } from "../hr-interviews/feedback.service.js";
import { endHrInterviewTx } from "../hr-interviews/interviews.service.js";
import { tellHrInterviewers } from "../hr-interviews/notices.js";
import { hrOfferExists, lockHrOffer } from "./access.js";
import { openHrOfferVersion } from "./secrets.js";
import { endHrOfferTx } from "./sending.js";
import { dayOfDate } from "./terms.js";

type Tx = Prisma.TransactionClient;

const ERASED = "Erased";
const LETTER_HOLD_DAYS = 30;
const OPEN_JOINER = { in: ["OFFERED" as const, "ACCEPTED" as const] };

/* ---------- Erasing ---------- */

/** Interviewers to tell after the commit. Their notice names the job and the round, never the person. */
export interface HrCancelledInterview {
  interview: HrInterviewRecord;
  interviewerIds: string[];
}

async function eraseInterviews(tx: Tx, applicationIds: readonly string[], now: Date): Promise<HrCancelledInterview[]> {
  const rows = await tx.hrInterview.findMany({ where: { applicationId: { in: [...applicationIds] } }, orderBy: { id: "asc" }, select: { id: true } });
  const cancelled: HrCancelledInterview[] = [];
  for (const { id } of rows) {
    const interview = await lockHrInterview(tx, id);
    if (interview?.status !== "SCHEDULED" || interview.endsAt <= now) continue;
    const ended = await endHrInterviewTx(tx, interview, { status: "CANCELLED" });
    const seats = await tx.hrInterviewer.findMany({ where: { interviewId: id }, select: { userId: true } });
    cancelled.push({ interview: { ...ended, note: null }, interviewerIds: seats.map((s) => s.userId) });
  }
  const ids = { in: rows.map((r) => r.id) };
  await tx.hrInterview.updateMany({ where: { id: ids }, data: { link: null, place: null, note: null, cancelNote: null, openKey: null } });
  // What nobody sent goes; of what was sent, only that and when.
  await tx.hrScorecard.deleteMany({ where: { interviewId: ids, submittedAt: null } });
  await tx.hrScorecard.updateMany({ where: { interviewId: ids }, data: { skills: [], strengths: null, concerns: null, recommendation: null, notes: null, reopenedReason: null } });
  return cancelled;
}

/** Empties offers that have ended. The notes of whoever approved them may speak of the person too. */
export async function emptyHrOffersTx(tx: Tx, offerIds: readonly string[], now: Date): Promise<void> {
  if (offerIds.length === 0) return;
  const ids = { in: [...offerIds] };
  await tx.hrOffer.updateMany({ where: { id: ids }, data: { tokenHash: null, answerIpHash: null, recordedHow: null, declineNote: null, withdrawNote: null, erasedAt: now } });
  await tx.hrOfferVersion.updateMany({ where: { offerId: ids }, data: { letterName: ERASED, payEnc: null, letterEnc: null } });
  const requests = await tx.hrApprovalRequest.findMany({ where: { kind: "OFFER", subjectId: ids }, select: { id: true } });
  await tx.hrApprovalStep.updateMany({ where: { requestId: { in: requests.map((r) => r.id) } }, data: { note: null } });
  await eraseHrSignaturesTx(tx, offerIds, now);
}

/** With the person, or the employee they became: the offer that brought them in. The caller holds the pre-joiners. */
export async function emptyHrOffersOfJoinersTx(tx: Tx, preJoinerIds: readonly string[], now: Date): Promise<void> {
  const offers = await tx.hrOffer.findMany({ where: { preJoinerId: { in: [...preJoinerIds] }, erasedAt: null }, orderBy: { id: "asc" }, select: { id: true } });
  for (const { id } of offers) await lockHrOffer(tx, id);
  await emptyHrOffersTx(
    tx,
    offers.map((o) => o.id),
    now
  );
}

/** Everything of these applications. `by` null: the daily run. */
export async function eraseHrInterviewsAndOffersTx(tx: Tx, applicationIds: readonly string[], by: { id: string; ip?: string } | null, now: Date): Promise<{ cancelled: HrCancelledInterview[]; offers: number }> {
  const cancelled = await eraseInterviews(tx, applicationIds, now);
  const rows = await tx.hrOffer.findMany({ where: { applicationId: { in: [...applicationIds] } }, orderBy: { id: "asc" }, select: { id: true } });
  for (const { id } of rows) {
    const offer = await lockHrOffer(tx, id);
    if (offer?.openKey) await endHrOfferTx(tx, offer, "WITHDRAWN", by, now);
  }
  await emptyHrOffersTx(
    tx,
    rows.map((r) => r.id),
    now
  );
  return { cancelled, offers: rows.length };
}

/** Never throws. */
export async function tellOfErasedHrInterviews(cancelled: readonly HrCancelledInterview[]): Promise<void> {
  for (const { interview, interviewerIds } of cancelled) {
    const job = await prisma.hrJob.findUnique({ where: { id: interview.jobId } });
    if (job) await tellHrInterviewers(interview, job, interviewerIds, "OFF");
  }
}

/** Of these people, the ones the daily run leaves alone: an offer is live, its joiner has not joined yet, or its letter is not filed. The
 * last one ends LETTER_HOLD_DAYS after HR was told that it cannot be filed (filing.ts). Erasing by hand asks none of this. */
export async function hrHeldByOffer(db: Tx, candidateIds: readonly string[]): Promise<Set<string>> {
  const offers = await db.hrOffer.findMany({
    where: { candidateId: { in: [...candidateIds] }, erasedAt: null, OR: [{ openKey: { not: null } }, { preJoinerId: { not: null } }] },
    select: { id: true, candidateId: true, openKey: true, preJoinerId: true, letterFiledAt: true }
  });
  const toldBy = { lte: new Date(Date.now() - LETTER_HOLD_DAYS * HR_DAY_MS) };
  const givenUp = await db.hrOfferEvent.findMany({ where: { offerId: { in: offers.filter((o) => o.letterFiledAt === null).map((o) => o.id) }, kind: "LETTER_NOT_FILED", at: toldBy }, select: { offerId: true } });
  const waitsForLetter = (o: { id: string; letterFiledAt: Date | null }) => o.letterFiledAt === null && !givenUp.some((g) => g.offerId === o.id);
  const joining = await db.hrPreJoiner.findMany({ where: { id: { in: offers.flatMap((o) => o.preJoinerId ?? []) }, status: OPEN_JOINER }, select: { id: true } });
  return new Set(offers.filter((o) => o.openKey !== null || waitsForLetter(o) || joining.some((j) => j.id === o.preJoinerId)).map((o) => o.candidateId));
}

/* ---------- Merging ---------- */

/** The offers of the moved applications follow their person. One person has one offer to answer, or one joining, at a time (D21). */
export async function mergeHrOffersTx(tx: Tx, keptId: string, otherId: string): Promise<void> {
  const rows = await tx.hrOffer.findMany({ where: { candidateId: { in: [keptId, otherId] } }, orderBy: { id: "asc" }, select: { id: true } });
  for (const { id } of rows) await lockHrOffer(tx, id);
  const offers = await tx.hrOffer.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: { candidateId: true, status: true, preJoinerId: true } });
  const joining = await tx.hrPreJoiner.findMany({ where: { id: { in: offers.flatMap((o) => o.preJoinerId ?? []) }, status: OPEN_JOINER }, select: { id: true } });
  const taken = new Set(offers.filter((o) => o.status === "SENT" || joining.some((j) => j.id === o.preJoinerId)).map((o) => o.candidateId));
  if (taken.size > 1) throw hrOfferExists("Both records have an offer that is not finished. Withdraw one of the offers first.");
  await tx.hrOffer.updateMany({ where: { candidateId: otherId }, data: { candidateId: keptId } });
}

/* ---------- Exporting ---------- */

const PAY_LEFT_OUT = "The pay, the letter and the notes about the answer or the withdrawal are not in this file, because the person who made it may not see offer pay. Somebody who may see it can make a complete file.";

/** Application id -> its interviews, the feedback that was sent, and its offers. Who wrote or decided is not named. `payOf`: whether the reader may see the pay of offers for this job. */
export async function exportHrInterviewsAndOffers(applicationIds: readonly string[], payOf: (jobId: string) => boolean): Promise<Map<string, { interviews: unknown[]; offers: unknown[] }>> {
  const among = { applicationId: { in: [...applicationIds] } };
  const [interviews, offers] = await Promise.all([
    prisma.hrInterview.findMany({ where: among, orderBy: [{ startsAt: "asc" }, { id: "asc" }] }),
    prisma.hrOffer.findMany({ where: among, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })
  ]);
  const versions = await prisma.hrOfferVersion.findMany({ where: { offerId: { in: offers.map((o) => o.id) } }, orderBy: { version: "asc" } });
  const feedback = await submittedHrFeedback(interviews);
  const secrets = new Map<string, Awaited<ReturnType<typeof openHrOfferVersion>>>();
  const withPay = new Set(offers.filter((o) => payOf(o.jobId)).map((o) => o.id));
  for (const v of versions) if (withPay.has(v.offerId)) secrets.set(v.id, await openHrOfferVersion(v.id));
  const modeOf = (mode: string) => HR_INTERVIEW_MODE_LABELS[hrInterviewModes.find((m) => m === mode) ?? hrInterviewModes[0]];
  const contentOf = ({ skills, strengths, concerns, recommendation, submittedAt }: { skills: unknown; strengths: string; concerns: string; recommendation: string; submittedAt: string }) => ({ skills, strengths, concerns, recommendation, submittedAt });
  return new Map(
    applicationIds.map((applicationId) => [
      applicationId,
      {
        interviews: interviews
          .filter((i) => i.applicationId === applicationId)
          .map((i) => ({
            round: i.roundName,
            status: i.status,
            startsAt: i.startsAt,
            endsAt: i.endsAt,
            timeZone: i.timeZone,
            mode: modeOf(i.mode),
            link: i.link,
            place: i.place,
            note: i.note,
            missedBy: i.noShow,
            cancelNote: i.cancelNote,
            feedback: feedback.filter((f) => f.interviewId === i.id).map((f) => ({ ...contentOf(f), earlier: f.earlier.map(contentOf) }))
          })),
        offers: offers
          .filter((o) => o.applicationId === applicationId)
          .map((o) => ({
            code: o.code,
            status: o.status,
            sentAt: o.sentAt,
            openedAt: o.openedAt,
            answeredAt: o.answeredAt,
            lastDayToAccept: dayOfDate(o.expiresOn),
            declineReason: o.declineReason,
            ...(withPay.has(o.id) ? { declineNote: o.declineNote, answerRecorded: o.recordedHow, withdrawNote: o.withdrawNote } : { leftOut: PAY_LEFT_OUT }),
            versions: versions
              .filter((v) => v.offerId === o.id)
              .map((v) => ({
                version: v.version,
                name: v.letterName,
                designation: v.designation,
                joiningDate: dayOfDate(v.joiningDate),
                employmentType: v.employmentType,
                contractEndsOn: v.contractEndsOn && dayOfDate(v.contractEndsOn),
                submittedAt: v.submittedAt,
                sentAt: v.sentAt,
                outcome: v.outcome,
                ...(withPay.has(o.id) ? { pay: secrets.get(v.id)?.pay ?? null, letter: secrets.get(v.id)?.letter.parts ?? null } : {})
              }))
          }))
      }
    ])
  );
}
