/**
 * How Buddy Chat writes: one short transaction, tried again when it lost against another one.
 *
 * THE ORDER OF LOCKS, the same everywhere, so that two transactions never wait for each other:
 *   1. BuddyChat            the chat's row. One chat per transaction. It gives the numbers, so sending in one chat goes one by one.
 *   2. BuddyChatMember      a person's own row. A read mark, a draft, mute and favourite start here: they touch nothing but the
 *                           person's own view, and must not hold up the senders of a large group.
 *   3. User                 the two people of a buddy request, by id. Only contacts.ts.
 *   4. BuddyContact, BuddyMessage, BuddyReaction, BuddyDraft
 *   5. BuddyEvent           always last (events.ts).
 * BuddySearchWord is locked after the chat (retention.ts) or with no other row (search/), by code. BuddyReport comes after the chat.
 * An investigation comes after the chats, too: its row, then its approvers, decisions and log (investigations/). One approval locks up to five chats, by id.
 * Membership and rules are read again after the first lock.
 *
 * Whoever changes a chat (lockChat) uses `chatTx`, which lets them wait for each other before the transaction (line.ts). Only the nightly
 * jobs, which go one by one, and contacts.ts lock a chat without it.
 * One transaction locks several chats: the erase of a person (subject-record.ts), by id, after the locks of their HR record.
 *
 * INSIDE, EVERYTHING GOES THROUGH `tx`. Anything that reads through `prisma` (settings, plan, roles, keys) is asked before.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { isHrLockContention } from "../../utils/lock-contention.js";
import { buddyBusy, inLine } from "./line.js";
import { announceCommit } from "./live/bus.js";

export type BuddyDb = Prisma.TransactionClient;

/** The live stream looks 15 seconds back for events that became visible late, so a transaction must be over well before that. */
const LONGEST_MS = 10_000;
const TRIES = 3;
/** A transaction that already waited this long is not tried again: the person is still waiting for it. */
const RETRY_WITHIN_MS = 3_000;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `work` may run more than once, so it must change nothing outside the database. `quiet`: it writes no event, so nobody has to look for one. */
export async function buddyTx<T>(work: (tx: BuddyDb) => Promise<T>, quiet = false): Promise<T> {
  const started = Date.now();
  for (let turn = 1; ; turn += 1) {
    try {
      const result = await prisma.$transaction(work, { isolationLevel: "ReadCommitted", maxWait: 5_000, timeout: LONGEST_MS });
      if (!quiet) announceCommit(requireTenantContext().orgId);
      return result;
    } catch (error) {
      if (!isHrLockContention(error)) throw error;
      if (turn >= TRIES || Date.now() - started > RETRY_WITHIN_MS) throw buddyBusy();
      await pause(20 * turn);
    }
  }
}

/**
 * Everything `read` asks is from one moment (REPEATABLE READ): for rows that are compared with each other, like a request and its log. Asked one by one, a change in between
 * would look like damage. It locks nothing and holds up nobody. Not for deciding what to change: that is asked again under the lock.
 */
export const buddySnapshot = <T>(read: (tx: BuddyDb) => Promise<T>): Promise<T> => prisma.$transaction(read, { isolationLevel: "RepeatableRead", maxWait: 5_000, timeout: LONGEST_MS });

/** The same for a change of one chat: everybody on this server who changes it goes one by one. */
export const chatTx = <T>(chatId: number, work: (tx: BuddyDb) => Promise<T>, quiet = false): Promise<T> => inLine(`${requireTenantContext().orgId}:${chatId}`, () => buddyTx(work, quiet));

/** Prisma wants its own kind of byte array. */
export const blob = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);
