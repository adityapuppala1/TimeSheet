/**
 * Messages with files.
 *
 *   all files are checked   it is an ordinary message, sent at once
 *   not yet                 text and files wait together (BuddyPendingSend). Nobody but the sender knows. After each check trySend looks whether all of them are clean
 *   one was refused         nothing is sent. The sender sends the rest, or deletes it
 *
 * WHEN THE MESSAGE GETS ITS NUMBER everything is asked again, as if it was sent at that moment: the person's account, role, the settings, the chat, a block (storeMessage).
 * So somebody who was removed while a file was checked sends nothing. THE SAME REQUEST TWICE finds the message, or the one that waits.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { buddySendSchema, type BuddyFileKind, type BuddyFileNote, type BuddyMessageAnswer, type BuddyPending, type BuddyPendingState } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { loadRequestUser } from "../../principal.service.js";
import { openChat, type BuddyAccess } from "../access.js";
import { isEmptyBody } from "../body.js";
import { otherReachable } from "../direct.js";
import { tell } from "../events.js";
import { buddyWriter, type BuddyCaller, type BuddyUser } from "../gate.js";
import { chatCipher, pendingItem, type ChatCipher } from "../keys.js";
import { countMessage } from "../limits.js";
import { answerWith } from "../message-read.js";
import { checkedBody, sendMessage, sentAnswer, sentBefore, storeMessage, type MessageFiles } from "../message-write.js";
import { buddyTx, type BuddyDb } from "../tx.js";
import { countFiles } from "./counts.js";
import { assertMayFiles, problemNow } from "./may.js";
import { FILE_SELECT, fileNotFound, nameOf, releaseFiles, sweepSoon, viewUploads, type FileRow } from "./rows.js";
import { fileRefused } from "./upload.js";

export type SendAnswer = { created: boolean; answer: BuddyMessageAnswer } | { pending: BuddyPending };

const PENDING = { id: true, chatId: true, senderId: true, clientId: true, bodyEnc: true, replyToSeq: true, threadSeq: true, state: true, reason: true, createdAt: true } as const satisfies Prisma.BuddyPendingSendSelect;
type PendingRow = Prisma.BuddyPendingSendGetPayload<{ select: typeof PENDING }>;
export const pendingNotFound = () => new AppError(404, "This message is not waiting any more.", { code: "BUDDY_PENDING_NOT_FOUND" });
const conflict = (message: string, code: string, fileId?: string) => new AppError(409, message, { code, ...(fileId === undefined ? {} : { details: { fileId } }) });

const notesOf = (cipher: ChatCipher, rows: readonly FileRow[]): BuddyFileNote[] => rows.map((row) => ({ kind: row.kind as BuddyFileKind, name: nameOf(cipher, row) ?? "File" }));

/** Locks rows of files, always by id, and gives them in the order that was asked for. */
async function lockFiles(tx: BuddyDb, ids: readonly string[]): Promise<FileRow[]> {
  if (ids.length === 0) return [];
  await tx.$queryRaw`SELECT id FROM \`BuddyFile\` WHERE id IN (${Prisma.join([...ids].sort((a, b) => (a < b ? -1 : 1)))}) ORDER BY id FOR UPDATE`;
  const rows = new Map((await tx.buddyFile.findMany({ where: { id: { in: [...ids] } }, select: FILE_SELECT })).map((row) => [row.id, row]));
  return ids.flatMap((id) => rows.get(id) ?? []);
}
const place = async (tx: BuddyDb, rows: readonly FileRow[], seq: number, sentAt: Date): Promise<void> => {
  for (const [at, row] of rows.entries()) await tx.buddyFile.update({ where: { id: row.id }, data: { seq, place: at, pendingId: null, sentAt }, select: { id: true } });
};

