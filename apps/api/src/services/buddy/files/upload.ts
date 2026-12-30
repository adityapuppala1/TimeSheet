/**
 * Uploading: start, parts, finish, and giving up. Everything about one file belongs to who uploads it; nobody else learns that it exists until it is sent.
 *
 * ASKED AGAIN AT EVERY STEP: may they send files, and may they write in this chat. So somebody who is taken out of the chat, or blocked, can't
 * put in another byte.
 *
 * THE SPACE is taken when it starts, for all of it, in the workspace's storage and in the plan's own maximum for chats. Every part must have
 * exactly the size that follows from what was announced, so the bytes that are counted are the bytes that are there. Uploads are let in one by one
 * (BuddyFileState is locked), so many at once can't get past a limit together.
 *
 * A PART THAT IS THERE IS NEVER REPLACED: the same one again is read and thrown away. What was checked is what is sent.
 *
 * WHAT IS ON ITS WAY is limited as well, because it lies on this server's disk before it counts: each part once at a time, a few of one person, and not for long.
 */
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { BUDDY_FILE_LIMITS, BUDDY_FILE_PROBLEM_WORDS, BUDDY_GROUP_PICTURE, BUDDY_GROUP_PICTURE_KIND, BUDDY_LIMITS, buddyFileEnding, buddyFileStartSchema, type BuddyFileProblem, type BuddyUpload } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { BuddyKey } from "../../../utils/buddy-crypto.js";
import { isUniqueViolation } from "../../../utils/unique-index.js";
import { holdWorkspaceStorage } from "../../storage-quota.service.js";
import { assertMayManage, openChat, type BuddyAccess } from "../access.js";
import { assertLineAllowed, cleanName } from "../body.js";
import { assertMayWrite, otherReachable } from "../direct.js";
import type { BuddyCaller, BuddyUser } from "../gate.js";
import { chatCipher, fileItem } from "../keys.js";
import { countUpload } from "../limits.js";
import { getBuddyPlan } from "../settings.js";
import { buddyTx, type BuddyDb } from "../tx.js";
import { writePart } from "./blob.js";
import { checkSoon } from "./check.js";
import { assertMayFiles, typeOf } from "./may.js";
import { FILE_SELECT, fileNotFound, NOT_SENT, PICTURE_ON_ITS_WAY, releaseFiles, sweepSoon, viewUploads, type BuddyFilePurpose, type FileRow } from "./rows.js";
import { ensureFileState } from "./scanner.js";
import { heldByFiles, partsOf, sealedBytes } from "./space.js";
import { removeStored } from "./store.js";

const MB = 1024 * 1024;
/** An upload that nothing arrived for since then does not count as one of the three. */
const GOING_MS = 10 * 60_000;
/** Of one person on this server. The app sends three files with two parts at a time. */
const PARTS_AT_ONCE = 6;
/** For one part. Less than the time Node itself gives a request (five minutes), so that the answer says why. */
const PART_MS = 4 * 60_000;
const REFUSED_MS = 5_000;
let partMs = PART_MS;
export const setPartTimeForTests = (ms: number | null): void => {
  partMs = ms ?? PART_MS;
};

export const fileRefused = (problem: BuddyFileProblem, status = 422) => new AppError(status, BUDDY_FILE_PROBLEM_WORDS[problem], { code: "BUDDY_FILE_REFUSED", details: { problem } });
const tooLarge = (mb: number) => new AppError(413, `A file can have ${mb} MB at most here.`, { code: "BUDDY_FILE_TOO_LARGE", details: { maxMb: mb } });
const notNow = (message: string, code: string) => new AppError(409, message, { code });

/** The access, once they may send a file here. */
async function mayUpload(user: BuddyUser, caller: BuddyCaller, chatId: number): Promise<BuddyAccess> {
  const access = await openChat(prisma, caller, chatId);
  assertMayFiles(user, caller);
  await assertMayWrite(prisma, caller, access, await otherReachable(caller, access));
  return access;
}

