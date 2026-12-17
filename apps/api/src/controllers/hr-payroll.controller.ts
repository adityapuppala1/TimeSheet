/**
 * HRMS phase 7 routes, mounted by hrmsRouter (whose router-wide requireAuth runs first) at /payroll: People > Payroll's
 * month list, the month page, the two-person lock and the re-open request (plan 7 D3, D4, D5, D6). The export routes
 * live in hr-payroll-export.controller.ts (Task 2), on the same prefix, mounted after this router.
 *
 *   GET    /months                         hr:payroll or hr:approve   listPayrollMonths (an approver without hr:payroll:
 *                                                                     only the months whose lock request they can decide)
 *   GET    /:month                         hr:payroll or hr:approve   getPayrollMonthView (the same rule, else 403)
 *   POST   /:month/lock-request            hr:payroll, write limiter  requestPayrollLock { force, note }
 *   POST   /:month/lock-request/resend     hr:payroll, write limiter  resendPayrollLockRequest (the requester)
 *   DELETE /:month/lock-request            hr:payroll, write limiter  cancelPayrollLockRequest (the requester)
 *   POST   /:month/lock-approval           hr:approve, write limiter  approvePayrollLock { reviewHash } (never the requester)
 *   POST   /:month/lock-sent-back          hr:approve, write limiter  sendBackPayrollLock { reason }
 *   POST   /:month/reopen-requests         hr:payroll, write limiter  requestPayrollReopen { version, reason } (the
 *                                                                     PAYROLL_REOPEN request; HR approvals decides it)
 *   GET    /:month/changes                 hr:payroll                 getPayrollChanges (LOCKED months; audited)
 *
 * THE RULES (the 3a-6 HR route rules):
 *   - Gates are permission keys (requireHrAccess / requireAnyHrAccess), never role names; the services judge the rest
 *     (the S2 checker, the requester, the module switch on writes: 403 HRMS_MODULE_OFF; cancel and send back still work
 *     with the module off, D2).
 *   - :month must be YYYY-MM (01-12), else 404 HR_PAYROLL_MONTH_NOT_FOUND before any gate or read.
 *   - validate() discards its parse, so every body is parsed with the STRICT shared schema here and again in the service.
 *     Any ZodError is 422 HR_PAYROLL_INVALID with a fixed message; nothing answers with an input (a note or a reason).
 *   - Writes spend the HR write allowance (hrWriteRateLimit("payroll"): the checklist allowance's bucket) AFTER the gate. Reads spend nothing.
 *   - Every response is Cache-Control: no-store. Errors: AppErrors pass through; then hrRouteErrors("hr-payroll").
 *   - D16: nothing AI, search or analytics imports this file.
 */
import { Router, type Request } from "express";
import {
  hrPayrollLockApprovalSchema,
  hrPayrollLockRequestSchema,
  hrPayrollReopenRequestSchema,
  hrPayrollSendBackSchema,
  hrStrictObject,
  isHrPayrollMonth,
  permissions
} from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireAnyHrAccess, requireHrAccess } from "../middleware/hr-access.js";
import { hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { getPayrollChanges } from "../services/hr-payroll/payroll-changes.js";
import {
  approvePayrollLock,
  cancelPayrollLockRequest,
  requestPayrollLock,
  resendPayrollLockRequest,
  sendBackPayrollLock
} from "../services/hr-payroll/payroll-lock-flow.js";
import { getPayrollMonthView, listPayrollMonths } from "../services/hr-payroll/payroll-month-views.js";
import { requestPayrollReopen } from "../services/hr-payroll/payroll-reopen.handler.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn } from "./hr-documents.controller.js";

const ROUTE_TAG = "hr-payroll";

const noQuery = hrStrictObject({});
const noBody = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const monthOf = (req: Request) => String(req.params.month);
const monthNotFound = () => new AppError(404, "Payroll month not found", { code: "HR_PAYROLL_MONTH_NOT_FOUND" });

const payroll = requireHrAccess(permissions.HR_PAYROLL);
const approves = requireHrAccess(permissions.HR_APPROVE);
const payrollOrApprove = requireAnyHrAccess(permissions.HR_PAYROLL, permissions.HR_APPROVE);
const writeLimiter = hrWriteRateLimit("payroll");

export const hrPayrollRouter = Router();
hrPayrollRouter.use(hrNoStore, hrSignedIn);
hrPayrollRouter.param("month", (_req, _res, next, month: unknown) => {
  next(isHrPayrollMonth(month) ? undefined : monthNotFound());
});

hrPayrollRouter.get("/months", payrollOrApprove, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listPayrollMonths(hrActorOf(req)));
});

hrPayrollRouter.get("/:month", payrollOrApprove, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getPayrollMonthView(hrActorOf(req), monthOf(req)));
});

hrPayrollRouter.post("/:month/lock-request", payroll, writeLimiter, async (req, res) => {
  const body = hrPayrollLockRequestSchema.parse(bodyOf(req));
  res.json(await requestPayrollLock(hrActorOf(req), monthOf(req), body));
});

hrPayrollRouter.post("/:month/lock-request/resend", payroll, writeLimiter, async (req, res) => {
  const body = noBody.parse(bodyOf(req));
  res.json(await resendPayrollLockRequest(hrActorOf(req), monthOf(req), body));
});

hrPayrollRouter.delete("/:month/lock-request", payroll, writeLimiter, async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await cancelPayrollLockRequest(hrActorOf(req), monthOf(req)));
});

hrPayrollRouter.post("/:month/lock-approval", approves, writeLimiter, async (req, res) => {
  const body = hrPayrollLockApprovalSchema.parse(bodyOf(req));
  res.json(await approvePayrollLock(hrActorOf(req), monthOf(req), body));
});

hrPayrollRouter.post("/:month/lock-sent-back", approves, writeLimiter, async (req, res) => {
  const body = hrPayrollSendBackSchema.parse(bodyOf(req));
  res.json(await sendBackPayrollLock(hrActorOf(req), monthOf(req), body));
});

hrPayrollRouter.post("/:month/reopen-requests", payroll, writeLimiter, async (req, res) => {
  const body = hrPayrollReopenRequestSchema.parse(bodyOf(req));
  res.json(await requestPayrollReopen(hrActorOf(req), monthOf(req), body));
});

hrPayrollRouter.get("/:month/changes", payroll, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getPayrollChanges(hrActorOf(req), monthOf(req)));
});

hrPayrollRouter.use(hrFormErrors("HR_PAYROLL_INVALID"), hrRouteErrors(ROUTE_TAG));
