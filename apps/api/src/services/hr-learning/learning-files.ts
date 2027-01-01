/**
 * The files of lessons: videos, documents and packages. Pictures and videos beside a text lie here too, but come in through hr-media/files.ts. THE ONE PLACE that knows how they get in and out, so that the large upload Buddy
 * Chat brings can take over by changing only this file: storeLearningFile (in), readLearningBytes and sendLearningFile (out), and
 * sweepLearningFiles.
 *
 * TODAY: one request of at most 25 MB, whole in memory, scanned as a whole, then stored in the HR file store as sealed blocks of 4 MB. So a
 * part of a video opens only its blocks. Backup, the move to another storage and the recount know that area already.
 *
 * NO SCANNER, NO FILE: assertUploadIsClean lets a file through when scanning is switched off. Here that is a refusal. Pictures and videos beside a text
 * (hr-media/files.ts) follow the rule of every other HR upload instead: with the scanner off they are taken unchecked.
 */
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { HR_LEARNING_FILE_MAX_BYTES, type HrLearningFileKind, type HrLearningFileView } from "@timesheet/shared";
import type { HrLearningFile } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { checkHrUpload, normaliseHrUpload } from "../hr-documents/document-file.js";
import { HR_LEARNING_FILE_ENTITY, readHrDocumentFile, removeHrDocumentFile, writeHrDocumentFile, type SealedHrFile } from "../hr-documents/document-store.js";
import { assertHrKeysReady } from "../hr-support/seal.js";
import type { HrSupportUpload } from "../hr-support/files.js";
import { holdWorkspaceStorage } from "../storage-quota.service.js";
import { assertUploadIsClean } from "../virus-scan.service.js";
import { learningInvalid, type Tx } from "./core.js";

export const LEARNING_PART_BYTES = 4 * 1024 * 1024;
/** Never the uploader's file name: the scanner's refusals quote it. */
const SCAN_LABEL = "This file";
const NAME_MAX = 150;

/* ---------- In ---------- */

/** By content. MOV has the same box as MP4 but not every browser plays it. */
export function videoMimeOf(bytes: Buffer): "video/mp4" | "video/webm" | null {
  if (bytes.length > 12 && bytes.toString("latin1", 4, 8) === "ftyp") {
    const brand = bytes.toString("latin1", 8, 12);
    return /^(isom|iso[2-9]|mp4[12]|avc1|dash|M4V |MSNV|cmf[a-z])$/.test(brand) ? "video/mp4" : null;
  }
  const isMatroska = bytes.length > 64 && bytes.readUInt32BE(0) === 0x1a45dfa3;
  return isMatroska && bytes.subarray(0, 64).includes("webm", 0, "latin1") ? "video/webm" : null;
}
const oneLine = (name: string) => name.normalize("NFC").replaceAll(/[\p{Cc}\p{Cf}\\/]+/gu, " ").replaceAll(/\s+/g, " ").trim().slice(0, NAME_MAX) || "File";

async function checked(kind: HrLearningFileKind, { buffer, originalName }: HrSupportUpload): Promise<{ bytes: Buffer; mime: string }> {
  if (buffer.length === 0) throw learningInvalid("The file is empty.");
  const max = HR_LEARNING_FILE_MAX_BYTES[kind];
  if (buffer.length > max) throw new AppError(413, `Files of this kind can be at most ${max / 1024 / 1024} MB.`, { code: "HR_LEARNING_FILE_TOO_LARGE" });
  if (kind === "DOCUMENT") {
    const { mime } = checkHrUpload(buffer, originalName);
    return { bytes: await normaliseHrUpload(buffer, mime), mime };
  }
  if (kind === "PACKAGE") return { bytes: buffer, mime: "application/zip" };
  const mime = videoMimeOf(buffer);
  if (!mime) throw learningInvalid("Upload an MP4 or WebM video.");
  return { bytes: buffer, mime };
}
export async function scanLearningUpload(bytes: Buffer): Promise<void> {
  const verdict = await assertUploadIsClean(bytes, SCAN_LABEL);
  if (!verdict?.scanned) throw new AppError(409, "The video, document or package of a lesson can't be added while the virus scanner is off. An administrator switches it on in Workspace settings. Pictures and videos beside the text of a lesson can be added.", { code: "HR_LEARNING_NO_SCANNER" });
}

async function removeParts(parts: readonly { id: string; storageKey: string }[]): Promise<void> {
  for (const p of parts) await removeHrDocumentFile(p.storageKey, p.id).catch((error: unknown) => console.error(`[hr-learning] a block was not removed: ${errorCodeOf(error)}`));
}

