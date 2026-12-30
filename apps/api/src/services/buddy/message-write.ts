/**
 * Sending, editing, deleting and reacting.
 *
 * A SEND is one transaction: lock the chat, read membership and rules again, take the next number, encrypt, store, move the chat's
 * numbers on, and write the event last. The lock makes the numbers unique and makes a repeated send find the first one, also when
 * both arrive together.
 */
import { randomUUID } from "node:crypto";
import { BUDDY_CHAT_LIMITS, BUDDY_EVERYONE, buddyEditSchema, buddyReactionSchema, buddySendSchema, type BuddyChangeWindow, type BuddyFileNote, type BuddyMessageAnswer, type BuddyStickerId, type BuddySystemNote } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { tellPush } from "../push/hook.js";
import { assertActive, isManager, lockChat, maySee, openChat, sendRefused, type BuddyAccess, type ChatRow } from "./access.js";
import { assertBodyLength, assertFits, assertNothingBlocked, cleanBuddyHtml, mentionedIds, renderBody, type CleanBody } from "./body.js";
import { assertMayWrite, otherIn, otherReachable } from "./direct.js";
import { tell } from "./events.js";
import { releaseFiles, sweepSoon } from "./files/rows.js";
import { stickerHtml, withFileNotes, withSticker } from "./files/trailer.js";
import type { BuddyCaller } from "./gate.js";
import { isChatHeld } from "./hold.js";
import { chatCipher, messageItem, type ChatCipher } from "./keys.js";
import { countEdit, countMessage, countReaction } from "./limits.js";
import { saveMentions } from "./notices/mentions.js";
import { answerWith, findMessage } from "./message-read.js";
import { openMessage, viewMessages, type MessageRow } from "./message-view.js";
import { forgetOldWords } from "./search/forget.js";
import { chatTx, type BuddyDb } from "./tx.js";

/* ---------- Storing (the chat is locked) ---------- */

interface NewMessage {
  senderId: string | null;
  clientId: string;
  kind: "TEXT" | "SYSTEM";
  text: string;
  replyToSeq?: number | null;
  threadSeq?: number | null;
}
async function append(tx: BuddyDb, cipher: ChatCipher, chat: ChatRow, message: NewMessage): Promise<MessageRow> {
  const { text, ...columns } = message;
  const id = randomUUID();
  const sentAt = new Date();
  chat.lastSeq += 1;
  chat.lastChangeSeq += 1;
  const seq = chat.lastSeq;
  const row = { replyToSeq: null, threadSeq: null, ...columns, chatId: chat.id, seq, id, sentAt, changeSeq: chat.lastChangeSeq, bodyEnc: cipher.seal(text, messageItem(seq, id), "body") };
  await Promise.all([
    // createMany and updateMany: one statement each. `create` and `update` would read the row again, while everybody who writes in this chat
    // waits for the lock.
    tx.buddyMessage.createMany({ data: [row] }),
    tx.buddyChat.updateMany({ where: { id: chat.id }, data: { lastSeq: seq, lastChangeSeq: chat.lastChangeSeq, lastMessageAt: sentAt } })
  ]);
  return { ...row, editChangeSeq: 0, editedAt: null, deletedAt: null, deletedById: null };
}

/** "Asha added Ravi": stored encrypted like a message, by nobody, so it is nobody's to edit or delete. */
export const appendNote = async (tx: BuddyDb, cipher: ChatCipher, chat: ChatRow, note: BuddySystemNote): Promise<number> =>
  (await append(tx, cipher, chat, { senderId: null, clientId: randomUUID(), kind: "SYSTEM", text: JSON.stringify(note) })).seq;

/** Gives messages the chat's next change number, so that devices ask for them again. */
export async function markChanged(tx: BuddyDb, chat: ChatRow, seqs: number[]): Promise<void> {
  chat.lastChangeSeq += 1;
  await tx.buddyChat.update({ where: { id: chat.id }, data: { lastChangeSeq: chat.lastChangeSeq }, select: { id: true } });
  await tx.buddyMessage.updateMany({ where: { chatId: chat.id, seq: { in: seqs } }, data: { changeSeq: chat.lastChangeSeq } });
}
/** A reply in a thread also changes the thread's first message: it shows the number of replies. */
const withRoot = (row: Pick<MessageRow, "seq" | "threadSeq">): number[] => (row.threadSeq === null ? [row.seq] : [row.seq, row.threadSeq]);

