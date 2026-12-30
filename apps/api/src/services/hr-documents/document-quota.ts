/**
 * WHAT: the HR document storage quota (spec 3.10; plan 3b D12, D13): the workspace's usage, a person's
 * own uploads, the check every upload runs before it writes, and the storage view HR reads.
 *
 * THE RULES:
 *   - D12: the quota is HrmsStatus.documentStorageMb (the plan's hrDocumentStorageMb after overrides,
 *     already 0 when documents is not entitled). Usage is SUM(sizeBytes) of every HrDocument NOT PURGED:
 *     a soft-deleted document still occupies the disk until a purge, and policy files (no owner) count.
 *     A quota of 0 (or anything not a positive number) refuses every upload: 409 HR_STORAGE_NONE, so a
 *     platform override that switches documents on without storage fails closed.
 *   - D13: a person uploading to their OWN record is also held to HR_DOCUMENT_SELF_UPLOAD_CAP_MB, counted
 *     over their own uploads there (uploadedById = userId = them), not purged, deleted ones included, so
 *     an upload-and-delete loop cannot fill the storage everyone shares. HR's uploads to a person never
 *     count against that person (409 HR_DOCUMENT_PERSON_CAP is the self route's answer only).
 *   - The workspace quota is judged first: a full workspace is the workspace's answer, never the person's.
 *   - RESERVATIONS (gap fix D1, 2026-12-16; this closes the 3b D12 "concurrent uploads can overshoot" residual).
 *     Before an upload writes its file it RESERVES its bytes (reserveHrStorage): in its own short READ COMMITTED
 *     transaction it locks the one HrStorageMeter row FOR UPDATE, judges stored bytes + live reservations + its
 *     own bytes against the quota (and the self cap over the person's stored and reserved own uploads), and
 *     inserts an HrStorageReservation row keyed by the document id. Two uploads for different people now
 *     serialise on the meter for those few statements only, never for the file write or the storing
 *     transaction, and the second one sees the first one's reservation. Reservations are read BEFORE the
 *     stored bytes: a store committing in between is then counted twice (fails closed), never zero times.
 *     The storing transaction deletes the reservation (consumeHrStorageReservation) in the same commit that
 *     inserts the document row, so the bytes are counted once at every instant. Every failure path releases
 *     it (releaseHrStorageReservation: a failed file write, a refused or failed transaction).
 *   - A CRASH between the reservation and the commit leaves a row and maybe a file nobody stores. A reservation
 *     older than HR_STORAGE_RESERVATION_TTL_MS is DEAD: it no longer counts, it cannot be consumed (409
 *     HR_REQUEST_BUSY, the caller removes its file), and the daily sweep (sweepDeadHrStorageReservations, on the
 *     hr-change-expiry tick) deletes it and, when no row holding an HR file has its id, removes its orphan file. The
 *     delete comes FIRST and is conditional, so an upload that commits meanwhile either consumed it (the sweep
 *     deletes nothing and touches no file) or finds it gone and removes its own file.
 *   - LOCKS: the reservation's transaction holds the meter row only (no cycle is possible with one lock); the
 *     storing transaction's reservation delete touches a row no other upload names, after its own locks, so
 *     the 3a lock order is unchanged.
 *   - No refusal and no log line carries a byte count, a person's id or a name: the messages are fixed.
 *   - Programme phase 3 D9: candidates' resumes (HrCandidateFile not shredded) share the quota, the reservations and the sweep.
 *   - Programme phase 7 D4: so do files on HR cases, private reports (bytes only) and expense receipts.
 *   - D8: the storage view is an HR-side read (hr:view) with no module gate, so it still works after a
 *     downgrade (the quota then reads 0). Its usedBytes includes MEDICAL files a viewer without
 *     hr:documents:sensitive cannot list (as 3a D7 accepts for counts): one workspace-wide total, no
 *     per-person or per-type figure, so it reveals only that some document was stored.
 */
