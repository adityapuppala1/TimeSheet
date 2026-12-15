/**
 * WHAT: whether a workspace refuses a password at sign-in (SSO only, or password login switched off).
 *
 * WHY ITS OWN MODULE: two senders choose a new account's first link by it. A join-request approval
 * (join-request.service.ts) and an account made for someone else (user-create.service.ts, the
 * `user.invite` mail, HRMS plan 4b D7) both mail a set-password link only when the login form would
 * accept the password it sets; otherwise they mail the sign-in page, where the identity provider's
 * button is. Moved here unchanged from join-request.service.ts so the two cannot drift apart.
 */
import { controlPrisma } from "../config/control-prisma.js";

/** The same test auth.service.ts#login refuses a password sign-in on — keep the two in step. */
export async function passwordSignInRefused(orgId: string): Promise<boolean> {
  const method = await controlPrisma.orgAuthMethod.findUnique({ where: { organizationId: orgId }, select: { requireSsoOnly: true, passwordLoginEnabled: true } });
  return Boolean(method && (method.requireSsoOnly || !method.passwordLoginEnabled));
}
