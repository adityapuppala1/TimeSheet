/**
 * After a database was restored from a backup (scripts/buddy-private-after-restore.ts), for one workspace: the public keys that wait to be given out, and the sealed copies that wait for a
 * device, are those of an earlier day. A key may have been given to somebody since, and a copy may have been opened, so both can only fail. They are deleted, and the devices bring new keys
 * the next time they are open. What only waited is lost: the person has to ask for it again.
 *
 * STAYS: devices, identities, entries, and the names of keys that were given out, which keep such a key from coming back.
 *
 * IT IS WRITTEN DOWN, because messages, devices and whole chats of the days after the backup are missing now and people still have them: a report of such a message is taken (report.ts). The
 * note is a row among the events of nobody, with no person and no device in it.
 *
 * SAFE TO STOP AND TO REPEAT. A few rows at a time, each time in a transaction of its own. Copies made after `until` stay, so a second run does not take what people sent since.
 */
import { prisma } from "../../../config/prisma.js";
import type { BuddyDb } from "../tx.js";
import { privateTx } from "./rows.js";

const KEYS_AT_ONCE = 500;
/** One can be 100 KB. */
const COPIES_AT_ONCE = 200;

export interface AfterRestoreArgs {
  apply: boolean;
  /** Of one workspace only. */
  workspace: string | null;
  until: Date;
}
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
/** What was typed after the command. null: not understood, so nothing is done. */
export function parseAfterRestoreArgs(argv: readonly string[], now = new Date()): AfterRestoreArgs | null {
  const args: AfterRestoreArgs = { apply: false, workspace: null, until: now };
  const seen = new Set<string>();
  for (const arg of argv) {
    const [name, value] = arg.split(/=(.*)/s, 2);
    if (seen.has(name)) return null;
    seen.add(name);
    const until = name === "--until" && TIME.test(value ?? "") ? new Date(value) : null;
    if (arg === "--apply") args.apply = true;
    else if (name === "--workspace" && /^[a-z0-9][a-z0-9-]*$/.test(value ?? "")) args.workspace = value;
    else if (until && until <= now) args.until = until;
    else return null;
  }
  return args;
}

export interface AfterRestoreCount {
  oneTimeKeys: number;
  fallbackKeys: number;
  copies: number;
  /** When the newest of these copies was sent. */
  newestCopy: Date | null;
}
export const nothingLeft = (count: AfterRestoreCount): boolean => count.oneTimeKeys + count.fallbackKeys + count.copies === 0;

/** What there is to delete. Changes nothing. */
export async function countAfterRestore(until: Date): Promise<AfterRestoreCount> {
  const [oneTimeKeys, fallbackKeys, copies] = await Promise.all([
    prisma.buddyPrivateKey.count({ where: { fallback: false, value: { not: "" } } }),
    prisma.buddyPrivateKey.count({ where: { fallback: true, value: { not: "" } } }),
    prisma.buddyPrivateItem.aggregate({ where: { createdAt: { lte: until } }, _count: true, _max: { createdAt: true } })
  ]);
  return { oneTimeKeys, fallbackKeys, copies: copies._count, newestCopy: copies._max.createdAt };
}

const NOBODY = "";
const RESTORED = "RESTORED";
/** Until when something may be missing because a backup was put back. null: never put back, as far as anybody told the server. */
export const restoredUntil = async (db: BuddyDb): Promise<Date | null> => (await db.buddyPrivateEvent.findFirst({ where: { userId: NOBODY, what: RESTORED }, orderBy: { at: "desc" }, select: { at: true } }))?.at ?? null;
/** One row, with the latest time it was told: a second run with an earlier `until` changes nothing. */
export const noteRestore = (until: Date): Promise<void> =>
  privateTx(async (tx) => {
    const before = await restoredUntil(tx);
    if (before !== null && before >= until) return;
    await tx.buddyPrivateEvent.deleteMany({ where: { userId: NOBODY, what: RESTORED } });
    await tx.buddyPrivateEvent.create({ data: { userId: NOBODY, what: RESTORED, deviceName: "", at: until }, select: { id: true } });
  }, true);

/** Deletes it, and gives back how much there was. */
export async function clearAfterRestore(until: Date): Promise<{ keys: number; copies: number }> {
  const gone = { keys: 0, copies: 0 };
  let some: number;
  do {
    some = await privateTx((tx) => tx.$executeRaw`DELETE FROM \`BuddyPrivateKey\` WHERE value <> '' ORDER BY deviceId, fallback, keyId LIMIT ${KEYS_AT_ONCE}`, true);
    gone.keys += some;
  } while (some >= KEYS_AT_ONCE);
  do {
    const ids = (await prisma.buddyPrivateItem.findMany({ where: { createdAt: { lte: until } }, orderBy: { id: "asc" }, take: COPIES_AT_ONCE, select: { id: true } })).map((row) => row.id);
    some = ids.length;
    if (some > 0) gone.copies += (await privateTx((tx) => tx.buddyPrivateItem.deleteMany({ where: { id: { in: ids } } }), true)).count;
  } while (some >= COPIES_AT_ONCE);
  return gone;
}