import type { Prisma } from "@prisma/client";
import { HR_DOCUMENT_SELF_UPLOAD_CAP_MB, permissions, type HrDocumentStorageView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { getHrmsStatus } from "../hrms-settings.service.js";
import { holdWorkspaceStorage, type StorageHold } from "../storage-quota.service.js";
import { hrDocumentStorageKey, removeHrDocumentFile } from "./document-store.js";

const MB = 1024 * 1024;

const storageNone = () => new AppError(409, "This workspace's plan includes no HR document storage.", { code: "HR_STORAGE_NONE" });
const storageFull = () =>
  new AppError(
    409,
    "This workspace has used all of its HR document storage. A deleted document frees space only once it is deleted for good. Ask an HR admin.",
    { code: "HR_STORAGE_FULL" }
  );
const personCap = () =>
  new AppError(409, `You've reached the ${HR_DOCUMENT_SELF_UPLOAD_CAP_MB} MB limit for documents you upload yourself. Ask HR to delete old ones for good.`, {
    code: "HR_DOCUMENT_PERSON_CAP"
  });
/** A reservation that is gone (released, or dead after a crash) when its upload stores: the upload tries again. */
const reservationLost = () => new AppError(409, "Someone else is changing HR documents right now. Try again.", { code: "HR_REQUEST_BUSY" });
/** The 3a queue's code: the storage meter sits on the same HR documents page and needs the same key. */
const storageForbidden = () => new AppError(403, "You can't view HR document storage.", { code: "HR_DOCUMENT_QUEUE_FORBIDDEN" });

/** SUM(sizeBytes) over `where`, as a number (SQL answers NULL over no rows). */
async function sumSizes(db: Prisma.TransactionClient, where: Prisma.HrDocumentWhereInput): Promise<number> {
  const { _sum } = await db.hrDocument.aggregate({ where, _sum: { sizeBytes: true } });
  return Number(_sum.sizeBytes ?? 0);
}

/** A quota in bytes; anything that is not a positive, finite number of MB is no storage at all (fails closed). */
const quotaBytesOf = (quotaMb: number): number => (Number.isFinite(quotaMb) && quotaMb > 0 ? quotaMb * MB : 0);

/** SUM(sizeBytes) of HrDocument rows with purgedAt null (deleted ones and policy files included, D12), and of resumes kept. */
export async function hrDocumentUsageBytes(db: Prisma.TransactionClient): Promise<number> {
  const documents = await sumSizes(db, { purgedAt: null });
  const kept = { where: { shreddedAt: null }, _sum: { sizeBytes: true } } as const;
  // One after the other: this also runs inside a transaction.
  const files = [await db.hrCandidateFile.aggregate(kept), await db.hrCaseFile.aggregate(kept), await db.hrPrivateCaseFile.aggregate(kept), await db.hrExpenseReceipt.aggregate(kept), await db.hrTrainingCertificate.aggregate(kept), await db.hrServiceFile.aggregate(kept), await db.hrBenefitFile.aggregate(kept), await db.hrSalaryProof.aggregate(kept)];
  return files.reduce((sum, { _sum }) => sum + Number(_sum.sizeBytes ?? 0), documents);
}

/** Whether a stored file has this id, in any table that holds HR files. */
async function isStoredHrFile(id: string): Promise<boolean> {
  const one = { where: { id }, select: { id: true } } as const;
  return (
    (await prisma.hrDocument.findUnique(one)) !== null ||
    (await prisma.hrCandidateFile.findUnique(one)) !== null ||
    (await prisma.hrCaseFile.findUnique(one)) !== null ||
    (await prisma.hrPrivateCaseFile.findUnique(one)) !== null ||
    (await prisma.hrExpenseReceipt.findUnique(one)) !== null ||
    (await prisma.hrTrainingCertificate.findUnique(one)) !== null ||
    (await prisma.hrServiceFile.findUnique(one)) !== null ||
    (await prisma.hrBenefitFile.findUnique(one)) !== null ||
    (await prisma.hrSalaryProof.findUnique(one)) !== null
  );
}

/** A person's own uploads to their own record, purgedAt null, deleted included (D13). */
export async function hrSelfUploadBytes(db: Prisma.TransactionClient, userId: string): Promise<number> {
  return sumSizes(db, { userId, uploadedById: userId, purgedAt: null });
}

/** Refuses before any write. quotaMb <= 0 -> 409 HR_STORAGE_NONE "This workspace's plan includes no HR document storage.";
 *  used + addBytes > quotaMb*MB -> 409 HR_STORAGE_FULL "This workspace has used all of its HR document storage. A deleted
 *  document frees space only once it is deleted for good. Ask an HR admin.";
 *  selfUploaderId set and own + addBytes > cap -> 409 HR_DOCUMENT_PERSON_CAP "You've reached the 200 MB limit for documents
 *  you upload yourself. Ask HR to delete old ones for good." Never logs a size per person. */
export async function assertHrStorageRoom(db: Prisma.TransactionClient, quotaMb: number, addBytes: number, selfUploaderId: string | null): Promise<void> {
  const quotaBytes = quotaBytesOf(quotaMb);
  if (quotaBytes === 0) throw storageNone();
  if ((await hrDocumentUsageBytes(db)) + addBytes > quotaBytes) throw storageFull();
  if (selfUploaderId !== null && (await hrSelfUploadBytes(db, selfUploaderId)) + addBytes > HR_DOCUMENT_SELF_UPLOAD_CAP_MB * MB) throw personCap();
}

/* ------------------------------------------------------------------ *
 * Reservations (gap fix D1; see the header)
 * ------------------------------------------------------------------ */

/** A reservation older than this is a crash's leftover: it stops counting and the daily sweep removes it. An upload
 *  holds one for the seconds between its quota check and its commit. */
export const HR_STORAGE_RESERVATION_TTL_MS = 60 * 60 * 1000;
const METER_ID = "workspace";
const SWEEP_BATCH = 100;

const liveSince = (now: Date) => new Date(now.getTime() - HR_STORAGE_RESERVATION_TTL_MS);

/** SUM(bytes) of live reservations matching `where`. */
async function reservedBytes(db: Prisma.TransactionClient, now: Date, where: Prisma.HrStorageReservationWhereInput = {}): Promise<number> {
  const { _sum } = await db.hrStorageReservation.aggregate({ where: { ...where, createdAt: { gte: liveSince(now) } }, _sum: { bytes: true } });
  return Number(_sum.bytes ?? 0);
}

/** The meter row FOR UPDATE. The migration seeds it; if it is missing anyway, it is created (INSERT IGNORE) and locked. */
async function lockMeter(tx: Prisma.TransactionClient): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM \`HrStorageMeter\` WHERE id = ${METER_ID} FOR UPDATE`;
  if (rows.length > 0) return;
  await tx.$executeRaw`INSERT IGNORE INTO \`HrStorageMeter\` (id, touchedAt) VALUES (${METER_ID}, CURRENT_TIMESTAMP(3))`;
  await tx.$queryRaw`SELECT id FROM \`HrStorageMeter\` WHERE id = ${METER_ID} FOR UPDATE`;
}

