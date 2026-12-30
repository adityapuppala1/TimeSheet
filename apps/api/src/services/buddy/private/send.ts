/**
 * Sending in Private chat: the sealed copies of one message, one for each device, are stored in one transaction. The server can't open them.
 *
 * EVERYTHING IS ASKED AGAIN UNDER THE LOCKS (rows.ts): that Private chat still runs, both accounts, the block and the contact rule, that the sending device is active and the one of this
 * browser, and that the devices named are exactly the ones both people have. Whoever changes a device holds its person, and so does this. So a message is stored either before a
 * device was removed, and its copy goes with the device, or after it, and then it is refused.
 *
 * THE COPIES OF ONE DEVICE BECOME VISIBLE IN THE ORDER OF THEIR IDS, for the same reason: whoever stores one holds the person of the device until it is committed. The library needs that
 * order (plan, section 6). The inbox does not rely on it (inbox.ts).
 *
 * THE SAME `id` AGAIN gives the first answer, before anything else is asked: the browser sends the same request until it hears one, and by then somebody may have another device.
 *
 * A DEVICE THAT IS FULL, or was not opened for as long as a copy waits, gets nothing, and holds nobody up: the browser is told its name and leaves it out. When the other person
 * has no other device, nothing is stored. One chat fills only its share of a device, so that nobody can keep the others' messages away. The answer is the same in all three cases,
 * because it would tell about messages of others.
 *
 * A BLOCK IS NEVER TOLD. Whoever was blocked gets the answer for somebody who has no device: the chat list says nothing about a block (chats.ts), so any other answer would.
 *
 * NOTHING OF A MESSAGE IS LOGGED.
 */
import { BUDDY_PRIVATE_CODES, BUDDY_PRIVATE_LIMITS, buddyPrivateSendSchema, type BuddyPrivateDevicesChanged, type BuddyPrivateSend, type BuddyPrivateSent, type BuddySendBlock } from "@timesheet/shared";
import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { isUniqueViolation } from "../../../utils/unique-index.js";
import { tellPush } from "../../push/hook.js";
import { lockActor } from "../../sign-in-people.js";
import { BLOCK_MESSAGES } from "../access.js";
import { pairBlock, pairStates } from "../direct.js";
import { assertPrivateRuns, privateNotFound, type BuddyPrivateCaller } from "../gate.js";
import { countPrivateMessage } from "../limits.js";
import { inLine } from "../line.js";
import { mayUseWhere } from "../people.js";
import { readBuddyStored } from "../settings.js";
import { blob, type BuddyDb } from "../tx.js";
import { activeHere, lockPrivateChat, otherOf, privateChatOf } from "./chats.js";
import { tellPrivate } from "./events.js";
import { privateModeOf, privateRoom } from "./mode.js";
import { browserOf, lockDevices, lockPerson, noDevice, privateTx, wrongKeys, type DeviceRow } from "./rows.js";
import { storedDeviceKeys } from "./signed.js";

const DAY_MS = 86_400_000;

/* ---------- The same message again ---------- */

interface Outgoing {
  chatId: number;
  /** The device of this browser. */
  here: string;
  message: BuddyPrivateSend;
  /** 32 bytes. */
  commitment: Buffer;
}
const answerOf = (row: { id: string; chatId: number; seq: number; sentAt: Date }): BuddyPrivateSent => ({ id: row.id, chatId: row.chatId, seq: row.seq, sentAt: row.sentAt.toISOString() });

/** The first answer, when this very message was stored before. An id that belongs to anything else is refused like everything one may not know: it could be somebody else's. */
async function sentBefore(db: BuddyDb, me: Pick<BuddyPrivateCaller, "id">, { chatId, here, message, commitment }: Outgoing): Promise<BuddyPrivateSent | null> {
  const row = await db.buddyPrivateMessage.findUnique({ where: { id: message.id }, select: { id: true, chatId: true, seq: true, senderId: true, senderDeviceId: true, commitment: true, sentAt: true } });
  if (!row) return null;
  // The commitment stands for the whole text, its kind included. The copies may be others: the browser can have sealed them again.
  const same = row.id === message.id && row.chatId === chatId && row.senderId === me.id && row.senderDeviceId === here && row.commitment !== null && commitment.equals(row.commitment);
  if (!same) throw privateNotFound();
  return answerOf(row);
}

/* ---------- May it be sent ---------- */

/** What the door asked (gate.ts), once more: the switch or the trial may have ended since. Gives back the settings as they are now. */
async function assertStillRuns(tx: BuddyDb) {
  const { settings } = await readBuddyStored(tx);
  // The plan and the roles are read elsewhere, just before this transaction. The sender has a device, or did not get here.
  const { mode, reason } = await privateModeOf({ room: await privateRoom(tx), inPlan: true, switchedOn: settings.enabled && settings.privateChats, refused: false }, () => Promise.resolve(true));
  if (mode === "OFF") throw privateNotFound();
  assertPrivateRuns({ mode, reason });
  return settings;
}