/** The settings can have changed since it was uploaded. */
function assertStillAllowed(caller: BuddyCaller, cipher: ChatCipher, row: FileRow): void {
  const problem = problemNow(caller.settings, nameOf(cipher, row) ?? "");
  if (problem !== null) throw fileRefused(problem);
}
function assertSendable(caller: BuddyCaller, chatId: number, row: FileRow): void {
  // The picture of a group is no file of a message, also while it is on its way.
  if (row.ownerId !== caller.id || row.chatId !== chatId || row.purpose !== "MESSAGE") throw fileNotFound();
  if (row.seq !== null || row.pendingId !== null) throw conflict("One of these files was sent already.", "BUDDY_FILE_USED", row.id);
  if (row.state === "UPLOADING") throw conflict("One of these files is not uploaded yet.", "BUDDY_FILE_UPLOADING", row.id);
  if (row.state !== "WAITING" && row.state !== "CLEAN") throw conflict("One of these files can't be sent. Remove it and try again.", "BUDDY_FILE_NOT_SENDABLE", row.id);
}

function fromUploads(caller: BuddyCaller, clientId: string, ids: readonly string[], replies: { replyToSeq?: number; threadSeq?: number }): MessageFiles {
  let rows: FileRow[] = [];
  return {
    take: async (tx, { chat }, text) => {
      const waiting = { chatId: chat.id, senderId: caller.id, clientId };
      if (await tx.buddyPendingSend.findUnique({ where: { chatId_senderId_clientId: waiting }, select: { id: true } })) return { notes: [], waits: true };
      rows = await lockFiles(tx, ids);
      if (rows.length !== ids.length) throw fileNotFound();
      for (const row of rows) assertSendable(caller, chat.id, row);
      const cipher = chatCipher(caller, chat);
      for (const row of rows) assertStillAllowed(caller, cipher, row);
      const notes = notesOf(cipher, rows);
      if (rows.every((row) => row.state === "CLEAN")) return { notes };
      const id = randomUUID();
      await tx.buddyPendingSend.create({ data: { id, ...waiting, bodyEnc: cipher.seal(text, pendingItem(id), "body"), replyToSeq: replies.replyToSeq ?? null, threadSeq: replies.threadSeq ?? null, state: "WAITING", createdAt: new Date() }, select: { id: true } });
      for (const [at, row] of rows.entries()) await tx.buddyFile.update({ where: { id: row.id }, data: { pendingId: id, place: at }, select: { id: true } });
      await tell(tx, [{ chatId: chat.id, kind: "files", userId: caller.id }]);
      return { notes, waits: true };
    },
    place: (tx, seq, sentAt) => place(tx, rows, seq, sentAt)
  };
}

/** Everything that POST .../messages does. */
export async function sendWithFiles(user: BuddyUser, caller: BuddyCaller, chatId: number, input: unknown): Promise<SendAnswer> {
  const { html, files, replyToSeq, threadSeq, clientId: given } = buddySendSchema.parse(input);
  if (files === undefined || files.length === 0) return sendMessage(caller, chatId, input);
  const clientId = given.toLowerCase();
  const access = await openChat(prisma, caller, chatId);
  const known = await answerFor(caller, access, clientId);
  if (known) return known;
  assertMayFiles(user, caller);
  const body = checkedBody(caller, html, true);
  await countMessage(caller);
  const ids = files.map((id) => id.toLowerCase());
  const stored = await storeMessage(caller, chatId, { clientId, body, replyToSeq, threadSeq, files: fromUploads(caller, clientId, ids, { replyToSeq, threadSeq }) }, await otherReachable(caller, access));
  if ("waits" in stored) return (await answerFor(caller, access, clientId)) ?? Promise.reject(pendingNotFound());
  if ("row" in stored) await countFiles("filesSent", ids.length);
  return sentAnswer(caller, chatId, stored);
}

/** What became of an earlier request with this id. null: there was none. */
async function answerFor(caller: BuddyCaller, access: BuddyAccess, clientId: string): Promise<SendAnswer | null> {
  const chatId = access.chat.id;
  const sent = await sentBefore(prisma, caller, chatId, clientId);
  if (sent) return { created: false, answer: await answerWith(caller, chatId, sent.seq) };
  const row = await prisma.buddyPendingSend.findUnique({ where: { chatId_senderId_clientId: { chatId, senderId: caller.id, clientId } }, select: PENDING });
  if (row) return { pending: (await viewPending(caller, access, [row]))[0] };
  // It may have been sent between the two questions.
  const now = await sentBefore(prisma, caller, chatId, clientId);
  return now ? { created: false, answer: await answerWith(caller, chatId, now.seq) } : null;
}

