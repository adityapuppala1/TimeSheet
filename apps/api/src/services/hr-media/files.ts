/**
 * Pictures and videos on their way in, and who may open one. They lie with the files of lessons (hr-learning/learning-files.ts): sealed blocks of
 * 4 MB, the same keys, backup, recount and sweep. New is that a file comes as a stream, so a video is never whole in memory.
 *
 * NOTHING OPENS A FILE BEFORE IT IS CHECKED. Until then `removedAt` is set on its row, which every reader refuses; when the server stops in
 * between, the sweep removes what was written. A picture is scanned first, then drawn anew. A video loses the place
 * it was taken at on its way in (video-place.ts) and is scanned from its sealed blocks.
 */
import { randomUUID } from "node:crypto";
import type { HrLearningFile } from "@prisma/client";
import { BUDDY_FILE_PROBLEM_WORDS, HR_MEDIA_FILE_MAX_BYTES, type HrMediaFileKind, type HrMediaUpload } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { inPieces } from "../buddy/files/blob.js";
import { drawAnew, drawing, type Drawable } from "../buddy/files/picture.js";
import { FileRefused } from "../buddy/files/refusal.js";
import { assertClean, ScannerTrouble } from "../buddy/files/scanner.js";
import { HR_LEARNING_FILE_ENTITY, removeHrDocumentFile, writeHrDocumentFile } from "../hr-documents/document-store.js";
import { LEARNING_PART_BYTES, learningBytes, videoMimeOf } from "../hr-learning/learning-files.js";
import { assertHrKeysReady } from "../hr-support/seal.js";
import { holdWorkspaceStorage } from "../storage-quota.service.js";
import { assertUploadIsClean, isVirusScanOn } from "../virus-scan.service.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { mediaInvalid, mediaNotFound, mediaUrl, OWNER_OF, type HrMediaArea } from "./core.js";
import { MEDIA_FILE_KIND } from "./items.js";
import { withoutPlace } from "./video-place.js";

const MB = 1024 * 1024;
const SCAN_LABEL = "This file";
const tooLarge = (kind: HrMediaFileKind) => new AppError(413, kind === "IMAGE" ? "A picture can have 10 MB at most." : "A video can have 100 MB at most. Put a longer one on YouTube and add its link.", { code: "HR_MEDIA_TOO_LARGE", details: { maxMb: HR_MEDIA_FILE_MAX_BYTES[kind] / MB } });
const refused = (message: string) => new AppError(422, message, { code: "HR_MEDIA_REFUSED" });

/* ---------- What it is ---------- */