/* ---------- Mentions ---------- */

/** The names of everybody who may be mentioned. `before`: already in the message, so an edit does not fail over somebody who left. */
async function mentionNames(tx: BuddyDb, access: BuddyAccess, body: CleanBody, before: readonly string[] = []): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const ids = mentionedIds(body).filter((id) => id !== BUDDY_EVERYONE);
  if (mentionedIds(body).includes(BUDDY_EVERYONE)) {
    if (!isManager(access) && !before.includes(BUDDY_EVERYONE)) throw new AppError(403, "Only owners and admins of the group can mention everyone.", { code: "BUDDY_NOT_ALLOWED" });
    names.set(BUDDY_EVERYONE, BUDDY_EVERYONE);
  }
  if (ids.length === 0) return names;
  const members = await tx.buddyChatMember.findMany({ where: { chatId: access.chat.id, leftAt: null, userId: { in: ids } }, select: { userId: true } });
  const allowed = new Set([...members.map((m) => m.userId), ...before]);
  if (!ids.every((id) => allowed.has(id))) throw new AppError(422, "You can mention only people in this chat.", { code: "BUDDY_MENTION_INVALID" });
  for (const user of await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })) names.set(user.id, user.name);
  return names;
}

/** `withFiles`: the text may be empty. */
export function checkedBody(caller: BuddyCaller, html: string, withFiles = false): CleanBody {
  const body = cleanBuddyHtml(html);
  assertBodyLength(body, withFiles);
  assertNothingBlocked(caller.settings, renderBody(body, new Map()));
  return body;
}
function finished(body: CleanBody, names: ReadonlyMap<string, string>, files: readonly BuddyFileNote[] = []): string {
  const html = withFileNotes(renderBody(body, names), files);
  assertFits(html);
  return html;
}

/* ---------- Sending ---------- */

export const sentBefore = (db: BuddyDb, caller: BuddyCaller, chatId: number, clientId: string) =>
  db.buddyMessage.findUnique({ where: { chatId_senderId_clientId: { chatId, senderId: caller.id, clientId } }, select: { seq: true } });

async function assertThread(tx: BuddyDb, access: BuddyAccess, threadSeq: number): Promise<void> {
  const root = await findMessage(tx, access, threadSeq);
  if (root.threadSeq !== null || root.kind !== "TEXT" || root.deletedAt !== null) throw new AppError(409, "You can't reply in a thread here.", { code: "BUDDY_THREAD_INVALID" });
}

/** What a message with files needs from files/send.ts. */
export interface MessageFiles {
  /** The chat is locked and the sender may write. Locks the files and gives their names. `waits`: not all of them are checked, so the message is not stored now;
   *  it keeps `text` for later. */
  take: (tx: BuddyDb, access: BuddyAccess, text: string) => Promise<{ notes: BuddyFileNote[]; waits?: true }>;
  /** The message has its number: the files are part of it. */
  place: (tx: BuddyDb, seq: number, sentAt: Date) => Promise<void>;
}
export interface OutgoingMessage {
  clientId: string;
  body: CleanBody;
  replyToSeq?: number | null;
  threadSeq?: number | null;
  files?: MessageFiles;
  /** With the body of stickerBody. */
  sticker?: BuddyStickerId;
}
export type StoredMessage =
  | { row: MessageRow; access: BuddyAccess }
  /** The same one was stored before. */
  | { before: number }
  | { waits: true };

