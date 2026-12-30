/**
 * READING OTHER PEOPLE'S CHATS. Only the person who asked, only while access runs, only the chats and dates that were approved, one page or one file at a time.
 *
 * THE ENTRY COMES FIRST. One transaction holds the request's row, asks every rule again (`enter`), writes the entry in the log and ends. The entry is written by a
 * statement that asks the end of access itself, by the clock of the database. Only when that is committed is a text opened. No entry, no text.
 * THEN IT IS ASKED ONCE MORE, right before the answer goes out, and during a long file every few seconds (`assertStillOpen`): whoever stops the request, takes the role
 * away or closes the account ends what is on its way, too.
 *
 * NOTHING HERE GOES THROUGH access.ts, and none of it can be used there: no BuddyAccess is made, so nothing can be sent, marked as read, searched or streamed.
 * Nothing is written in the chat, so nobody in it sees a trace.
 *
 * ROWS THAT ARE NOT AS THEY WERE APPROVED open nothing, now or later: it is written down, and the super admins are told. That is for good, so it is written only after a second
 * look at all of them with the request's row locked (`isWhole`), when nobody can be writing.
 */
import type { Prisma } from "@prisma/client";
import { BUDDY_INVESTIGATION_LIMITS, BUDDY_INVESTIGATION_RESULT_TEXT, buddyInvestigationPageSchema, type BuddyInvestigationMessage, type BuddyInvestigationPage, type BuddyInvestigationResult } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { serverMayRead } from "../access.js";
import { buddyPlainText } from "../body.js";
import { openPiece, type OpenFile } from "../files/download.js";
import { FILE_SELECT, fileNotFound, filesOf, nameOf } from "../files/rows.js";
import { investigationWriter, type BuddyCaller, type BuddyUser } from "../gate.js";
import { chatCipher, type ChatCipher } from "../keys.js";
import { MESSAGE_SELECT, openMessage, peopleInNote, type MessageRow } from "../message-view.js";
import { namePeople } from "../people.js";
import { buddySnapshot, buddyTx, type BuddyDb } from "../tx.js";
import { assertSwitchedOn, isRunning } from "./decide.js";
import { separatePeople } from "../../separate-people.js";
import { addEntry, assertRoom, checkLog, dbNow, isStillWhole, type CheckedLog, type NewEntry } from "./log.js";
import { assertByPassword, assertNotWaiting, findRequest, isAsker, lockRequest, mayAsk, NOT_SEPARATE, standingOf, stillSeparate, type Standing } from "./people.js";
import { arePeopleWhole } from "./involved.js";
import { DAY_MS, investigationCipher, isApprovalWhole, isScopeWhole, namedItem, readNamed, type InvestigationCipher, type InvestigationRow } from "./scope.js";
import { damagedNotices, mailNotices } from "./tell.js";

const QUOTE_LETTERS = 140;
/** While a file is on its way. */
const ASK_AGAIN_MS = 5_000;

const refused = (status: number, message: string, code: string) => new AppError(status, message, { code: `BUDDY_INVESTIGATION_${code}` });
const damaged = () => refused(409, "This request is not as it was approved, so nothing is shown. The super admins were told.", "SCOPE_WRONG");

/** May this person read now? Everything but what is sealed. */
async function assertReader(db: BuddyDb, { sessionId }: BuddyUser, standing: Standing, row: InvestigationRow, now: Date): Promise<void> {
  if (!isAsker(standing, row)) throw refused(403, "Only the person who asked can read the messages.", "NOT_ASKER");
  assertNotWaiting(standing);
  if (!mayAsk(standing, now)) throw refused(403, "Only super admins and approvers can read for an investigation.", "NOT_ALLOWED");
  await assertByPassword(db, standing.id, sessionId);
  await assertSwitchedOn(db);
  if (row.approvedAt === null) throw refused(409, "This request is not approved.", "WAITING");
  if (!isRunning(row, now)) throw refused(409, "Access has ended.", "ENDED");
}
/** Asked after the seals: rows that were changed get their own answer. */
async function assertSeparate(db: BuddyDb, standing: Standing, row: InvestigationRow): Promise<void> {
  if (!stillSeparate(await separatePeople(db, [standing.id]), row))
    throw refused(403, NOT_SEPARATE, "NOT_SEPARATE");
}
async function assertStillOpen(user: BuddyUser, id: string): Promise<void> {
  const standing = await standingOf(prisma, user.id);
  const row = await findRequest(prisma, standing, id);
  await assertReader(prisma, user, standing, row, await dbNow(prisma));
  await assertSeparate(prisma, standing, row);
}

