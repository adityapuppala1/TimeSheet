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
 *   - The callers check early (before the file is written) and again inside their transaction, after their
 *     locks, with the status they read BEFORE it (the control plane is never called under row locks). The
 *     re-check is a plain read: no lock of its own (D15), so the 3a lock order is unchanged.
 *   - Accepted residual (D12): concurrent uploads for DIFFERENT people take different User-row locks, so
 *     together they may overshoot the quota by their combined size (each at most 10 MB, bounded by the
 *     upload rate limit). The quota is a plan limit, not a security boundary.
 *   - No refusal and no log line carries a byte count, a person's id or a name: the messages are fixed.
 *   - D8: the storage view is an HR-side read (hr:view) with no module gate, so it still works after a
 *     downgrade (the quota then reads 0). Its usedBytes includes MEDICAL files a viewer without
 *     hr:documents:sensitive cannot list (as 3a D7 accepts for counts): one workspace-wide total, no
 *     per-person or per-type figure, so it reveals only that some document was stored.
 */
import type { Prisma } from "@prisma/client";
import { HR_DOCUMENT_SELF_UPLOAD_CAP_MB, permissions, type HrDocumentStorageView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import type { HrActor } from "../hr-change/registry.js";
import { getHrmsStatus } from "../hrms-settings.service.js";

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
/** The 3a queue's code: the storage meter sits on the same HR documents page and needs the same key. */
const storageForbidden = () => new AppError(403, "You can't view HR document storage.", { code: "HR_DOCUMENT_QUEUE_FORBIDDEN" });

/** SUM(sizeBytes) over `where`, as a number (SQL answers NULL over no rows). */
async function sumSizes(db: Prisma.TransactionClient, where: Prisma.HrDocumentWhereInput): Promise<number> {
  const { _sum } = await db.hrDocument.aggregate({ where, _sum: { sizeBytes: true } });
  return Number(_sum.sizeBytes ?? 0);
}

/** A quota in bytes; anything that is not a positive, finite number of MB is no storage at all (fails closed). */
const quotaBytesOf = (quotaMb: number): number => (Number.isFinite(quotaMb) && quotaMb > 0 ? quotaMb * MB : 0);

/** SUM(sizeBytes) of HrDocument rows with purgedAt null (deleted ones and policy files included, D12). */
export async function hrDocumentUsageBytes(db: Prisma.TransactionClient): Promise<number> {
  return sumSizes(db, { purgedAt: null });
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

/** hr:view (403 HR_DOCUMENT_QUEUE_FORBIDDEN, the 3a code). No module gate (D8 reads). */
export async function getHrDocumentStorage(actor: HrActor): Promise<HrDocumentStorageView> {
  if (!actor.permissions.includes(permissions.HR_VIEW)) throw storageForbidden();
  const [status, usedBytes] = await Promise.all([getHrmsStatus(), hrDocumentUsageBytes(prisma)]);
  return { usedBytes, quotaBytes: quotaBytesOf(status.documentStorageMb) };
}
