/**
 * May this person be told now that something came in Private chat? Asked for a push (services/push/outbox.ts), right before each try. The same rules as for a notice of a normal chat
 * (notices/notice.ts), as far as the server can know them: IT NEVER LEARNS WHAT WAS READ, only which copies a device has fetched. So whoever has it on all their devices is not told, and
 * whoever has one that is closed is.
 */
import type { BuddyPersonView } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { blockedBy } from "../direct.js";
import { assertPrivateRuns, buddyPrivateCaller, type BuddyUser } from "../gate.js";
import { choicesOf, isQuietFor } from "../notices/choices.js";
import { namePeople } from "../people.js";

/** Older than this is not news, as in notices/notice.ts. */
const NEWS_MS = 10 * 60_000;

/** Something from this person that is not silent and was not removed waits for a device. What the person wrote on another device of theirs waits there, too, and is not news. */
async function somethingWaits(userId: string, senderId: string, now: Date): Promise<boolean> {
  const rows = await prisma.$queryRaw<unknown[]>`
    SELECT i.id FROM \`BuddyPrivateDevice\` d
      JOIN \`BuddyPrivateItem\` i ON i.deviceId = d.id
      JOIN \`BuddyPrivateMessage\` m ON m.chatId = i.chatId AND m.seq = i.seq
    WHERE d.userId = ${userId} AND d.state = 'ACTIVE' AND i.silent = 0 AND i.createdAt > ${new Date(now.getTime() - NEWS_MS)} AND m.senderId = ${senderId} AND m.removedAt IS NULL
    LIMIT 1`;
  return rows.length > 0;
}

/** Who wrote, or null: say nothing. Throws like the door when Private chat is closed for this person. `user.sessionId`: the sign-in of the device that is to be told. */
export async function privateNewsFrom(user: BuddyUser, senderId: string, now = new Date()): Promise<BuddyPersonView | null> {
  const caller = await buddyPrivateCaller(user);
  assertPrivateRuns(caller);
  const [choices, blocked, waits] = await Promise.all([choicesOf(caller.id), blockedBy(caller.id, [senderId]), somethingWaits(caller.id, senderId, now)]);
  if (!choices.notices || !waits || blocked.has(senderId) || (await isQuietFor(caller.id, choices.outsideHours, caller.settings, now))) return null;
  return (await namePeople(caller.orgId, [senderId]))[0] ?? null;
}
