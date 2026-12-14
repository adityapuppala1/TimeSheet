/**
 * The ONE reveal allowance for People (HR) (plan 1b Task 7; plan 2 D2 and Task 5). Every route that
 * returns a decrypted or unmasked HR value uses this single limiter instance, so the approvals reveal
 * (POST /api/hr/approvals/:id/reveal) and the profile reveals (POST /api/hr/profile/me/reveal,
 * POST /api/hr/people/:userId/profile/reveal) draw on one bucket per user per workspace. A second
 * instance would be a second allowance: a script could alternate routes and double its rate.
 *
 * Mount it AFTER the route's permission gate, so a refused caller spends none of it.
 */
import type { Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { tenantContext } from "../config/tenant-context.js";
import { AppError } from "./error.js";

/** Reveals one person may make per minute, across every HR reveal route. Enough to review a batch; a
 *  script walking every record trips it, and each reveal it did make is already in the audit log. */
export const HR_REVEALS_PER_MINUTE = 30;

export const hrRevealRateLimit = rateLimit({
  windowMs: 60_000,
  limit: HR_REVEALS_PER_MINUTE,
  standardHeaders: true,
  // Per user per workspace (the tenant resolved for this request), never per IP: an office behind
  // one NAT must not share one allowance. The IP bucket is only for a request with no user, which
  // the gates before this limiter make unreachable.
  keyGenerator: (req: Request) => {
    const org = tenantContext.getStore()?.orgId ?? "-";
    return req.user ? `hr-reveal:${org}:${req.user.id}` : `hr-reveal:${org}:ip:${ipKeyGenerator(req.ip ?? "unknown", 64)}`;
  },
  handler: (_req, _res, next) => {
    next(new AppError(429, "Too many values viewed in a minute. Wait a moment and try again.", { code: "HR_REVEAL_RATE_LIMITED" }));
  }
});
