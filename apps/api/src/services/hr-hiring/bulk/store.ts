/**
 * The files and rows of a bulk résumé upload. Each file is an ordinary candidate file (files.ts): encrypted, in the storage quota,
 * re-encrypted with the keys, and swept once shredded. Until somebody saves its person it belongs to the upload, as
 * applicationId "batch:<id>" with no currentKey, so no page can open it.
 */
import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { HR_RESUME_BATCH_MAX, hrPhoneKey, type HrResumeBatchReason, type HrResumeBatchState } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { AppError } from "../../../middleware/error.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { decryptHrField, encryptHrField } from "../../../utils/hr-crypto.js";
import { hrOrgTransaction } from "../../hr-organisation/org-shared.js";
import { holdHrResume, HrResumeRefusal, keepHrResumeTx, removeShreddedHrResumes, type KeptHrResume } from "../files.js";
import type { HrReadResume } from "./read.js";

type Tx = Prisma.TransactionClient;
const ENTITY = "HrResumeBatchItem";

/** What is encrypted in a row: the file's name, and what was found once it is read. */
export interface HrBatchText extends Partial<HrReadResume> {
  fileName: string;
}
export type HrBatchItemRecord = Prisma.HrResumeBatchItemGetPayload<object>;

export const hrBatchNotFound = () => new AppError(404, "This upload is finished or was removed.", { code: "HR_RESUME_BATCH_NOT_FOUND" });
const full = () => new AppError(409, `An upload takes up to ${HR_RESUME_BATCH_MAX} files. Finish this one, then start another.`, { code: "HR_RESUME_BATCH_FULL" });
const itemGone = () => new AppError(409, "This row was changed meanwhile. Reload the page.", { code: "HR_RESUME_BATCH_CHANGED" });
const ownerOf = (batchId: string) => `batch:${batchId}`;

const aadOf = (id: string) => ({ orgId: requireTenantContext().orgId, entity: ENTITY, id, field: "details" });
export const sealBatchText = (id: string, text: HrBatchText): string => encryptHrField(JSON.stringify(text), aadOf(id));
export const openBatchText = (row: { id: string; detailsEnc: string | null }): HrBatchText | null => (row.detailsEnc === null ? null : (JSON.parse(decryptHrField(row.detailsEnc, aadOf(row.id))) as HrBatchText));
/** detailsEnc is left out of every read that does not ask for it (config/prisma.ts). */
export const batchItems = (where: Prisma.HrResumeBatchItemWhereInput, take?: number): Promise<HrBatchItemRecord[]> =>
  prisma.hrResumeBatchItem.findMany({ where, orderBy: { position: "asc" }, omit: { detailsEnc: false }, ...(take === undefined ? {} : { take }) }) as Promise<HrBatchItemRecord[]>;

async function lockBatch(tx: Tx, batchId: string) {
  await tx.$queryRaw`SELECT id FROM \`HrResumeBatch\` WHERE id = ${batchId} FOR UPDATE`;
  return tx.hrResumeBatch.findUnique({ where: { id: batchId } });
}
async function lockOpenBatch(tx: Tx, batchId: string) {
  const batch = await lockBatch(tx, batchId);
  if (batch?.state !== "OPEN" || batch.expiresAt <= new Date()) throw hrBatchNotFound();
  return batch;
}

interface NewItem {
  id: string;
  fileName: string;
  state: HrResumeBatchState;
  reason: HrResumeBatchReason | null;
}
async function addItemsTx(tx: Tx, batchId: string, items: readonly NewItem[]): Promise<void> {
  const rows = await tx.hrResumeBatchItem.findMany({ where: { batchId }, select: { position: true } });
  if (rows.length + items.length > HR_RESUME_BATCH_MAX) throw full();
  const last = Math.max(0, ...rows.map((r) => r.position));
  await tx.hrResumeBatchItem.createMany({ data: items.map(({ id, fileName, state, reason }, i) => ({ id, batchId, position: last + 1 + i, state, reason, detailsEnc: sealBatchText(id, { fileName }) })) });
}

const NO_ROOM = new Set(["HR_STORAGE_NONE", "HR_STORAGE_FULL", "STORAGE_LIMIT_REACHED"]);
/** Why a file was not kept, or null when that is no property of the file: then the request fails. */
export function hrBatchReasonOf(error: unknown): HrResumeBatchReason | null {
  if (error instanceof HrResumeRefusal) return error.reason;
  if (!(error instanceof AppError)) return null;
  if (NO_ROOM.has(error.code ?? "")) return "NO_ROOM";
  // The virus scanner's own refusal has no code.
  return error.statusCode === 422 && !error.code ? "UNSAFE" : null;
}