interface Checked {
  log: CheckedLog;
  people: boolean;
}
/** What takes longer the more there is of it. */
const check = async (db: BuddyDb, row: InvestigationRow, words: InvestigationCipher): Promise<Checked> => ({ log: await checkLog(db, row, words), people: await arePeopleWhole(db, row, words) });
/** Before the lock, all of it from one moment. */
async function checkBefore(caller: BuddyCaller, id: string): Promise<Checked> {
  const standing = await standingOf(prisma, caller.id);
  return buddySnapshot(async (tx) => {
    const row = await findRequest(tx, standing, id);
    return check(tx, row, investigationCipher(caller, row));
  });
}
/** The rows are what two people approved, and the log is complete and has nothing in it that ends the request. Under the lock. No is said only after all was looked at again there. */
async function isWhole(tx: BuddyDb, row: InvestigationRow, words: InvestigationCipher, before: Checked): Promise<boolean> {
  if (!isScopeWhole(row, words) || !isApprovalWhole(row, words)) return false;
  if (before.people && (await isStillWhole(tx, row, words, before.log))) return true;
  const { log, people } = await check(tx, row, words);
  return people && log.whole;
}

type Opening<T> = { entry: Omit<NewEntry, "byId" | "at">; found: T };
interface Opened<T> {
  row: InvestigationRow;
  words: InvestigationCipher;
  found: T;
}
/** Asks everything, looks up what is to be opened (`find`, without opening it), and writes it down. */
async function enter<T>(user: BuddyUser, caller: BuddyCaller, id: string, find: (tx: BuddyDb, row: InvestigationRow) => Promise<Opening<T>>): Promise<Opened<T>> {
  const checked = await checkBefore(caller, id);
  const result = await buddyTx(async (tx): Promise<Opened<T> | { told: Awaited<ReturnType<typeof damagedNotices>> }> => {
    const { row, standing } = await lockRequest(tx, caller.id, id);
    const at = await dbNow(tx);
    await assertReader(tx, user, standing, row, at);
    await assertRoom(tx, id, at);
    const words = investigationCipher(caller, row);
    if (!(await isWhole(tx, row, words, checked))) {
      const before = await tx.buddyInvestigationEvent.findFirst({ where: { investigationId: id, what: "SCOPE_WRONG", at: { gt: new Date(at.getTime() - DAY_MS) } }, select: { no: true } });
      await addEntry(tx, row, words, { what: "SCOPE_WRONG", byId: caller.id, at });
      return { told: before === null ? await damagedNotices(tx, row) : [] };
    }
    await assertSeparate(tx, standing, row);
    const { entry, found } = await find(tx, row);
    if (!(await addEntry(tx, row, words, { ...entry, byId: caller.id, at }, true))) throw refused(409, "Access has ended.", "ENDED");
    return { row, words, found };
  }, true);
  if (!("told" in result)) return result;
  mailNotices(result.told);
  throw damaged();
}

/* ---------- One page of a chat ---------- */

const CHAT = { id: true, kind: true, wrappedKey: true } as const satisfies Prisma.BuddyChatSelect;
const inDates = ({ fromAt, toAt }: InvestigationRow) => ({ gte: fromAt, lte: toAt });
const noChat = (result: BuddyInvestigationResult) => refused(409, BUDDY_INVESTIGATION_RESULT_TEXT[result] ?? "This chat can't be opened any more.", "NO_CHAT");

async function chatAt(tx: BuddyDb, row: InvestigationRow, position: number) {
  const place = row.chats.find((c) => c.position === position);
  if (!place) throw refused(404, "This chat is not in the request.", "NO_CHAT");
  const chat = place.chatId === null ? null : await tx.buddyChat.findUnique({ where: { id: place.chatId }, select: CHAT });
  if (place.result !== "FOUND" || !chat || !serverMayRead(chat)) throw noChat(place.result as BuddyInvestigationResult);
  return chat;
}

export async function readChat(user: BuddyUser, id: string, position: number, body: unknown): Promise<BuddyInvestigationPage> {
  const caller = await investigationWriter(user);
  const { before } = buddyInvestigationPageSchema.parse(body);
  const { row, words, found } = await enter(user, caller, id, async (tx, request) => {
    const chat = await chatAt(tx, request, position);
    const rows = await tx.buddyMessage.findMany({ where: { chatId: chat.id, sentAt: inDates(request), ...(before === undefined ? {} : { seq: { lt: before } }) }, orderBy: { seq: "desc" }, take: BUDDY_INVESTIGATION_LIMITS.page + 1, select: { seq: true } });
    const seqs = rows.slice(0, BUDDY_INVESTIGATION_LIMITS.page).map((m) => m.seq).reverse();
    return { found: { chat, seqs, more: rows.length > seqs.length }, entry: { what: "OPENED_CHAT", position, messages: seqs.length, ...(seqs.length > 0 ? { fromSeq: seqs[0], toSeq: seqs.at(-1) } : {}) } };
  });
  const { chat, seqs, more } = found;
  const place = row.chats.find((c) => c.position === position)!;
  const cipher = chatCipher(caller, chat);
  const messages = await viewMessages(cipher, chat.id, row, seqs);
  // Who was in it at some time during the dates. Somebody who left and came back later stands there from then on.
  const members = await prisma.buddyChatMember.findMany({ where: { chatId: chat.id, joinedAt: { lte: row.toAt }, OR: [{ leftAt: null }, { leftAt: { gte: row.fromAt } }] }, orderBy: [{ joinedAt: "asc" }, { userId: "asc" }], select: { userId: true } });
  const page: BuddyInvestigationPage = {
    position,
    kind: chat.kind as "DIRECT" | "GROUP",
    name: readNamed(words.open(place.namedEnc, namedItem(position))).name,
    messages,
    people: await namePeople(caller.orgId, messages.flatMap((m) => [m.senderId, m.reply?.senderId, ...peopleInNote(m.system)])),
    members: await namePeople(caller.orgId, members.map((m) => m.userId)),
    before: more ? seqs[0] : null,
    accessEndsAt: row.accessEndsAt!.toISOString()
  };
  await assertStillOpen(user, id);
  return page;
}

