/**
 * HRMS phase 7 route, mounted by hrmsRouter (whose router-wide requireAuth runs first) at /profile/me/payroll, BEFORE
 * /profile: "My payroll days", the caller's own row from each locked month (plan 7 D13; services/hr-payroll/payroll-self.ts).
 *
 *   GET /?months=1..24     signed in (S8), any human, no hr:* key; its own limiter     getMyPayrollView
 *
 * THE RULES:
 *   - The person is always req.user (the service loads that User row and matches snapshot rows to ITS id); never a query, a
 *     body or a route param.
 *   - The query has one known key, `months` ("1".."24", default 12); anything else is 422 HR_PAYROLL_SELF_INVALID with a fixed
 *     message (the service parses it: validate() discards its parse).
 *   - With payroll off the answer is { enabled: false, months: [] }. Locked figures only, never bank or PAN (D10, D13).
 *   - The limiter (HR_MY_PAYROLL_PER_HOUR an hour per user per workspace, its OWN bucket, never per IP) runs after sign-in;
 *     past it, 429 HR_PAYROLL_SELF_RATE_LIMITED.
 *   - Every response, refusals included, is Cache-Control: no-store. Not audited (D16: reading your own figures is not a PII
 *     access). Errors: AppErrors pass through; then hrRouteErrors("hr-my-payroll").
 *   - D16: nothing AI, search or analytics imports this file.
 */
import { Router, type Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { tenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { getMyPayrollView } from "../services/hr-payroll/payroll-self.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn } from "./hr-documents.controller.js";

const ROUTE_TAG = "hr-my-payroll";
/** Reads one person may make per hour, per workspace (plan 7 Task 5). */
export const HR_MY_PAYROLL_PER_HOUR = 30;

export const hrMyPayrollRateLimit = rateLimit({
  windowMs: 60 * 60_000,
  limit: HR_MY_PAYROLL_PER_HOUR,
  standardHeaders: true,
  keyGenerator: (req: Request) => {
    const org = tenantContext.getStore()?.orgId ?? "-";
    return req.user ? `hr-my-payroll:${org}:${req.user.id}` : `hr-my-payroll:${org}:ip:${ipKeyGenerator(req.ip ?? "unknown", 64)}`;
  },
  handler: (_req, _res, next) => {
    next(new AppError(429, "You've opened this a lot in the last hour. Try again later.", { code: "HR_PAYROLL_SELF_RATE_LIMITED" }));
  }
});

export const hrMyPayrollRouter = Router();
hrMyPayrollRouter.use(hrNoStore, hrSignedIn);

hrMyPayrollRouter.get("/", hrMyPayrollRateLimit, async (req, res) => {
  res.json(await getMyPayrollView(hrActorOf(req), req.query));
});

hrMyPayrollRouter.use(hrFormErrors("HR_PAYROLL_SELF_INVALID"), hrRouteErrors(ROUTE_TAG));