/** One file sent alone: checked, encrypted and kept, or listed with the reason it was not. */
export async function keepBatchFile(batchId: string, userId: string, file: { buffer: Buffer; originalName: string }, fileName: string): Promise<void> {
  const id = randomUUID();
  let held;
  try {
    held = await holdHrResume(file, id);
  } catch (error) {
    const reason = hrBatchReasonOf(error);
    if (reason === null) throw error;
    await hrOrgTransaction(async (tx) => {
      await lockOpenBatch(tx, batchId);
      await addItemsTx(tx, batchId, [{ id, fileName, state: "REFUSED", reason }]);
    });
    return;
  }
  let stored = false;
  try {
    await hrOrgTransaction(async (tx) => {
      await lockOpenBatch(tx, batchId);
      await addItemsTx(tx, batchId, [{ id, fileName, state: "STORED", reason: null }]);
      await keepHrResumeTx(tx, held, { applicationId: ownerOf(batchId), currentKey: null }, userId);
    });
    stored = true;
  } finally {
    await (stored ? held.settle() : held.discard());
  }
}

/** The names in a zip, listed before anything is unpacked, and the turn to unpack it. */
export async function listZipFiles(batchId: string, names: readonly string[], busyUntil: Date): Promise<string[]> {
  const items = names.map((fileName) => ({ id: randomUUID(), fileName, state: "WAITING" as const, reason: null }));
  await hrOrgTransaction(async (tx) => {
    const batch = await lockOpenBatch(tx, batchId);
    if (batch.busyUntil && batch.busyUntil > new Date()) throw new AppError(409, "Files of this upload are still being read. Add the zip when they are done.", { code: "HR_RESUME_BATCH_WORKING" });
    await addItemsTx(tx, batchId, items);
    await tx.hrResumeBatch.update({ where: { id: batchId }, data: { busyUntil }, select: { id: true } });
  });
  return items.map((i) => i.id);
}

const refuse = (id: string, reason: HrResumeBatchReason) => prisma.hrResumeBatchItem.updateMany({ where: { id, state: "WAITING" }, data: { state: "REFUSED", reason } });

/** One file of a zip, whose row is there already. Never throws: the row says what happened. */
export async function keepZipFile(batchId: string, userId: string, id: string, unpack: () => Promise<{ buffer: Buffer; originalName: string }>): Promise<void> {
  let held;
  try {
    const file = await unpack();
    held = await holdHrResume(file, id).finally(() => file.buffer.fill(0));
    const taken = held;
    await hrOrgTransaction(async (tx) => {
      await lockOpenBatch(tx, batchId);
      const { count } = await tx.hrResumeBatchItem.updateMany({ where: { id, batchId, state: "WAITING" }, data: { state: "STORED" } });
      if (count !== 1) throw itemGone();
      await keepHrResumeTx(tx, taken, { applicationId: ownerOf(batchId), currentKey: null }, userId);
    });
    await held.settle();
  } catch (error) {
    await held?.discard();
    await refuse(id, hrBatchReasonOf(error) ?? "FAILED");
  }
}

/** A run that died left names without files: its zip was only ever in memory. Asked again with the upload locked: a zip listed a moment ago has its turn. */
export async function refuseInterrupted(batchId: string): Promise<void> {
  if ((await prisma.hrResumeBatchItem.count({ where: { batchId, state: "WAITING" } })) === 0) return;
  await hrOrgTransaction(async (tx) => {
    const batch = await lockBatch(tx, batchId);
    if (batch?.state !== "OPEN" || (batch.busyUntil !== null && batch.busyUntil >= new Date())) return;
    await tx.hrResumeBatchItem.updateMany({ where: { batchId, state: "WAITING" }, data: { state: "REFUSED", reason: "INTERRUPTED" } });
  });
}

/** The row's file becomes the new application's résumé, once: a second save of the same row changes nothing and fails. The row's text goes: from here the candidate's own record holds it, and erasing that record must leave nothing. */
export const keptResumeOf = (item: { id: string; batchId: string }): KeptHrResume => ({
  takeOver: async (tx, applicationId) => {
    const row = await tx.hrResumeBatchItem.updateMany({ where: { id: item.id, batchId: item.batchId, state: "READY" }, data: { state: "SAVED", applicationId, detailsEnc: null } });
    const file = await tx.hrCandidateFile.updateMany({ where: { id: item.id, applicationId: ownerOf(item.batchId), shreddedAt: null }, data: { applicationId, currentKey: applicationId } });
    if (row.count !== 1 || file.count !== 1) throw itemGone();
  }
});

