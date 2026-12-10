/**
 * THE payroll month guard: `assertMonthOpen(userId, dateKey)` refuses any change to a work date (or a
 * leave day) that falls in a LOCKED payroll month (payroll-lock.service.ts). One helper, called at the
 * real choke points, so "locked" means the same thing everywhere:
 *
 *   - every punch, whatever its source: attendance-ingest.service.ts#ingestPunch (an approved
 *     correction is a REGULARIZATION punch, so it passes here too);
 *   - asking for, and approving, a correction: attendance-regularization.service.ts;
 *   - revoking a day's punch or an approved correction: admin-revoke.service.ts;
 *   - leave applied for, approved, or cancelled after approval, when any of its days is in a locked
 *     month: leave.service.ts#applyLeave / decideOne / cancelLeave (an admin cancel goes through it);
 *   - late-mark confirm / waive / reverse for the month, and the hourly evaluation (it skips locked
 *     months): attendance-late-mark.service.ts;
 *   - the automatic punch-out sweep: attendance-punch-out.service.ts skips locked days;
 *   - comp-off asked for, and approved, for a worked day in the month: comp-off.service.ts;
 *   - overtime claimed, and approved, for a week whose Monday is in the month:
 *     attendance-overtime.service.ts;
 *   - logged hours created, edited (the day it leaves and the day it lands on) or deleted:
 *     timesheet.controller.ts#saveTimesheet / PATCH / DELETE (every way of logging goes through them);
 *   - logged hours approved, rejected or reopened: timesheet.controller.ts#loadUndecided (both
 *     decision cores, single and bulk), /:id/reopen, and decide-bulk refuses a whole selection that
 *     touches a locked month (assertBatchMonthsOpen) before deciding any of it. A timesheet rejection
 *     IS guarded, unlike the requests below: the register counts every entry that is not REJECTED;
 *   - a missed-day reason written: missed-day-reason.service.ts#saveMissedDayReason.
 *
 * Rejections and anything else that leaves the month's figures alone (rejecting a request, cancelling
 * a PENDING one) stay allowed, so the pending items of a locked month can still be cleared.
 *
 * OFF = NO GUARD: while GlobalAttendanceSettings.payrollLockEnabled is off nothing here touches the
 * lock table, so every existing path behaves exactly as before.
 *
 * FAILS CLOSED: a lock row in any LOCKED state (including one whose snapshot is still being written)
 * refuses, and a failed read throws rather than allowing the change.
 *
 * Kept tiny (prisma + settings only) so leave.service.ts and ingest can import it without a cycle
 * through the payroll report.
 */
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";

export const PAYROLL_MONTH_LOCKED = "PAYROLL_MONTH_LOCKED";

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2026-11" → "November 2026". Pure. */
export function payrollMonthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTH_NAMES[m - 1] ?? month} ${y}`;
}

/** Every "YYYY-MM" from the month of `fromKey` to the month of `toKey`, inclusive. Pure. */
export function monthsBetweenKeys(fromKey: string, toKey: string): string[] {
  const out: string[] = [];
  const [y0, m0] = fromKey.slice(0, 7).split("-").map(Number);
  const start = y0 * 12 + (m0 - 1);
  const end = toKey.slice(0, 7);
  // At most 20 years: a leave span is far shorter, and junk input cannot loop for long.
  for (let i = 0; i < 240; i++) {
    const index = start + i;
    const month = `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
    if (month > end) break;
    out.push(month);
  }
  return out;
}

/** The lock feature is on for this workspace. */
export async function isPayrollLockOn(settings?: { payrollLockEnabled?: boolean | null } | null): Promise<boolean> {
  const s = settings ?? (await getAttendanceSettings());
  return Boolean(s?.payrollLockEnabled);
}

/** Which of `months` are locked. Empty while the feature is off (no query at all). */
export async function lockedMonthsAmong(months: readonly string[], settings?: { payrollLockEnabled?: boolean | null } | null): Promise<Set<string>> {
  if (months.length === 0 || !(await isPayrollLockOn(settings))) return new Set();
  const rows = await prisma.payrollMonthLock.findMany({ where: { month: { in: [...new Set(months)] }, status: "LOCKED" }, select: { month: true } });
  return new Set(rows.map((r) => r.month));
}

export function lockedError(month: string): AppError {
  return new AppError(
    409,
    `${payrollMonthLabel(month)} is locked for payroll, so this change is not allowed. A payroll admin can unlock the month (with a reason) first.`,
    { code: PAYROLL_MONTH_LOCKED, details: { month } }
  );
}

/** Why a change on `dateKey` is refused (the month is locked), or null. Never throws AppError itself. */
export async function lockedMonthFor(dateKey: string, settings?: { payrollLockEnabled?: boolean | null } | null): Promise<string | null> {
  const month = dateKey.slice(0, 7);
  return (await lockedMonthsAmong([month], settings)).has(month) ? month : null;
}

/**
 * Refuses (409 PAYROLL_MONTH_LOCKED) a change to `dateKey` (YYYY-MM-DD) in a locked month. The lock
 * is workspace-wide; `userId` names whose day it is, for the caller's own audit, and is accepted so a
 * narrower lock later does not change a single call site.
 */
export async function assertMonthOpen(_userId: string | null, dateKey: string, settings?: { payrollLockEnabled?: boolean | null } | null): Promise<void> {
  const month = await lockedMonthFor(dateKey, settings);
  if (month) throw lockedError(month);
}

/** assertMonthOpen for every month a span of days touches (a leave request). */
export async function assertRangeOpen(_userId: string | null, fromKey: string, toKey: string, settings?: { payrollLockEnabled?: boolean | null } | null): Promise<void> {
  const months = monthsBetweenKeys(fromKey, toKey < fromKey ? fromKey : toKey);
  const locked = await lockedMonthsAmong(months, settings);
  const first = months.find((m) => locked.has(m));
  if (first) throw lockedError(first);
}
