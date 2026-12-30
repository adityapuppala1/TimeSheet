/**
 * HRMS phase 7 routes, mounted by hrmsRouter (whose router-wide requireAuth runs first) at /payroll beside
 * hr-payroll.controller.ts: the provider-profile export, the corrections file, bank and PAN, the F&F inputs file and the
 * attendance register (plan 7 Task 2; D6, D9, D10, D11).
 *
 *   GET /:month/export.csv?profile=&bank=&corrections=&version=   hr:payroll; bank=1 also needs the workspace setting
 *                                                                  and hr:sensitive:view               exportPayrollCsv
 *                                                                  pay=1 also needs the pay setting and sight of pay (phase 8 D24)
 *   GET /:month/fnf.csv                                            hr:payroll                          exportFnfCsv
 *   GET /:month/register.csv                                       hr:payroll                          exportRegisterCsv
 *
 * NO ROUTER-WIDE MIDDLEWARE: hrPayrollRouter (Task 3) is mounted on the same /payroll prefix before this one, so every
 * piece here is attached per route, and the error tail only sees errors raised by these routes.
 *
 * THE RULES:
 *   - The gate is the hr:payroll key on the active role (assertPayrollAccess in its module-on form: 403
 *     HR_PAYROLL_FORBIDDEN), whatever the payroll module's state: these are reads, so they keep working for hr:payroll
 *     holders with the module off or downgraded (D2). An ADMIN without the key is refused. Permission keys, never roles.
 *   - :month is "YYYY-MM" (months 01-12), else 422 HR_PAYROLL_MONTH_INVALID before any gate.
 *   - The export query is parsed with the strict shared schema (no z.coerce; flags are "1" or "0"). A missing or unknown
 *     profile is 422 HR_PAYROLL_PROFILE_INVALID; any other bad or unknown key 422 HR_PAYROLL_EXPORT_INVALID. Messages
 *     are fixed and never quote the input. fnf.csv and register.csv take no query.
 *   - bank=1 (D10) needs HrmsSettings.includeBankInPayrollExport AND hr:sensitive:view, else 403
 *     HR_PAYROLL_BANK_FORBIDDEN, checked before any allowance is spent.
 *   - Allowances (their own buckets, per user per workspace, never per IP), after the gate: 30 files an hour across the
 *     three routes, and 10 bank exports an hour; past either, 429 HR_PAYROLL_EXPORT_LIMIT.
 *   - Every response, refusals included, is Cache-Control: no-store + Pragma: no-cache; a file is text/csv, an
 *     attachment, nosniff. Every download is audited by the service (D16).
 *   - Errors: AppErrors pass through; then hrRouteErrors (lock contention 409 HR_REQUEST_BUSY; anything else a generic
 *     500 HR_INTERNAL logged by code only).
 *   - Nothing AI, search or analytics imports this file (hr-documents-ai-boundary.test.ts, D16).
 */
import { Router, type Request, type RequestHandler, type Response } from "express";
import {
  HR_PAYROLL_PROFILE_MESSAGE,
  hrPayrollExportQuerySchema,
  hrStrictObject,
  isHrPayrollMonth,
  isHrPayrollProfile,
  permissions
} from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { hrSharedRateLimit } from "../middleware/hr-shared-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { getHrmsSettings } from "../services/hrms-settings.service.js";
import { assertBenefitExportAllowed } from "../services/hr-benefits/payroll.js";
import { assertPayExportAllowed } from "../services/hr-pay/export-columns.js";
import { assertPayrollAccess, payrollModeOf } from "../services/hr-payroll/payroll-access.js";
import { exportFnfCsv } from "../services/hr-payroll/payroll-fnf.js";
import { benefitsWithCorrections, exportPayrollCsv, exportRegisterCsv, payWithCorrections } from "../services/hr-payroll/payroll-render.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn } from "./hr-documents.controller.js";

const ROUTE_TAG = "hr-payroll-export";
/** Files one person may download per hour, per workspace, across the three routes. */
export const HR_PAYROLL_EXPORTS_PER_HOUR = 30;
/** Exports with bank and PAN (D10) or with pay (programme phase 8 D24) one person may make per hour, per workspace. */
export const HR_PAYROLL_BANK_EXPORTS_PER_HOUR = 10;
const LIMIT_MESSAGE = "You've downloaded a lot of payroll files in the last hour. Try again later.";
const noQuery = hrStrictObject({});

/** Shared across API replicas (gap fix A3); fails CLOSED (503) when the shared counter cannot be reached. */
function limiter(bucket: string, limit: number, skip?: (req: Request) => boolean): RequestHandler {
  return hrSharedRateLimit({
    bucket,
    windowMs: 60 * 60_000,
    limit,
    failMode: "closed",
    ...(skip ? { skip } : {}),
    handler: (_req, _res, next) => {
      next(new AppError(429, LIMIT_MESSAGE, { code: "HR_PAYROLL_EXPORT_LIMIT" }));
    }
  });
}