export interface HrStorageReservationInput {
  /** The id the stored document (and its file) will have. */
  documentId: string;
  quotaMb: number;
  bytes: number;
  /** The person, on an upload to their own record (3b D13); null otherwise. */
  selfUploaderId: string | null;
}

/** D1: reserves `bytes` for `documentId` BEFORE the file is written, under the meter lock (header). The refusals are
 *  assertHrStorageRoom's (HR_STORAGE_NONE, HR_STORAGE_FULL, HR_DOCUMENT_PERSON_CAP), counting live reservations too;
 *  lock contention is 409 HR_REQUEST_BUSY. Nothing is reserved when it refuses. */
export async function reserveHrStorage(input: HrStorageReservationInput, now: Date = new Date()): Promise<void> {
  const quotaBytes = quotaBytesOf(input.quotaMb);
  if (quotaBytes === 0) throw storageNone();
  try {
    await prisma.$transaction(async (tx) => {
      await lockMeter(tx);
      // Reservations FIRST, then the stored bytes (header: a store committing in between is counted twice, never zero times).
      const reserved = await reservedBytes(tx, now);
      if (reserved + (await hrDocumentUsageBytes(tx)) + input.bytes > quotaBytes) throw storageFull();
      if (input.selfUploaderId !== null) {
        const ownReserved = await reservedBytes(tx, now, { selfUploaderId: input.selfUploaderId });
        if (ownReserved + (await hrSelfUploadBytes(tx, input.selfUploaderId)) + input.bytes > HR_DOCUMENT_SELF_UPLOAD_CAP_MB * MB) throw personCap();
      }
      await tx.hrStorageReservation.create({
        data: { id: input.documentId, bytes: input.bytes, selfUploaderId: input.selfUploaderId, createdAt: now },
        select: { id: true }
      });
    }, HR_TX_OPTIONS);
  } catch (error) {
    if (isHrLockContention(error)) throw reservationLost();
    throw error;
  }
}