const refused = (block: BuddySendBlock) => new AppError(403, BLOCK_MESSAGES[block], { code: BUDDY_PRIVATE_CODES.BLOCKED, details: { block } });

/** `may`: who may use Private chat, asked for before the transaction. Both accounts are locked (lockActor), and whoever stores a block locks them too (contacts.ts).
 *  Gives back whether the other person blocked this one, which is all that can still be in the way. */
async function assertMayWriteTo(tx: BuddyDb, me: BuddyPrivateCaller, other: string, buddiesOnly: boolean, may: Prisma.UserWhereInput): Promise<boolean> {
  const able = await tx.user.findMany({ where: { AND: [{ id: { in: [me.id, other] } }, may] }, select: { id: true } });
  if (!able.some((user) => user.id === me.id)) throw privateNotFound();
  const pair = await pairStates(tx, me.id, other);
  const block = pairBlock(pair, buddiesOnly, able.some((user) => user.id === other), true);
  if (block !== null) throw refused(block);
  return pair.theirs === "BLOCKED";
}

/* ---------- Which devices ---------- */

type Owned = DeviceRow & { userId: string };

/** Locks both people, then their devices, each by the order of the ids. Gives back the active ones. */
async function activeDevices(tx: BuddyDb, people: readonly string[]): Promise<Owned[]> {
  const inOrder = [...people].sort((a, b) => (a < b ? -1 : 1));
  for (const userId of inOrder) await lockPerson(tx, userId);
  const all: Owned[] = [];
  for (const userId of inOrder) all.push(...(await lockDevices(tx, userId)).filter((device) => device.state === "ACTIVE").map((device) => ({ ...device, userId })));
  return all;
}

/** Of these locked devices, the ones that can't take another copy from this chat. Copies are only added while the person is locked, so none gets full in between. */
async function fullAmong(tx: BuddyDb, chatId: number, devices: readonly Owned[], now: Date): Promise<Set<string>> {
  if (devices.length === 0) return new Set();
  const closedSince = new Date(now.getTime() - BUDDY_PRIVATE_LIMITS.waitingCopiesDays * DAY_MS);
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT d.id AS id FROM \`BuddyPrivateDevice\` d WHERE d.id IN (${Prisma.join(devices.map((device) => device.id))})
      AND (d.lastSeenAt <= ${closedSince} OR (SELECT COUNT(*) >= ${BUDDY_PRIVATE_LIMITS.waitingCopiesMax} OR COALESCE(SUM(i.chatId = ${chatId}), 0) >= ${BUDDY_PRIVATE_LIMITS.waitingCopiesPerChat}
        FROM \`BuddyPrivateItem\` i WHERE i.deviceId = d.id))`;
  return new Set(rows.map((row) => row.id));
}

const CHANGED = "The devices in this chat have changed. Try again.";
const NOT_SET_UP = "This person has not set up Private chat, so your message was not sent.";
/** True for a device that was closed for a month, for one that is full, and for one where this chat has used up its share. */
const ALL_CLOSED = "This person has to open Private chat before another message from you can reach them. Yours was not sent.";
function devicesChanged(devices: readonly Owned[], full: ReadonlySet<string>, other: string): AppError {
  const theirs = devices.filter((device) => device.userId === other);
  const open = theirs.some((device) => !full.has(device.id));
  const details: BuddyPrivateDevicesChanged = { devices: devices.map((device) => ({ userId: device.userId, deviceId: device.id })), full: [...full] };
  const closed = theirs.length === 0 ? NOT_SET_UP : ALL_CLOSED;
  return new AppError(409, open ? CHANGED : closed, { code: BUDDY_PRIVATE_CODES.DEVICES, details: { ...details } });
}

/** Exactly the devices there are: a copy for each that can take one, and `leftOut` for each that can't. */
async function assertAllNamed(tx: BuddyDb, chatId: number, devices: readonly Owned[], other: string, message: BuddyPrivateSend, now: Date): Promise<void> {
  const full = await fullAmong(tx, chatId, devices, now);
  const [open, copies, leftOut] = [devices.filter((device) => !full.has(device.id)), new Set(message.copies.map((copy) => copy.deviceId)), new Set(message.leftOut)];
  const exact = copies.size === open.length && open.every((device) => copies.has(device.id)) && leftOut.size === full.size && [...full].every((id) => leftOut.has(id));
  if (!exact || !open.some((device) => device.userId === other)) throw devicesChanged(devices, full, other);
}