/** Everything that is asked again under the lock, and then the message. The one place where a person's message gets its number. */
export async function storeMessage(caller: BuddyCaller, chatId: number, message: OutgoingMessage, reachable: boolean): Promise<StoredMessage> {
  const { clientId, body, files } = message;
  const replyToSeq = message.replyToSeq ?? undefined;
  const threadSeq = message.threadSeq ?? undefined;
  const work = async (tx: BuddyDb): Promise<StoredMessage> => {
    const now = await lockChat(tx, caller, chatId);
    // Only with files: they belong to the first one by now, and `take` would call them used. A text finds the other one below, without this question.
    const repeated = files === undefined ? null : await sentBefore(tx, caller, chatId, clientId);
    if (repeated) return { before: repeated.seq };
    await assertMayWrite(tx, caller, now, reachable);
    // A quote is only of something this person can read. That it was deleted since is shown to everybody in the same way.
    if (replyToSeq !== undefined && !maySee(now, replyToSeq)) throw new AppError(404, "The message you reply to was not found.", { code: "BUDDY_MESSAGE_NOT_FOUND" });
    if (threadSeq !== undefined) await assertThread(tx, now, threadSeq);
    const names = await mentionNames(tx, now, body);
    const taken = await files?.take(tx, now, renderBody(body, names));
    const text = message.sticker === undefined ? finished(body, names, taken?.notes) : withSticker(message.sticker);
    if (taken?.waits) return { waits: true };
    const before = now.chat.lastSeq;
    // The number `append` takes. It moves the chat's own numbers on before it asks anything.
    const added = before + 1;
    // Sent one after the other without waiting for each answer: they are on one connection, and everybody else who writes in this chat waits for them.
    const [row, , , , { count: hadDraft }] = await Promise.all([
      append(tx, chatCipher(caller, now.chat), now.chat, { senderId: caller.id, clientId, kind: "TEXT", text, replyToSeq: replyToSeq ?? null, threadSeq: threadSeq ?? null }),
      saveMentions(tx, { chatId, seq: added, senderId: caller.id }, names.keys(), false),
      threadSeq === undefined ? null : tx.buddyMessage.update({ where: { chatId_seq: { chatId, seq: threadSeq } }, data: { changeSeq: now.chat.lastChangeSeq }, select: { seq: true } }),
      // Whoever had read everything has still read everything. Somebody with unread messages keeps them.
      tx.buddyChatMember.updateMany({ where: { chatId, userId: caller.id, lastReadSeq: before }, data: { lastReadSeq: added } }),
      threadSeq === undefined ? tx.buddyDraft.deleteMany({ where: { chatId, userId: caller.id } }) : { count: 0 }
    ]);
    await files?.place(tx, added, row.sentAt);
    // The other person of a direct chat hears of it with its first message, not when it was opened (chats.ts, openDirect).
    const other = before === 0 ? otherIn(now.chat, caller.id) : null;
    await tell(tx, [
      ...(other === null ? [] : [{ chatId, kind: "added" as const, userId: other }]),
      { chatId, kind: "message", seq: added },
      ...(threadSeq === undefined ? [] : [{ chatId, kind: "change" as const, seq: threadSeq }]),
      ...(hadDraft > 0 ? [{ chatId, kind: "draft" as const, userId: caller.id }] : []),
      ...(files === undefined ? [] : [{ chatId, kind: "files" as const, userId: caller.id }])
    ]);
    return { row, access: now };
  };
  const stored = await chatTx(chatId, work).catch(async (error: unknown): Promise<StoredMessage> => {
    // Both were sent at the same moment, and the other one was stored: the table takes each id once.
    const other = isUniqueViolation(error) ? await sentBefore(prisma, caller, chatId, clientId) : null;
    if (!other) throw error;
    return { before: other.seq };
  });
  // Only a message that is really new, and only after it is stored: a push to whoever wants one (services/push/).
  if ("row" in stored) tellPush({ kind: "message", chatId, seq: stored.row.seq });
  return stored;
}
/** What the sender gets back. */
export async function sentAnswer(caller: BuddyCaller, chatId: number, stored: Exclude<StoredMessage, { waits: true }>): Promise<{ created: boolean; answer: BuddyMessageAnswer }> {
  // Both were sent at the same moment, and the other one was stored.
  if ("before" in stored) return { created: false, answer: await answerWith(caller, chatId, stored.before) };
  const { messages, people } = await viewMessages(caller, stored.access, [stored.row], true);
  return { created: true, answer: { message: messages[0], people } };
}

/** The server writes a sticker's text, so the words this workspace blocked are not asked about it. */
export function stickerBody(caller: BuddyCaller, id: BuddyStickerId): CleanBody {
  if (!caller.settings.stickers) throw new AppError(403, "Stickers are switched off for this workspace.", { code: "BUDDY_STICKERS_OFF" });
  return cleanBuddyHtml(stickerHtml(id));
}