const shredTx = (tx: Tx, where: Prisma.HrCandidateFileWhereInput) => tx.hrCandidateFile.updateMany({ where: { ...where, shreddedAt: null }, data: { currentKey: null, dataKeyEnc: null, sha256: null, shreddedAt: new Date() } });

export async function removeBatchItem(batchId: string, itemId: string): Promise<void> {
  await hrOrgTransaction(async (tx) => {
    await lockOpenBatch(tx, batchId);
    const { count } = await tx.hrResumeBatchItem.deleteMany({ where: { id: itemId, batchId, state: { in: ["STORED", "READY", "REFUSED"] } } });
    if (count !== 1) throw itemGone();
    await shredTx(tx, { id: itemId, applicationId: ownerOf(batchId) });
  });
  await removeShreddedHrResumes([ownerOf(batchId)]);
}

/** Over: whoever was not saved goes, row and file, so a read still running finds no row to write to. */
async function closeTx(tx: Tx, batchId: string): Promise<void> {
  await tx.hrResumeBatch.updateMany({ where: { id: batchId }, data: { state: "CLOSED", busyUntil: null } });
  await tx.hrResumeBatchItem.deleteMany({ where: { batchId, state: { not: "SAVED" } } });
  await shredTx(tx, { applicationId: ownerOf(batchId) });
}
export async function closeBatch(batchId: string): Promise<void> {
  await hrOrgTransaction(async (tx) => {
    await lockBatch(tx, batchId);
    await closeTx(tx, batchId);
  });
  await removeShreddedHrResumes([ownerOf(batchId)]);
}

/** After a save. False, and nothing changed, when somebody is left to look at: also a file that came in meanwhile. */
export async function closeBatchWhenDone(batchId: string): Promise<boolean> {
  const closed = await hrOrgTransaction(async (tx) => {
    await lockBatch(tx, batchId);
    if ((await tx.hrResumeBatchItem.count({ where: { batchId, state: { in: ["WAITING", "STORED", "READY"] } } })) > 0) return false;
    await closeTx(tx, batchId);
    return true;
  });
  if (closed) await removeShreddedHrResumes([ownerOf(batchId)]);
  return closed;
}

/** One damaged row must not stop anybody's erasure: it is logged, and goes on the upload's last day. */
function readableDetails(row: HrBatchItemRecord): HrBatchText["details"] {
  try {
    return openBatchText(row)?.details;
  } catch (error) {
    console.error(`[hr-hiring] could not read the uploaded row ${row.id} during an erasure: ${errorCodeOf(error)}`);
    return undefined;
  }
}

/** Somebody asked to be erased: the rows of open uploads read as this email or phone go with their files. Rows not read yet, or read without either, cannot be told apart: they go on the upload's last day. */
export async function removePersonFromUploads(person: { email: string | null; phoneKey: string | null }): Promise<void> {
  const isThem = (row: HrBatchItemRecord): boolean => {
    const details = readableDetails(row);
    if (!details) return false;
    return (person.email !== null && details.email.toLowerCase() === person.email.toLowerCase()) || (person.phoneKey !== null && hrPhoneKey(details.phone) === person.phoneKey);
  };
  if (person.email === null && person.phoneKey === null) return;
  for (const { id: batchId } of await prisma.hrResumeBatch.findMany({ where: { state: "OPEN" }, select: { id: true } })) {
    const found = (await batchItems({ batchId, state: "READY" })).filter(isThem).map((row) => row.id);
    if (found.length === 0) continue;
    await hrOrgTransaction(async (tx) => {
      await lockBatch(tx, batchId);
      await tx.hrResumeBatchItem.deleteMany({ where: { id: { in: found }, state: "READY" } });
      // A file saved meanwhile belongs to an application now, and is erased with it.
      await shredTx(tx, { id: { in: found }, applicationId: ownerOf(batchId) });
    });
    await removeShreddedHrResumes([ownerOf(batchId)]);
  }
}

/** Daily: every upload past its last day, finished or not. Returns how many. One that fails does not hold up the others: tomorrow's run finds it again. */
export async function removeExpiredHrResumeBatches(now: Date = new Date()): Promise<number> {
  const old = await prisma.hrResumeBatch.findMany({ where: { expiresAt: { lte: now } }, select: { id: true } });
  let removed = 0;
  for (const { id } of old) {
    try {
      await closeBatch(id);
      // The rows first: stopped in between, tomorrow's run finds the upload again.
      await prisma.hrResumeBatchItem.deleteMany({ where: { batchId: id } });
      await prisma.hrResumeBatch.deleteMany({ where: { id } });
      removed += 1;
    } catch (error) {
      console.error(`[hr-hiring] could not remove the old upload ${id}: ${errorCodeOf(error)}`);
    }
  }
  return removed;
}
