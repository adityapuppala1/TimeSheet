/**
 * HRMS phase 7 (plan 7 D6): "changed since lock", and the locked month as its snapshot holds it.
 *
 * WHY CHANGES HAPPEN WHILE LOCKED: assertMonthOpen refuses attendance and leave writes, but a join day, a deactivation,
 * a leave-year settlement or a phase 6 exit can still move a row. The month page shows them ("These changes happened
 * after the lock. Re-open the month to include them.").
 *
 * THE COMPARISON: the bound snapshot's rows against a LIVE computation built with the options the snapshot records
 * (report.rules.leavers / hrColumns, Task 2), so a snapshot taken with the module off is compared like for like.
 * diffPayrollRows (payroll-diff.ts, pure) gives ADDED, REMOVED and CHANGED people with their differing columns in
 * integer units (D7). On top, "Bank details changed after the lock": people with an APPROVED PROFILE_SENSITIVE request on
 * the `bank` field decided after the lock (the payroll-fraud guard of spec 3.2) are flagged; field and day only, never a
 * value. A person whose only change is their bank details is listed as CHANGED with no columns.
 *
 * The view lists at most HR_PAYROLL_CHANGES_MAX people with the total. The re-open request (payroll-reopen.handler.ts)
 * uses the FULL list (never truncated) to work out whose own figures changed (D5).
 *
 * Plain reads, no locks (D15). hr:payroll only (the route and the service); audited hr.payroll_changes_viewed { month } (D16): the
 * month, never a name or a figure.
 */
import { HR_PAYROLL_CHANGES_MAX, permissions, type HrPayrollChange, type HrPayrollChangesView, type HrPersonRef } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { audit } from "../audit.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { computePayrollMonth, monthRange, type PayrollRegister, type PayrollReport, type PayrollRow } from "../payroll-export.service.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { HR_PAYROLL_FORBIDDEN_MESSAGE } from "./payroll-access.js";
import { changedPayrollUserIds, diffPayrollRows, type HrPayrollColumnChange } from "./payroll-diff.js";

/** The bound snapshot of a LOCKED month, parsed. */
export interface LockedMonth {
  month: string;
  version: number;
  snapshotId: string;
  lockedAt: Date;
  report: PayrollReport;
  register: PayrollRegister;
}

export const monthNotLocked = (month: string) =>
  new AppError(409, `${payrollMonthLabel(month)} is not locked.`, { code: "PAYROLL_MONTH_NOT_LOCKED" });

/** The month as its current lock holds it. 409 PAYROLL_MONTH_NOT_LOCKED when it is open, or a lock is still being
 *  taken (LOCKED with no snapshot yet). */
export async function readLockedMonth(month: string): Promise<LockedMonth> {
  monthRange(month);
  const row = await prisma.payrollMonthLock.findUnique({ where: { month }, select: { status: true, snapshotId: true } });
  if (row?.status !== "LOCKED" || !row.snapshotId) throw monthNotLocked(month);
  const snap = await prisma.payrollMonthSnapshot.findUnique({ where: { id: row.snapshotId }, select: { id: true, version: true, lockedAt: true, report: true } });
  if (!snap) throw new AppError(500, "The locked payroll snapshot is missing.", { code: "PAYROLL_SNAPSHOT_MISSING" });
  const stored = JSON.parse(snap.report) as { report: PayrollReport; register: PayrollRegister };
  return { month, version: snap.version, snapshotId: snap.id, lockedAt: snap.lockedAt, report: stored.report, register: stored.register };
}

/** One person's change, before names: the diff plus the bank flag. */
export interface PayrollChangeEntry {
  userId: string;
  name: string;
  employeeCode: string | null;
  kind: "ADDED" | "REMOVED" | "CHANGED";
  columns: HrPayrollColumnChange[];
  bankChangedAfterLock: boolean;
}

export interface PayrollChangesFacts {
  locked: LockedMonth;
  /** Every changed person, in code, name, id order. Never truncated. */
  entries: PayrollChangeEntry[];
  /** Everyone in the month, locked or live. */
  monthUserIds: Set<string>;
}

/** Code (people without one last), then name, then id, by code unit: diffPayrollRows' order, on every server. */
function byCodeThenName(a: PayrollChangeEntry, b: PayrollChangeEntry): number {
  if (a.employeeCode !== b.employeeCode) {
    if (a.employeeCode === null) return 1;
    if (b.employeeCode === null) return -1;
    return a.employeeCode < b.employeeCode ? -1 : 1;
  }
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.userId === b.userId) return 0;
  return a.userId < b.userId ? -1 : 1;
}

/** D6: who had an approved bank change decided after the lock. Field and day only; never a value. */
async function bankChangedSince(lockedAt: Date): Promise<Set<string>> {
  const rows = await prisma.hrChangeRequest.findMany({
    where: { kind: { in: ["PROFILE_SENSITIVE", "JOINING_DETAILS"] }, field: "bank", status: "APPROVED", decidedAt: { gt: lockedAt } },
    select: { subjectUserId: true }
  });
  return new Set(rows.map((r) => r.subjectUserId.toLowerCase()));
}