/**
 * Storage phase B: after the HR reservation, the WORKSPACE's total storage limit (HR's quota is a sub-limit
 * inside it, and HR bytes count in the total). Held for the plaintext size; the caller settles it to the sealed
 * size after its commit and releases it on every failure path, beside releaseHrStorageReservation. A refusal
 * (409 STORAGE_LIMIT_REACHED) gives the HR reservation back before it is thrown.
 */
export async function holdWorkspaceStorageForHr(documentId: string, bytes: number): Promise<StorageHold> {
  try {
    return await holdWorkspaceStorage(bytes);
  } catch (error) {
    await releaseHrStorageReservation(documentId);
    throw error;
  }
}

/** D1, inside the transaction that inserts the document row: the reservation goes in the same commit. A reservation that is
 *  gone or dead (older than the TTL) is 409 HR_REQUEST_BUSY, so the transaction rolls back and the caller removes its file. */
export async function consumeHrStorageReservation(tx: Prisma.TransactionClient, documentId: string, now: Date = new Date()): Promise<void> {
  const { count } = await tx.hrStorageReservation.deleteMany({ where: { id: documentId, createdAt: { gte: liveSince(now) } } });
  if (count !== 1) throw reservationLost();
}

/** D1, on every failure path after a reservation: deletes it. Never throws (a failure is logged by id and code; the TTL and the
 *  sweep end it anyway). */
export async function releaseHrStorageReservation(documentId: string): Promise<void> {
  try {
    await prisma.hrStorageReservation.deleteMany({ where: { id: documentId } });
  } catch (error) {
    console.error(`[hr-documents] could not release the storage reservation of ${documentId}: ${errorCodeOf(error)}`);
  }
}

/** One dead reservation: deleted first (conditionally), then its orphan file removed when no document has its id. 1 when this call
 *  deleted it, else 0; a failure is logged by id and code (0). */
async function sweepDeadReservation(orgId: string, id: string, cutoff: Date): Promise<number> {
  try {
    const { count } = await prisma.hrStorageReservation.deleteMany({ where: { id, createdAt: { lt: cutoff } } });
    if (count === 0) return 0;
    if (!(await isStoredHrFile(id))) await removeHrDocumentFile(hrDocumentStorageKey(orgId, id), id);
    return count;
  } catch (error) {
    console.error(`[hr-documents] the storage reservation sweep skipped ${id}: ${errorCodeOf(error)}`);
    return 0;
  }
}

/** D1, the daily sweep (hr-change-expiry tick): every dead reservation, keyset by id in batches. Each is deleted FIRST (conditionally,
 *  so one a commit consumed meanwhile is left alone); then, when no HrDocument row has its id, the orphan file its upload may have
 *  written is removed (ENOENT is fine). One failing row is logged by id and code and skipped. Returns how many were deleted. */
export async function sweepDeadHrStorageReservations(now: Date = new Date()): Promise<number> {
  const cutoff = liveSince(now);
  const { orgId } = requireTenantContext();
  let swept = 0;
  let afterId: string | null = null;
  for (;;) {
    const rows: Array<{ id: string }> = await prisma.hrStorageReservation.findMany({
      where: { createdAt: { lt: cutoff }, ...(afterId === null ? {} : { id: { gt: afterId } }) },
      orderBy: { id: "asc" },
      take: SWEEP_BATCH,
      select: { id: true }
    });
    for (const row of rows) swept += await sweepDeadReservation(orgId, row.id, cutoff);
    if (rows.length < SWEEP_BATCH) return swept;
    afterId = rows[rows.length - 1].id;
  }
}

/** hr:view (403 HR_DOCUMENT_QUEUE_FORBIDDEN, the 3a code). No module gate (D8 reads). In whole MB, rounded up: the files of private
 *  reports count too, and exact bytes would show one arriving. */
export async function getHrDocumentStorage(actor: HrActor): Promise<HrDocumentStorageView> {
  if (!actor.permissions.includes(permissions.HR_VIEW)) throw storageForbidden();
  const [status, usedBytes] = await Promise.all([getHrmsStatus(), hrDocumentUsageBytes(prisma)]);
  return { usedBytes: Math.ceil(usedBytes / MB) * MB, quotaBytes: quotaBytesOf(status.documentStorageMb) };
}
