/**
 * How Private chat changes its rows: one short transaction, tried again when it lost against another one.
 *
 * THE ORDER OF LOCKS (plan, section 10, and services/buddy/tx.ts):
 *   the account and the session (lockActor), the chat, the people of BuddyPrivatePerson by id, devices, keys, message, items, BuddyEvent last.
 * WHOEVER CHANGES A DEVICE LOCKS ITS PERSON. So setting up, joining, approving, removing and starting again go one after the other, and no message slips past a
 * device that is being removed.
 *
 * WHAT IS LOCKED IS READ WITH THE LOCK. Step by step somebody may call these from a transaction of another kind (a password reset), where an ordinary read
 * would show the rows as they were when it began.
 *
 * WHO ASKS IS ASKED AGAIN inside: a request that began before they were signed out, or before somebody reset their password, changes nothing after it.
 */
import { BUDDY_PRIVATE_CODES, buddyLibraryUser } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { AppError } from "../../../middleware/error.js";
import { isHrLockContention, isOutOfConnections } from "../../../utils/lock-contention.js";
import { lockActor } from "../../sign-in-people.js";
import type { BuddyPrivateCaller } from "../gate.js";
import { announceCommit } from "../live/bus.js";
import type { BuddyDb } from "../tx.js";
import { openDevices, waitingSince } from "./open-devices.js";

/** Who asks, as far as their rows are concerned. */
export type PrivateMe = Pick<BuddyPrivateCaller, "id" | "orgId" | "sessionId">;
export const libraryNameOf = (me: Pick<PrivateMe, "id" | "orgId">): string => buddyLibraryUser(me.id, me.orgId);

/* ---------- Refusals ---------- */

export const wrongKeys = (message: string) => new AppError(409, message, { code: BUDDY_PRIVATE_CODES.KEYS });
export const noDevice = () => new AppError(409, "Private chat is not set up in this browser.", { code: BUDDY_PRIVATE_CODES.NO_DEVICE });
const notHere = () => new AppError(403, "Sign in with Remember me on your own computer to use Private chat.", { code: BUDDY_PRIVATE_CODES.NOT_HERE });
export const stillWaiting = () => new AppError(409, "This device is waiting for your main device to approve it.", { code: BUDDY_PRIVATE_CODES.WAITING });

/* ---------- Transactions ---------- */

const TRIES = 3;
const RETRY_WITHIN_MS = 3_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const busy = () => new AppError(503, "Your devices are being changed right now. Try again.", { code: "BUDDY_BUSY" });
const crowded = () => new AppError(503, "Many people are using the app right now. Try again in a moment.", { code: "SERVER_BUSY" });

async function run<T>(isolationLevel: "ReadCommitted" | "RepeatableRead", work: (tx: BuddyDb) => Promise<T>): Promise<T> {
  const started = Date.now();
  for (let turn = 1; ; turn += 1) {
    let begun = false;
    try {
      return await prisma.$transaction(
        (tx) => {
          begun = true;
          return work(tx);
        },
        { isolationLevel, maxWait: 5_000, timeout: 10_000 }
      );
    } catch (error) {
      if (isOutOfConnections(error, begun)) throw crowded();
      if (!isHrLockContention(error)) throw error;
      if (turn >= TRIES || Date.now() - started > RETRY_WITHIN_MS) throw busy();
      await pause(20 * turn);
    }
  }
}
/** `work` may run more than once, so it must change nothing outside the database. `quiet`: it writes no event. */
export async function privateTx<T>(work: (tx: BuddyDb) => Promise<T>, quiet = false): Promise<T> {
  const result = await run("ReadCommitted", work);
  if (!quiet) announceCommit(requireTenantContext().orgId);
  return result;
}
/** Everything `work` reads is from one moment: an identity never comes with the devices of the next one. */
export const privateSnapshot = <T>(work: (tx: BuddyDb) => Promise<T>): Promise<T> => run("RepeatableRead", work);

/* ---------- Which devices there are ---------- */

