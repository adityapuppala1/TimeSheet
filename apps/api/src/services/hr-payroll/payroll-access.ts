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
 *
 * WITH THE MODULE SWITCHED OFF, in a workspace whose plan has it and where two people have locked a month before
 * (assertTwoPersonLockKept), the old routes neither open such a month nor lock a new one: switching payroll off for a moment
 * is no way round the second person. Without that history, or without the plan, they work as they always did.
 */
import { permissions } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { isHrmsModuleInPlan, isHrmsModuleOn } from "../hrms-settings.service.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { assertPayrollRole, healPayrollLockFlag } from "../payroll-lock.service.js";
import { payrollMonthLabel, twoPersonLockedMonths } from "../payroll-month-guard.service.js";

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

/** Two people have locked a month here, or one was sent for lock approval: a refused request keeps who sent it back. */
async function twoPersonLockUsed(): Promise<boolean> {
  const [locked, sent] = await Promise.all([
    prisma.payrollMonthSnapshot.findFirst({ where: { preparedById: { not: null } }, select: { id: true } }),
    prisma.payrollMonthLock.findFirst({ where: { OR: [{ lockRequestedById: { not: null } }, { lockSentBackById: { not: null } }] }, select: { id: true } })
  ]);
  return locked !== null || sent !== null;
}

/** The module is off: the old lock and unlock, refused where they would undo what the two-person flow keeps. Never inside a
 *  transaction (the plan is a control-plane read, made only where that flow has been used). */
export async function assertTwoPersonLockKept(action: "lock" | "unlock", month: string): Promise<void> {
  const kept = action === "lock" ? await twoPersonLockUsed() : (await twoPersonLockedMonths([month])).has(month);
  if (!kept || !(await isHrmsModuleInPlan("payroll"))) return;
  if (action === "lock") {
    throw new AppError(409, "This workspace locks payroll with two people. A super admin can switch HR payroll on, then send the month for lock approval in People > Payroll.", { code: "PAYROLL_LOCK_NEEDS_APPROVAL" });
  }
  throw new AppError(409, `Two people locked ${payrollMonthLabel(month)}. A super admin can switch HR payroll on, then ask to re-open the month in People > Payroll. Another HR admin has to approve it.`, { code: "PAYROLL_REOPEN_NEEDS_REQUEST" });
}
