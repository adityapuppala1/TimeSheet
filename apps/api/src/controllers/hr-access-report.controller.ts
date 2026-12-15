/**
 * HRMS phase 8 routes (plan 8 D1, D4, D6, D7), mounted by hrmsRouter (whose router-wide requireAuth runs first) at
 * /access-report: People > Data access log.
 *
 *   GET /             ?from=&to=&actorId=&subjectUserId=&category=&own=&cursor=    HrAccessLogPage        listHrAccessLog
 *   GET /export.csv   the same query without cursor                               the D6 CSV file        exportHrAccessLog
 *
 * THE RULES:
 *   - The gate is hr:config AND hr:view (D1: HR_ADMIN and SUPER_ADMIN in practice; HR holds no hr:config, so nobody watches
 *     their own watchers). It runs before any read, so a 403 says nothing. Permission keys, never role names. NO module gate:
 *     accountability for past access outlives switching People (HR) off or a plan downgrade.
 *   - The query is parsed by the service with the strict shared schema (no z.coerce): 422 HR_ACCESS_LOG_RANGE_INVALID,
 *     HR_ACCESS_LOG_CURSOR_INVALID or HR_ACCESS_LOG_INVALID, with fixed copy that never quotes the input.
 *   - The file: 10 an hour per person per workspace (in memory, per API replica, D13), past which 429
 *     HR_ACCESS_LOG_EXPORT_LIMIT; over 10,000 rows 422 HR_ACCESS_LOG_TOO_MANY (counted before any file is built). text/csv,
 *     an attachment named data-access-log-<from>-<to>.csv, nosniff.
 *   - Every answer, refusals included, is Cache-Control: no-store + Pragma: no-cache. The service records each first page
 *     and each file (hr.access_log_viewed / hr.access_log_exported).
 *   - Errors: AppErrors pass through; then hrRouteErrors (anything unexpected is a generic 500 HR_INTERNAL, logged by code).
 *   - Nothing AI, search or analytics imports this file (hr-documents-ai-boundary.test.ts, D8).
 */
import { Router, type Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { HR_ACCESS_LOG_EXPORTS_PER_HOUR, HR_ACCESS_LOG_EXPORT_LIMIT_MESSAGE, permissions } from "@timesheet/shared";
import { tenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { requireHrAccess } from "../middleware/hr-access.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { exportHrAccessLog, listHrAccessLog } from "../services/hr-access-report/access-report.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn } from "./hr-documents.controller.js";

const ROUTE_TAG = "hr-access-report";

/** Its OWN bucket, per user per workspace, never per IP (an office behind one NAT must not share it). */
export const hrAccessLogExportRateLimit = rateLimit({
  windowMs: 60 * 60_000,
  limit: HR_ACCESS_LOG_EXPORTS_PER_HOUR,
  standardHeaders: true,
  // A refused file (422 too many rows, a 500) is not a download: only files actually sent spend the allowance.
  skipFailedRequests: true,
  keyGenerator: (req: Request) => {
    const org = tenantContext.getStore()?.orgId ?? "-";
    return req.user ? `hr-access-log-export:${org}:${req.user.id}` : `hr-access-log-export:${org}:ip:${ipKeyGenerator(req.ip ?? "unknown", 64)}`;
  },
  handler: (_req, _res, next) => {
    next(new AppError(429, HR_ACCESS_LOG_EXPORT_LIMIT_MESSAGE, { code: "HR_ACCESS_LOG_EXPORT_LIMIT" }));
  }
});

export const hrAccessReportRouter = Router();
hrAccessReportRouter.use(hrNoStore, hrSignedIn, requireHrAccess(permissions.HR_CONFIG), requireHrAccess(permissions.HR_VIEW));

hrAccessReportRouter.get("/", async (req, res) => {
  res.json(await listHrAccessLog(hrActorOf(req), req.query));
});

hrAccessReportRouter.get("/export.csv", hrAccessLogExportRateLimit, async (req, res) => {
  const file = await exportHrAccessLog(hrActorOf(req), req.query);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Length", String(file.body.length));
  res.end(file.body);
});

hrAccessReportRouter.use(hrFormErrors("HR_ACCESS_LOG_INVALID"), hrRouteErrors(ROUTE_TAG));