export interface PersonRow {
  userId: string;
  identityKeys: string | null;
  identityVersion: number;
}
/** Locks the person. null: they never set anything up. */
export async function lockPerson(tx: BuddyDb, userId: string): Promise<PersonRow | null> {
  const [row] = await tx.$queryRaw<PersonRow[]>`SELECT userId, identityKeys, identityVersion FROM \`BuddyPrivatePerson\` WHERE userId = ${userId} FOR UPDATE`;
  return row ? { ...row, identityVersion: Number(row.identityVersion) } : null;
}
/** The same, with a row made when there is none. Two at once: the second waits for the first. */
export async function lockOrMakePerson(tx: BuddyDb, userId: string): Promise<PersonRow> {
  await tx.$executeRaw`INSERT INTO \`BuddyPrivatePerson\` (userId, createdAt) VALUES (${userId}, ${new Date()}) ON DUPLICATE KEY UPDATE userId = userId`;
  return (await lockPerson(tx, userId))!;
}

export interface DeviceRow {
  id: string;
  name: string;
  state: "WAITING" | "ACTIVE";
  main: boolean;
  browserId: string;
  deviceKeys: string | null;
  /** It waited for longer than a day. */
  late: boolean;
}
/** Locks the devices of a person whose row is locked, those that waited too long included. The oldest first. */
export async function lockDevices(tx: BuddyDb, userId: string, now = new Date()): Promise<DeviceRow[]> {
  const rows = await tx.$queryRaw<(Omit<DeviceRow, "main" | "late"> & { main: unknown; late: unknown })[]>`
    SELECT id, name, state, main, browserId, deviceKeys, (state = 'WAITING' AND createdAt <= ${waitingSince(now)}) AS late FROM \`BuddyPrivateDevice\`
    WHERE userId = ${userId} AND state IN ('WAITING', 'ACTIVE') ORDER BY createdAt, id FOR UPDATE`;
  return rows.map((row) => ({ ...row, main: Number(row.main) === 1, late: Number(row.late) === 1 }));
}
/** After any change of the devices. */
export const countDeviceChange = (tx: BuddyDb, userId: string) => tx.buddyPrivatePerson.update({ where: { userId }, data: { deviceVersion: { increment: 1 } }, select: { userId: true } });

/* ---------- This browser ---------- */

/** The browser of this session, when Private chat may be used in it: signed in with "Remember me", and the session is still good. */
export async function browserOf(db: BuddyDb, me: PrivateMe): Promise<string> {
  const session = await db.session.findFirst({ where: { id: me.sessionId, userId: me.id, revokedAt: null, expiresAt: { gt: new Date() } }, select: { deviceId: true, rememberMe: true } });
  if (!session?.deviceId || session.rememberMe === false) throw notHere();
  return session.deviceId;
}

export interface OnThisDevice {
  tx: BuddyDb;
  person: PersonRow;
  /** All that count, this one included. */
  devices: DeviceRow[];
  device: DeviceRow;
}
/** For everything that a device changes about itself or the person: never a device that is named, always the one of this browser. */
export const onThisDevice = <T>(me: PrivateMe, work: (here: OnThisDevice) => Promise<T>, quiet = false): Promise<T> =>
  privateTx(async (tx) => {
    await lockActor(tx, { id: me.id, sessionId: me.sessionId });
    const browserId = await browserOf(tx, me);
    const person = await lockPerson(tx, me.id);
    const devices = person ? (await lockDevices(tx, me.id)).filter((row) => !row.late) : [];
    const device = devices.find((row) => row.browserId === browserId);
    if (!person || !device) throw noDevice();
    return work({ tx, person, devices, device });
  }, quiet);

/** The same for a question that changes nothing about devices. */
export async function thisDevice(me: PrivateMe): Promise<{ id: string; state: "WAITING" | "ACTIVE" }> {
  const browserId = await browserOf(prisma, me);
  const device = await prisma.buddyPrivateDevice.findFirst({ where: { userId: me.id, browserId, ...openDevices() }, select: { id: true, state: true } });
  if (!device) throw noDevice();
  return { id: device.id, state: device.state === "ACTIVE" ? "ACTIVE" : "WAITING" };
}
