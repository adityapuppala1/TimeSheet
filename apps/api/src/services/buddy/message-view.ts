/**
 * Stored messages as one person sees them. The caller has already kept to the messages they may see (access.ts).
 *
 * SOMEBODY WHO LEFT sees each message as it was then, as far as that is still known: only the newest text is stored, so one that was
 * edited later is left out, here, in quotes and in previews. Later reactions are not counted, and their people not named.
 */
import type { Prisma } from "@prisma/client";
import type { BuddyFileNote, BuddyFileView, BuddyMessageView, BuddyPersonView, BuddyReactionView, BuddyStickerId, BuddySystemNote } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { isGroup, knownChanges, knowsChange, lastKnownChange, maySee, visibleSeqs, type BuddyAccess } from "./access.js";
import { buddyPlainText, mentions } from "./body.js";
import { blockedBy } from "./direct.js";
import { filesOf } from "./files/rows.js";
import { splitFileNotes } from "./files/trailer.js";
import type { BuddyCaller } from "./gate.js";
import { chatCipher, messageItem, readNote, type ChatCipher } from "./keys.js";
import { namePeople } from "./people.js";
import { hidersOfReads, showsReads } from "./privacy.js";
import { sameMoment, shared } from "./shared-read.js";

export const MESSAGE_SELECT = {
  chatId: true,
  seq: true,
  id: true,
  senderId: true,
  clientId: true,
  kind: true,
  bodyEnc: true,
  replyToSeq: true,
  threadSeq: true,
  sentAt: true,
  editedAt: true,
  deletedAt: true,
  deletedById: true,
  changeSeq: true,
  editChangeSeq: true
} as const satisfies Prisma.BuddyMessageSelect;
export type MessageRow = Prisma.BuddyMessageGetPayload<{ select: typeof MESSAGE_SELECT }>;

const QUOTE_LETTERS = 140;

/**
 * People who see the same messages of a chat, asked for at the same moment: what the live stream causes in every open window. After
 * each person's own access was read, one read of the rows serves them all. The key holds everything the rows depend on: which part of
 * the chat they may see, and the chat's change number, so nobody gets rows from before a change they were told of.
 */
export const rowsKey = (caller: BuddyCaller, { chat, member, active }: BuddyAccess, what: string): string => [caller.orgId, chat.id, chat.lastChangeSeq, member.fromSeq, active ? "in" : `${member.toSeq} ${member.toChangeSeq}`, what].join(" ");

export interface OpenedMessage {
  html: string | null;
  system: BuddySystemNote | null;
  /** There is a stored text, and it does not open. */
  unreadable: boolean;
  /** Kind and name of its files. */
  files: BuddyFileNote[];
  /** It is this one, and `html` says its name. */
  sticker?: BuddyStickerId;
}
const NO_FILES: BuddyFileNote[] = [];
export function openMessage(cipher: ChatCipher, row: Pick<MessageRow, "seq" | "id" | "kind" | "bodyEnc" | "deletedAt">): OpenedMessage {
  if (row.deletedAt !== null) return { html: null, system: null, unreadable: false, files: NO_FILES };
  const text = cipher.tryOpen(row.bodyEnc, messageItem(row.seq, row.id), "body");
  if (row.kind !== "SYSTEM") return text === null ? { html: null, system: null, unreadable: true, files: NO_FILES } : { ...splitFileNotes(text), system: null, unreadable: false };
  const system = readNote(text);
  return { html: null, system, unreadable: system === null, files: NO_FILES };
}
/** The same for one person: without a text that was edited after they left. */
export function openFor(access: BuddyAccess, cipher: ChatCipher, row: MessageRow): OpenedMessage & { editedLater: boolean } {
  const editedLater = row.deletedAt === null && !knowsChange(access, row.editChangeSeq);
  return { ...(editedLater ? { html: null, system: null, unreadable: true, files: NO_FILES } : openMessage(cipher, row)), editedLater };
}
export const peopleInNote = (note: BuddySystemNote | null): string[] => (note === null ? [] : [...("byId" in note ? [note.byId] : []), ...("userIds" in note ? note.userIds : [])]);

/**
 * How often a message got which reaction, and the replies in its thread, are the same for everybody who sees the same part of the chat, and
 * everybody asks at the same moment. The key holds what the numbers depend on: the messages, what of the chat this person may see, and the
 * chat's change number, which every reaction and every reply moves on. What is this person's own is asked for each.
 */