/* ---------- What waits ---------- */

async function viewPending(caller: BuddyCaller, access: BuddyAccess, rows: readonly PendingRow[]): Promise<BuddyPending[]> {
  if (rows.length === 0) return [];
  const cipher = chatCipher(caller, access.chat);
  const files = await prisma.buddyFile.findMany({ where: { pendingId: { in: rows.map((r) => r.id) } }, orderBy: { place: "asc" }, select: FILE_SELECT });
  const views = await viewUploads(cipher, files);
  return rows.map((row) => ({
    id: row.id,
    chatId: row.chatId,
    clientId: row.clientId,
    html: cipher.tryOpen(row.bodyEnc, pendingItem(row.id), "body") ?? "",
    replyToSeq: row.replyToSeq,
    threadSeq: row.threadSeq,
    state: row.state as BuddyPendingState,
    reason: row.reason,
    at: row.createdAt.toISOString(),
    files: views.filter((_, i) => files[i].pendingId === row.id)
  }));
}
export async function listPending(caller: BuddyCaller, chatId: number): Promise<{ pending: BuddyPending[] }> {
  const access = await openChat(prisma, caller, chatId);
  const rows = await prisma.buddyPendingSend.findMany({ where: { chatId, senderId: caller.id }, orderBy: { createdAt: "asc" }, select: PENDING });
  return { pending: await viewPending(caller, access, rows) };
}

/** An own one, locked. */
async function lockPending(tx: BuddyDb, id: string, senderId?: string, chatId?: number): Promise<PendingRow> {
  await tx.$queryRaw`SELECT id FROM \`BuddyPendingSend\` WHERE id = ${id} FOR UPDATE`;
  const row = await tx.buddyPendingSend.findUnique({ where: { id }, select: PENDING });
  if (!row || row.id !== id || (senderId !== undefined && row.senderId !== senderId) || (chatId !== undefined && row.chatId !== chatId)) throw pendingNotFound();
  return row;
}

export async function dropPending(caller: BuddyCaller, chatId: number, id: string): Promise<void> {
  await openChat(prisma, caller, chatId);
  await buddyTx(async (tx) => {
    await lockPending(tx, id, caller.id, chatId);
    await endPending(tx, id);
    await tell(tx, [{ chatId, kind: "files", userId: caller.id }]);
  });
  sweepSoon(caller.orgId);
}
/** The message that waited and its files, gone. */
export async function endPending(tx: BuddyDb, id: string): Promise<void> {
  await tx.buddyPendingSend.deleteMany({ where: { id } });
  await releaseFiles(tx, { pendingId: id });
}

/** "Send the rest": without the files that were refused. Also tries one again that could not be sent. */
export async function sendRest(user: BuddyUser, caller: BuddyCaller, chatId: number, id: string): Promise<SendAnswer> {
  const access = await openChat(prisma, caller, chatId);
  assertMayFiles(user, caller);
  const { clientId } = await buddyTx(async (tx) => {
    const row = await lockPending(tx, id, caller.id, chatId);
    await releaseFiles(tx, { pendingId: id, state: { in: ["REFUSED", "WITHDRAWN"] } });
    const text = chatCipher(caller, access.chat).tryOpen(row.bodyEnc, pendingItem(id), "body");
    const left = await tx.buddyFile.count({ where: { pendingId: id } });
    if (left === 0 && (text === null || isEmptyBody(checkedBody(caller, text, true)))) throw conflict("Nothing is left to send. Delete this message.", "BUDDY_PENDING_EMPTY");
    await tx.buddyPendingSend.update({ where: { id }, data: { state: "WAITING", reason: null }, select: { id: true } });
    return row;
  }, true);
  sweepSoon(caller.orgId);
  await trySend(id);
  return (await answerFor(caller, access, clientId)) ?? Promise.reject(pendingNotFound());
}