const encryptionKey = (device: Pick<DeviceRow, "id" | "deviceKeys">): string | null => (device.deviceKeys === null ? null : storedDeviceKeys(device.deviceKeys).keys[`curve25519:${device.id}`]);
/** Each copy names the key it comes from and the one it is for. One with others could never be opened, and would lie in the other person's inbox for a month. */
function assertRightKeys(from: DeviceRow, devices: readonly Owned[], { copies }: BuddyPrivateSend): void {
  const own = encryptionKey(from);
  const fits = copies.every(({ deviceId, copy }) => {
    const device = devices.find((one) => one.id === deviceId);
    return copy.sender_key === own && device !== undefined && Object.keys(copy.ciphertext)[0] === encryptionKey(device);
  });
  if (!fits) throw wrongKeys("These copies were not made by this device for those devices.");
}

/* ---------- Storing ---------- */

interface Stored {
  sent: BuddyPrivateSent;
  /** Whom it is for, when it is new. */
  newFor: string | null;
}

async function store(tx: BuddyDb, me: BuddyPrivateCaller, out: Outgoing, may: Prisma.UserWhereInput, expected: string | null): Promise<Stored> {
  const { chatId, here, message, commitment } = out;
  await lockActor(tx, { id: me.id, sessionId: me.sessionId }, [], expected === null ? [] : [expected]);
  const chat = await lockPrivateChat(tx, me, chatId);
  const first = await sentBefore(tx, me, out);
  if (first) return { sent: first, newFor: null };
  const settings = await assertStillRuns(tx);
  const other = otherOf(chat, me.id);
  // Erased, before this or just now.
  if (other === null) throw refused("PERSON_UNAVAILABLE");
  const blocked = await assertMayWriteTo(tx, me, other, settings.whoCanMessage === "BUDDIES", may);

  const browserId = await browserOf(tx, me);
  const devices = await activeDevices(tx, [me.id, other]);
  const from = devices.find((device) => device.id === here && device.userId === me.id && device.browserId === browserId);
  if (!from) throw noDevice();
  // Without the other person's, nothing is stored: assertAllNamed says that they have not set it up.
  const others = devices.filter((device) => device !== from && !(blocked && device.userId === other));
  // After the locks: the times of a chat rise with its numbers.
  const sentAt = new Date();
  await assertAllNamed(tx, chatId, others, other, message, sentAt);
  assertRightKeys(from, others, message);

  const seq = chat.lastSeq + 1;
  const row = { chatId, seq, id: message.id, senderId: me.id, senderDeviceId: here, commitment: blob(commitment), sentAt };
  await tx.buddyPrivateMessage.createMany({ data: [row] });
  await tx.buddyPrivateItem.createMany({ data: message.copies.map(({ deviceId, copy }) => ({ deviceId, chatId, seq, silent: message.silent, copyEnc: blob(Buffer.from(JSON.stringify(copy), "utf8")), createdAt: sentAt })) });
  // Something without text does not move the chat up in the list. With the first message the chat is there for both.
  await tx.buddyPrivateChat.updateMany({ where: { id: chatId }, data: { lastSeq: seq, joinedAt: chat.joinedAt ?? sentAt, ...(message.silent ? {} : { lastMessageAt: sentAt }) } });
  await tellPrivate(tx, others.filter((device) => message.copies.some((copy) => copy.deviceId === device.id)).map((device) => device.userId));
  return { sent: answerOf(row), newFor: other };
}

/** POST /chats/:chatId/messages */
export async function sendPrivate(me: BuddyPrivateCaller, chatId: number, body: unknown): Promise<BuddyPrivateSent> {
  const message = buddyPrivateSendSchema.parse(body);
  const chat = await privateChatOf(prisma, me, chatId);
  const out: Outgoing = { chatId, here: await activeHere(me), message, commitment: Buffer.from(message.commitment, "base64") };
  const first = await sentBefore(prisma, me, out);
  if (first) return first;
  // Both read through `prisma`, and the limit has a transaction of its own.
  const may = { AND: await Promise.all([mayUseWhere(), mayUseWhere("buddy.private")]) };
  await countPrivateMessage(me);
  // One by one on this server, before a connection is taken (line.ts).
  const { sent, newFor } = await inLine(`private:${me.orgId}:${chatId}`, () => privateTx((tx) => store(tx, me, out, may, otherOf(chat, me.id)))).catch(async (error: unknown): Promise<Stored> => {
    // The same id at the same moment in another chat: the table takes each once.
    const other = isUniqueViolation(error) ? await sentBefore(prisma, me, out) : null;
    if (!other) throw error;
    return { sent: other, newFor: null };
  });
  if (newFor !== null && !message.silent) tellPush({ kind: "private", userId: newFor, senderId: me.id });
  return sent;
}
