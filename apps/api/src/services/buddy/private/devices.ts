/**
 * The devices of a person: set up, ask to join, approve, remove or refuse, and start again. A device is one browser, and the server gives it its id.
 *
 *   WAITING   asked to join, or is just being set up. It gets nothing, and is over after a day
 *   ACTIVE    signed by the person's identity. The first one is the main one, and only it approves others
 *   REMOVED   its share, its keys and the copies that waited for it are deleted. Its row stays, so that a message can say which device it came from
 *
 * THERE IS NEVER AN IDENTITY WITHOUT A DEVICE. When the last active one goes, the identity goes with it, and one that waits as well: nobody is left to approve it. Whoever
 * sets up again then has a new identity, and their contacts are told that they started again (events.ts, startsAgain).
 *
 * Everything here locks the person first (rows.ts), so two of these never happen at the same time.
 */
import { randomUUID } from "node:crypto";
import { BUDDY_PRIVATE_CODES, BUDDY_PRIVATE_LIMITS, buddyPrivateApproveSchema, buddyPrivateDeviceSchema, type BuddyPrivateNewDevice, type BuddyPrivateRemoval } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { lockActor } from "../../sign-in-people.js";
import { privateNotFound, type BuddyPrivateCaller } from "../gate.js";
import { assertPrivateStartLeft, countPrivateStart } from "../limits.js";
import type { BuddyDb } from "../tx.js";
import { noteChanges, type PrivateChange } from "./events.js";
import { ownEntry, signedDeviceKeys } from "./keys.js";
import { mailPrivateDevice } from "./mail.js";
import { openDevices } from "./open-devices.js";
import { browserOf, countDeviceChange, libraryNameOf, lockDevices, lockOrMakePerson, lockPerson, onThisDevice, privateTx, wrongKeys, type DeviceRow, type PersonRow } from "./rows.js";
import { makeShare, readShare } from "./share.js";
import { signInAgain } from "./sign-in-again.js";
import { keyOf, storedIdentity, withoutSignatures } from "./signed.js";

const isDeviceId = (id: string) => /^[0-9a-f-]{36}$/.test(id);

/* ---------- Taking away ---------- */

async function endRows(tx: BuddyDb, ids: string[], removedWhy: BuddyPrivateRemoval, now: Date): Promise<void> {
  if (ids.length === 0) return;
  const deviceId = { in: ids };
  await tx.buddyPrivateDevice.updateMany({ where: { id: deviceId }, data: { state: "REMOVED", main: false, shareEnc: null, deviceKeys: null, removedAt: now, removedWhy } });
  await tx.buddyPrivateKey.deleteMany({ where: { deviceId } });
  await tx.buddyPrivateItem.deleteMany({ where: { deviceId } });
}

/** Ends some of `all`, the locked devices of a locked person, and the identity with the last active one. */
async function takeAway(tx: BuddyDb, person: PersonRow, all: readonly DeviceRow[], gone: readonly DeviceRow[], why: BuddyPrivateRemoval, now = new Date()): Promise<void> {
  if (gone.length === 0) return;
  const left = all.filter((device) => !gone.includes(device));
  const ends = person.identityKeys !== null && !left.some((device) => device.state === "ACTIVE");
  const nobodyApproves = ends ? left : [];
  await endRows(tx, gone.map((device) => device.id), why, now);
  await endRows(tx, nobodyApproves.map((device) => device.id), "NOT_JOINED", now);

  let identityKeys = ends ? null : person.identityKeys;
  if (identityKeys !== null) {
    const identity = storedIdentity(identityKeys);
    identityKeys = JSON.stringify({ ...identity, master_key: withoutSignatures(identity.master_key, identity.master_key.user_id, gone.map((device) => device.id)) });
  }
  await tx.buddyPrivatePerson.update({ where: { userId: person.userId }, data: { identityKeys, deviceVersion: { increment: 1 }, ...(ends ? { identityVersion: { increment: 1 } } : {}) }, select: { userId: true } });
  // For whoever goes on in the same transaction.
  if (ends) person.identityVersion += 1;
  person.identityKeys = identityKeys;
}

/** Locks the person's devices, and ends those that waited for more than a day. */
async function currentDevices(tx: BuddyDb, person: PersonRow): Promise<DeviceRow[]> {
  const all = await lockDevices(tx, person.userId);
  const late = all.filter((device) => device.late);
  await takeAway(tx, person, all, late, "NOT_JOINED");
  return all.filter((device) => !device.late);
}

/**
 * ENDS ALL DEVICES OF A PERSON in the transaction of something else: a password somebody else set, an account that ended, an erasure. The other half of the storage key is gone
 * with it, so nothing that is stored in their browsers opens again. Gives back how many there were.
 *
 * WHO CALLS IT holds the row of the account (`User`) for writing already, calls this last in the transaction, because it writes the live events, and by the order of the ids when it
 * is about several people. It works in a transaction of any kind, and changes nothing for somebody who never set anything up.
 */
