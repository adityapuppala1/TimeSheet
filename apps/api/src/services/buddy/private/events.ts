/**
 * What changed about somebody's devices (BuddyPrivateEvent), for themselves and for whoever has a private chat with them, and the live event `private` that says:
 * ask again. It never says what, or which chat.
 */
import { createHash } from "node:crypto";
import { BUDDY_PRIVATE_LIMITS, BUDDY_PRIVATE_OWN_EVENTS, type BuddyPrivateEventKind, type BuddyPrivateEvents } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { directKeyOf } from "../direct.js";
import { NO_CHAT, tell, type BuddyEventInput } from "../events.js";
import { privateNotFound, type BuddyPrivateCaller } from "../gate.js";
import type { BuddyDb } from "../tx.js";
import { sinceWhen } from "./chats.js";

export interface PrivateChange {
  what: BuddyPrivateEventKind;
  deviceName: string;
}

const CHAT = { firstId: true, secondId: true, createdById: true, createdAt: true, joinedAt: true } as const satisfies Prisma.BuddyPrivateChatSelect;
/** Everybody who has a private chat with this person, but not whoever was never told of one, and nobody they blocked: to those the person looks like somebody without devices, and nothing changes about that. */
async function contactsOf(tx: BuddyDb, userId: string): Promise<string[]> {
  const chats = await tx.buddyPrivateChat.findMany({ where: { OR: [{ firstId: userId }, { secondId: userId }] }, select: CHAT });
  const contacts = chats.flatMap((chat) => [chat.firstId, chat.secondId].filter((id): id is string => id !== null && id !== userId && sinceWhen(chat, id) !== null));
  if (contacts.length === 0) return [];
  const blocked = new Set((await tx.buddyContact.findMany({ where: { userId, state: "BLOCKED" }, select: { otherId: true } })).map((row) => row.otherId));
  return contacts.filter((id) => !blocked.has(id));
}

const lookAgain = (userId: string): BuddyEventInput => ({ chatId: NO_CHAT, kind: "private", userId });
/** Asks the browsers of these people to look again. THE LAST STATEMENT of a transaction (services/buddy/events.ts). */
export const tellPrivate = (tx: BuddyDb, userIds: Iterable<string>): Promise<void> => tell(tx, [...new Set(userIds)].map(lookAgain));

/** For whoever stores a block (contacts.ts), to tell with the rest: what the other person hears when all devices of this one go, because that is what they are shown from now on. */
export async function newsOfBlock(tx: BuddyDb, userId: string, blocked: string): Promise<BuddyEventInput[]> {
  const chat = await tx.buddyPrivateChat.findUnique({ where: { pairKey: directKeyOf(userId, blocked) }, select: CHAT });
  if (!chat || sinceWhen(chat, blocked) === null) return [];
  return (await tx.buddyPrivateDevice.count({ where: { userId, state: "ACTIVE" } })) > 0 ? [lookAgain(blocked)] : [];
}

/** Writes the changes down and tells the person, and their contacts as far as they may know. The last statement, too. */
export async function noteChanges(tx: BuddyDb, userId: string, changes: readonly PrivateChange[], now = new Date()): Promise<void> {
  if (changes.length > 0) await tx.buddyPrivateEvent.createMany({ data: changes.map(({ what, deviceName }) => ({ userId, what, deviceName, at: now })) });
  const open = changes.some(({ what }) => !BUDDY_PRIVATE_OWN_EVENTS.includes(what));
  await tellPrivate(tx, [userId, ...(open ? await contactsOf(tx, userId) : [])]);
}

/** Did the last thing that began or ended an identity begin one? Then a new identity means that the person started again, also when nobody pressed that button:
 *  the last device was removed, or somebody reset the account. */
export async function startsAgain(tx: BuddyDb, userId: string, identityVersion: number): Promise<boolean> {
  if (identityVersion === 0) return false;
  const last = await tx.buddyPrivateEvent.findFirst({ where: { userId, what: { in: ["SET_UP", "STARTED_AGAIN"] } }, orderBy: { id: "desc" }, select: { what: true } });
  return last?.what !== "STARTED_AGAIN";
}

