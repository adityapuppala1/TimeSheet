/**
 * The rows of files, and the end of their bytes.
 *
 * A FILE IS DELETED IN TWO STEPS. First its row goes, and with it the only copy of its key, in the same transaction as whatever ended it (the
 * message was deleted, a person erased, something harmful found): from then on nobody can read the bytes, this server included. Then, outside of it, the bytes themselves
 * (sweepReleased), unless another file or a report still names them. A server that stops in between leaves a marked blob, and the next minute goes on.
 *
 * LOCKS: the chat (or the file's own row), then BuddyBlob by id. Whoever wants to use a blob once more locks it first and looks at `goneAt`.
 */
import { Prisma } from "@prisma/client";
import { BUDDY_FILE_LIMITS, type BuddyFileKind, type BuddyFileProblem, type BuddyFileShown, type BuddyFileView, type BuddyUpload, type BuddyUploadState } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { scheduleWorkspaceRecount } from "../../storage-quota.service.js";
import { fileItem, type ChatCipher } from "../keys.js";
import { buddyTx, type BuddyDb } from "../tx.js";
import type { BlobRef } from "./blob.js";
import { partsOf } from "./space.js";
import { fileDamaged, removeStored, type StoredPart } from "./store.js";

export const FILE_SELECT = {
  id: true,
  chatId: true,
  ownerId: true,
  purpose: true,
  state: true,
  problem: true,
  seq: true,
  place: true,
  pendingId: true,
  kind: true,
  contentType: true,
  nameEnc: true,
  wrappedKey: true,
  blobId: true,
  thumbId: true,
  bytes: true,
  width: true,
  height: true,
  sentAt: true
} as const satisfies Prisma.BuddyFileSelect;
export type BuddyFilePurpose = "MESSAGE" | "GROUP_PICTURE";
/** Only its owner knows of it. A group's picture never gets a message; `sentAt` says that it was put up. */
export const NOT_SENT = { seq: null, sentAt: null } as const satisfies Prisma.BuddyFileWhereInput;
export const PICTURE_ON_ITS_WAY = { purpose: "GROUP_PICTURE", ...NOT_SENT } as const satisfies Prisma.BuddyFileWhereInput;
export type FileRow = Prisma.BuddyFileGetPayload<{ select: typeof FILE_SELECT }>;

export const fileNotFound = () => new AppError(404, "This file was not found.", { code: "BUDDY_FILE_NOT_FOUND" });

/* ---------- As they are shown ---------- */

export function shownAs(kind: string, type: string): BuddyFileShown | null {
  if (kind === "PICTURE") return type === "image/heic" || type === "image/heif" ? null : "PICTURE";
  if (kind === "VIDEO" || kind === "AUDIO") return kind;
  return type === "application/pdf" ? "PDF" : null;
}
interface Shown {
  kind: string;
  contentType: string;
  bytes: number;
  width: number | null;
  height: number | null;
  thumbId: string | null;
}
export const viewOf = (id: string, name: string | null, row: Shown, withdrawn: boolean): BuddyFileView => ({
  id,
  name: name ?? "File",
  kind: row.kind as BuddyFileKind,
  type: row.contentType,
  bytes: row.bytes,
  shown: shownAs(row.kind, row.contentType),
  width: row.width,
  height: row.height,
  preview: row.thumbId !== null && !withdrawn,
  withdrawn
});
export const nameOf = (cipher: ChatCipher, row: Pick<FileRow, "id" | "nameEnc">): string | null => cipher.tryOpen(row.nameEnc, fileItem(row.id), "name");
export const viewFile = (cipher: ChatCipher, row: FileRow): BuddyFileView => viewOf(row.id, nameOf(cipher, row), row, row.state !== "CLEAN");

/** The files of these messages, in their order. */
export async function filesOf(cipher: ChatCipher, chatId: number, seqs: readonly number[]): Promise<Map<number, BuddyFileView[]>> {
  const found = new Map<number, BuddyFileView[]>();
  if (seqs.length === 0) return found;
  const rows = await prisma.buddyFile.findMany({ where: { chatId, seq: { in: [...seqs] } }, orderBy: [{ seq: "asc" }, { place: "asc" }], select: FILE_SELECT });
  for (const row of rows) found.set(row.seq!, [...(found.get(row.seq!) ?? []), viewFile(cipher, row)]);
  return found;
}

export async function viewUploads(cipher: ChatCipher, rows: readonly FileRow[]): Promise<BuddyUpload[]> {
  const going = rows.filter((r) => r.state === "UPLOADING" && r.blobId !== null).map((r) => r.blobId!);
  const waits = rows.some((r) => r.state === "WAITING");
  const [parts, state] = await Promise.all([
    going.length === 0 ? [] : prisma.buddyBlobPart.findMany({ where: { blobId: { in: going } }, orderBy: { part: "asc" }, select: { blobId: true, part: true } }),
    waits ? prisma.buddyFileState.findFirst({ select: { scanner: true } }) : null
  ]);
  const away = state?.scanner !== "OK";
  return rows.map((row) => ({
    id: row.id,
    chatId: row.chatId,
    name: nameOf(cipher, row) ?? "File",
    bytes: row.bytes,
    kind: row.kind as BuddyFileKind,
    state: (row.state === "WITHDRAWN" ? "REFUSED" : row.state) as BuddyUploadState,
    problem: row.state === "WITHDRAWN" ? "INFECTED" : (row.problem as BuddyFileProblem | null),
    partBytes: BUDDY_FILE_LIMITS.partBytes,
    parts: partsOf(row.bytes),
    stored: row.state === "UPLOADING" ? parts.filter((p) => p.blobId === row.blobId).map((p) => p.part) : [],
    scannerAway: row.state === "WAITING" && away
  }));
}