const viewKey = (caller: BuddyCaller, access: BuddyAccess, what: string, seqs: readonly number[]): string => `${rowsKey(caller, access, what)} ${seqs.join(",")}`;
const GROUP_BYTES = 200;
const bytesOfGroups = (groups: readonly unknown[]): number => 100 + groups.length * GROUP_BYTES;

async function reactionsOf(caller: BuddyCaller, access: BuddyAccess, seqs: number[]): Promise<Map<number, BuddyReactionView[]>> {
  const where = { chatId: access.chat.id, seq: { in: seqs }, changeSeq: knownChanges(access) };
  const groups = await shared(viewKey(caller, access, "reactions", seqs), () => prisma.buddyReaction.groupBy({ by: ["seq", "emoji"], where, _count: { _all: true }, _min: { createdAt: true } }), bytesOfGroups);
  if (groups.length === 0) return new Map();
  const mine = await prisma.buddyReaction.findMany({ where: { ...where, userId: caller.id }, select: { seq: true, emoji: true } });
  const own = new Set(mine.map((r) => `${r.seq} ${r.emoji}`));
  const found = new Map<number, BuddyReactionView[]>();
  for (const g of [...groups].sort((a, b) => a._min.createdAt!.getTime() - b._min.createdAt!.getTime())) {
    found.set(g.seq, [...(found.get(g.seq) ?? []), { emoji: g.emoji, count: g._count._all, mine: own.has(`${g.seq} ${g.emoji}`) }]);
  }
  return found;
}

type ThreadSummary = NonNullable<BuddyMessageView["thread"]>;
/** Two questions for the whole page, the second only when there is a thread in it. */
async function threadsOf(caller: BuddyCaller, access: BuddyAccess, seqs: number[]): Promise<Map<number, ThreadSummary>> {
  const read = () => prisma.buddyMessage.groupBy({ by: ["threadSeq"], where: { chatId: access.chat.id, threadSeq: { in: seqs }, seq: visibleSeqs(access), deletedAt: null }, _count: { _all: true }, _max: { sentAt: true, seq: true } });
  const groups = await shared(viewKey(caller, access, "threads", seqs), read, bytesOfGroups);
  if (groups.length === 0) return new Map();
  const own = await prisma.buddyMessage.findMany({ where: { chatId: access.chat.id, seq: { in: groups.map((g) => g._max.seq!) }, senderId: caller.id }, select: { seq: true } });
  const mine = new Set(own.map((row) => row.seq));
  return new Map(groups.map((g) => [g.threadSeq!, { count: g._count._all, lastAt: g._max.sentAt!.toISOString(), lastSeq: g._max.seq!, lastMine: mine.has(g._max.seq!) }]));
}

/** How many others have read each own message. Asked only when there is one and receipts are on. Whoever hides what they have read is not counted, and
 *  gets no numbers (privacy.ts). */
async function readersOf(caller: BuddyCaller, access: BuddyAccess, rows: readonly MessageRow[]): Promise<((seq: number) => number) | null> {
  if (!caller.settings.readReceipts || !access.active || !rows.some((row) => row.senderId === caller.id)) return null;
  const chatId = access.chat.id;
  const marks = await sameMoment(`marks ${caller.orgId} ${chatId}`, () => prisma.buddyChatMember.findMany({ where: { chatId, leftAt: null }, select: { userId: true, fromSeq: true, lastReadSeq: true } }));
  const hidden = await hidersOfReads([caller.id, ...marks.map((mark) => mark.userId)]);
  if (hidden.has(caller.id)) return null;
  const others = marks.filter((mark) => mark.userId !== caller.id && !hidden.has(mark.userId));
  // Whoever joined later begins with everything before that counted as read, and never saw it.
  return (seq) => others.filter((other) => other.fromSeq < seq && other.lastReadSeq >= seq).length;
}

const pinnedOf = async (access: BuddyAccess, seqs: number[]): Promise<Set<number>> =>
  new Set((await prisma.buddyPin.findMany({ where: { chatId: access.chat.id, seq: { in: seqs }, changeSeq: knownChanges(access) }, select: { seq: true } })).map((pin) => pin.seq));

const noneYet = async (caller: BuddyCaller) => ((await showsReads(caller)) ? () => 0 : null);

