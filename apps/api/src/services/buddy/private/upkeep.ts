/**
 * What ends by itself in Private chat, every night (workers/buddy-nightly.worker.ts):
 *   copies nobody fetched             after 30 days
 *   devices that wait to be approved  after 1 day. They count for nothing from then on already (open-devices.ts)
 *   devices nobody opened             after 90 days: as if the person had removed them, and their contacts are told
 *   names of keys that were given out after 1 day (keys.ts)
 *   entries that something was sent    after as long as the workspace keeps messages (records.ts), unless one of the two people is on legal hold
 *
 * Also where Buddy Chat or Private chat is switched off: a switch does not make anybody's copies stay longer.
 *
 * SAFE TO STOP, TO REPEAT AND TO RUN TWICE AT ONCE. Rows are chosen without a lock and deleted a few at a time by their own key, and a device is looked at again once its person is
 * locked. Counts only are logged.
 */
import { BUDDY_PRIVATE_LIMITS } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { endUnusedDevices, notOpenedSince } from "./devices.js";
import { forgetGivenKeys } from "./keys.js";
import { waitingSince } from "./open-devices.js";
import { clearOldEntries } from "./records.js";
import { privateTx } from "./rows.js";

const DAY_MS = 86_400_000;
/** One can be 100 KB. */
const COPIES_AT_ONCE = 200;
const PEOPLE_AT_ONCE = 100;
/** People write while this runs. */
const PAUSE_MS = 20;
/** One workspace must not keep the others waiting. The rest is done the next night. */
const LONGEST_MS = 5 * 60_000;
const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

async function clearOldCopies(now: Date, until: number): Promise<number> {
  const createdAt = { lt: new Date(now.getTime() - BUDDY_PRIVATE_LIMITS.waitingCopiesDays * DAY_MS) };
  let gone = 0;
  while (Date.now() < until) {
    const ids = (await prisma.buddyPrivateItem.findMany({ where: { createdAt }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: COPIES_AT_ONCE, select: { id: true } })).map((row) => row.id);
    if (ids.length > 0) gone += (await privateTx((tx) => tx.buddyPrivateItem.deleteMany({ where: { id: { in: ids } } }), true)).count;
    if (ids.length < COPIES_AT_ONCE) break;
    await pause();
  }
  return gone;
}

/** Person by person. One that fails does not keep the others. */
async function endDevices(now: Date, until: number): Promise<number> {
  const over = { OR: [{ state: "WAITING", createdAt: { lte: waitingSince(now) } }, { state: "ACTIVE", lastSeenAt: { lte: notOpenedSince(now) } }] };
  let [ended, after, failed] = [0, "", undefined as unknown];
  while (Date.now() < until) {
    const people = await prisma.buddyPrivateDevice.findMany({ where: { ...over, userId: { gt: after } }, distinct: ["userId"], orderBy: { userId: "asc" }, take: PEOPLE_AT_ONCE, select: { userId: true } });
    for (const { userId } of people) {
      await endUnusedDevices(userId, now).then(
        (count) => (ended += count),
        (error: unknown) => (failed ??= error)
      );
    }
    if (people.length < PEOPLE_AT_ONCE) break;
    after = people[people.length - 1].userId;
    await pause();
  }
  if (failed !== undefined) throw failed;
  return ended;
}

async function clearKeyNames(now: Date, until: number): Promise<number> {
  let gone = 0;
  while (Date.now() < until) {
    const { deleted, more } = await forgetGivenKeys(now);
    gone += deleted;
    if (!more) break;
    await pause();
  }
  return gone;
}

export interface PrivateNight {
  copies: number;
  devices: number;
  keyNames: number;
  entries: number;
}
/** One workspace's night. Never throws: the rest of the night must go on. */
export async function runPrivateNight(now = new Date()): Promise<PrivateNight> {
  const until = Date.now() + LONGEST_MS;
  const part = async (name: string, work: (now: Date, until: number) => Promise<number>): Promise<number> => {
    try {
      return await work(now, until);
    } catch (error) {
      console.error(`[buddy-nightly] private chat, ${name} failed: ${errorCodeOf(error)}`);
      return 0;
    }
  };
  const night: PrivateNight = { devices: await part("devices", endDevices), copies: await part("copies", clearOldCopies), keyNames: await part("key names", clearKeyNames), entries: await part("old entries", clearOldEntries) };
  if (night.copies > 0 || night.devices > 0) console.info(`[buddy-nightly] private chat: ended ${night.devices} devices, deleted ${night.copies} old copies.`);
  if (night.entries > 0) console.info(`[buddy-nightly] private chat: removed ${night.entries} old entries.`);
  return night;
}