/** A message without files. With them: files/send.ts. */
export async function sendMessage(caller: BuddyCaller, chatId: number, input: unknown): Promise<{ created: boolean; answer: BuddyMessageAnswer }> {
  const { html, replyToSeq, threadSeq, files, sticker, ...rest } = buddySendSchema.parse(input);
  if (files !== undefined && files.length > 0) throw new Error("A message with files goes through files/send.ts.");
  const clientId = rest.clientId.toLowerCase();
  // What does not depend on each other is asked together: a send is a dozen questions one after the other, and each waits its turn.
  const [access, first] = await Promise.all([openChat(prisma, caller, chatId), sentBefore(prisma, caller, chatId, clientId)]);
  if (first) return { created: false, answer: await answerWith(caller, chatId, first.seq) };
  const body = sticker === undefined ? checkedBody(caller, html) : stickerBody(caller, sticker);
  const [reachable] = await Promise.all([otherReachable(caller, access), countMessage(caller)]);
  const stored = await storeMessage(caller, chatId, { clientId, body, replyToSeq, threadSeq, sticker }, reachable);
  if ("waits" in stored) throw new Error("A message without files has nothing to wait for.");
  return sentAnswer(caller, chatId, stored);
}

/* ---------- Changing what was sent ---------- */

const WINDOW_MS: Record<BuddyChangeWindow, number> = { HOUR: 3_600_000, DAY: 24 * 3_600_000, ANY_TIME: Number.POSITIVE_INFINITY, NEVER: -1 };
export const inWindow = (window: BuddyChangeWindow, sentAt: Date, now = Date.now()): boolean => window !== "NEVER" && now - sentAt.getTime() <= WINDOW_MS[window];
const tooLate = (what: string) => new AppError(403, `This message can no longer be ${what}.`, { code: "BUDDY_TOO_LATE" });
const notYours = () => new AppError(403, "This is not your message.", { code: "BUDDY_NOT_ALLOWED" });
/** LEGAL HOLD (hold.ts): what was written must stay as it is. It says nothing about a hold, and the screen learns of it only by trying:
 *  who is on hold is for HR alone. Asked last, so every other reason is given first. */
async function assertNotHeld(tx: BuddyDb, chatId: number): Promise<void> {
  if (await isChatHeld(tx, chatId)) throw new AppError(409, "This message can't be changed at the moment.", { code: "BUDDY_NOT_CHANGEABLE" });
}
const isGone = () => new AppError(409, "This message was deleted.", { code: "BUDDY_MESSAGE_DELETED" });

export async function editMessage(caller: BuddyCaller, chatId: number, seq: number, input: unknown): Promise<BuddyMessageAnswer> {
  const body = checkedBody(caller, buddyEditSchema.parse(input).html, true);
  const reachable = await otherReachable(caller, await openChat(prisma, caller, chatId));
  await countEdit(caller);
  const old = await chatTx(chatId, async (tx) => {
    const access = await lockChat(tx, caller, chatId);
    const row = await findMessage(tx, access, seq);
    assertActive(access);
    if (row.senderId !== caller.id) throw notYours();
    if (row.deletedAt !== null) throw isGone();
    await assertMayWrite(tx, caller, access, reachable);
    if (!inWindow(caller.settings.editWindow, row.sentAt)) throw tooLate("edited");
    const cipher = chatCipher(caller, access.chat);
    const { html: was, files, sticker } = openMessage(cipher, row);
    if (sticker !== undefined) throw new AppError(409, "A sticker can't be edited. Delete it and send another one.", { code: "BUDDY_NOT_CHANGEABLE" });
    assertBodyLength(body, files.length > 0);
    const names = await mentionNames(tx, access, body, was === null ? [] : mentionedIds(cleanBuddyHtml(was)));
    const html = finished(body, names, files);
    if (renderBody(body, names) === was) return null;
    await assertNotHeld(tx, chatId);
    await tx.buddyMessage.update({ where: { chatId_seq: { chatId, seq } }, data: { bodyEnc: cipher.seal(html, messageItem(seq, row.id), "body"), editedAt: new Date(), editChangeSeq: access.chat.lastChangeSeq + 1 }, select: { seq: true } });
    await saveMentions(tx, { chatId, seq, senderId: caller.id }, names.keys(), true);
    await markChanged(tx, access.chat, [seq]);
    await tell(tx, [{ chatId, kind: "change", seq }]);
    return { chat: access.chat, row };
  });
  if (old) forgetOldWords(caller, old.chat, old.row);
  return answerWith(caller, chatId, seq);
}