const wantsBank = (req: Request) => req.query.bank === "1";
const wantsPay = (req: Request) => req.query.pay === "1";
const wantsBenefits = (req: Request) => req.query.benefits === "1";
export const hrPayrollExportRateLimit = limiter("hr-payroll-export", HR_PAYROLL_EXPORTS_PER_HOUR);
export const hrPayrollBankExportRateLimit = limiter("hr-payroll-bank-export", HR_PAYROLL_BANK_EXPORTS_PER_HOUR, (req) => !wantsBank(req) && !wantsPay(req) && !wantsBenefits(req));

/** :month first: a malformed month is refused before any gate. */
const monthCheck: RequestHandler = (req, _res, next) => {
  next(isHrPayrollMonth(req.params.month) ? undefined : new AppError(422, "Pass the month as YYYY-MM.", { code: "HR_PAYROLL_MONTH_INVALID" }));
};

/** hr:payroll, in any module state (these are reads, D2). */
const payrollGate: RequestHandler = (req, _res, next) => {
  try {
    assertPayrollAccess(req.user!, { hrms: true });
    next();
  } catch (error) {
    next(error);
  }
};

/** D10: bank=1 needs the workspace setting AND hr:sensitive:view. */
const bankGate: RequestHandler = async (req, _res, next) => {
  try {
    if (!wantsBank(req)) return next();
    const allowed = req.user?.permissions?.includes(permissions.HR_SENSITIVE_VIEW) && (await getHrmsSettings()).includeBankInPayrollExport;
    next(allowed ? undefined : new AppError(403, "Exporting bank details needs the workspace setting and sensitive-field access.", { code: "HR_PAYROLL_BANK_FORBIDDEN" }));
  } catch (error) {
    next(error);
  }
};

/** Programme phase 8 D24: pay=1 needs the pay setting, the module and sight of pay; never in a corrections file. */
const payGate: RequestHandler = async (req, _res, next) => {
  try {
    if (!wantsPay(req)) return next();
    if (req.query.corrections === "1") throw payWithCorrections();
    await assertPayExportAllowed(hrActorOf(req));
    next();
  } catch (error) {
    next(error);
  }
};

/** benefits=1 needs the module and hr:benefits; never in a corrections file. */
const benefitsGate: RequestHandler = async (req, _res, next) => {
  try {
    if (!wantsBenefits(req)) return next();
    if (req.query.corrections === "1") throw benefitsWithCorrections();
    await assertBenefitExportAllowed(hrActorOf(req));
    next();
  } catch (error) {
    next(error);
  }
};

/** A missing or unknown profile has its own code (the dialog says which format to pick). */
function exportQueryOf(req: Request) {
  const raw = req.query.profile;
  if (typeof raw !== "string" || !isHrPayrollProfile(raw.toUpperCase())) {
    throw new AppError(422, HR_PAYROLL_PROFILE_MESSAGE, { code: "HR_PAYROLL_PROFILE_INVALID" });
  }
  return hrPayrollExportQuerySchema.parse(req.query);
}

function sendCsv(res: Response, file: { filename: string; body: string }): void {
  const bytes = Buffer.from(file.body, "utf8");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Length", String(bytes.length));
  res.end(bytes);
}

const monthOf = (req: Request) => String(req.params.month);
const base = [hrNoStore, hrSignedIn, monthCheck, payrollGate];

export const hrPayrollExportRouter = Router();

hrPayrollExportRouter.get("/:month/export.csv", ...base, bankGate, payGate, benefitsGate, hrPayrollExportRateLimit, hrPayrollBankExportRateLimit, async (req, res) => {
  const query = exportQueryOf(req);
  const file = await exportPayrollCsv(hrActorOf(req), {
    month: monthOf(req),
    profile: query.profile,
    withBank: query.bank,
    corrections: query.corrections,
    withPay: query.pay,
    withBenefits: query.benefits,
    version: query.version,
    actor: hrActorOf(req),
    mode: await payrollModeOf()
  });
  sendCsv(res, file);
});

hrPayrollExportRouter.get("/:month/fnf.csv", ...base, hrPayrollExportRateLimit, async (req, res) => {
  noQuery.parse(req.query);
  sendCsv(res, await exportFnfCsv(hrActorOf(req), monthOf(req)));
});

hrPayrollExportRouter.get("/:month/register.csv", ...base, hrPayrollExportRateLimit, async (req, res) => {
  noQuery.parse(req.query);
  sendCsv(res, await exportRegisterCsv(hrActorOf(req), monthOf(req), { mode: await payrollModeOf() }));
});

hrPayrollExportRouter.use(hrFormErrors("HR_PAYROLL_EXPORT_INVALID"), hrRouteErrors(ROUTE_TAG));
