/**
 * WHICH TEXT OF A CHAT AI MAY GET: only what the person who asks can read at this moment, and only in a chat they are in.
 *
 * Left out: deleted messages, lines of the system, reactions, files and their names, and messages of people the asker blocked. Private
 * chats never come here (access.ts, serverMayRead).
 *
 * `isAsRead` is asked again when the model has answered: an answer must not show what somebody lost the right to read while it was written.
 */
import type { Prisma } from "@prisma/client";
import { BUDDY_AI_LIMITS } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { assertActive, maySee, messageNotFound, openChat, serverMayRead, visibleSeqs, type BuddyAccess } from "../access.js";
import { blockedBy } from "../direct.js";
import type { BuddyCaller } from "../gate.js";
import { chatCipher } from "../keys.js";
import { MESSAGE_SELECT, openFor, type MessageRow } from "../message-view.js";
import { bodyLines } from "../body.js";

export interface SourceMessage {
  seq: number;
  threadSeq: number | null;
  senderId: string | null;
  sentAt: Date;
  text: string;
  /** As it was read: every later change of the text has a higher one. */
  editChangeSeq: number;
}

const HOUR_MS = 3_600_000;
const THREAD_MOST = 100;
const notForAi = () => new AppError(409, "AI help can't use this message.", { code: "BUDDY_AI_NOT_THIS" });

/** The chat, for somebody who is in it now. */
export async function openForAi(caller: BuddyCaller, chatId: number): Promise<BuddyAccess> {
  const access = await openChat(prisma, caller, chatId);
  assertActive(access);
  if (!serverMayRead(access.chat)) throw new AppError(409, "AI help does not work in this chat.", { code: "BUDDY_AI_NOT_HERE" });
  return access;
}

async function read(caller: BuddyCaller, access: BuddyAccess, where: Prisma.BuddyMessageWhereInput, most: number): Promise<{ messages: SourceMessage[]; more: boolean }> {
  // One more than is used says whether there are more.
  const rows = await prisma.buddyMessage.findMany({
    where: { AND: [{ chatId: access.chat.id, seq: visibleSeqs(access), kind: "TEXT", deletedAt: null, bodyEnc: { not: null } }, where] },
    orderBy: { seq: "desc" },
    take: most + 1,
    select: MESSAGE_SELECT
  });
  return { messages: await opened(caller, access, rows.slice(0, most)), more: rows.length > most };
}
/** In the order of `rows`, without what is empty, can't be opened or is of somebody the asker blocked. */
async function opened(caller: BuddyCaller, access: BuddyAccess, rows: readonly MessageRow[]): Promise<SourceMessage[]> {
  const blocked = await blockedBy(caller.id, rows.map((row) => row.senderId));
  const cipher = chatCipher(caller, access.chat);
  return rows.flatMap((row) => {
    if (row.kind !== "TEXT" || blocked.has(row.senderId ?? "") || !maySee(access, row.seq)) return [];
    const text = bodyLines(openFor(access, cipher, row).html ?? "");
    return text === "" ? [] : [{ seq: row.seq, threadSeq: row.threadSeq, senderId: row.senderId, sentAt: row.sentAt, text, editChangeSeq: row.editChangeSeq }];
  });
}

/** As many of them as fit, from the first on. */
function fitting(messages: readonly SourceMessage[]): SourceMessage[] {
  let letters = 0;
  const end = messages.findIndex((message) => (letters += message.text.length) > BUDDY_AI_LIMITS.summaryChars);
  return end < 0 ? [...messages] : messages.slice(0, Math.max(1, end));
}
const bySeq = (a: SourceMessage, b: SourceMessage) => a.seq - b.seq;

/** What came after the line "New messages", the oldest first. */
export async function missedMessages(caller: BuddyCaller, access: BuddyAccess, afterSeq: number): Promise<{ messages: SourceMessage[]; newestOnly: boolean }> {
  const newest = await read(caller, access, { seq: { gt: afterSeq } }, BUDDY_AI_LIMITS.summaryMessages);
  const messages = fitting(newest.messages);
  return { messages: messages.sort(bySeq), newestOnly: newest.more || messages.length < newest.messages.length };
}

/** The one message somebody chose. */
export async function chosenMessage(caller: BuddyCaller, access: BuddyAccess, seq: number): Promise<SourceMessage> {
  const row = maySee(access, seq) ? await prisma.buddyMessage.findUnique({ where: { chatId_seq: { chatId: access.chat.id, seq } }, select: MESSAGE_SELECT }) : null;
  if (!row || row.deletedAt !== null) throw messageNotFound();
  const [message] = await opened(caller, access, [row]);
  if (!message) throw notForAi();
  return message;
}

/** The chosen message, its thread, and what was said shortly before, the oldest first. */
export async function discussionOf(caller: BuddyCaller, access: BuddyAccess, chosen: SourceMessage): Promise<SourceMessage[]> {
  const rootSeq = chosen.threadSeq ?? chosen.seq;
  const [thread, before] = await Promise.all([
    read(caller, access, { OR: [{ seq: rootSeq }, { threadSeq: rootSeq }] }, THREAD_MOST),
    read(caller, access, { threadSeq: null, seq: { lt: rootSeq }, sentAt: { gte: new Date(chosen.sentAt.getTime() - BUDDY_AI_LIMITS.ticketHours * HOUR_MS) } }, BUDDY_AI_LIMITS.ticketBefore)
  ]);
  // The chosen one first: it is never what is left out.
  return fitting([chosen, ...thread.messages.filter((message) => message.seq !== chosen.seq), ...before.messages]).sort(bySeq);
}

const gone = () => new AppError(409, "The answer was removed. A message in it was changed or deleted, or you can no longer open it. This still counts towards your limit.", { code: "BUDDY_AI_GONE" });
/** Throws unless this person may still read every one of these messages, and each is as it was. */
export async function isAsRead(caller: BuddyCaller, chatId: number, messages: readonly SourceMessage[]): Promise<void> {
  const access = await openForAi(caller, chatId).catch((error: unknown) => {
    throw error instanceof AppError ? gone() : error;
  });
  const now = await prisma.buddyMessage.findMany({ where: { chatId, seq: { in: messages.map((message) => message.seq) }, deletedAt: null, bodyEnc: { not: null } }, select: { seq: true, editChangeSeq: true } });
  const changes = new Map(now.map((row) => [row.seq, row.editChangeSeq]));
  if (!messages.every((message) => maySee(access, message.seq) && changes.get(message.seq) === message.editChangeSeq)) throw gone();
}