/** The text goes at once, with its files, its reactions, its mentions, its pin and with what people had saved. The place in the chat stays. The chat is locked, and this is the last
 *  thing its transaction does. `byId`: null when a reviewer of reported messages removes it (reports/decide.ts). */
export async function emptyMessage(tx: BuddyDb, chat: ChatRow, row: Pick<MessageRow, "seq" | "threadSeq">, byId: string | null): Promise<void> {
  const [chatId, seq] = [chat.id, row.seq];
  await tx.buddyMessage.update({ where: { chatId_seq: { chatId, seq } }, data: { bodyEnc: null, deletedAt: new Date(), deletedById: byId }, select: { seq: true } });
  await tx.buddyReaction.deleteMany({ where: { chatId, seq } });
  await tx.buddySaved.deleteMany({ where: { chatId, seq } });
  await tx.buddyMention.deleteMany({ where: { chatId, seq } });
  await tx.buddyPin.deleteMany({ where: { chatId, seq } });
  await releaseFiles(tx, { chatId, seq });
  await markChanged(tx, chat, withRoot(row));
  await tell(tx, withRoot(row).map((changed) => ({ chatId, kind: "change" as const, seq: changed })));
}

export async function deleteMessage(caller: BuddyCaller, chatId: number, seq: number): Promise<BuddyMessageAnswer> {
  const old = await chatTx(chatId, async (tx) => {
    const access = await lockChat(tx, caller, chatId);
    const row = await findMessage(tx, access, seq);
    assertActive(access);
    if (row.kind !== "TEXT") throw notYours();
    if (row.deletedAt !== null) return null;
    if (access.chat.archivedAt) throw sendRefused("ARCHIVED");
    if (!isManager(access)) {
      if (row.senderId !== caller.id) throw notYours();
      if (!inWindow(caller.settings.deleteWindow, row.sentAt)) throw tooLate("deleted");
    }
    await assertNotHeld(tx, chatId);
    await emptyMessage(tx, access.chat, row, caller.id);
    return { chat: access.chat, row };
  });
  if (old) {
    forgetOldWords(caller, old.chat, old.row);
    sweepSoon(caller.orgId);
  }
  return answerWith(caller, chatId, seq);
}

async function setReaction(tx: BuddyDb, caller: BuddyCaller, { id: chatId, lastChangeSeq }: ChatRow, seq: number, emoji: string, on: boolean): Promise<boolean> {
  const key = { chatId, seq, userId: caller.id, emoji };
  if (!on) return (await tx.buddyReaction.deleteMany({ where: key })).count > 0;
  const there = await tx.buddyReaction.groupBy({ by: ["emoji"], where: { chatId, seq } });
  if (!there.some((r) => r.emoji === emoji) && there.length >= BUDDY_CHAT_LIMITS.reactionsPerMessage) throw new AppError(409, `A message can have ${BUDDY_CHAT_LIMITS.reactionsPerMessage} different reactions.`, { code: "BUDDY_REACTIONS_FULL" });
  if (await tx.buddyReaction.findUnique({ where: { chatId_seq_userId_emoji: key }, select: { seq: true } })) return false;
  await tx.buddyReaction.create({ data: { ...key, changeSeq: lastChangeSeq + 1 }, select: { seq: true } });
  return true;
}

export async function react(caller: BuddyCaller, chatId: number, seq: number, input: unknown): Promise<BuddyMessageAnswer> {
  const { emoji, on } = buddyReactionSchema.parse(input);
  const reachable = await otherReachable(caller, await openChat(prisma, caller, chatId));
  await countReaction(caller);
  await chatTx(chatId, async (tx) => {
    const access = await lockChat(tx, caller, chatId);
    const row = await findMessage(tx, access, seq);
    await assertMayWrite(tx, caller, access, reachable, true);
    if (row.kind !== "TEXT") throw new AppError(409, "You can't react to this line.", { code: "BUDDY_NOT_ALLOWED" });
    if (row.deletedAt !== null) throw isGone();
    if (!(await setReaction(tx, caller, access.chat, seq, emoji, on))) return;
    await markChanged(tx, access.chat, [seq]);
    await tell(tx, [{ chatId, kind: "change", seq }]);
  });
  return answerWith(caller, chatId, seq);
}