/* ---------- Sending it ---------- */

/** Not yet, or not any more. */
class NotReady extends Error {}

function fromPending(caller: BuddyCaller, id: string): MessageFiles & { count: () => number } {
  let rows: FileRow[] = [];
  return {
    count: () => rows.length,
    take: async (tx, { chat }) => {
      const pending = await lockPending(tx, id, caller.id, chat.id);
      const files = await tx.buddyFile.findMany({ where: { pendingId: id }, orderBy: { place: "asc" }, select: { id: true } });
      rows = await lockFiles(tx, files.map((f) => f.id));
      if (pending.state !== "WAITING" || rows.some((row) => row.state !== "CLEAN" || row.pendingId !== id)) throw new NotReady();
      const cipher = chatCipher(caller, chat);
      for (const row of rows) assertStillAllowed(caller, cipher, row);
      await tx.buddyPendingSend.delete({ where: { id }, select: { id: true } });
      return { notes: notesOf(cipher, rows) };
    },
    place: (tx, seq, sentAt) => place(tx, rows, seq, sentAt)
  };
}

const setState = (id: string, chatId: number, senderId: string, state: BuddyPendingState, reason: string | null): Promise<void> =>
  buddyTx(async (tx) => {
    const { count } = await tx.buddyPendingSend.updateMany({ where: { id, state: "WAITING" }, data: { state, reason } });
    if (count === 1) await tell(tx, [{ chatId, kind: "files", userId: senderId }]);
  });

/** Sends a message that waited, once all its files are clean. Safe to call at any time, and by two servers at once. */
export async function trySend(id: string): Promise<void> {
  const row = await prisma.buddyPendingSend.findUnique({ where: { id }, select: PENDING });
  if (row?.state !== "WAITING") return;
  const states = (await prisma.buddyFile.findMany({ where: { pendingId: id }, select: { state: true } })).map((f) => f.state);
  if (states.some((s) => s === "REFUSED" || s === "WITHDRAWN")) return setState(id, row.chatId, row.senderId, "REFUSED", null);
  if (states.some((s) => s !== "CLEAN")) return;
  try {
    await sendNow(row, states.length > 0);
  } catch (error) {
    if (error instanceof NotReady) return;
    // A fault, or a busy moment: it is tried again every minute.
    if (!(error instanceof AppError) || error.statusCode >= 500) throw error;
    await setState(id, row.chatId, row.senderId, "FAILED", error.message.slice(0, 255));
  }
}

async function sendNow(row: PendingRow, hasFiles: boolean): Promise<void> {
  const user = await loadRequestUser(row.senderId);
  if (!user) throw new AppError(403, "This account can't send messages.", { code: "BUDDY_ACCOUNT" });
  const caller = await buddyWriter(user);
  if (hasFiles) assertMayFiles(user, caller);
  const access = await openChat(prisma, caller, row.chatId);
  const html = chatCipher(caller, access.chat).open(row.bodyEnc, pendingItem(row.id), "body");
  const body = checkedBody(caller, html, hasFiles);
  const files = fromPending(caller, row.id);
  const stored = await storeMessage(caller, row.chatId, { clientId: row.clientId, body, replyToSeq: row.replyToSeq, threadSeq: row.threadSeq, files }, await otherReachable(caller, access));
  if ("row" in stored) return countFiles("filesSent", files.count());
  // It was sent before: what waited is a leftover.
  await buddyTx((tx) => endPending(tx, row.id), true);
  sweepSoon(caller.orgId);
}

/** Those that wait for nothing any more: a server stopped between the last check and sending. */
export async function sendReady(): Promise<void> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT p.id AS id FROM \`BuddyPendingSend\` p WHERE p.state = 'WAITING' AND NOT EXISTS (SELECT 1 FROM \`BuddyFile\` f WHERE f.pendingId = p.id AND f.state = 'WAITING') ORDER BY p.createdAt LIMIT 50`;
  for (const { id } of rows) await trySend(id).catch(() => undefined);
}
