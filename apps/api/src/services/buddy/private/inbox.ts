/**
 * What waits for the device of this browser: sealed copies, oldest first, until the device says of each that it has it.
 *
 * NOTHING IS EVER CONFIRMED BY A NUMBER. A device names every copy it saved, and only those go. And every round begins with the oldest one that is left. So a copy that became visible late,
 * behind one with a higher number that was read and confirmed already, is simply in the next round, which its own live event asks for. Sending keeps the order for each device
 * (send.ts); this holds also where it didn't, such as after a restore.
 *
 * A COPY THE DEVICE CAN'T OPEN YET stays, and the pages after it are read all the same with `after`, within one round.
 *
 * WHAT THE WORKSPACE REMOVED is read page by page as well, from the place where the device stopped the last time (`removedPage`), so that none of them is passed over, however many there are.
 *
 * While Private chat is STOPPED all of this goes on: what was sent to somebody they may still read.
 */
import { BUDDY_PRIVATE_LIMITS, buddyPrivateInboxQuery, buddyPrivateReceivedSchema, type BuddyPrivateCopy, type BuddyPrivateInbox, type BuddyPrivateInboxItem } from "@timesheet/shared";
import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import type { BuddyPrivateCaller } from "../gate.js";
import { activeHere } from "./chats.js";
import { keysLeft } from "./keys.js";
import { privateTx } from "./rows.js";

/** A page of the longest messages would be ten megabytes. It ends earlier then, and `more` says so. */
export const INBOX_PAGE_BYTES = 2 * 1024 * 1024;
/** An open device asks all the time. When it was last open is told in days. */
const SEEN_EVERY_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** A mark can become visible later than it says: it bears the time at which the night (5 minutes at most, upkeep.ts) or the erase began. After this long none comes any more. */
const REMOVED_SETTLED_MS = 10 * 60_000;
/** The largest number of the column. The contract lets a few more through. */
const LARGEST_ID = 9_223_372_036_854_775_807n;

/** Of somebody who was erased nothing can be opened any more, and what the workspace removed is in `removed`. */
const READABLE = Prisma.sql`m.senderId IS NOT NULL AND m.senderDeviceId IS NOT NULL AND m.commitment IS NOT NULL AND m.removedAt IS NULL`;
const WAITING = Prisma.sql`\`BuddyPrivateItem\` i JOIN \`BuddyPrivateMessage\` m ON m.chatId = i.chatId AND m.seq = i.seq`;

/** The ids of the next page, by their size, before any of the copies is read. */
async function nextPage(deviceId: string, after: bigint): Promise<{ ids: bigint[]; more: boolean }> {
  const { inboxPage } = BUDDY_PRIVATE_LIMITS;
  const rows = await prisma.$queryRaw<{ id: bigint; bytes: number | bigint }[]>`
    SELECT i.id AS id, LENGTH(i.copyEnc) AS bytes FROM ${WAITING} WHERE i.deviceId = ${deviceId} AND i.id > ${after} AND ${READABLE} ORDER BY i.id LIMIT ${inboxPage + 1}`;
  let bytes = 0;
  const fits = rows.slice(0, inboxPage).findIndex((row, n) => (bytes += Number(row.bytes)) > INBOX_PAGE_BYTES && n > 0);
  const page = rows.slice(0, fits === -1 ? inboxPage : fits);
  return { ids: page.map((row) => BigInt(row.id)), more: rows.length > page.length };
}

interface ItemRow {
  id: bigint;
  chatId: number;
  seq: number;
  silent: unknown;
  copyEnc: Uint8Array;
  messageId: string;
  senderId: string;
  senderDeviceId: string;
  commitment: Uint8Array;
  sentAt: Date;
}
const itemOf = (row: ItemRow): BuddyPrivateInboxItem => ({
  id: String(row.id),
  chatId: Number(row.chatId),
  seq: Number(row.seq),
  messageId: row.messageId,
  senderId: row.senderId,
  senderDeviceId: row.senderDeviceId,
  commitment: Buffer.from(row.commitment).toString("base64").replace("=", ""),
  silent: Number(row.silent) === 1,
  sentAt: row.sentAt.toISOString(),
  // Checked when it was stored (send.ts).
  copy: JSON.parse(Buffer.from(row.copyEnc).toString("utf8")) as BuddyPrivateCopy
});
async function readItems(deviceId: string, ids: readonly bigint[]): Promise<BuddyPrivateInboxItem[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.$queryRaw<ItemRow[]>`
    SELECT i.id AS id, i.chatId AS chatId, i.seq AS seq, i.silent AS silent, i.copyEnc AS copyEnc, m.id AS messageId, m.senderId AS senderId, m.senderDeviceId AS senderDeviceId, m.commitment AS commitment, m.sentAt AS sentAt
    FROM ${WAITING} WHERE i.deviceId = ${deviceId} AND i.id IN (${Prisma.join([...ids])}) AND ${READABLE} ORDER BY i.id`;
  return rows.map(itemOf);
}