export async function endPrivateDevices(tx: BuddyDb, userId: string, why: Extract<BuddyPrivateRemoval, "RESET" | "LEFT" | "ERASED">): Promise<number> {
  const person = await lockPerson(tx, userId);
  if (!person) return 0;
  const all = await lockDevices(tx, userId);
  await takeAway(tx, person, all, all, why);
  if (all.length > 0) await noteChanges(tx, person.userId, all.filter((device) => device.state === "ACTIVE").map((device) => ({ what: "REMOVED", deviceName: device.name })));
  return all.length;
}

export const notOpenedSince = (now: Date): Date => new Date(now.getTime() - BUDDY_PRIVATE_LIMITS.closedDays * 86_400_000);
/** For the nightly job (upkeep.ts): ends the devices of a person that waited for more than a day, or were not opened for 90. Of the second kind the contacts are told, as of any other that
 *  is removed. Gives back how many there were. */
export const endUnusedDevices = (userId: string, now: Date): Promise<number> =>
  privateTx(async (tx) => {
    const person = await lockPerson(tx, userId);
    if (!person) return 0;
    const all = await lockDevices(tx, userId, now);
    const late = all.filter((device) => device.late);
    // Asked once they are locked: one of them may have been opened a moment ago.
    const unopened = new Set((await tx.buddyPrivateDevice.findMany({ where: { userId, state: "ACTIVE", lastSeenAt: { lte: notOpenedSince(now) } }, select: { id: true } })).map((row) => row.id));
    const closed = all.filter((device) => unopened.has(device.id));
    await takeAway(tx, person, all, late, "NOT_JOINED", now);
    await takeAway(tx, person, all.filter((device) => !device.late), closed, "NOT_OPENED", now);
    if (late.length + closed.length > 0) await noteChanges(tx, userId, closed.map((device) => ({ what: "REMOVED", deviceName: device.name })), now);
    return late.length + closed.length;
  });

/** What is told of a device that somebody takes away. One that was only being set up was never told of. */
function removalOf(device: DeviceRow, person: PersonRow): { why: BuddyPrivateRemoval; told: PrivateChange[] } {
  if (device.state === "ACTIVE") return { why: "PERSON", told: [{ what: "REMOVED", deviceName: device.name }] };
  if (person.identityKeys === null) return { why: "PERSON", told: [] };
  return { why: "REFUSED", told: [{ what: "REFUSED", deviceName: device.name }] };
}

/** DELETE /devices/:id, from any session of the person, also while Private chat is stopped. For one that waits it is "They don't match", from either side.
 *  It asks for no password, and with the last active device everything on it is lost: so that is mailed to the person. */
export async function removeDevice(me: BuddyPrivateCaller, id: string): Promise<void> {
  if (!isDeviceId(id)) throw privateNotFound();
  const wasLast = await privateTx(async (tx) => {
    await lockActor(tx, { id: me.id, sessionId: me.sessionId });
    const person = await lockPerson(tx, me.id);
    if (!person) throw privateNotFound();
    const had = person.identityKeys !== null;
    const all = await lockDevices(tx, me.id);
    const device = all.find((row) => row.id === id);
    if (!device) {
      // Gone already: the answer to the first request was lost, or both sides pressed at once.
      if ((await tx.buddyPrivateDevice.count({ where: { id, userId: me.id, state: "REMOVED" } })) > 0) return false;
      throw privateNotFound();
    }
    const { why, told } = removalOf(device, person);
    await takeAway(tx, person, all, [device], why);
    await noteChanges(tx, me.id, told);
    return had && person.identityKeys === null;
  });
  if (wasLast) runInBackground(mailPrivateDevice(me.id, "REMOVED_LAST"), "buddy-private");
}

/* ---------- Setting up, joining, starting again ---------- */

const tooMany = (waits: boolean) =>
  new AppError(409, waits ? "One of your devices is waiting already. Approve or refuse it first." : `You can have ${BUDDY_PRIVATE_LIMITS.devicesMax} devices. Remove one first.`, { code: BUDDY_PRIVATE_CODES.TOO_MANY_DEVICES });
function assertRoom(devices: readonly { state: string }[]): void {
  const waiting = devices.filter((device) => device.state === "WAITING").length;
  if (waiting >= BUDDY_PRIVATE_LIMITS.waitingMax) throw tooMany(true);
  if (devices.length - waiting >= BUDDY_PRIVATE_LIMITS.devicesMax) throw tooMany(false);
}
interface OpenDevice {
  browserId: string;
  state: string;
  deviceKeys: string | null;
}
/** The one of this browser that was made, but whose answer never arrived: it has no keys yet. The same request gets it once more. */
function begunHere<T extends OpenDevice>(devices: readonly T[], browserId: string): T | undefined {
  const here = devices.find((device) => device.browserId === browserId);
  if (here && here.deviceKeys !== null) throw wrongKeys("This browser is one of your devices already. Remove it before you set it up again.");
  return here;
}

