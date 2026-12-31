/**
 * Ending a person's access (spec C6; plan 6 D8). The one place that knows what "this person can no longer get in" means,
 * extracted from user.controller.ts#endSessionsOf so that User Management, SCIM deprovisioning and the HR exit worker all
 * revoke the same things.
 *
 *   - deactivateUserTx(tx, userId) writes status INACTIVE inside the caller's transaction. THE CALLER HOLDS THE USER ROW
 *     LOCK (FOR UPDATE): this function only reads the locked row and writes it. Already INACTIVE, deleted or unknown is no
 *     change, so a re-run never writes twice.
 *   - revokeUserAccess(userId, cause) runs AFTER the commit, never throws and is idempotent. Every step is a conditional
 *     write (only live rows), so a second call finds nothing to do. One failing step is logged by user id and error code
 *     (errorCodeOf: never a message) and the others still run. It revokes:
 *       - every live Session (the refresh token stops working at once; requireAuth's `sid` check ends the access token);
 *       - every key of a phone that signs in with fingerprint or face (device-keys/): deleted;
 *       - the private calendar feed (CalendarFeedToken: revoking a feed deletes its row);
 *       - every unused PasswordResetToken (a link mailed before the deactivation must not be redeemable after a
 *         reactivation);
 *       - every private chat device, with the server's half of what opens it and the copies that wait for it (buddy/private/end.ts);
 *       - every live McpCredential that acts AS the person (a bearer token carrying their authority);
 *       - the ApprovalDelegations where the person is the delegate or the delegator and whose window has not ended
 *         (endDate on or after the server's today), revokedById null: the system did it.
 *
 * WHY REVOKE WHEN requireAuth ALREADY REFUSES AN INACTIVE ACCOUNT: the per-request status check stops an inactive person
 * today, but a REACTIVATION (User Management, SCIM `active:true`) would bring back every session, feed URL, reset link and
 * MCP token issued before the deactivation, some of which may have leaked meanwhile. Revocation makes "deactivated" mean
 * those credentials are gone for good.
 *
 * WHAT IT DELIBERATELY LEAVES ALONE: workspace credentials (ApiKey, AttestationShareLink, the kiosk and attendance-source
 * secrets, the git connection). They belong to the workspace, not the person, and revoking them would break integrations
 * other people rely on; the seeded exit checklist has an ADMIN task to review the API keys the leaver created (D9).
 * Two-factor secrets and recovery codes are second factors, not credentials on their own: a reactivated person keeps them.
 *
 * Never call revokeUserAccess inside a transaction: it uses the tenant client directly, and the caller's locks must be
 * released first (D14: access revocation runs after the commit).
 */
import type { Prisma } from "@prisma/client";
import { serverTimezone } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { errorCodeOf } from "../utils/error-code.js";
import { dateKeyToUtc } from "../utils/recipient-time.js";
import { todayKeyFor } from "./attendance-day-status.js";
import { endPrivateOfLeaver } from "./buddy/private/end.js";

/** Why access is being revoked: logged on a failure, so an operator can tell the paths apart. */
export type UserAccessCause = "admin" | "bulk" | "delete" | "exit" | "scim";

/**
 * D8: the person goes INACTIVE, inside the caller's transaction (which already holds their User row FOR UPDATE). Returns
 * whether this call changed anything: an already INACTIVE or deleted person, or an unknown id, is `{ changed: false }`.
 * Access revocation is NOT done here: call revokeUserAccess after the commit.
 */
export async function deactivateUserTx(tx: Prisma.TransactionClient, userId: string): Promise<{ changed: boolean }> {
  const row = await tx.user.findUnique({ where: { id: userId }, select: { status: true, deletedAt: true } });
  if (!row || row.deletedAt || row.status === "INACTIVE") return { changed: false };
  await tx.user.update({ where: { id: userId }, data: { status: "INACTIVE" } });
  return { changed: true };
}

/** One revocation step: a conditional write that touches live rows only. */
type RevokeStep = readonly [name: string, run: (userId: string, now: Date) => Promise<unknown>];

const REVOKE_STEPS: readonly RevokeStep[] = [
  ["sessions", (userId, now) => prisma.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } })],
  ["device_keys", (userId) => prisma.deviceKey.deleteMany({ where: { userId } })],
  ["push_devices", (userId) => prisma.pushDevice.deleteMany({ where: { userId } })],
  ["private_chat_devices", (userId) => endPrivateOfLeaver(userId)],
  ["calendar_feed", (userId) => prisma.calendarFeedToken.deleteMany({ where: { userId } })],
  ["password_reset_links", (userId) => prisma.passwordResetToken.deleteMany({ where: { userId, usedAt: null } })],
  ["mcp_credentials", (userId, now) => prisma.mcpCredential.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } })],
  [
    "approval_delegations",
    (userId, now) =>
      prisma.approvalDelegation.updateMany({
        where: {
          revokedAt: null,
          // The window has not ended: today's server day is still inside it, or it starts later.
          endDate: { gte: dateKeyToUtc(todayKeyFor(now, null, serverTimezone)) },
          OR: [{ delegateId: userId }, { delegatorId: userId }]
        },
        data: { revokedAt: now, revokedById: null }
      })
  ]
];

/**
 * D8: ends every credential the person holds (see the header). After the commit; never throws; idempotent. A failing step
 * is logged by user id, step and error code, and the remaining steps still run.
 */
export async function revokeUserAccess(userId: string, cause: UserAccessCause): Promise<void> {
  const now = new Date();
  for (const [name, run] of REVOKE_STEPS) {
    try {
      await run(userId, now);
    } catch (error) {
      console.error(`[user-access] ${name} not revoked for user ${userId} (${cause}): ${errorCodeOf(error)}`);
    }
  }
}