/** `justSent`: by this person, a moment ago. Nobody has reacted, answered or read yet, so none of that is asked. */
export async function viewMessages(caller: BuddyCaller, access: BuddyAccess, rows: readonly MessageRow[], justSent = false): Promise<{ messages: BuddyMessageView[]; people: BuddyPersonView[] }> {
  if (rows.length === 0) return { messages: [], people: [] };
  const { chat } = access;
  const cipher = chatCipher(caller, chat);
  const seqs = rows.map((row) => row.seq);
  const quotedSeqs = [...new Set(rows.map((row) => row.replyToSeq).filter((seq): seq is number => seq !== null && maySee(access, seq)))];
  const quotedRows = quotedSeqs.length > 0 ? await prisma.buddyMessage.findMany({ where: { chatId: chat.id, seq: { in: quotedSeqs }, deletedAt: null }, select: MESSAGE_SELECT }) : [];
  const [reactions, threads, readers, pinned, folded] = await Promise.all([
    justSent ? new Map<number, BuddyReactionView[]>() : reactionsOf(caller, access, seqs),
    justSent ? new Map<number, ThreadSummary>() : threadsOf(caller, access, seqs),
    justSent ? noneYet(caller) : readersOf(caller, access, rows),
    justSent ? new Set<number>() : pinnedOf(access, seqs),
    isGroup(access) ? blockedBy(caller.id, [...rows, ...quotedRows].map((row) => row.senderId)) : new Set<string>()
  ]);

  const opened = new Map(rows.map((row) => [row.seq, openFor(access, cipher, row)]));
  // Asked only when there is a file on the page.
  const files = await filesOf(cipher, chat.id, seqs.filter((seq) => opened.get(seq)!.files.length > 0));

  const quote = (seq: number): BuddyMessageView["reply"] => {
    const row = quotedRows.find((r) => r.seq === seq);
    if (!row || !knowsChange(access, row.editChangeSeq)) return { seq, gone: true, senderId: null, text: null };
    const { html, files: named } = openMessage(cipher, row);
    if (html === null || folded.has(row.senderId ?? "")) return { seq, gone: false, senderId: row.senderId, text: null };
    return { seq, gone: false, senderId: row.senderId, text: buddyPlainText(html, QUOTE_LETTERS), ...(named.length > 0 ? { files: named } : {}) };
  };
  const messages = rows.map((row): BuddyMessageView => {
    const mine = row.senderId === caller.id;
    const { html, system, unreadable, editedLater, sticker } = opened.get(row.seq)!;
    const own: BuddyFileView[] = files.get(row.seq) ?? [];
    return {
      chatId: row.chatId,
      seq: row.seq,
      id: row.id,
      clientId: mine ? row.clientId : null,
      kind: row.kind === "SYSTEM" ? "SYSTEM" : "TEXT",
      senderId: row.senderId,
      html,
      ...(own.length > 0 ? { files: own } : {}),
      ...(sticker === undefined ? {} : { sticker }),
      ...(pinned.has(row.seq) ? { pinned: true as const } : {}),
      system,
      sentAt: row.sentAt.toISOString(),
      editedAt: editedLater ? null : (row.editedAt?.toISOString() ?? null),
      deleted: row.deletedAt === null ? null : { byId: row.deletedById, at: row.deletedAt.toISOString() },
      unreadable,
      ...(editedLater ? { editedLater } : {}),
      folded: folded.has(row.senderId ?? ""),
      reply: row.replyToSeq === null || row.deletedAt !== null ? null : quote(row.replyToSeq),
      threadSeq: row.threadSeq,
      thread: threads.get(row.seq) ?? null,
      reactions: reactions.get(row.seq) ?? [],
      mentionsMe: html !== null && !mine && mentions(html, caller.id),
      readCount: mine && readers ? readers(row.seq) : null,
      changeSeq: Math.min(row.changeSeq, lastKnownChange(access) ?? row.changeSeq),
      editChangeSeq: Math.min(row.editChangeSeq, lastKnownChange(access) ?? row.editChangeSeq)
    };
  });
  const named = messages.flatMap((m) => [m.senderId, m.deleted?.byId, m.reply?.senderId, ...peopleInNote(m.system)]);
  return { messages, people: await namePeople(caller.orgId, named) };
}