interface NewDevice {
  made: BuddyPrivateNewDevice;
  /** Mailed after the commit. */
  mail: "ASKED" | "STARTED_AGAIN" | null;
}
async function insertDevice(tx: BuddyDb, me: BuddyPrivateCaller, person: PersonRow, name: string, browserId: string): Promise<BuddyPrivateNewDevice> {
  const id = randomUUID();
  const { share, sealed } = makeShare(me, id);
  const now = new Date();
  await tx.buddyPrivateDevice.create({ data: { id, userId: me.id, name, browserId, shareEnc: sealed, state: "WAITING", createdAt: now, lastSeenAt: now }, select: { id: true } });
  await countDeviceChange(tx, me.id);
  return { deviceId: id, share, joining: person.identityKeys !== null };
}

async function setUp(tx: BuddyDb, me: BuddyPrivateCaller, name: string): Promise<NewDevice> {
  const browserId = await browserOf(tx, me);
  const person = await lockOrMakePerson(tx, me.id);
  const devices = await currentDevices(tx, person);
  const begun = begunHere(devices, browserId);
  if (begun) {
    await tx.buddyPrivateDevice.update({ where: { id: begun.id }, data: { name }, select: { id: true } });
    return { made: { ...(await readShare(tx, me, begun.id)), joining: person.identityKeys !== null }, mail: null };
  }
  assertRoom(devices);
  const made = await insertDevice(tx, me, person, name, browserId);
  await noteChanges(tx, me.id, made.joining ? [{ what: "ASKED", deviceName: name }] : []);
  return { made, mail: made.joining ? "ASKED" : null };
}

async function beginAgain(tx: BuddyDb, me: BuddyPrivateCaller, name: string): Promise<NewDevice> {
  const browserId = await browserOf(tx, me);
  const person = await lockOrMakePerson(tx, me.id);
  const had = person.identityKeys !== null;
  const devices = await lockDevices(tx, me.id);
  await takeAway(tx, person, devices, devices, "STARTED_AGAIN");
  if (had) await tx.buddyPrivatePerson.update({ where: { userId: me.id }, data: { startedAgainAt: new Date() }, select: { userId: true } });
  const made = await insertDevice(tx, me, person, name, browserId);
  // Without an identity there was nothing to lose, and nobody to warn.
  await noteChanges(tx, me.id, had ? [{ what: "STARTED_AGAIN", deviceName: name }] : []);
  return { made, mail: had ? "STARTED_AGAIN" : null };
}

async function newDevice(me: BuddyPrivateCaller, body: unknown, again: boolean): Promise<BuddyPrivateNewDevice> {
  const { name, ...given } = buddyPrivateDeviceSchema.parse(body);
  const browserId = await browserOf(prisma, me);
  if (!again) {
    // Asked before a code is used up for nothing, and once more under the lock.
    const devices = await prisma.buddyPrivateDevice.findMany({ where: { userId: me.id, ...openDevices() }, select: { state: true, browserId: true, deviceKeys: true } });
    if (!begunHere(devices, browserId)) assertRoom(devices);
  }
  // The same for the day's number of starts, which only what was proved may raise: whoever comes at the same moment is stopped there.
  await assertPrivateStartLeft(me);
  const proved = await signInAgain(me, given);
  await countPrivateStart(me);
  const { made, mail } = await privateTx(async (tx) => {
    await proved.stillGood(tx);
    return again ? beginAgain(tx, me, name) : setUp(tx, me, name);
  });
  if (mail) runInBackground(mailPrivateDevice(me.id, mail), "buddy-private");
  return made;
}
/** POST /devices: the first device of a person, or one that asks to join. */
export const addDevice = (me: BuddyPrivateCaller, body: unknown) => newDevice(me, body, false);
/** POST /start-again: everything there was is gone, and this browser is the first device. */
export const startAgain = (me: BuddyPrivateCaller, body: unknown) => newDevice(me, body, true);

/* ---------- Approving ---------- */

/** POST /devices/:id/approve: "They match" on the main device. It has signed the new one. */
export async function approveDevice(me: BuddyPrivateCaller, id: string, body: unknown): Promise<void> {
  if (!isDeviceId(id)) throw privateNotFound();
  const [deviceId, given] = ownEntry(buddyPrivateApproveSchema.parse(body), me);
  if (deviceId !== id) throw privateNotFound();
  await onThisDevice(me, async ({ tx, person, devices, device: here }) => {
    if (person.identityKeys === null || !here.main || here.state !== "ACTIVE") throw wrongKeys("Only your main device can approve another one.");
    const device = devices.find((row) => row.id === id);
    if (!device) throw privateNotFound();
    const deviceKeys = signedDeviceKeys(device, given, libraryNameOf(me), keyOf(storedIdentity(person.identityKeys).self_signing_key));
    // Approved already: the answer to the first request was lost.
    if (device.state === "ACTIVE") return;
    await tx.buddyPrivateDevice.update({ where: { id }, data: { deviceKeys, state: "ACTIVE", approvedAt: new Date() }, select: { id: true } });
    await countDeviceChange(tx, me.id);
    await noteChanges(tx, me.id, [{ what: "APPROVED", deviceName: device.name }]);
  });
}