const FOR_CONTACTS = { what: { notIn: [...BUDDY_PRIVATE_OWN_EVENTS] } } satisfies Prisma.BuddyPrivateEventWhereInput;
type Told = Pick<Prisma.BuddyPrivateEventGetPayload<object>, "what" | "deviceName" | "at">;
const readEvents = (where: Prisma.BuddyPrivateEventWhereInput): Promise<Told[]> =>
  prisma.buddyPrivateEvent.findMany({ where, orderBy: { id: "desc" }, take: BUDDY_PRIVATE_LIMITS.eventsPage, select: { what: true, deviceName: true, at: true } });
/** A page of them. The id is made of what is shown anyway, and not the number of the row: that one goes up with every change of anybody, so a missing one would tell the events of
 *  `eventsUntil`, which have no row, from the others. Of two that are the same, the older one is the second. */
function pageOf(userId: string, events: readonly Told[]): BuddyPrivateEvents["events"] {
  const same = new Map<string, number>();
  return events.slice(0, BUDDY_PRIVATE_LIMITS.eventsPage).map(({ what, deviceName, at }) => {
    const shown = { what: what as BuddyPrivateEventKind, deviceName, at: at.toISOString() };
    const text = JSON.stringify([userId, shown]);
    const nth = same.get(text) ?? 0;
    same.set(text, nth + 1);
    return { id: String(createHash("sha256").update(`${text} ${nth}`).digest().readBigUInt64BE() >> 1n), ...shown };
  });
}

/** Of somebody who blocked the caller: what the caller could see until then, and that all devices were removed at that moment. That is how a person looks whose account was reset
 *  (devices.ts, endPrivateDevices), so the number of the identity is the one it would have then: it goes up when an identity begins (SET_UP) and when it ends. */
async function eventsUntil(userId: string, at: Date): Promise<BuddyPrivateEvents> {
  const until = { userId, at: { lte: at } };
  const [begun, events, active] = await Promise.all([
    prisma.buddyPrivateEvent.count({ where: { ...until, what: "SET_UP" } }),
    readEvents({ ...until, ...FOR_CONTACTS }),
    // In the order in which they would have been removed (rows.ts, lockDevices), the last one first.
    prisma.buddyPrivateDevice.findMany({ where: { userId, approvedAt: { lte: at }, OR: [{ removedAt: null }, { removedAt: { gt: at } }] }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { name: true } })
  ]);
  const gone = active.map(({ name }): Told => ({ what: "REMOVED", deviceName: name, at }));
  return { userId, identityVersion: 2 * begun, devices: [], events: pageOf(userId, [...gone, ...events]) };
}

/** GET /events/:userId. Of yourself, or of somebody you have a private chat with: also after one of you blocked the other, because a block is never told. */
export async function listEvents(me: BuddyPrivateCaller, userId: string): Promise<BuddyPrivateEvents> {
  const own = userId === me.id;
  if (!own) {
    const chat = await prisma.buddyPrivateChat.findUnique({ where: { pairKey: directKeyOf(me.id, userId) }, select: CHAT });
    // Compared again: the column ignores case.
    if (!chat || ![chat.firstId, chat.secondId].includes(userId) || sinceWhen(chat, me.id) === null) throw privateNotFound();
    const theirs = await prisma.buddyContact.findUnique({ where: { userId_otherId: { userId, otherId: me.id } }, select: { state: true, updatedAt: true } });
    if (theirs?.state === "BLOCKED") return eventsUntil(userId, theirs.updatedAt);
  }
  const [person, devices, events] = await Promise.all([
    prisma.buddyPrivatePerson.findUnique({ where: { userId }, select: { identityVersion: true } }),
    prisma.buddyPrivateDevice.findMany({ where: { userId, state: "ACTIVE" }, orderBy: [{ main: "desc" }, { createdAt: "asc" }, { id: "asc" }], select: { id: true, name: true, main: true, createdAt: true } }),
    readEvents({ userId, ...(own ? {} : FOR_CONTACTS) })
  ]);
  return {
    userId,
    identityVersion: person?.identityVersion ?? 0,
    devices: devices.map((device) => ({ ...device, createdAt: device.createdAt.toISOString() })),
    events: pageOf(userId, events)
  };
}