/**
 * Gap fix B2 (2026-12-16): whose own figures changed since the month's LAST lock (its newest snapshot), for the lock
 * checker rule of a re-lock (the same rule as the re-open, D5): every person ADDED, REMOVED or CHANGED between that
 * snapshot and `live` (changedPayrollUserIds), plus anyone in the month with an approved bank change decided after that
 * lock (D6). Lower-cased ids. Null when the month was never locked (a first lock has nothing to compare with). Plain reads.
 */
export async function changedSinceLastLock(month: string, live: Pick<PayrollReport, "rows">): Promise<Set<string> | null> {
  const snap = await prisma.payrollMonthSnapshot.findFirst({
    where: { month, version: { gt: 0 } },
    orderBy: { version: "desc" },
    select: { report: true, lockedAt: true }
  });
  if (!snap) return null;
  const previous = (JSON.parse(snap.report) as { report: PayrollReport }).report;
  const changed = changedPayrollUserIds(previous, live);
  const inMonth = new Set([...previous.rows, ...live.rows].map((r) => r.userId.toLowerCase()));
  for (const id of await bankChangedSince(snap.lockedAt)) if (inMonth.has(id)) changed.add(id);
  return changed;
}

/** Whether the month has a locked version behind it (B2: only then is there a "since the last lock"). */
export async function hasPreviousLock(month: string): Promise<boolean> {
  return (await prisma.payrollMonthSnapshot.count({ where: { month, version: { gt: 0 } } })) > 0;
}

/** The locked month against a live computation built the same way, every change, untruncated. */
export async function computePayrollChanges(month: string, now: Date = new Date()): Promise<PayrollChangesFacts> {
  const locked = await readLockedMonth(month);
  const rules = locked.report.rules as PayrollReport["rules"] & { leavers?: boolean; hrColumns?: boolean };
  const flags = { ...(rules.leavers === true ? { leavers: true } : {}), ...(rules.hrColumns === true ? { hrColumns: true } : {}) };
  const [live, bank] = await Promise.all([computePayrollMonth(month, { now, ...flags }), bankChangedSince(locked.lockedAt)]);
  const lockedRows: readonly PayrollRow[] = locked.report.rows;
  const liveRows: readonly PayrollRow[] = live.report.rows;
  const byId = new Map<string, PayrollRow>();
  for (const r of [...lockedRows, ...liveRows]) byId.set(r.userId.toLowerCase(), r);
  const entries: PayrollChangeEntry[] = diffPayrollRows(lockedRows, liveRows).map((d) => ({
    userId: d.userId,
    name: d.name,
    employeeCode: d.employeeCode,
    kind: d.kind,
    columns: d.columns,
    bankChangedAfterLock: bank.has(d.userId.toLowerCase())
  }));
  const listed = new Set(entries.map((e) => e.userId.toLowerCase()));
  for (const id of bank) {
    const row = byId.get(id);
    // Only people in the month matter to its payroll.
    if (!row || listed.has(id)) continue;
    entries.push({ userId: row.userId, name: row.name, employeeCode: row.employeeCode, kind: "CHANGED", columns: [], bankChangedAfterLock: true });
  }
  entries.sort(byCodeThenName);
  return { locked, entries, monthUserIds: new Set(Array.from(byId.values(), (r) => r.userId)) };
}

/** GET /api/hr/payroll/:month/changes (hr:payroll, LOCKED months only). Audited with the month alone. */
export async function getPayrollChanges(actor: HrActor, month: string, now: Date = new Date()): Promise<HrPayrollChangesView> {
  // The route gates it too. Re-open checkers always hold hr:payroll (the handler viewPermission, D5), so an hr:approve
  // holder without it never needs this list (D13).
  if (!actor.permissions.includes(permissions.HR_PAYROLL)) throw new AppError(403, HR_PAYROLL_FORBIDDEN_MESSAGE, { code: "HR_PAYROLL_FORBIDDEN" });
  const { locked, entries } = await computePayrollChanges(month, now);
  const shown = entries.slice(0, HR_PAYROLL_CHANGES_MAX);
  const users = await prisma.user.findMany({ where: { id: { in: shown.map((e) => e.userId) } }, select: { id: true, name: true, avatarUrl: true } });
  const refs = new Map(users.map((u) => [u.id.toLowerCase(), u]));
  const refOf = (e: PayrollChangeEntry): HrPersonRef => {
    const u = refs.get(e.userId.toLowerCase());
    return { id: e.userId, name: u?.name ?? e.name, avatarUrl: u?.avatarUrl ?? null };
  };
  const changes: HrPayrollChange[] = shown.map((e) => ({
    user: refOf(e),
    employeeCode: e.employeeCode,
    kind: e.kind,
    columns: e.columns.map((c) => ({ key: c.key, before: c.before, after: c.after })),
    bankChangedAfterLock: e.bankChangedAfterLock
  }));
  await audit(actor.id, "hr.payroll_changes_viewed", "PayrollMonthLock", month, { month });
  return { month, version: locked.version, total: entries.length, truncated: entries.length > shown.length, changes };
}
