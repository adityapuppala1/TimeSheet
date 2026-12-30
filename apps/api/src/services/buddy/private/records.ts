/**
 * What Private chat keeps of a person, and for how long: old entries, "Download my data", and erasing somebody. An entry (BuddyPrivateMessage) says that something was sent, by whom and
 * when. The text is only on the devices, so nothing here can read, give out or keep it.
 *
 * AN ENTRY GOES IN TWO STEPS. First it becomes a mark: only its place in the chat, its id and when it was removed stay, and the copies that wait go in the same transaction. The inbox names
 * these ids (inbox.ts), so that every device drops its own. After 90 days the mark goes, too. A mark says nothing of who sent it or when, and can't be proven any more.
 *
 * LEGAL HOLD on either of the two people keeps the entries, and their marks (services/buddy/hold.ts). It is asked again each time, once the chat is locked.
 *
 * THE LOCKS are those of rows.ts: the chat, the person, then the rest. While a chat is locked nobody sends in it, so no copy is added behind an entry that goes.
 */
import { BUDDY_PRIVATE_LIMITS, HR_RETENTION_BLOCKER_TEXT } from "@timesheet/shared";
import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { holdDay, isPairHeld, lockPrivateUnlessHeld } from "../hold.js";
import { readBuddyStored } from "../settings.js";
import type { BuddyDb } from "../tx.js";
import { otherOf } from "./chats.js";
import { lockPerson, privateTx } from "./rows.js";

const DAY_MS = 86_400_000;
const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);
/** All that is left of an entry. `sentAt` can't be empty, and says the same as `removedAt` from then on. */
const markedAt = (now: Date) => ({ senderId: null, senderDeviceId: null, commitment: null, sentAt: now, removedAt: now });

/* ---------- Old entries, at night ---------- */

const CHATS_AT_ONCE = 200;
/** Each can have five copies of 100 KB that wait. */
const ENTRIES_AT_ONCE = 100;
const MARKS_AT_ONCE = 500;
/** People write while this runs. */
const PAUSE_MS = 20;
const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

interface NightChat {
  id: number;
  /** Its first entry is older than the workspace keeps messages. */
  old: boolean;
  /** It has marks that every device had 90 days to see. */
  marks: boolean;
  /** Both people were erased. */
  nobody: boolean;
}
/** The next chats by id. Numbers and times of a chat rise together, so one step into an index each tells whether there is something to do, however long the chat is. */
async function nextChats(after: number, before: Date | null, marksBefore: Date, today: string): Promise<{ last: number | null; work: NightChat[] }> {
  const rows = await prisma.$queryRaw<Record<"id" | "old" | "marks" | "nobody" | "held", number | bigint | null>[]>`
    SELECT c.id AS id, (SELECT m.sentAt FROM \`BuddyPrivateMessage\` m WHERE m.chatId = c.id AND m.removedAt IS NULL ORDER BY m.seq LIMIT 1) < ${before} AS old,
      EXISTS (SELECT 1 FROM \`BuddyPrivateMessage\` g WHERE g.chatId = c.id AND g.removedAt < ${marksBefore}) AS marks,
      (c.firstId IS NULL AND c.secondId IS NULL) AS nobody, ${isPairHeld(Prisma.sql`c.firstId`, Prisma.sql`c.secondId`, today)} AS held
    FROM \`BuddyPrivateChat\` c WHERE c.id > ${after} ORDER BY c.id LIMIT ${CHATS_AT_ONCE}`;
  const is = (value: number | bigint | null) => Number(value ?? 0) === 1;
  const free = rows.filter((row) => !is(row.held)).map((row) => ({ id: Number(row.id), old: is(row.old), marks: is(row.marks), nobody: is(row.nobody) }));
  return { last: rows.length === 0 ? null : Number(rows[rows.length - 1].id), work: free.filter((chat) => chat.old || chat.marks || chat.nobody) };
}

/** When the newest entry of a locked chat was sent that is still there. The times rise with the numbers. */
const newestLeft = async (tx: BuddyDb, chatId: number): Promise<Date | null> => (await tx.buddyPrivateMessage.findFirst({ where: { chatId, removedAt: null }, orderBy: { seq: "desc" }, select: { sentAt: true } }))?.sentAt ?? null;

/** The next few of one chat. Fewer than ENTRIES_AT_ONCE: that was all, or it is held since a moment ago. */
const markSome = (chatId: number, before: Date, today: string, now: Date): Promise<number> =>
  privateTx(async (tx) => {
    if (!(await lockPrivateUnlessHeld(tx, chatId, today))) return 0;
    const first = await tx.buddyPrivateMessage.findMany({ where: { chatId, removedAt: null }, orderBy: { seq: "asc" }, take: ENTRIES_AT_ONCE, select: { seq: true, sentAt: true } });
    const seq = { in: first.filter((entry) => entry.sentAt < before).map((entry) => entry.seq) };
    if (seq.in.length === 0) return 0;
    await tx.buddyPrivateMessage.updateMany({ where: { chatId, seq }, data: markedAt(now) });
    await tx.buddyPrivateItem.deleteMany({ where: { chatId, seq } });
    // Still a time from before the limit: what it stood for is gone. Otherwise it is right, and what came after it had no text.
    await tx.buddyPrivateChat.updateMany({ where: { id: chatId, lastMessageAt: { lt: before } }, data: { lastMessageAt: await newestLeft(tx, chatId) } });
    return seq.in.length;
  }, true);

