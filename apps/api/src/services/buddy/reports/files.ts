/**
 * The files of a reported message. The report gets its own rows with keys wrapped by the report's key, over the same stored bytes, so they stay for the reviewers when the message
 * is deleted, and go with the report. Nothing in the chat shows it.
 */
import type { BuddyFileView } from "@timesheet/shared";
import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import type { BuddyAccess } from "../access.js";
import type { BuddyUser } from "../gate.js";
import { chatCipher } from "../keys.js";
import type { BuddyCaller } from "../gate.js";
import { openPiece, type FilePiece, type OpenFile } from "../files/download.js";
import { FILE_SELECT, fileNotFound, lockBlobs, markReleased, nameOf, viewOf } from "../files/rows.js";
import type { BuddyDb } from "../tx.js";
import { findReport, note, type ReportRow } from "./read.js";
import { fileCopy, reportCipher, type ReportCipher } from "./texts.js";
import { reviewerOf, type Reviewer } from "./who.js";

const nameItem = (place: number): string => `${fileCopy(place)}.name`;
const SELECT = { reportId: true, place: true, kind: true, contentType: true, nameEnc: true, wrappedKey: true, blobId: true, thumbId: true, bytes: true, width: true, height: true } as const satisfies Prisma.BuddyReportFileSelect;

/** The chat is locked, and the message is one this person sees. Files that were withdrawn meanwhile are not copied. */
export async function copyFiles(tx: BuddyDb, caller: BuddyCaller, access: BuddyAccess, seq: number, cipher: ReportCipher): Promise<Prisma.BuddyReportFileCreateWithoutReportInput[]> {
  const rows = await tx.buddyFile.findMany({ where: { chatId: access.chat.id, seq, state: "CLEAN", wrappedKey: { not: null } }, orderBy: { place: "asc" }, select: FILE_SELECT });
  const words = chatCipher(caller, access.chat);
  const copies: Prisma.BuddyReportFileCreateWithoutReportInput[] = [];
  for (const row of rows) {
    if (!(await lockBlobs(tx, [row.blobId, row.thumbId]))) continue;
    const { place, kind, contentType, blobId, thumbId, bytes, width, height } = row;
    copies.push({ place, kind, contentType, nameEnc: cipher.seal(nameOf(words, row) ?? "File", nameItem(place)), wrappedKey: cipher.sealFile(words.openFile(row.wrappedKey!, row.id), fileCopy(place)), blobId, thumbId, bytes, width, height });
  }
  return copies;
}

export async function viewReportFiles(cipher: ReportCipher, reportId: string): Promise<BuddyFileView[]> {
  const rows = await prisma.buddyReportFile.findMany({ where: { reportId }, orderBy: { place: "asc" }, select: SELECT });
  return rows.map((row) => viewOf(String(row.place), cipher.open(row.nameEnc, nameItem(row.place)), row, row.wrappedKey === null || row.blobId === null));
}

/** Who opened which file, until when it counts as the same time. A browser asks for one file in many pieces. */
const opened = new Map<string, { until: number; written: Promise<void> }>();
const SAME_TIME_MS = 5 * 60_000;
async function noteOpened(reviewer: Reviewer, report: ReportRow, place: number, cipher: ReportCipher): Promise<void> {
  const [key, now] = [`${reviewer.orgId}:${reviewer.id}:${report.id}:${place}`, Date.now()];
  for (const [old, { until }] of opened) if (until <= now) opened.delete(old);
  let line = opened.get(key);
  if (!line) {
    line = { until: now + SAME_TIME_MS, written: note(prisma, reviewer, report, cipher, "OPENED", null) };
    opened.set(key, line);
  }
  try {
    // Nothing opens before the line is there, also when many pieces are asked for at once.
    await line.written;
  } catch (error) {
    if (opened.get(key) === line) opened.delete(key);
    throw error;
  }
}

/** Written down before it opens, like opening the report: once in a few minutes for the same person and file. */
export async function openReportFile(user: BuddyUser, id: string, place: number, piece: FilePiece): Promise<OpenFile> {
  const reviewer = await reviewerOf(user);
  const report = await findReport(prisma, reviewer, id);
  const row = await prisma.buddyReportFile.findUnique({ where: { reportId_place: { reportId: report.id, place } }, select: SELECT });
  if (row?.wrappedKey == null) throw fileNotFound();
  const { wrappedKey } = row;
  const cipher = reportCipher(reviewer, report);
  const file = await openPiece(reviewer.orgId, `${report.id}-${place}`, cipher.open(row.nameEnc, nameItem(place)) ?? "File", row, () => cipher.openFile(wrappedKey, fileCopy(place)), piece);
  if (piece === "content") await noteOpened(reviewer, report, place, cipher);
  return file;
}

/** Before reports are deleted: the bytes of their files go when nothing else names them. */
export async function releaseReportFiles(tx: BuddyDb, reportIds: readonly string[]): Promise<void> {
  const rows = await tx.buddyReportFile.findMany({ where: { reportId: { in: [...reportIds] } }, select: { blobId: true, thumbId: true } });
  if (rows.length === 0) return;
  await tx.buddyReportFile.deleteMany({ where: { reportId: { in: [...reportIds] } } });
  await markReleased(tx, rows.flatMap((row) => [row.blobId, row.thumbId]));
}
