/**
 * The two people of a direct chat: may one write to the other?
 *
 * A BLOCK stops both ways and is never told. To the person who was blocked it looks like an account that can't be reached: the same
 * code and the same words, and only when they try. The chat itself does not change for them.
 */
import type { BuddySendBlock } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { chatBlock, sendRefused, type BuddyAccess, type ChatRow } from "./access.js";
import type { BuddyCaller } from "./gate.js";
import { keepReachable } from "./people.js";
import { gathered } from "./shared-read.js";
import type { BuddyDb } from "./tx.js";

/** Both ids in order, so two people have one chat. */
export const directKeyOf = (a: string, b: string): string => [a, b].sort((x, y) => (x < y ? -1 : 1)).join(":");
export const otherIn = (chat: Pick<ChatRow, "directKey">, me: string): string | null => chat.directKey?.split(":").find((id) => id !== me) ?? null;

export interface PairStates {
  /** What each of the two has stored about the other. */
  mine: string | null;
  theirs: string | null;
}
export async function pairStates(db: BuddyDb, me: string, other: string): Promise<PairStates> {
  const of = (userId: string, otherId: string) => db.buddyContact.findUnique({ where: { userId_otherId: { userId, otherId } }, select: { state: true } });
  const [mine, theirs] = await Promise.all([of(me, other), of(other, me)]);
  return { mine: mine?.state ?? null, theirs: theirs?.state ?? null };
}

/** `seen`: what the person may be shown before they try. Being blocked is left out of it. */
export function pairBlock({ mine, theirs }: PairStates, buddiesOnly: boolean, reachable: boolean, seen: boolean): BuddySendBlock | null {
  if (mine === "BLOCKED") return "YOU_BLOCKED";
  if (!reachable) return "PERSON_UNAVAILABLE";
  // Before the other person's block: whoever has not even asked gets the answer everybody gets.
  if (buddiesOnly && mine !== "BUDDY") return "REQUEST_NEEDED";
  if (theirs === "BLOCKED") return seen ? null : "PERSON_UNAVAILABLE";
  return buddiesOnly && theirs !== "BUDDY" ? "REQUEST_NEEDED" : null;
}

/** Which colleagues can be written to does not depend on who asks. */
const reachableNow = gathered<string, boolean>(200, async (ids) => {
  const found = await keepReachable([...new Set(ids)]);
  return ids.map((id) => found.has(id));
});
/** Asked before the transaction, because it reads roles. true for a group. */
export async function otherReachable(caller: BuddyCaller, access: BuddyAccess): Promise<boolean> {
  const other = otherIn(access.chat, caller.id);
  return other === null || reachableNow(caller.orgId, other);
}

/** Why this person can't write here, everything counted. */
export async function writeBlock(db: BuddyDb, caller: BuddyCaller, access: BuddyAccess, reachable: boolean, seen = false): Promise<BuddySendBlock | null> {
  if (caller.readOnly) return "READ_ONLY";
  const other = otherIn(access.chat, caller.id);
  const block = chatBlock(access);
  if (block !== null || other === null) return block;
  return pairBlock(await pairStates(db, caller.id, other), caller.settings.whoCanMessage === "BUDDIES", reachable, seen);
}

/** For sending and editing. Reactions also pass in a group where only admins send: `reacting`. */
export async function assertMayWrite(tx: BuddyDb, caller: BuddyCaller, access: BuddyAccess, reachable: boolean, reacting = false): Promise<void> {
  const block = await writeBlock(tx, caller, access, reachable);
  if (block !== null && !(reacting && block === "ADMINS_ONLY")) throw sendRefused(block);
}

const LOOKED_UP = 3;
/** Everybody this person blocked, for folding their messages in shared groups. */
export async function blockedBy(userId: string, among: readonly (string | null)[]): Promise<Set<string>> {
  const ids = [...new Set(among.filter((id): id is string => id !== null && id !== userId))];
  if (ids.length === 0) return new Set();
  // A few are looked up one by one, which Prisma reads together for all requests of this moment (middleware/in-step.ts).
  if (ids.length <= LOOKED_UP) {
    const states = await Promise.all(ids.map((otherId) => prisma.buddyContact.findUnique({ where: { userId_otherId: { userId, otherId } }, select: { state: true } })));
    return new Set(ids.filter((_id, i) => states[i]?.state === "BLOCKED"));
  }
  const rows = await prisma.buddyContact.findMany({ where: { userId, state: "BLOCKED", otherId: { in: ids } }, select: { otherId: true } });
  return new Set(rows.map((row) => row.otherId));
}
