/**
 * The ONE reveal allowance for People (HR) (plan 1b Task 7; plan 2 D2 and Task 5). Every route that
 * returns a decrypted or unmasked HR value uses this single limiter instance, so the approvals reveal
 * (POST /api/hr/approvals/:id/reveal) and the profile reveals (POST /api/hr/profile/me/reveal,
 * POST /api/hr/people/:userId/profile/reveal) draw on one bucket per user per workspace. A second
 * instance would be a second allowance: a script could alternate routes and double its rate.
 *
 * Mount it AFTER the route's permission gate, so a refused caller spends none of it.
 */
import { AppError } from "./error.js";
import { hrSharedRateLimit } from "./hr-shared-rate-limit.js";

/** Reveals one person may make per minute, across every HR reveal route. Enough to review a batch; a
 *  script walking every record trips it, and each reveal it did make is already in the audit log. */
export const HR_REVEALS_PER_MINUTE = 30;

/** Per user per workspace, never per IP (an office behind one NAT must not share one allowance), counted through the
 *  shared store (gap fix A3: one allowance across API replicas). Fails CLOSED: a reveal whose rate cannot be checked is
 *  refused (503 HR_RATE_LIMIT_UNAVAILABLE). */
export const hrRevealRateLimit = hrSharedRateLimit({
  bucket: "hr-reveal",
  windowMs: 60_000,
  limit: HR_REVEALS_PER_MINUTE,
  failMode: "closed",
  handler: (_req, _res, next) => {
    next(new AppError(429, "Too many values viewed in a minute. Wait a moment and try again.", { code: "HR_REVEAL_RATE_LIMITED" }));
  }
});
