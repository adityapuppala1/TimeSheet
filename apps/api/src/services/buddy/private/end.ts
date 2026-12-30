/**
 * Private chat where access ends. What a person's devices stored opens only with the server's half of the key (share.ts), so ending the devices here shuts it for good.
 *
 *   somebody else reset the sign-in    in the same transaction: either both happen or neither. Whoever could now sign in as the person gets nothing that was written before
 *   the account was closed             after the commit, with everything else the person held (user-access.service.ts), and once more before the account comes back
 *
 * NOT when a person changes their own sign-in, "Forgot password" included, or is signed out: then the devices are still theirs, and a session is asked for each time (rows.ts, browserOf).
 * Nor when a switch, the plan, a role or the kind of account closes Private chat: that can be changed back, and until then the door is shut (gate.ts).
 */
import { prisma } from "../../../config/prisma.js";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { isResetByOther } from "../../sign-in-reset.js";
import { announceCommit } from "../live/bus.js";
import type { BuddyDb } from "../tx.js";
import { endPrivateDevices } from "./devices.js";
import { privateTx } from "./rows.js";

/** THE LAST STEP of a transaction that has locked the account and holds `signInResetBy` for the same two people. If it fails, nothing of the reset may stay. `resets`: false for an edit that
 *  changed nothing about the sign-in. Gives back how many devices there were. */
export const endPrivateAfterReset = async (tx: BuddyDb, actorId: string | null, targetId: string, resets = true): Promise<number> => (resets && isResetByOther(actorId, targetId) ? endPrivateDevices(tx, targetId, "RESET") : 0);

/** After that transaction: the open browsers hear of it now and not with their next look. */
export function tellPrivateEnded(count: number): void {
  if (count > 0) announceCommit(requireTenantContext().orgId);
}

/** Of an account that is closed already, so nobody can set anything up in between. */
export async function endPrivateOfLeaver(userId: string): Promise<void> {
  // Almost nobody has any, and this needs no lock then.
  if (!(await prisma.buddyPrivatePerson.findUnique({ where: { userId }, select: { userId: true } }))) return;
  await privateTx(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${userId} FOR UPDATE`;
    await endPrivateDevices(tx, userId, "LEFT");
  });
}