type Removed = Pick<BuddyPrivateInbox, "removed" | "removedNext" | "removedFrom">;
/** A place in the order of `removedPage`: when, and then the chat and the number, because many are removed in the same moment. */
interface Place {
  at: Date;
  chatId: number;
  seq: number;
}
const placeText = ({ at, chatId, seq }: Place) => `${at.getTime()}-${chatId}-${seq}`;
const placeOf = (text: string): Place => {
  const [at, chatId, seq] = text.split("-").map(Number);
  return { at: new Date(at), chatId, seq };
};
const earlier = (a: Place, b: Place) => (a.at < b.at ? a : b);

/** Messages the workspace removed, in any chat of this person, from the first to the last. */
async function removedPage(me: string, after: string | undefined, now: Date): Promise<Removed> {
  const oldest: Place = { at: new Date(now.getTime() - BUDDY_PRIVATE_LIMITS.removedDays * DAY_MS), chatId: 0, seq: 0 };
  const settled: Place = { at: new Date(now.getTime() - REMOVED_SETTLED_MS), chatId: 0, seq: 0 };
  const given = after === undefined ? oldest : placeOf(after);
  const { at, chatId, seq } = given.at < oldest.at ? oldest : given;
  const chats = (await prisma.buddyPrivateChat.findMany({ where: { OR: [{ firstId: me }, { secondId: me }] }, select: { id: true } })).map((chat) => chat.id);
  const rows =
    chats.length === 0
      ? []
      : await prisma.buddyPrivateMessage.findMany({
          where: { chatId: { in: chats }, removedAt: { gte: at }, OR: [{ removedAt: { gt: at } }, { chatId: { gt: chatId } }, { chatId, seq: { gt: seq } }] },
          orderBy: [{ removedAt: "asc" }, { chatId: "asc" }, { seq: "asc" }],
          take: BUDDY_PRIVATE_LIMITS.removedPage + 1,
          select: { chatId: true, seq: true, id: true, removedAt: true }
        });
  const page = rows.slice(0, BUDDY_PRIVATE_LIMITS.removedPage);
  const last = page.at(-1);
  const next = rows.length > page.length && last ? { at: last.removedAt!, chatId: last.chatId, seq: last.seq } : null;
  return { removed: page.map((row) => ({ chatId: row.chatId, messageId: row.id })), removedNext: next && placeText(next), removedFrom: placeText(next ? earlier(next, settled) : settled) };
}

/** Asked first without a lock: whoever sends to this device holds its row, and reading must not wait for them. */
async function noteSeen(deviceId: string, now: Date): Promise<void> {
  const long = { id: deviceId, state: "ACTIVE", lastSeenAt: { lt: new Date(now.getTime() - SEEN_EVERY_MS) } };
  if ((await prisma.buddyPrivateDevice.count({ where: long })) > 0) await privateTx((tx) => tx.buddyPrivateDevice.updateMany({ where: long, data: { lastSeenAt: now } }), true);
}

/** GET /inbox. What was removed comes with the first page of a round, and then as far as the device asks for more. */
export async function readInbox(me: BuddyPrivateCaller, query: unknown): Promise<BuddyPrivateInbox> {
  const { after, removedAfter } = buddyPrivateInboxQuery.parse(query);
  const deviceId = await activeHere(me);
  const now = new Date();
  const from = BigInt(after ?? 0);
  const { ids, more } = from >= LARGEST_ID ? { ids: [], more: false } : await nextPage(deviceId, from);
  const [items, keys, removed] = await Promise.all([
    readItems(deviceId, ids),
    keysLeft(prisma, deviceId),
    after === undefined || removedAfter !== undefined ? removedPage(me.id, removedAfter, now) : ({ removed: [], removedNext: null, removedFrom: null } satisfies Removed),
    noteSeen(deviceId, now)
  ]);
  return { items, more, keys, ...removed };
}

/** POST /inbox/received. Only copies of this device go, whatever else is named. */
export async function confirmReceived(me: BuddyPrivateCaller, body: unknown): Promise<void> {
  const ids = buddyPrivateReceivedSchema.parse(body).ids.map(BigInt).filter((id) => id <= LARGEST_ID);
  const deviceId = await activeHere(me);
  if (ids.length > 0) await privateTx((tx) => tx.buddyPrivateItem.deleteMany({ where: { deviceId, id: { in: ids } } }), true);
}

/** For GET /state: is there something to open here? Not what came without text, and not what this person wrote on another device. */
export async function somethingWaits(me: string, deviceId: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<unknown[]>`
    SELECT i.id AS id FROM \`BuddyPrivateItem\` i LEFT JOIN \`BuddyPrivateMessage\` m ON m.chatId = i.chatId AND m.seq = i.seq
    WHERE i.deviceId = ${deviceId} AND i.silent = false AND m.removedAt IS NULL AND (m.senderId IS NULL OR m.senderId <> ${me}) LIMIT 1`;
  return rows.length > 0;
}
