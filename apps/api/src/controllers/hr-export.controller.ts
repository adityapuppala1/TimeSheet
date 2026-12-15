/**
 * HRMS phase 6 routes, mounted by hrmsRouter (whose router-wide requireAuth runs first) at /exports: Download my data
 * (the self edition, no module gate) and HR's edition of a person's data (plan 6 Task 6; D1, D12, D13).
 *
 *   GET /me?format=json|pdf                signed in; the export limiter            exportMyHrData
 *   GET /people/:userId?format=json|pdf    hr:view AND hr:manage; the export limiter exportPersonHrData (never yourself:
 *                                                                                    403 HR_EXPORT_USE_SELF)
 *
 * THE RULES:
 *   - The actor is always req.user with req.ip; the self edition's subject is the session's user, never input.
 *   - The query has one known key, `format` ("json" or "pdf"); anything else is 422 HR_EXPORT_INVALID "Choose JSON or PDF."
 *   - A :userId that is not 1-191 characters is 404 HR_PERSON_NOT_FOUND before any gate (no oracle).
 *   - The limiter (5 an hour per user per workspace, its OWN bucket) runs after the gate, so a refused caller spends none of it;
 *     past it, 429 HR_EXPORT_RATE_LIMITED.
 *   - Every response, refusals included, is Cache-Control: no-store + Pragma: no-cache. A file is a
 *     `Content-Disposition: attachment` with X-Content-Type-Options: nosniff, named my-hr-data-<yyyy-mm-dd>.json|pdf (self) or
 *     hr-record-<yyyy-mm-dd>.json|pdf (HR edition): no name or id in the file name.
 *   - Errors: AppErrors pass through (the web reads { code, message } out of the blob); then hrRouteErrors("hr-export").
 *   - Nothing AI, search or analytics imports this file (hr-documents-ai-boundary.test.ts, D15).
 */
import { Router, type Request, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import { hrExportFormats, hrStrictObject, permissions } from "@timesheet/shared";
import { tenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { requireHrAccess } from "../middleware/hr-access.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { exportMyHrData, exportPersonHrData, type HrExportFile } from "../services/hr-export/export.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn, isHrRouteId } from "./hr-documents.controller.js";

const ROUTE_TAG = "hr-export";
/** Exports one person may make per hour, per workspace (D12). */
export const HR_EXPORTS_PER_HOUR = 5;
const FORMAT_MESSAGE = "Choose JSON or PDF.";

const formatQuery = hrStrictObject({ format: z.enum(hrExportFormats, FORMAT_MESSAGE) });

/** Its OWN bucket, per user per workspace, never per IP (an office behind one NAT must not share it). */
export const hrExportRateLimit = rateLimit({
  windowMs: 60 * 60_000,
  limit: HR_EXPORTS_PER_HOUR,
  standardHeaders: true,
  keyGenerator: (req: Request) => {
    const org = tenantContext.getStore()?.orgId ?? "-";
    return req.user ? `hr-export:${org}:${req.user.id}` : `hr-export:${org}:ip:${ipKeyGenerator(req.ip ?? "unknown", 64)}`;
  },
  handler: (_req, _res, next) => {
    next(new AppError(429, "You've downloaded a lot in the last hour. Try again later.", { code: "HR_EXPORT_RATE_LIMITED" }));
  }
});

const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });

function sendExport(res: Response, file: HrExportFile): void {
  res.setHeader("Content-Type", file.contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${file.fileName}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Length", String(file.body.length));
  res.end(file.body);
}

export const hrExportRouter = Router();
hrExportRouter.use(hrNoStore, hrSignedIn);
hrExportRouter.param("userId", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : personNotFound());
});

hrExportRouter.get("/me", hrExportRateLimit, async (req, res) => {
  const { format } = formatQuery.parse(req.query);
  sendExport(res, await exportMyHrData(hrActorOf(req), format));
});

hrExportRouter.get("/people/:userId", requireHrAccess(permissions.HR_VIEW), requireHrAccess(permissions.HR_MANAGE), hrExportRateLimit, async (req, res) => {
  const { format } = formatQuery.parse(req.query);
  sendExport(res, await exportPersonHrData(hrActorOf(req), String(req.params.userId), format));
});

hrExportRouter.use(hrFormErrors("HR_EXPORT_INVALID"), hrRouteErrors(ROUTE_TAG));