/** `inspect` reads it after the scan and before anything is stored; what it gives back writes what belongs to the file in the same transaction. */
export type InspectLearningFile = (bytes: Buffer) => Promise<(tx: Tx, fileId: string) => Promise<unknown>>;
export async function storeLearningFile(actorId: string, kind: HrLearningFileKind, upload: HrSupportUpload, inspect?: InspectLearningFile): Promise<HrLearningFileView> {
  assertHrKeysReady();
  // The scan first: nothing else opens a file before it.
  await scanLearningUpload(upload.buffer);
  const { bytes, mime } = await checked(kind, upload);
  const alsoTx = await inspect?.(bytes);
  const hold = await holdWorkspaceStorage(bytes.length);
  const parts: (SealedHrFile & { id: string; position: number })[] = [];
  try {
    for (let at = 0; at < bytes.length; at += LEARNING_PART_BYTES) {
      const id = randomUUID();
      parts.push({ id, position: parts.length, ...(await writeHrDocumentFile(id, bytes.subarray(at, at + LEARNING_PART_BYTES), HR_LEARNING_FILE_ENTITY)) });
    }
    const file = { id: randomUUID(), kind, name: oneLine(upload.originalName), mime, sizeBytes: bytes.length, createdById: actorId };
    await prisma.$transaction(async (tx) => {
      await tx.hrLearningFile.create({ data: file, select: { id: true } });
      await tx.hrLearningFilePart.createMany({ data: parts.map((p) => ({ ...p, fileId: file.id })) });
      await alsoTx?.(tx, file.id);
    });
    await hold.settle(bytes.length);
    return learningFileView(file);
  } catch (error) {
    await removeParts(parts);
    await hold.release();
    throw error;
  }
}
export const learningFileView = (f: Pick<HrLearningFile, "id" | "kind" | "name" | "mime" | "sizeBytes">): HrLearningFileView => ({ id: f.id, kind: f.kind as HrLearningFileKind, name: f.name, mime: f.mime, sizeBytes: f.sizeBytes });

/* ---------- Out ---------- */

/** The bytes from `start` up to and without `end`, block by block. */
export async function* learningBytes(fileId: string, start: number, end: number): AsyncGenerator<Buffer> {
  for (let position = Math.floor(start / LEARNING_PART_BYTES); position * LEARNING_PART_BYTES < end; position += 1) {
    const part = await prisma.hrLearningFilePart.findUnique({ where: { fileId_position: { fileId, position } }, select: { id: true, storageKey: true, dataKeyEnc: true, sha256: true } });
    if (!part) throw new AppError(500, "This file is not complete. Upload it again.", { code: "HR_LEARNING_FILE_BROKEN" });
    const plain = await readHrDocumentFile(part, HR_LEARNING_FILE_ENTITY);
    const at = position * LEARNING_PART_BYTES;
    yield plain.subarray(Math.max(0, start - at), Math.min(plain.length, end - at));
  }
}
export async function readLearningBytes(fileId: string, start: number, end: number): Promise<Buffer> {
  const all: Buffer[] = [];
  for await (const piece of learningBytes(fileId, start, end)) all.push(piece);
  return Buffer.concat(all);
}

/** Pure. null: the whole file (no range, or one we don't answer, such as several at once). "BAD": outside the file. */
export function rangeOf(header: string | undefined, size: number): { start: number; end: number } | null | "BAD" {
  const found = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header?.trim() ?? "");
  if (!found || (found[1] === "" && found[2] === "")) return null;
  const [first, last] = [found[1]!, found[2]!];
  if (first === "") return Number(last) === 0 ? "BAD" : { start: Math.max(0, size - Number(last)), end: size };
  const start = Number(first);
  if (start >= size || (last !== "" && Number(last) < start)) return "BAD";
  return { start, end: last === "" ? size : Math.min(size, Number(last) + 1) };
}