const forgetSome = (chatId: number, marksBefore: Date, today: string): Promise<number> =>
  privateTx(async (tx) => ((await lockPrivateUnlessHeld(tx, chatId, today)) ? tx.$executeRaw`DELETE FROM \`BuddyPrivateMessage\` WHERE chatId = ${chatId} AND removedAt < ${marksBefore} LIMIT ${MARKS_AT_ONCE}` : 0), true);

/** Nobody is left to see it. While it has marks it stays. */
const dropChat = (id: number) => privateTx((tx) => tx.buddyPrivateChat.deleteMany({ where: { id, firstId: null, secondId: null, messages: { none: {} } } }), true);

async function inTurns(work: () => Promise<number>, atOnce: number, until: number): Promise<number> {
  let all = 0;
  while (Date.now() < until) {
    const some = await work();
    all += some;
    if (some < atOnce) break;
    await pause();
  }
  return all;
}

interface NightLimits {
  now: Date;
  today: string;
  /** Null: the workspace keeps messages without a limit. */
  before: Date | null;
  marksBefore: Date;
  until: number;
}
/** What the night does in one chat. Gives back how many entries became marks. */
async function clearChat({ id, old, marks, nobody }: NightChat, { now, today, before, marksBefore, until }: NightLimits): Promise<number> {
  const marked = old && before !== null ? await inTurns(() => markSome(id, before, today, now), ENTRIES_AT_ONCE, until) : 0;
  if (marks) await inTurns(() => forgetSome(id, marksBefore, today), MARKS_AT_ONCE, until);
  if (nobody) await dropChat(id);
  return marked;
}

/**
 * For the nightly job (upkeep.ts): what is older than the workspace keeps messages, chat by chat. Gives back how many entries became marks. SAFE TO STOP AND TO REPEAT: a chat that is done
 * has nothing left that is old, and what is left is found the next night. Without a limit in the settings only marks go.
 */
export async function clearOldEntries(now: Date, until: number): Promise<number> {
  if ((await prisma.buddyPrivateChat.findFirst({ select: { id: true } })) === null) return 0;
  const { retentionDays } = (await readBuddyStored()).settings;
  const before = retentionDays === null ? null : daysBefore(now, retentionDays);
  const [marksBefore, today] = [daysBefore(now, BUDDY_PRIVATE_LIMITS.removedDays), holdDay(now)];
  let marked = 0;
  for (let after = 0; Date.now() < until; ) {
    const { last, work } = await nextChats(after, before, marksBefore, today);
    for (const chat of work) marked += await clearChat(chat, { now, today, before, marksBefore, until });
    if (last === null) break;
    after = last;
  }
  return marked;
}

/* ---------- Download my data ---------- */

type ExportRow = Record<"chat" | "kind" | "sentAt" | "editedAt" | "text", string | null>;
const EXPORT_ENTRIES = 10_000;
const ONLY_THERE = "The text of your private messages is only on your devices. A time can also stand for something without text, such as a deletion.";

/** The person's devices, and when they sent something. Never with whom: a chat has only its number. Nor who blocked whom, or what anybody else did. */
export async function privateForExport(userId: string): Promise<{ rows: ExportRow[]; note: string | null }> {
  const [devices, sent] = await Promise.all([
    prisma.buddyPrivateDevice.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { name: true, createdAt: true, approvedAt: true, lastSeenAt: true, removedAt: true } }),
    prisma.buddyPrivateMessage.findMany({ where: { senderId: userId }, orderBy: [{ sentAt: "desc" }, { chatId: "asc" }, { seq: "desc" }], take: EXPORT_ENTRIES + 1, select: { chatId: true, sentAt: true } })
  ]);
  if (devices.length + sent.length === 0) return { rows: [], note: null };
  const at = (what: string, time: Date | null) => (time === null ? [] : [`${what} ${time.toISOString()}`]);
  const ownDevices = devices.map((device): ExportRow => {
    const times = [...at("added", device.createdAt), ...at("approved", device.approvedAt), ...at("last open", device.lastSeenAt), ...at("removed", device.removedAt)];
    return { chat: null, kind: "Your device for Private chat", sentAt: null, editedAt: null, text: [device.name, ...times].join("; ") };
  });
  const times = sent.slice(0, EXPORT_ENTRIES).reverse().map((entry): ExportRow => ({ chat: `Private chat ${entry.chatId}`, kind: "Private message", sentAt: entry.sentAt.toISOString(), editedAt: null, text: "(only on your devices)" }));
  const cut = sent.length > EXPORT_ENTRIES ? [`Only the newest ${EXPORT_ENTRIES} private messages are listed.`] : [];
  return { rows: [...times, ...ownDevices], note: [ONLY_THERE, ...cut].join(" ") };
}

