/**
 * What happens to outside services when a job closes, an application or an offer ends or a person is erased, called in the transaction of that change and
 * under its locks. LOCKS: these rows last, in id order. A leaf towards the hiring services: it imports none of them.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { HR_BY_HAND, isOver, lockHrService, endHrServiceTx, type HrServiceRow, type Tx } from "./core.js";
import { dropWaitingHrServiceTx, queueHrTakeBackTx } from "./queue.js";

async function lockAll(tx: Tx, where: Prisma.HrServiceRequestWhereInput): Promise<HrServiceRow[]> {
  const rows = await tx.hrServiceRequest.findMany({ where, orderBy: { id: "asc" }, select: { id: true } });
  const locked: HrServiceRow[] = [];
  for (const { id } of rows) {
    const row = await lockHrService(tx, id);
    if (row) locked.push(row);
  }
  return locked;
}

/** The connected board is asked to take the job down. What was posted by hand, a person takes down: the job's page says so. */
export async function closeHrPostingsTx(tx: Tx, jobId: string, now: Date = new Date()): Promise<void> {
  const rows = await lockAll(tx, { jobId, kind: "JOB_BOARD", provider: { not: HR_BY_HAND }, OR: [{ status: { in: ["WAITING", "OPEN"] } }, { status: "FAILED", maybeSent: true }] });
  await dropWaitingHrServiceTx(tx, rows.map((r) => r.id));
  for (const row of rows) await queueHrTakeBackTx(tx, row, "CLOSE", "job-closed", now);
}

/** Not finished: ended, and a connected service is told. */
async function stopTx(tx: Tx, where: Prisma.HrServiceRequestWhereInput, now: Date): Promise<void> {
  for (const row of await lockAll(tx, { ...where, status: { in: ["WAITING", "OPEN", "FAILED"] } })) {
    await dropWaitingHrServiceTx(tx, [row.id]);
    await endHrServiceTx(tx, row, "CANCELLED", {}, now);
    if (row.provider !== HR_BY_HAND) await queueHrTakeBackTx(tx, row, "CANCEL", "stopped", now);
  }
}

/** The letter that went out is no longer the offer: nobody should sign it. */
export const stopHrSignaturesTx = (tx: Tx, offerId: string, now: Date = new Date()): Promise<void> => stopTx(tx, { offerId, kind: "E_SIGNATURE" }, now);
/** The application was rejected or taken back: nobody is checked any longer. A finished check stays. */
export const stopHrChecksTx = (tx: Tx, applicationId: string, now: Date = new Date()): Promise<void> => stopTx(tx, { applicationId, kind: "BACKGROUND_CHECK" }, now);

/** Unreadable at once; the daily run removes the bytes. */
export const shredHrServiceFilesTx = (tx: Tx, where: Prisma.HrServiceFileWhereInput, now: Date) =>
  tx.hrServiceFile.updateMany({ where: { AND: [where, { shreddedAt: null }] }, data: { nameEnc: null, sha256: null, dataKeyEnc: null, shreddedAt: now } });

/** The person took their consent back: a check that is going on stops, its result, note and report go, and the service deletes too. */
export async function withdrawHrConsentTx(tx: Tx, row: HrServiceRow, on: Date, now: Date): Promise<void> {
  await dropWaitingHrServiceTx(tx, [row.id]);
  await shredHrServiceFilesTx(tx, { requestId: row.id }, now);
  await tx.hrServiceRequest.update({ where: { id: row.id }, data: { consentWithdrawnOn: on, status: "CANCELLED", openKey: null, doneAt: row.doneAt ?? now, result: null, noteEnc: null, errorCode: null, version: { increment: 1 } }, select: { id: true } });
  if (row.provider !== HR_BY_HAND) await queueHrTakeBackTx(tx, row, "CANCEL", "withdrawn", now);
}

/**
 * Everything these requests say about a person goes, and a connected service is asked to stop and to delete. Its own id goes with that
 * call (queue.ts), until it was made. Kinds, states and dates stay for the numbers.
 */
async function eraseTx(tx: Tx, where: Prisma.HrServiceRequestWhereInput, now: Date): Promise<number> {
  const rows = await lockAll(tx, where);
  const ids = rows.map((r) => r.id);
  await dropWaitingHrServiceTx(tx, ids);
  await shredHrServiceFilesTx(tx, { requestId: { in: ids } }, now);
  for (const row of rows) {
    await tx.hrServiceRequest.update({
      where: { id: row.id },
      data: { ...(isOver(row) ? {} : { status: "CANCELLED", doneAt: now }), openKey: null, title: "Erased", url: null, checks: [], consentOn: null, consentHow: null, consentById: null, consentWithdrawnOn: null, result: null, noteEnc: null, version: { increment: 1 } },
      select: { id: true }
    });
    if (row.provider !== HR_BY_HAND) await queueHrTakeBackTx(tx, row, "CANCEL", "erased", now);
  }
  return ids.length;
}
/** With the person. */
export const eraseHrServicesTx = (tx: Tx, applicationIds: readonly string[], now: Date) => eraseTx(tx, { applicationId: { in: [...applicationIds] } }, now);
/** With the offer that brought in somebody who works here by now. */
export const eraseHrSignaturesTx = (tx: Tx, offerIds: readonly string[], now: Date) => eraseTx(tx, { offerId: { in: [...offerIds] } }, now);

const CHECKS_LEFT_OUT = { checksLeftOut: "The background checks are not in this file, because the person who made it may not see them. Somebody who may see them can make a complete file." };

/** Application id -> what was asked about this person, for the file with everything held about them. Who asked is not named. */
export async function exportHrServices(applicationIds: readonly string[], seesChecks: boolean, openNote: (id: string, sealed: string | null) => string | null): Promise<Map<string, object>> {
  const rows = await prisma.hrServiceRequest.findMany({ where: { applicationId: { in: [...applicationIds] } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], omit: { noteEnc: false } });
  const files = await prisma.hrServiceFile.findMany({ where: { requestId: { in: rows.map((r) => r.id) }, shreddedAt: null }, select: { requestId: true, mime: true, sizeBytes: true, createdAt: true } });
  const filesOf = (id: string) => files.filter((f) => f.requestId === id).map(({ mime, sizeBytes, createdAt }) => ({ mime, sizeBytes, storedAt: createdAt }));
  return new Map(
    applicationIds.map((applicationId) => {
      const theirs = rows.filter((r) => r.applicationId === applicationId);
      const checks = theirs.filter((r) => r.kind === "BACKGROUND_CHECK");
      return [
        applicationId,
        {
          backgroundChecks: seesChecks
            ? checks.map((r) => ({ by: r.title, checks: r.checks, consent: r.consentOn && { on: r.consentOn, how: r.consentHow, withdrawnOn: r.consentWithdrawnOn }, status: r.status, result: r.result, note: openNote(r.id, r.noteEnc), startedAt: r.createdAt, finishedAt: r.doneAt, files: filesOf(r.id) }))
            : [],
          ...(!seesChecks && checks.length > 0 ? CHECKS_LEFT_OUT : {}),
          signatures: theirs.filter((r) => r.kind === "E_SIGNATURE").map((r) => ({ by: r.title, status: r.status, startedAt: r.createdAt, finishedAt: r.doneAt, files: filesOf(r.id) }))
        }
      ];
    })
  );
}