/** A plain name for old browsers and the real one for the others. */
const dispositionOf = (how: "inline" | "attachment", name: string): string => {
  const encoded = encodeURIComponent(name).replaceAll(/['()*]/g, (c) => `%${c.codePointAt(0)!.toString(16).toUpperCase()}`);
  return `${how}; filename="${name.replaceAll(/[^\w .-]/g, "_")}"; filename*=UTF-8''${encoded}`;
};
/** The browser has these very bytes already. */
function keptCopy(req: Request, res: Response, etag: string | undefined, range: ReturnType<typeof rangeOf>): boolean {
  if (etag === undefined) return false;
  res.setHeader("ETag", etag);
  if (range !== null || !req.headers["if-none-match"]?.includes(etag)) return false;
  res.status(304).end();
  return true;
}
/** Whoever calls has checked who asks. Fixed type, never sniffed, never cached by anybody else. With an `etag` the browser may keep it, and asks each time whether it still may show it. */
export async function sendLearningFile(req: Request, res: Response, file: Pick<HrLearningFile, "id" | "name" | "mime" | "sizeBytes">, { etag }: { etag?: string } = {}): Promise<void> {
  const range = rangeOf(req.headers.range, file.sizeBytes);
  res.setHeader("Accept-Ranges", "bytes");
  // Not compressed on the way: a part of a file must be the bytes that were asked for.
  res.setHeader("Cache-Control", etag ? "private, no-cache, no-transform" : "private, no-store, no-transform");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (keptCopy(req, res, etag, range)) return;
  if (range === "BAD") {
    res.setHeader("Content-Range", `bytes */${file.sizeBytes}`);
    res.status(416).end();
    return;
  }
  const { start, end } = range ?? { start: 0, end: file.sizeBytes };
  res.status(range ? 206 : 200);
  if (range) res.setHeader("Content-Range", `bytes ${start}-${end - 1}/${file.sizeBytes}`);
  res.setHeader("Content-Type", file.mime);
  res.setHeader("Content-Length", String(end - start));
  // A document goes to the app's own viewer or to disk, never to a page of its own.
  res.setHeader("Content-Disposition", dispositionOf(/^(?:video|image)\//.test(file.mime) ? "inline" : "attachment", file.name));
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  try {
    for await (const piece of learningBytes(file.id, start, end)) {
      if (res.destroyed) return;
      if (!res.write(piece)) await new Promise<void>((go) => { res.once("drain", go); res.once("close", go); });
    }
    res.end();
  } catch (error) {
    if (!res.headersSent) throw error;
    console.error(`[hr-learning] a file broke off: ${errorCodeOf(error)}`);
    res.destroy();
  }
}

/* ---------- Away ---------- */

const UNUSED_AFTER_MS = 24 * 3_600_000;
/** Files no lesson and no media list uses, a day after they came. By the worker, also while the module is off. The row is claimed under its lock, as when a lesson takes it. */
export async function sweepLearningFiles(now: Date = new Date()): Promise<number> {
  const old = await prisma.hrLearningFile.findMany({ where: { createdAt: { lt: new Date(now.getTime() - UNUSED_AFTER_MS) } }, select: { id: true, removedAt: true } });
  const using = { where: { fileId: { not: null } }, select: { fileId: true } } as const;
  const used = new Set([...(await prisma.hrLearningLesson.findMany(using)), ...(await prisma.hrMediaItem.findMany(using))].map((u) => u.fileId));
  let removed = 0;
  for (const { id, removedAt } of old.filter((f) => !used.has(f.id))) {
    if (removedAt === null && !(await claimUnused(id, now))) continue;
    const parts = await prisma.hrLearningFilePart.findMany({ where: { fileId: id }, select: { id: true, storageKey: true } });
    let left = 0;
    for (const p of parts) {
      try {
        await removeHrDocumentFile(p.storageKey, p.id);
        await prisma.hrLearningFilePart.deleteMany({ where: { id: p.id } });
      } catch (error) {
        left += 1;
        console.error(`[hr-learning] a block was not removed: ${errorCodeOf(error)}`);
      }
    }
    if (left > 0) continue;
    await prisma.$transaction([prisma.hrLearningPackage.deleteMany({ where: { id } }), prisma.hrLearningFile.deleteMany({ where: { id } })]);
    removed += 1;
  }
  return removed;
}
const claimUnused = (id: string, now: Date): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrLearningFile\` WHERE id = ${id} FOR UPDATE`;
    if ((await tx.hrLearningLesson.count({ where: { fileId: id } })) + (await tx.hrMediaItem.count({ where: { fileId: id } })) > 0) return false;
    await tx.hrLearningFile.update({ where: { id }, data: { removedAt: now }, select: { id: true } });
    return true;
  });

const FILE_KIND = { VIDEO: "VIDEO", DOCUMENT: "DOCUMENT", SCORM: "PACKAGE" } as const;
/** Inside the transaction that gives it to a lesson. Answers who uploaded it. */
export async function assertLessonFileTx(tx: Tx, lessonKind: keyof typeof FILE_KIND, fileId: string): Promise<string> {
  await tx.$queryRaw`SELECT id FROM \`HrLearningFile\` WHERE id = ${fileId} FOR UPDATE`;
  const file = await tx.hrLearningFile.findUnique({ where: { id: fileId } });
  if (!file || file.removedAt !== null || file.kind !== FILE_KIND[lessonKind]) throw learningInvalid("Upload the file of this lesson again.");
  return file.createdById;
}
