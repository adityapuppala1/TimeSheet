/**
 * HRMS phase 7 (plan 7 D2, D19): who may run payroll, and the two legacy routes the two-person lock replaces.
 *
 * THE MODE is read once per request (payrollModeOf) and passed down: `isHrmsModuleOn` is a control-plane read, so it is
 * never called inside a transaction.
 *   - Module off: today's rule exactly (assertPayrollRole: ADMIN and SUPER_ADMIN), pinned by the existing payroll tests.
 *   - Module on: the `hr:payroll` key on the ACTIVE role's permissions (spec C1). An ADMIN without it is refused: workspace
 *     admins lose payroll once HR payroll is switched on (spec 3.1: ADMIN holds no hr:* key).
 *
 * With the module on, the direct lock and unlock under /api/leave/payroll* are refused (409): a lock needs a second
 * person (D4), and a re-open is a PAYROLL_REOPEN request (D5).
 */
import { permissions } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { assertPayrollRole, healPayrollLockFlag } from "../payroll-lock.service.js";

/** How payroll runs in this workspace right now. */
export interface PayrollMode {
  /** The HRMS payroll module is on (plan, core and payroll switches). */
  hrms: boolean;
}

/**
 * Reads the mode once. Never inside a transaction (a control-plane read). With the module on it also brings the stored
 * GlobalAttendanceSettings.payrollLockEnabled up to date (self-heal; the guards do not depend on it, as
 * isPayrollLockOn honours the module switch itself). A failed heal is logged by code and never fails the request.
 */
export async function payrollModeOf(): Promise<PayrollMode> {
  const hrms = await isHrmsModuleOn("payroll");
  if (hrms) {
    await healPayrollLockFlag().catch((error: unknown) => console.error(`[hr-payroll] lock flag heal failed: ${errorCodeOf(error)}`));
  }
  return { hrms };
}

export const HR_PAYROLL_FORBIDDEN_MESSAGE = "Payroll is run by HR in People > Payroll.";

/** D2: module on, the caller needs hr:payroll (403 HR_PAYROLL_FORBIDDEN); module off, the existing ADMIN rule. */
export function assertPayrollAccess(actor: { role: string; permissions?: readonly string[] }, mode: PayrollMode): void {
  if (!mode.hrms) {
    assertPayrollRole(actor);
    return;
  }
  if (!actor.permissions?.includes(permissions.HR_PAYROLL)) {
    throw new AppError(403, HR_PAYROLL_FORBIDDEN_MESSAGE, { code: "HR_PAYROLL_FORBIDDEN" });
  }
}

/** D2: module on, POST /api/leave/payroll/lock is refused; the month is sent for lock approval instead. */
export function assertLegacyLockAllowed(mode: PayrollMode): void {
  if (mode.hrms) throw new AppError(409, "Send the month for lock approval in People > Payroll.", { code: "PAYROLL_LOCK_NEEDS_APPROVAL" });
}

/** D2: module on, POST /api/leave/payroll/unlock is refused; a re-open is asked for instead. */
export function assertLegacyUnlockAllowed(mode: PayrollMode): void {
  if (mode.hrms) throw new AppError(409, "Ask to re-open the month in People > Payroll.", { code: "PAYROLL_REOPEN_NEEDS_REQUEST" });
}