async function viewMessages(cipher: ChatCipher, chatId: number, row: InvestigationRow, seqs: number[]): Promise<BuddyInvestigationMessage[]> {
  if (seqs.length === 0) return [];
  // The dates once more: what is opened is never looked for by number alone.
  const rows = await prisma.buddyMessage.findMany({ where: { chatId, seq: { in: seqs }, sentAt: inDates(row) }, orderBy: { seq: "asc" }, select: MESSAGE_SELECT });
  const quotedSeqs = [...new Set(rows.flatMap((m) => m.replyToSeq ?? []))];
  const [quoted, reactions, files] = await Promise.all([
    quotedSeqs.length === 0 ? [] : prisma.buddyMessage.findMany({ where: { chatId, seq: { in: quotedSeqs }, sentAt: inDates(row) }, select: MESSAGE_SELECT }),
    prisma.buddyReaction.groupBy({ by: ["seq", "emoji"], where: { chatId, seq: { in: seqs }, createdAt: { lte: row.toAt } }, _count: { _all: true }, orderBy: [{ seq: "asc" }, { emoji: "asc" }] }),
    filesOf(cipher, chatId, rows.filter((m) => m.deletedAt === null).map((m) => m.seq))
  ]);
  const quotes = new Map(quoted.map((m) => [m.seq, m]));
  const reply = (seq: number): BuddyInvestigationMessage["reply"] => {
    const to = quotes.get(seq);
    if (!to) return { seq, outside: true, senderId: null, text: null };
    const { html } = openMessage(cipher, to);
    return { seq, outside: false, senderId: to.senderId, text: html === null ? null : buddyPlainText(html, QUOTE_LETTERS) };
  };
  return rows.map((m: MessageRow): BuddyInvestigationMessage => {
    const { html, system, unreadable } = openMessage(cipher, m);
    return {
      seq: m.seq,
      kind: m.kind === "SYSTEM" ? "SYSTEM" : "TEXT",
      senderId: m.senderId,
      sentAt: m.sentAt.toISOString(),
      html,
      system,
      editedAt: m.editedAt?.toISOString() ?? null,
      deleted: m.deletedAt !== null,
      unreadable,
      // Each file is opened by itself, with an entry of its own. There is no small picture without one.
      files: (files.get(m.seq) ?? []).map((file) => ({ ...file, preview: false })),
      reply: m.replyToSeq === null || m.deletedAt !== null ? null : reply(m.replyToSeq),
      threadSeq: m.threadSeq,
      reactions: reactions.filter((r) => r.seq === m.seq).map((r) => ({ emoji: r.emoji, count: r._count._all }))
    };
  });
}

/* ---------- One file ---------- */

export async function readFile(user: BuddyUser, id: string, fileId: string): Promise<OpenFile> {
  const caller = await investigationWriter(user);
  const { found } = await enter(user, caller, id, async (tx, request) => {
    const file = await tx.buddyFile.findUnique({ where: { id: fileId }, select: FILE_SELECT });
    const place = file && request.chats.find((c) => c.chatId === file.chatId && c.result === "FOUND");
    if (!place || file.id !== fileId || file.seq === null || file.state !== "CLEAN" || file.wrappedKey === null) throw fileNotFound();
    const message = await tx.buddyMessage.findFirst({ where: { chatId: file.chatId, seq: file.seq, deletedAt: null, sentAt: inDates(request) }, select: { seq: true } });
    if (!message) throw fileNotFound();
    const chat = await chatAt(tx, request, place.position);
    return { found: { chat, file, wrappedKey: file.wrappedKey }, entry: { what: "OPENED_FILE", position: place.position, fromSeq: message.seq, toSeq: message.seq, fileId } };
  });
  const { chat, file, wrappedKey } = found;
  const cipher = chatCipher(caller, chat);
  const opened = await openPiece(caller.orgId, file.id, nameOf(cipher, file) ?? "File", file, () => cipher.openFile(wrappedKey, file.id), "content");
  await assertStillOpen(user, id);
  return { ...opened, read: (from, to) => whileOpen(opened.read(from, to), () => assertStillOpen(user, id)) };
}
/** Cut off when access ends on the way. */
async function* whileOpen(pieces: AsyncIterable<Buffer>, ask: () => Promise<void>): AsyncGenerator<Buffer> {
  let asked = Date.now();
  for await (const piece of pieces) {
    if (Date.now() - asked >= ASK_AGAIN_MS) {
      await ask();
      asked = Date.now();
    }
    yield piece;
  }
}