type Known = { kind: "IMAGE"; family: Drawable } | { kind: "VIDEO"; mime: string };
/** Pure, by the first bytes. Everything else is refused, SVG too. */
export function mediaKindOf(head: Buffer): Known | null {
  const text = (from: number, to: number) => head.toString("latin1", from, to);
  if (head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return { kind: "IMAGE", family: "JPEG" };
  if (text(0, 8) === "\x89PNG\r\n\x1a\n") return { kind: "IMAGE", family: "PNG" };
  if (/^GIF8[79]a$/.test(text(0, 6))) return { kind: "IMAGE", family: "GIF" };
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return { kind: "IMAGE", family: "WEBP" };
  const mime = videoMimeOf(head);
  return mime === null ? null : { kind: "VIDEO", mime };
}

/* ---------- In ---------- */

interface Facts {
  kind: HrMediaFileKind;
  mime: string;
  width: number | null;
  height: number | null;
}
async function dropFile(fileId: string): Promise<void> {
  const parts = await prisma.hrLearningFilePart.findMany({ where: { fileId }, select: { id: true, storageKey: true } });
  for (const p of parts) await removeHrDocumentFile(p.storageKey, p.id);
  await prisma.$transaction([prisma.hrLearningFilePart.deleteMany({ where: { fileId } }), prisma.hrLearningFile.deleteMany({ where: { id: fileId } })]);
}
/** Block by block, then `check`, and only then it can be used. */
async function store(actorId: string, { kind, mime, width, height }: Facts, room: number, pieces: AsyncIterable<Buffer>, check: (fileId: string, bytes: number) => Promise<void>): Promise<HrLearningFile> {
  const hold = await holdWorkspaceStorage(room);
  const id = randomUUID();
  try {
    await prisma.hrLearningFile.create({ data: { id, kind: MEDIA_FILE_KIND[kind], name: kind === "IMAGE" ? "Picture" : "Video", mime, sizeBytes: 0, width, height, createdById: actorId, removedAt: new Date() }, select: { id: true } });
    let [bytes, position] = [0, 0];
    for await (const piece of inPieces(pieces, LEARNING_PART_BYTES)) {
      bytes += piece.length;
      if (bytes > HR_MEDIA_FILE_MAX_BYTES[kind] && kind === "VIDEO") throw tooLarge(kind);
      const partId = randomUUID();
      const sealed = await writeHrDocumentFile(partId, piece, HR_LEARNING_FILE_ENTITY);
      try {
        await prisma.hrLearningFilePart.create({ data: { id: partId, fileId: id, position, ...sealed }, select: { id: true } });
      } catch (error) {
        await removeHrDocumentFile(sealed.storageKey, partId).catch(() => undefined);
        throw error;
      }
      position += 1;
    }
    await check(id, bytes);
    const file = await prisma.hrLearningFile.update({ where: { id }, data: { sizeBytes: bytes, removedAt: null } });
    await hold.settle(bytes);
    return file;
  } catch (error) {
    try {
      await dropFile(id);
      await hold.release();
    } catch (e) {
      // It still takes its space, so the hold stays. The sweep finds the file by its row, and the next count puts the number right.
      console.error(`[hr-media] an upload was not cleared: ${errorCodeOf(e)}`);
    }
    throw error;
  }
}

async function storePicture(actorId: string, family: Drawable, pieces: AsyncIterable<Buffer>): Promise<HrLearningFile> {
  const all: Buffer[] = [];
  let bytes = 0;
  for await (const piece of pieces) {
    bytes += piece.length;
    if (bytes > HR_MEDIA_FILE_MAX_BYTES.IMAGE) throw tooLarge("IMAGE");
    all.push(piece);
  }
  const original = Buffer.concat(all);
  await assertUploadIsClean(original, SCAN_LABEL);
  const { full, type, width, height } = await drawing(requireTenantContext().orgId, () => drawAnew(original, family)).catch((error: unknown) => {
    throw error instanceof FileRefused ? refused("This picture can't be opened, or it is too large to show. Save it again as a smaller JPEG or PNG.") : error;
  });
  return store(actorId, { kind: "IMAGE", mime: type, width, height }, full.length, (async function* () { yield full; })(), async () => undefined);
}

/** The rule of every other HR upload: switched off, nothing is asked; switched on, no answer means no file. */
async function scanStored(fileId: string, bytes: number): Promise<void> {
  if (!(await isVirusScanOn())) return;
  try {
    await assertClean(learningBytes(fileId, 0, bytes));
  } catch (error) {
    if (error instanceof FileRefused) throw refused(BUDDY_FILE_PROBLEM_WORDS[error.problem]);
    if (error instanceof ScannerTrouble) throw new AppError(503, "This video couldn't be checked for viruses, so it wasn't stored. Try again in a few minutes, or use a smaller video. If it keeps happening, ask an admin to test the scanner in Workspace settings.", { code: "HR_MEDIA_NOT_SCANNED" });
    throw error;
  }
}

/** `declared`: the length the browser announced. HTTP lets no more than that arrive. */
export async function storeMediaFile(actorId: string, area: HrMediaArea, declared: number, body: AsyncIterable<Buffer>): Promise<HrMediaUpload> {
  assertHrKeysReady();
  const pieces = inPieces(body, LEARNING_PART_BYTES);
  const { value: first, done } = await pieces.next();
  if (done) throw mediaInvalid("The file is empty.");
  const known = mediaKindOf(first);
  if (!known) throw new AppError(415, "Choose a JPEG, PNG, GIF or WebP picture, or an MP4 or WebM video.", { code: "HR_MEDIA_TYPE" });
  if (declared > HR_MEDIA_FILE_MAX_BYTES[known.kind]) throw tooLarge(known.kind);
  const all = (async function* () {
    yield first;
    yield* pieces;
  })();
  const file = known.kind === "IMAGE" ? await storePicture(actorId, known.family, all) : await store(actorId, { ...known, width: null, height: null }, declared, withoutPlace(all, known.mime), scanStored);
  return { fileId: file.id, kind: known.kind, mime: file.mime, sizeBytes: file.sizeBytes, width: file.width, height: file.height, url: mediaUrl(area, "HR", file.id) };
}

/* ---------- Out ---------- */

const MEDIA_KINDS = Object.values(MEDIA_FILE_KIND);
/** `maySee`: which of these announcements, surveys or lessons the person may open now. null, for HR: all of the area, and what they uploaded and did not save yet. */
export async function openMediaFile(area: HrMediaArea, fileId: string, actorId: string, maySee: ((ownerIds: readonly string[]) => Promise<boolean>) | null): Promise<HrLearningFile> {
  const file = await prisma.hrLearningFile.findUnique({ where: { id: fileId } });
  if (!file || file.removedAt !== null || !MEDIA_KINDS.includes(file.kind)) throw mediaNotFound();
  const items = await prisma.hrMediaItem.findMany({ where: { fileId }, select: { ownerKind: true, ownerId: true } });
  const owners = items.filter((i) => i.ownerKind === OWNER_OF[area]).map((i) => i.ownerId);
  const allowed = maySee === null ? owners.length > 0 || (items.length === 0 && file.createdById === actorId) : owners.length > 0 && (await maySee(owners));
  if (!allowed) throw mediaNotFound();
  return file;
}