/* ---------- Bytes ---------- */

/** Files that a scanner passed which turned out not to work are closed for as long as it takes to check them again. */
const checkedAgain = () => new AppError(503, "This file is being checked again. Try again in a few minutes.", { code: "BUDDY_FILES_UNAVAILABLE" });

/** What is needed to read one. `inDoubt`: also while it is closed, for checking it. */
export async function storedBlob(orgId: string, blobId: string, inDoubt = false): Promise<{ ref: BlobRef; stored: StoredPart[] }> {
  const blob = await prisma.buddyBlob.findUnique({ where: { id: blobId }, select: { bytes: true, parts: true, goneAt: true, infectedAt: true, doubtAt: true, stored: { select: { blobId: true, part: true, nonce: true } } } });
  if (blob?.infectedAt) throw fileNotFound();
  if (blob?.doubtAt && !inDoubt) throw checkedAgain();
  if (!blob || blob.goneAt !== null || blob.stored.length !== blob.parts) throw fileDamaged();
  return { ref: { orgId, blobId, bytes: blob.bytes }, stored: blob.stored };
}

/** Locks blobs, always by id. True: all of them are there and can be named once more. */
export async function lockBlobs(tx: BuddyDb, ids: readonly (string | null)[]): Promise<boolean> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))].sort((a, b) => (a < b ? -1 : 1));
  if (wanted.length === 0) return true;
  const rows = await tx.$queryRaw<{ goneAt: Date | null; infectedAt: Date | null }[]>`SELECT goneAt, infectedAt FROM \`BuddyBlob\` WHERE id IN (${Prisma.join(wanted)}) ORDER BY id FOR UPDATE`;
  return rows.length === wanted.length && rows.every((row) => row.goneAt === null && row.infectedAt === null);
}

/** "A file that named these is gone." Looked at soon, by sweepReleased. */
export async function markReleased(tx: BuddyDb, ids: readonly (string | null)[]): Promise<void> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))].sort((a, b) => (a < b ? -1 : 1));
  if (wanted.length === 0) return;
  await lockBlobs(tx, wanted);
  await tx.buddyBlob.updateMany({ where: { id: { in: wanted } }, data: { releasedAt: new Date() } });
}

/** Deletes files: their keys are gone with this transaction. */
export async function releaseFiles(tx: BuddyDb, where: Prisma.BuddyFileWhereInput): Promise<number> {
  const rows = await tx.buddyFile.findMany({ where, select: { id: true, blobId: true, thumbId: true } });
  if (rows.length === 0) return 0;
  await tx.buddyFile.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
  await markReleased(tx, rows.flatMap((r) => [r.blobId, r.thumbId]));
  return rows.length;
}

const AT_ONCE = 100;
/** Deletes the bytes nothing names any more. True: there may be more. */
export async function sweepReleased(orgId: string): Promise<boolean> {
  const marked = await prisma.buddyBlob.findMany({ where: { releasedAt: { not: null } }, orderBy: { releasedAt: "asc" }, take: AT_ONCE, select: { id: true } });
  let [gone, failed] = [0, 0];
  for (const { id } of marked) {
    try {
      if (await sweepOne(orgId, id)) gone += 1;
    } catch (error) {
      failed += 1;
      console.error(`[buddy-files] deleted bytes could not be removed yet: ${errorCodeOf(error)}`);
    }
  }
  if (gone > 0) scheduleWorkspaceRecount();
  return marked.length === AT_ONCE && failed === 0;
}
const working = new Set<Promise<unknown>>();
/** After the answer: nobody waits for a disk. What fails is tried again every minute (check.ts) and every night. */
export function sweepSoon(orgId: string): void {
  const work: Promise<unknown> = sweepReleased(orgId).finally(() => working.delete(work));
  working.add(work);
  runInBackground(work, "buddy-files");
}
/** Ends when nothing is being deleted. For tests. */
export const sweepsFinished = (): Promise<unknown> => Promise.allSettled([...working]);

async function sweepOne(orgId: string, id: string): Promise<boolean> {
  const parts = await buddyTx(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`BuddyBlob\` WHERE id = ${id} FOR UPDATE`;
    const named = { OR: [{ blobId: id }, { thumbId: id }] };
    const used = (await tx.buddyFile.findFirst({ where: named, select: { id: true } })) ?? (await tx.buddyReportFile.findFirst({ where: named, select: { place: true } }));
    await tx.buddyBlob.updateMany({ where: { id }, data: used ? { releasedAt: null } : { goneAt: new Date() } });
    return used ? null : tx.buddyBlobPart.findMany({ where: { blobId: id }, select: { blobId: true, part: true, nonce: true } });
  }, true);
  if (parts === null) return false;
  for (const part of parts) await removeStored(orgId, part);
  await prisma.buddyBlob.deleteMany({ where: { id, goneAt: { not: null } } });
  return true;
}