/** The last part of a path, in one line, not hidden, and not too long: the end of the name stays. */
export function cleanFileName(name: string): string {
  const cleaned = cleanName(name.split(/[\\/]/).at(-1) ?? "").replace(/^\.+/, "").replace(/[<>:"|?*]/g, "_").trim();
  const letters = [...cleaned];
  if (letters.length <= BUDDY_FILE_LIMITS.nameMax) return cleaned || "File";
  const ending = `.${buddyFileEnding(cleaned)}`.slice(0, 12);
  return `${letters.slice(0, BUDDY_FILE_LIMITS.nameMax - ending.length).join("")}${ending}`;
}

export const startUpload = async (user: BuddyUser, caller: BuddyCaller, chatId: number, input: unknown): Promise<BuddyUpload> => beginUpload(caller, await mayUpload(user, caller, chatId), input, "MESSAGE");

/** The picture of a group, by one of its owners. The same way up as any file; what becomes of it is in group-picture.ts. */
export async function startPicture(user: BuddyUser, caller: BuddyCaller, chatId: number, input: unknown): Promise<BuddyUpload> {
  const access = await mayUpload(user, caller, chatId);
  assertMayManage(access, "OWNER");
  const upload = await beginUpload(caller, access, input, "GROUP_PICTURE");
  // The bytes of an earlier one of theirs, if there was any.
  sweepSoon(caller.orgId);
  return upload;
}

async function beginUpload(caller: BuddyCaller, access: BuddyAccess, input: unknown, purpose: BuddyFilePurpose): Promise<BuddyUpload> {
  const { name: given, bytes } = buddyFileStartSchema.parse(input);
  const chatId = access.chat.id;
  const name = cleanFileName(given);
  assertLineAllowed(caller.settings, name);
  if (purpose === "GROUP_PICTURE" && !(BUDDY_GROUP_PICTURE.endings as readonly string[]).includes(buddyFileEnding(name))) throw new AppError(422, BUDDY_GROUP_PICTURE_KIND, { code: "BUDDY_FILE_REFUSED", details: { problem: "TYPE" } });
  const type = typeOf(caller.settings, name);
  if (typeof type === "string") throw fileRefused(type);
  const mostMb = type.kind === "PICTURE" ? Math.min(caller.settings.maxFileMb, BUDDY_FILE_LIMITS.pictureMbMax) : caller.settings.maxFileMb;
  if (bytes > mostMb * MB) throw tooLarge(mostMb);
  await countUpload(caller);
  if ((await ensureFileState()).scanner === "FAILED") throw new AppError(503, "Files can't be checked for viruses right now, so none can be sent. Your administrators know.", { code: "BUDDY_SCANNER_FAILED" });

  const [id, blobId, now] = [randomUUID(), randomUUID(), new Date()];
  const cipher = chatCipher(caller, access.chat);
  const heldBytes = sealedBytes(bytes);
  const { storageMb } = await getBuddyPlan(caller.orgId);
  const hold = await holdWorkspaceStorage(heldBytes);
  try {
    const row = await buddyTx(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`BuddyFileState\` WHERE id = 'global' FOR UPDATE`;
      // Whoever chooses another picture does not want the one that is still on its way.
      if (purpose === "GROUP_PICTURE") await releaseFiles(tx, { chatId, ownerId: caller.id, ...PICTURE_ON_ITS_WAY });
      await assertRoom(tx, caller.id, now, { bytes, heldBytes }, storageMb * MB);
      await tx.buddyBlob.create({ data: { id: blobId, bytes, heldBytes, parts: partsOf(bytes), createdAt: now }, select: { id: true } });
      return tx.buddyFile.create({
        data: { id, chatId, ownerId: caller.id, purpose, state: "UPLOADING", kind: type.kind, contentType: type.type, nameEnc: cipher.seal(name, fileItem(id), "name"), wrappedKey: cipher.sealFile(BuddyKey.random(), id), blobId, bytes, createdAt: now, touchedAt: now },
        select: FILE_SELECT
      });
    }, true);
    await hold.settle(heldBytes);
    return (await viewUploads(cipher, [row]))[0];
  } catch (error) {
    await hold.release();
    throw error;
  }
}

async function assertRoom(tx: BuddyDb, userId: string, now: Date, more: { bytes: number; heldBytes: number }, most: number): Promise<void> {
  const mine = await tx.buddyFile.findMany({ where: { ownerId: userId, ...NOT_SENT, state: { in: ["UPLOADING", "WAITING", "CLEAN"] } }, select: { state: true, touchedAt: true, bytes: true } });
  const going = mine.filter((f) => f.state === "UPLOADING" && now.getTime() - f.touchedAt.getTime() < GOING_MS).length;
  if (going >= BUDDY_LIMITS.uploadsAtOnce) throw notNow(`You can upload ${BUDDY_LIMITS.uploadsAtOnce} files at a time. Wait until one is done.`, "BUDDY_UPLOADS_BUSY");
  if (mine.length >= BUDDY_FILE_LIMITS.unsentMax) throw notNow("You have many files that were not sent yet. Send or remove some of them first.", "BUDDY_UPLOADS_FULL");
  if (mine.reduce((sum, f) => sum + f.bytes, more.bytes) > BUDDY_FILE_LIMITS.unsentMbMax * MB) throw notNow("Your files that were not sent yet can have 1 GB together. Send or remove some of them first.", "BUDDY_UPLOADS_FULL");
  if ((await heldByFiles(tx)) + more.heldBytes > most) throw new AppError(409, "There is no space left for files in this workspace's chats. Ask an administrator.", { code: "BUDDY_STORAGE_FULL" });
}

/** An own file that was not sent, or not put up as the group's picture. */
async function findMine(db: BuddyDb, caller: BuddyCaller, chatId: number, fileId: string): Promise<FileRow> {
  const row = await db.buddyFile.findFirst({ where: { id: fileId, chatId, ownerId: caller.id, ...NOT_SENT }, select: FILE_SELECT });
  // Compared here as well: the column ignores case.
  if (!row || row.id !== fileId || row.ownerId !== caller.id) throw fileNotFound();
  return row;
}
/** To go on with it. Somebody who is no owner any more can't put in another byte of the group's picture. */
async function findToFill(db: BuddyDb, caller: BuddyCaller, access: BuddyAccess, fileId: string): Promise<FileRow> {
  const row = await findMine(db, caller, access.chat.id, fileId);
  if (row.purpose === "GROUP_PICTURE") assertMayManage(access, "OWNER");
  return row;
}
const answer = async (caller: BuddyCaller, access: BuddyAccess, row: FileRow): Promise<BuddyUpload> => (await viewUploads(chatCipher(caller, access.chat), [row]))[0];

export async function viewUpload(caller: BuddyCaller, chatId: number, fileId: string): Promise<BuddyUpload> {
  const access = await openChat(prisma, caller, chatId);
  return answer(caller, access, await findMine(prisma, caller, chatId, fileId));
}

const tooMany = (message: string) => new AppError(429, message, { code: "BUDDY_TOO_MANY", details: { retryAfterSeconds: 5 } });
/** Which parts each person is sending to this server right now. */
const arriving = new Map<string, Set<string>>();
async function oneOfFew(person: string, part: string, work: () => Promise<void>): Promise<void> {
  const mine = arriving.get(person) ?? new Set<string>();
  if (mine.has(part)) throw tooMany("This part is on its way already.");
  if (mine.size >= PARTS_AT_ONCE) throw tooMany(`You can send ${PARTS_AT_ONCE} parts at a time. Wait until one is done.`);
  arriving.set(person, mine.add(part));
  try {
    await work();
  } finally {
    mine.delete(part);
    if (mine.size === 0) arriving.delete(person);
  }
}
/** Given up on by the controller, which ends the connection. */
export const PART_SLOW = "BUDDY_FILE_PART_SLOW";
/** The bytes as they come, for a limited time. The request is not cut off when it ends early: its answer goes over the same connection. */
async function* inTime(body: Readable, ms = partMs): AsyncGenerator<Buffer> {
  let timer: NodeJS.Timeout | undefined;
  const end = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  const pieces = body.iterator({ destroyOnReturn: false }) as AsyncIterator<Buffer>;
  try {
    for (;;) {
      const next = await Promise.race([pieces.next(), end]);
      if (next === null) throw new AppError(408, "This part took too long. Send it again.", { code: PART_SLOW });
      if (next.done) return;
      yield next.value;
    }
  } finally {
    clearTimeout(timer);
  }
}

async function drain(body: AsyncIterable<Buffer>): Promise<void> {
  // The next request on this connection would wait for these bytes. More than a part is nobody's part.
  let seen = 0;
  for await (const chunk of body) {
    seen += chunk.length;
    if (seen > BUDDY_FILE_LIMITS.partBytes) return;
  }
}

/** `body`: null when it was sent as another type. */
export async function putPart(user: BuddyUser, caller: BuddyCaller, chatId: number, fileId: string, part: number, body: Readable | null): Promise<void> {
  try {
    await acceptPart(user, caller, chatId, fileId, part, body);
  } catch (error) {
    // Refused before it was read: then it is read and thrown away for a moment. A connection that is closed while somebody still writes loses the answer.
    if (body && !body.readableDidRead) await drain(inTime(body, REFUSED_MS)).catch(() => undefined);
    throw error;
  }
}
async function acceptPart(user: BuddyUser, caller: BuddyCaller, chatId: number, fileId: string, part: number, body: Readable | null): Promise<void> {
  const access = await mayUpload(user, caller, chatId);
  const row = await findToFill(prisma, caller, access, fileId);
  if (body === null) throw new AppError(415, "Send the part as application/octet-stream.", { code: "BUDDY_FILE_PART_TYPE" });
  if (part < 1 || part > partsOf(row.bytes)) throw new AppError(404, "This file has no such part.", { code: "BUDDY_FILE_PART_UNKNOWN" });
  await oneOfFew(`${caller.orgId}:${caller.id}`, `${fileId}.${part}`, () => takePart(caller, access, row, part, inTime(body)));
}
async function takePart(caller: BuddyCaller, access: BuddyAccess, row: FileRow, part: number, body: AsyncIterable<Buffer>): Promise<void> {
  const fileId = row.id;
  const known = row.state !== "UPLOADING" || (await prisma.buddyBlobPart.findUnique({ where: { blobId_part: { blobId: row.blobId!, part } }, select: { part: true } }));
  if (known) return drain(body);
  const key = chatCipher(caller, access.chat).openFile(row.wrappedKey!, fileId);
  const stored = await writePart({ orgId: caller.orgId, blobId: row.blobId!, bytes: row.bytes }, part, body, key);
  try {
    await buddyTx(async (tx) => {
      const { count } = await tx.buddyFile.updateMany({ where: { id: fileId, state: "UPLOADING", blobId: row.blobId }, data: { touchedAt: new Date() } });
      if (count !== 1) throw fileNotFound();
      await tx.buddyBlobPart.create({ data: stored, select: { part: true } });
    }, true);
  } catch (error) {
    await removeStored(caller.orgId, stored).catch(() => undefined);
    // The same part arrived twice at the same time, and the other one is stored.
    if (!isUniqueViolation(error)) throw error;
  }
}

export async function finishUpload(user: BuddyUser, caller: BuddyCaller, chatId: number, fileId: string): Promise<BuddyUpload> {
  const access = await mayUpload(user, caller, chatId);
  const row = await buddyTx(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`BuddyFile\` WHERE id = ${fileId} FOR UPDATE`;
    const mine = await findToFill(tx, caller, access, fileId);
    if (mine.state !== "UPLOADING") return mine;
    const there = await tx.buddyBlobPart.count({ where: { blobId: mine.blobId! } });
    if (there !== partsOf(mine.bytes)) throw notNow("Not every part of this file has arrived.", "BUDDY_FILE_INCOMPLETE");
    return tx.buddyFile.update({ where: { id: fileId }, data: { state: "WAITING", touchedAt: new Date() }, select: FILE_SELECT });
  }, true);
  if (row.state === "WAITING") checkSoon(caller.orgId);
  return answer(caller, access, row);
}

/** Giving up needs no right to write: it only takes away. */
export async function dropUpload(caller: BuddyCaller, chatId: number, fileId: string): Promise<void> {
  await openChat(prisma, caller, chatId);
  await buddyTx(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`BuddyFile\` WHERE id = ${fileId} FOR UPDATE`;
    const mine = await findMine(tx, caller, chatId, fileId);
    if (mine.pendingId !== null) throw notNow("This file belongs to a message that waits to be sent. Delete the message instead.", "BUDDY_FILE_WAITS");
    await releaseFiles(tx, { id: fileId });
  }, true);
  sweepSoon(caller.orgId);
}
