/**
 * WHAT: the single-use link somebody approved to join a workspace sets their first password with
 * (signup Phase 1, docs/SIGNUP_AND_DOMAINS_PLAN.md §5.3).
 *
 * WHY IT RIDES THE PASSWORD-RESET MACHINERY. Same `PasswordResetToken` table, same token format,
 * same `/reset-password` page and `resetPassword` consumer (auth.service.ts) — a second "set your
 * password" flow would be a second thing to get right about token storage and single use. What
 * differs is only the lifetime (a reset link lives 30 minutes; "your request was approved" can sit in
 * an inbox over a weekend) and `welcome=1`, which the page uses to say "set" rather than "reset".
 *
 * Its own module rather than a function in auth.service.ts, which imports most of the auth stack:
 * the join-request service and its tests need this one function, not that.
 */
import { AppError } from "../middleware/error.js";
import { issueResetTokenFor } from "./reset-token.service.js";
import { tenantBaseUrl } from "./workspace-directory.service.js";

/** `user.email`: where the caller mails it. */
export async function issueSetPasswordLink(user: { id: string; email: string }, ttlMs: number): Promise<string> {
  // The same `<selector>.<verifier>` minting the reset link uses — see reset-token.service.ts.
  const rawToken = await issueResetTokenFor(user, ttlMs);
  if (rawToken === null) throw new AppError(409, "This account was changed a moment ago, so no link was sent. They can use Forgot password on the sign-in page.", { code: "ACCOUNT_CHANGED" });
  // tenantBaseUrl, never the request's Host: an emailed link built from a request header is
  // host-header injection (see workspace-directory.service.ts#tenantBaseUrl).
  return `${tenantBaseUrl()}/reset-password?token=${encodeURIComponent(rawToken)}&welcome=1`;
}
