/** Reading messages: a page, what changed, a thread, and who reacted. Every query keeps to visibleSeqs. */
import type { Prisma } from "@prisma/client";
import { buddyAfterQuery, buddyMessagesQuery, type BuddyChangesPage, type BuddyMessageAnswer, type BuddyMessagesPage, type BuddyReactionPeople, type BuddyThreadPage } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { knownChanges, maySee, messageNotFound, openChat, visibleSeqs, type BuddyAccess } from "./access.js";
import type { BuddyCaller } from "./gate.js";
import { MESSAGE_SELECT, rowsKey, viewMessages, type MessageRow } from "./message-view.js";
import { namePeople } from "./people.js";
import { shared } from "./shared-read.js";
import type { BuddyDb } from "./tx.js";

const REACTIONS_SHOWN = 200;

/** The main conversation: without thread replies, unless the thread begins before this person joined and they could not open it. */
function pageWhere(access: BuddyAccess, seq: Prisma.IntFilter = {}): Prisma.BuddyMessageWhereInput {
  return { chatId: access.chat.id, AND: [{ seq: visibleSeqs(access) }, { seq }, { OR: [{ threadSeq: null }, { threadSeq: { lte: access.member.fromSeq } }] }] };
}

/** One row more than asked for tells whether there are more. */
async function take(where: Prisma.BuddyMessageWhereInput, order: "asc" | "desc", limit: number): Promise<{ rows: MessageRow[]; more: boolean }> {
  const rows = await prisma.buddyMessage.findMany({ where, orderBy: { seq: order }, take: limit + 1, select: MESSAGE_SELECT });
  const kept = rows.slice(0, limit);
  return { rows: order === "desc" ? kept.reverse() : kept, more: rows.length > limit };
}

export async function getMessages(caller: BuddyCaller, chatId: number, query: unknown): Promise<BuddyMessagesPage> {
  const { before, after, around, limit } = buddyMessagesQuery.parse(query);
  const access = await openChat(prisma, caller, chatId);
  const older = (seq: Prisma.IntFilter, n: number) => take(pageWhere(access, seq), "desc", n);
  const newer = (seq: Prisma.IntFilter, n: number) => take(pageWhere(access, seq), "asc", n);
  let page: { rows: MessageRow[]; olderMore: boolean; newerMore: boolean };
  if (around !== undefined) {
    const half = Math.ceil(limit / 2);
    const [left, right] = await Promise.all([older({ lte: around }, half), newer({ gt: around }, limit - half)]);
    page = { rows: [...left.rows, ...right.rows], olderMore: left.more, newerMore: right.more };
  } else if (after !== undefined) {
    const { rows, more } = await newer({ gt: after }, limit);
    page = { rows, olderMore: after > access.member.fromSeq, newerMore: more };
  } else {
    const read = () => older(before === undefined ? {} : { lt: before }, limit);
    const { rows, more } = await (before === undefined ? shared(rowsKey(caller, access, `page ${limit}`), read, (kept) => bytesOf(kept.rows)) : read());
    page = { rows, olderMore: more, newerMore: before !== undefined };
  }
  const { rows, ...more } = page;
  return { ...(await viewMessages(caller, access, rows)), ...more, changeSeq: changesKnown(access) };
}

/** Of rows in memory: the texts, and about this much for everything else in a row. */
const ROW_BYTES = 1_000;
const bytesOf = (rows: readonly MessageRow[]): number => rows.reduce((sum, row) => sum + ROW_BYTES + (row.bodyEnc?.byteLength ?? 0), 0);

/** The chat's change number as it was read before the messages: whatever comes after it is asked for again, never missed. Somebody
 *  who left does not learn how much happened since. */
const changesKnown = ({ chat, active }: BuddyAccess): number => (active ? chat.lastChangeSeq : 0);

export async function getChanges(caller: BuddyCaller, chatId: number, query: unknown): Promise<BuddyChangesPage> {
  const { after, limit } = buddyAfterQuery.parse(query);
  return changesIn(caller, await openChat(prisma, caller, chatId), after, limit);
}

/** What changed in one chat after a change number, for somebody whose access was just read. For somebody who left it ends where they
 *  left. Pages of /messages show them what was deleted since. */
export async function changesIn(caller: BuddyCaller, access: BuddyAccess, after: number, limit: number): Promise<BuddyChangesPage> {
  const rows = await shared(rowsKey(caller, access, `changes ${after} ${limit}`), () =>
    prisma.buddyMessage.findMany({ where: { chatId: access.chat.id, changeSeq: { gt: after, ...knownChanges(access) }, seq: visibleSeqs(access) }, orderBy: [{ changeSeq: "asc" }, { seq: "asc" }], take: limit + 1, select: MESSAGE_SELECT }),
    bytesOf
  );
  // One change can touch two messages (a reply and the first message of its thread). They are never split between two pages.
  const next = rows[limit]?.changeSeq;
  const kept = next === undefined ? rows : rows.slice(0, limit).filter((row) => row.changeSeq !== next);
  const last = kept.at(-1)?.changeSeq ?? after;
  return { ...(await viewMessages(caller, access, kept)), more: next !== undefined, changeSeq: next === undefined ? Math.max(last, changesKnown(access)) : last };
}

/** One message this person may see. */
export async function findMessage(db: BuddyDb, access: BuddyAccess, seq: number): Promise<MessageRow> {
  const row = maySee(access, seq) ? await db.buddyMessage.findUnique({ where: { chatId_seq: { chatId: access.chat.id, seq } }, select: MESSAGE_SELECT }) : null;
  if (!row) throw messageNotFound();
  return row;
}

export async function getThread(caller: BuddyCaller, chatId: number, seq: number, query: unknown): Promise<BuddyThreadPage> {
  const { after, limit } = buddyAfterQuery.parse(query);
  const access = await openChat(prisma, caller, chatId);
  const root = await findMessage(prisma, access, seq);
  if (root.threadSeq !== null) throw messageNotFound();
  const { rows, more } = await take({ chatId, threadSeq: seq, AND: [{ seq: visibleSeqs(access) }, { seq: { gt: after } }] }, "asc", limit);
  const { messages, people } = await viewMessages(caller, access, [root, ...rows]);
  return { root: messages[0], messages: messages.slice(1), people, more };
}

export async function getReactions(caller: BuddyCaller, chatId: number, seq: number): Promise<BuddyReactionPeople> {
  const access = await openChat(prisma, caller, chatId);
  await findMessage(prisma, access, seq);
  const reactions = await prisma.buddyReaction.findMany({ where: { chatId, seq, changeSeq: knownChanges(access) }, orderBy: [{ createdAt: "asc" }, { userId: "asc" }], take: REACTIONS_SHOWN, select: { emoji: true, userId: true } });
  return { reactions, people: await namePeople(caller.orgId, reactions.map((r) => r.userId)) };
}

/** A message after it was changed, as the person who changed it sees it. */
export async function answerWith(caller: BuddyCaller, chatId: number, seq: number): Promise<BuddyMessageAnswer> {
  const access = await openChat(prisma, caller, chatId);
  const { messages, people } = await viewMessages(caller, access, [await findMessage(prisma, access, seq)]);
  return { message: messages[0], people };
}
