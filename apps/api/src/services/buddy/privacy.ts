/**
 * Who hides what they have read, and whether they are there. Each person chooses for themselves (notices/choices.ts).
 *
 * FAIR BOTH WAYS for receipts: whoever hides theirs is not counted, not named and causes no live event, and gets none of this about others.
 * NOBODY IS TOLD that somebody hides something. Their messages look like ones that were not read, and they like somebody who is not there.
 */
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import type { BuddyCaller } from "./gate.js";
import { gathered } from "./shared-read.js";
import type { BuddyDb } from "./tx.js";

/** One query for the people of all chats that are asked about in one moment. */
const hidersNow = gathered<readonly string[], ReadonlySet<string>>(100, async (questions) => {
  const rows = await prisma.buddyPersonChoice.findMany({ where: { userId: { in: [...new Set(questions.flat())] }, hideReads: true }, select: { userId: true } });
  const found = new Set(rows.map((row) => row.userId));
  return questions.map(() => found);
});
/** Of these people, the ones who hide what they have read. */
export const hidersOfReads = async (ids: readonly string[]): Promise<ReadonlySet<string>> => (ids.length === 0 ? new Set() : hidersNow(requireTenantContext().orgId, ids));

/** Does this person see what others have read, and they what this person has? */
export const showsReads = async (caller: BuddyCaller): Promise<boolean> => caller.settings.readReceipts && !(await hidersOfReads([caller.id])).has(caller.id);

/** Of these people, the ones who hide whether they are there. */
export async function hidersOfStatus(db: BuddyDb, ids: readonly string[]): Promise<Set<string>> {
  const rows = await db.buddyPersonChoice.findMany({ where: { userId: { in: [...ids] }, hideStatus: true }, select: { userId: true } });
  return new Set(rows.map((row) => row.userId));
}