/* ---------- Erasing a person ---------- */

const chatsOf = (userId: string) => ({ OR: [{ firstId: userId }, { secondId: userId }] }) satisfies Prisma.BuddyPrivateChatWhereInput;

/** Is there anything of them here? */
export async function hasPrivateTraces(db: BuddyDb, userId: string): Promise<boolean> {
  const found = await Promise.all([
    db.buddyPrivatePerson.findUnique({ where: { userId }, select: { userId: true } }),
    db.buddyPrivateDevice.findFirst({ where: { userId }, select: { id: true } }),
    db.buddyPrivateEvent.findFirst({ where: { userId }, select: { id: true } }),
    db.buddyPrivateChat.findFirst({ where: chatsOf(userId), select: { id: true } }),
    db.buddyPrivateMessage.findFirst({ where: { senderId: userId }, select: { seq: true } })
  ]);
  return found.some((row) => row !== null);
}

type LockedChat = Record<"firstId" | "secondId" | "createdById", string | null> & { id: number };
/** As it is now, not as it was before its lock: the other person may have been erased meanwhile. null: then the chat is gone, because nobody had written in it. */
async function lockedChat(tx: BuddyDb, id: number, today: string): Promise<LockedChat | null> {
  if (!(await lockPrivateUnlessHeld(tx, id, today))) throw new AppError(409, HR_RETENTION_BLOCKER_TEXT.CHAT_HELD, { code: "HR_RETENTION_BLOCKED" });
  const [chat] = await tx.$queryRaw<Omit<LockedChat, "id">[]>`SELECT firstId, secondId, createdById FROM \`BuddyPrivateChat\` WHERE id = ${id} FOR UPDATE`;
  return chat ? { ...chat, id } : null;
}

/** Of one locked chat. What the other person sent stays theirs. */
async function leaveChat(tx: BuddyDb, chat: LockedChat, userId: string, now: Date): Promise<void> {
  const chatId = chat.id;
  // Nobody ever wrote in it.
  if ((await tx.buddyPrivateChat.deleteMany({ where: { id: chatId, lastSeq: 0 } })).count > 0) return;
  // Copies of what they sent, on whichever device they wait. It has to be found by its sender, so the entries come after it.
  await tx.$executeRaw`DELETE i FROM \`BuddyPrivateItem\` i JOIN \`BuddyPrivateMessage\` m ON m.chatId = i.chatId AND m.seq = i.seq WHERE m.chatId = ${chatId} AND m.senderId = ${userId}`;
  await tx.buddyPrivateMessage.updateMany({ where: { chatId, senderId: userId }, data: markedAt(now) });
  const without = (id: string | null) => (id === userId ? null : id);
  await tx.buddyPrivateChat.update({
    where: { id: chatId },
    data: { pairKey: null, firstId: without(chat.firstId), secondId: without(chat.secondId), createdById: without(chat.createdById), lastMessageAt: await newestLeft(tx, chatId) },
    select: { id: true }
  });
}

/**
 * Part of the HR erase transaction (subject-record.ts), whose caller holds the row of the account. Everything of the person goes; of what they sent the marks stay for 90 days. Refused,
 * with all the rest of the erase, while somebody they had a private chat with is on hold.
 *
 * Gives back the other people of their chats, whom the caller tells last in the transaction, so that a device that is open drops the messages at once. Also somebody they had blocked: from
 * now on the chat is one with a former user for everybody.
 *
 * devices.ts, endPrivateDevices, is not used: it keeps the rows of the devices and writes an event about each.
 */
export async function erasePrivate(tx: BuddyDb, userId: string, now: Date): Promise<string[]> {
  const today = holdDay(now);
  const chats: LockedChat[] = [];
  for (const { id } of await tx.buddyPrivateChat.findMany({ where: chatsOf(userId), orderBy: { id: "asc" }, select: { id: true } })) {
    const chat = await lockedChat(tx, id, today);
    if (chat) chats.push(chat);
  }
  await lockPerson(tx, userId);
  for (const chat of chats) await leaveChat(tx, chat, userId, now);
  const deviceId = { in: (await tx.buddyPrivateDevice.findMany({ where: { userId }, select: { id: true } })).map((device) => device.id) };
  await tx.buddyPrivateKey.deleteMany({ where: { deviceId } });
  await tx.buddyPrivateItem.deleteMany({ where: { deviceId } });
  await tx.buddyPrivateDevice.deleteMany({ where: { userId } });
  await tx.buddyPrivateEvent.deleteMany({ where: { userId } });
  await tx.buddyPrivatePerson.deleteMany({ where: { userId } });
  return chats.map((chat) => otherOf(chat, userId)).filter((id): id is string => id !== null);
}
