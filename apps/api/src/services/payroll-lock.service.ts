/**
 * 7.x payroll month lock: an admin who runs the payroll export (ADMIN or SUPER_ADMIN, the same role
 * leave.controller.ts has always required for /leave/payroll) LOCKS a month after review. OFF by
 * default (GlobalAttendanceSettings.payrollLockEnabled): while off there is no lock UI, no guard runs
 * and every export is computed live, exactly as before.
 *
 * LOCK = an immutable PayrollMonthSnapshot: the summary report and the daily register (JSON) plus the
 * two CSVs exactly as exported, with a SHA-256 over all three. While a month is locked:
 *   - re-exporting it returns the snapshot, byte for byte (a filtered export is rebuilt from the
 *     snapshot's rows, never from live data);
 *   - every change that would alter it is refused (payroll-month-guard.service.ts#assertMonthOpen).
 * A month can be locked only once it is over EVERYWHERE (monthIsOver: UTC-12, the last timezone to
 * finish a day), and not while items are pending unless the admin chose "lock anyway" (`force`).
 *
 * UNLOCK needs a reason (5-500 characters), is audited, and bumps the version. Snapshots are never
 * updated or deleted: the next lock writes a new version beside the old one.
 *
 * CONCURRENCY. PayrollMonthLock.month is UNIQUE and every transition is a conditional write:
 *   - the first lock of a month is an INSERT: of two admins racing, one gets P2002 → 409;
 *   - a re-lock / unlock is `updateMany where { month, status, version }`: only one sees count = 1.
 * CLAIM FIRST, THEN SNAPSHOT: the row goes LOCKED (so the guards already refuse changes) before the
 * snapshot is computed and stored; the snapshot is then bound to that exact version in one
 * transaction. If computing or storing fails, the claim is released. A claim left behind by a crash
 * (LOCKED, no snapshot, older than STALE_CLAIM_MS) can be taken over by the next lock.
 * IN-FLIGHT WRITES: the guards run before a write's own transaction, so a change whose guard passed a
 * moment BEFORE the claim can still commit after it. So the month is computed, then computed again
 * after a short pause (SETTLE_MS), and stored only once two passes agree (settledMonth): a late commit
 * makes them differ and the month is recomputed, up to MAX_SNAPSHOT_PASSES, else 409 and the claim is
 * released. Comparing the whole computed month, rather than a fingerprint of chosen tables, means no
 * table the report reads can be left out. Residual: a write that passed its guard before the claim
 * and commits only after the confirming pass (seconds later) is not in the snapshot; the audit log
 * has it.
 *
 * NOTIFICATIONS (dispatchNotification, own categories and toggles, never the super-admin audit BCC:
 * the recipients ARE the admin audience): month locked / unlocked to every payroll admin but the
 * actor (attendance.payroll_lock, emailed by default), and "last month is ready to review, N pending"
 * on the first working day (attendance.payroll_ready, email ON by default). Employees are NOT told when their
 * month is locked (not built). A failed notification never undoes a lock or an unlock.
 */
import { createHash } from "node:crypto";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { zonedParts } from "../utils/recipient-time.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { withTeamFilters, type TeamFilters } from "./attendance-team-filters.service.js";
import { audit } from "./audit.service.js";
import { attendanceOrLeaveOn } from "./leave-capacity.service.js";
import { addDaysKey } from "./leave-calc.js";
import { templates } from "./mail-templates.js";
import { dispatchNotification } from "./notify.service.js";
import {
  computePayrollMonth,
  monthRange,
  payrollRegisterCsv,
  payrollSummaryCsv,
  totalsOf,
  type LockStamp,
  type PayrollRegister,
  type PayrollReport
} from "./payroll-export.service.js";
import { isPayrollLockOn, payrollMonthLabel } from "./payroll-month-guard.service.js";
import { getPlanningSettings } from "./planning.service.js";
import { parseReason, REVOKE_REASON_MAX, REVOKE_REASON_MIN } from "./revoke-reason.js";

/** The role that owns payroll export, and therefore the lock. */
const PAYROLL_ROLE_NAMES = ["ADMIN", "SUPER_ADMIN"] as const;
export const PAYROLL_ROLES: ReadonlySet<string> = new Set(PAYROLL_ROLE_NAMES);
/** A LOCKED row with no snapshot this old is a claim a crash left behind. */
export const STALE_CLAIM_MS = 10 * 60_000;
/** The "last month is ready" notice goes out from this local hour of the first working day. */
export const READY_FROM_HOUR = 9;
export const READY_CLAIM_ID = "payroll:ready";
/** The pause before the confirming pass, for writes already past their guard to commit. */
export const SETTLE_MS = 250;
/** Passes over the month before a lock gives up because it keeps changing. */
export const MAX_SNAPSHOT_PASSES = 4;
const LINK_PAYROLL = "/app/attendance/org";

type Actor = { id: string; role: string; name?: string | null };

export function canRunPayroll(role: string | null | undefined): boolean {
  return PAYROLL_ROLES.has(String(role ?? ""));
}

export function assertPayrollRole(actor: { role: string }): void {
  if (!canRunPayroll(actor.role)) throw new AppError(403, "Only an administrator can export or lock payroll.");
}

/** The month is over in every timezone: its last day has ended even at UTC-12. Pure. */
export function monthIsOver(month: string, now: Date): boolean {
  const { to } = monthRange(month);
  const lastZoneToday = new Date(now.getTime() - 12 * 3_600_000).toISOString().slice(0, 10);
  return to < lastZoneToday;
}

/** SHA-256 over the stored report JSON and both CSVs. Pure. */
export function snapshotHash(reportJson: string, summaryCsv: string, registerCsv: string): string {
  return createHash("sha256").update(reportJson).update("\n").update(summaryCsv).update("\n").update(registerCsv).digest("hex");
}

const isUnique = (error: unknown) => (error as { code?: string } | null)?.code === "P2002";

async function namesOf(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (list.length === 0) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true } });
  return new Map(rows.map((r) => [r.id, r.name]));
}

/* ------------------------------------------------------------------ *
 * State
 * ------------------------------------------------------------------ */

export interface PayrollLockState {
  /** The workspace setting. Off: no lock UI, no guards. */
  enabled: boolean;
  month: string;
  /** OPEN (never locked, or unlocked), LOCKED, or LOCKING (claimed, snapshot not stored yet). */
  status: "OPEN" | "LOCKED" | "LOCKING";
  version: number;
  /** The month can be locked now (it is over everywhere). */
  lockable: boolean;
  lockedBy: { id: string; name: string } | null;
  lockedAt: string | null;
  contentHash: string | null;
  forced: boolean;
  pendingAtLock: number | null;
  lastUnlock: { by: { id: string; name: string } | null; at: string; reason: string } | null;
  /** Every snapshot ever stored for the month, newest first (no content). */
  history: Array<{ version: number; lockedAt: string; lockedBy: string; contentHash: string; rows: number; forced: boolean }>;
}

export async function getLockState(month: string, now: Date = new Date()): Promise<PayrollLockState> {
  monthRange(month);
  const enabled = await isPayrollLockOn();
  const [row, snaps] = await Promise.all([
    prisma.payrollMonthLock.findUnique({ where: { month } }),
    prisma.payrollMonthSnapshot.findMany({
      where: { month },
      orderBy: { version: "desc" },
      take: 20,
      select: { id: true, version: true, lockedAt: true, lockedById: true, contentHash: true, rowCount: true, forced: true, pendingItems: true }
    })
  ]);
  const names = await namesOf([row?.lockedById, row?.unlockedById, ...snaps.map((s) => s.lockedById)]);
  const who = (id: string | null | undefined) => (id ? { id, name: names.get(id) ?? "A former administrator" } : null);
  const current = row?.snapshotId ? snaps.find((s) => s.id === row.snapshotId) ?? null : null;
  let status: PayrollLockState["status"] = "OPEN";
  if (row?.status === "LOCKED") status = row.snapshotId ? "LOCKED" : "LOCKING";
  return {
    enabled,
    month,
    status,
    version: row?.version ?? 0,
    lockable: monthIsOver(month, now),
    lockedBy: status === "OPEN" ? null : who(row?.lockedById),
    lockedAt: status === "OPEN" ? null : (row?.lockedAt?.toISOString() ?? null),
    contentHash: status === "LOCKED" ? (current?.contentHash ?? null) : null,
    forced: status === "LOCKED" ? Boolean(current?.forced) : false,
    pendingAtLock: status === "LOCKED" ? (current?.pendingItems ?? null) : null,
    lastUnlock: row?.unlockedAt ? { by: who(row.unlockedById), at: row.unlockedAt.toISOString(), reason: row.unlockReason ?? "" } : null,
    history: snaps.map((s) => ({ version: s.version, lockedAt: s.lockedAt.toISOString(), lockedBy: names.get(s.lockedById) ?? "A former administrator", contentHash: s.contentHash, rows: s.rowCount, forced: s.forced }))
  };
}

/* ------------------------------------------------------------------ *
 * Export: the snapshot when locked, else live
 * ------------------------------------------------------------------ */

export interface PayrollExport {
  report: PayrollReport;
  register: PayrollRegister;
  /** Set when the figures come from a locked snapshot. */
  lock: (LockStamp & { contentHash: string }) | null;
  summaryCsv: string;
  registerCsv: string;
}

interface StoredSnapshot {
  report: PayrollReport;
  register: PayrollRegister;
}

/** The locked snapshot of a month, or null when the month is open (or the feature is off). */
async function lockedSnapshot(month: string) {
  if (!(await isPayrollLockOn())) return null;
  const row = await prisma.payrollMonthLock.findUnique({ where: { month } });
  if (row?.status !== "LOCKED") return null;
  // LOCKED with no snapshot: a lock is being taken (or failed). Fail closed: no live figures for it.
  if (!row.snapshotId) throw new AppError(409, `${payrollMonthLabel(month)} is being locked. Try again in a moment.`, { code: "PAYROLL_MONTH_LOCKING" });
  const snap = await prisma.payrollMonthSnapshot.findUnique({ where: { id: row.snapshotId } });
  if (!snap) throw new AppError(500, "The locked payroll snapshot is missing.");
  return snap;
}

export async function payrollExport(month: string, opts: { now?: Date; filters?: TeamFilters | null; employee?: string } = {}): Promise<PayrollExport> {
  monthRange(month);
  const snap = await lockedSnapshot(month);
  if (!snap) {
    const { report, register } = await computePayrollMonth(month, opts);
    return { report, register, lock: null, summaryCsv: payrollSummaryCsv(report), registerCsv: payrollRegisterCsv(register, report) };
  }
  const stored = JSON.parse(snap.report) as StoredSnapshot;
  const lockedByName = (await namesOf([snap.lockedById])).get(snap.lockedById) ?? "A former administrator";
  const lock = { version: snap.version, lockedByName, lockedAt: snap.lockedAt.toISOString(), contentHash: snap.contentHash };
  const keep = await snapshotSubset(stored.report, opts);
  if (!keep) return { report: stored.report, register: stored.register, lock, summaryCsv: snap.summaryCsv, registerCsv: snap.registerCsv };
  // A filtered view of a locked month: the snapshot's own rows, never live data.
  const rows = stored.report.rows.filter((r) => keep.has(r.userId));
  const report: PayrollReport = { ...stored.report, rows, totals: totalsOf(rows), pending: { ...stored.report.pending, items: stored.report.pending.items.filter((i) => keep.has(i.userId)) } };
  const register: PayrollRegister = { ...stored.register, rows: stored.register.rows.filter((r) => keep.has(r.userId)) };
  return { report, register, lock, summaryCsv: payrollSummaryCsv(report, lock), registerCsv: payrollRegisterCsv(register, report, lock) };
}

/** The snapshot rows a filter keeps (null = no filter: the stored bytes go out unchanged). */
async function snapshotSubset(report: PayrollReport, opts: { filters?: TeamFilters | null; employee?: string }): Promise<Set<string> | null> {
  const employee = opts.employee?.trim();
  const hasTeam = Boolean(opts.filters && (opts.filters.departments.length || opts.filters.managerIds.length || opts.filters.siteIds.length));
  if (!employee && !hasTeam) return null;
  let ids = report.rows.map((r) => r.userId);
  if (employee) ids = report.rows.filter((r) => r.email === employee.toLowerCase() || r.employeeCode === employee).map((r) => r.userId);
  if (hasTeam && ids.length) {
    // Department / manager / location as they are now, over the people the snapshot holds.
    const people = await prisma.user.findMany({ where: withTeamFilters({ id: { in: ids } }, opts.filters), select: { id: true } });
    ids = people.map((p) => p.id);
  }
  return new Set(ids);
}

/* ------------------------------------------------------------------ *
 * Lock and unlock
 * ------------------------------------------------------------------ */

async function assertLockFeature(): Promise<void> {
  if (!(await attendanceOrLeaveOn())) throw new AppError(403, "Attendance & Leave is off for this workspace.");
  if (!(await isPayrollLockOn())) {
    throw new AppError(409, "The payroll month lock is off. A super admin can turn it on in Workspace Settings → Attendance & Leave.", { code: "PAYROLL_LOCK_OFF" });
  }
}

const alreadyLocked = (month: string) => new AppError(409, `${payrollMonthLabel(month)} is already locked.`, { code: "PAYROLL_MONTH_ALREADY_LOCKED" });

/** Of two admins locking at once, exactly one gets the claim; the other gets 409. Returns the claimed version. */
async function claimLock(month: string, actor: Actor, now: Date): Promise<{ version: number; wasNew: boolean }> {
  const existing = await prisma.payrollMonthLock.findUnique({ where: { month } });
  if (!existing) {
    try {
      await prisma.payrollMonthLock.create({ data: { month, status: "LOCKED", version: 1, lockedById: actor.id, lockedAt: now } });
      return { version: 1, wasNew: true };
    } catch (error) {
      if (isUnique(error)) throw alreadyLocked(month);
      throw error;
    }
  }
  const next = existing.version + 1;
  if (existing.status === "LOCKED") {
    const stale = !existing.snapshotId && existing.lockedAt && now.getTime() - existing.lockedAt.getTime() > STALE_CLAIM_MS;
    if (!stale) throw alreadyLocked(month);
    const { count } = await prisma.payrollMonthLock.updateMany({
      where: { month, status: "LOCKED", version: existing.version, snapshotId: null },
      data: { version: next, lockedById: actor.id, lockedAt: now }
    });
    if (count !== 1) throw alreadyLocked(month);
    return { version: next, wasNew: false };
  }
  const { count } = await prisma.payrollMonthLock.updateMany({
    where: { month, status: "UNLOCKED", version: existing.version },
    data: { status: "LOCKED", version: next, lockedById: actor.id, lockedAt: now, snapshotId: null }
  });
  if (count !== 1) throw alreadyLocked(month);
  return { version: next, wasNew: false };
}

/** Undo a claim whose snapshot was never stored, so the month is open again. */
async function releaseClaim(month: string, version: number): Promise<void> {
  await prisma.payrollMonthLock.updateMany({ where: { month, version, status: "LOCKED", snapshotId: null }, data: { status: "UNLOCKED" } });
}

export interface LockResult {
  state: PayrollLockState;
  contentHash: string;
  version: number;
  forced: boolean;
}

function pendingRefusal(month: string, pending: PayrollReport["pending"]): AppError {
  return new AppError(
    409,
    `${payrollMonthLabel(month)} has ${pending.total} pending item(s). Clear them, or lock anyway.`,
    { code: "PAYROLL_PENDING_ITEMS", details: { pending: { leave: pending.leave, corrections: pending.corrections, lateMarks: pending.lateMarks, openPunches: pending.openPunches, total: pending.total }, items: pending.items } }
  );
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The month as it stands once writes that passed their guard before the claim have committed: computed
 * until two passes, `settleMs` apart, are identical. Called only with the claim in place, so no new
 * write can start; only one already past its guard can still land.
 */
async function settledMonth(month: string, now: Date, settleMs: number): Promise<{ report: PayrollReport; register: PayrollRegister; reportJson: string }> {
  const pass = async () => {
    const { report, register } = await computePayrollMonth(month, { now });
    return { report, register, reportJson: JSON.stringify({ report, register } satisfies StoredSnapshot) };
  };
  let previous = await pass();
  for (let i = 1; i < MAX_SNAPSHOT_PASSES; i++) {
    await pause(settleMs);
    const again = await pass();
    if (again.reportJson === previous.reportJson) return again;
    previous = again;
  }
  throw new AppError(409, `${payrollMonthLabel(month)} kept changing while it was being locked. Try again in a moment.`, { code: "PAYROLL_LOCK_CHANGED" });
}

export async function lockMonth(
  actor: Actor,
  month: string,
  opts: { force?: boolean; settleMs?: number } = {},
  now: Date = new Date()
): Promise<LockResult> {
  assertPayrollRole(actor);
  monthRange(month);
  await assertLockFeature();
  if (!monthIsOver(month, now)) throw new AppError(422, `${payrollMonthLabel(month)} is not over in every timezone yet, so it cannot be locked.`, { code: "PAYROLL_MONTH_NOT_OVER" });
  const force = opts.force === true;
  // A cheap refusal before anything is claimed: the admin sees what is waiting.
  if (!force) {
    const pre = await computePayrollMonth(month, { now });
    if (pre.report.pending.total > 0) throw pendingRefusal(month, pre.report.pending);
  }

  const { version } = await claimLock(month, actor, now);
  let stored: { id: string; contentHash: string; pendingItems: number };
  try {
    // The claim is in place: every guard refuses changes from here. What is still in flight settles
    // before the month is taken as locked (see IN-FLIGHT WRITES in the header).
    const { report, register, reportJson } = await settledMonth(month, now, opts.settleMs ?? SETTLE_MS);
    if (!force && report.pending.total > 0) throw pendingRefusal(month, report.pending);
    const actorName = actor.name?.trim() || (await namesOf([actor.id])).get(actor.id) || "An administrator";
    const stamp: LockStamp = { version, lockedByName: actorName, lockedAt: now.toISOString() };
    const summaryCsv = payrollSummaryCsv(report, stamp);
    const registerCsv = payrollRegisterCsv(register, report, stamp);
    const contentHash = snapshotHash(reportJson, summaryCsv, registerCsv);
    stored = await prisma.$transaction(async (tx) => {
      const snap = await tx.payrollMonthSnapshot.create({
        data: { month, version, report: reportJson, summaryCsv, registerCsv, contentHash, rowCount: report.rows.length, pendingItems: report.pending.total, forced: force && report.pending.total > 0, lockedById: actor.id, lockedAt: now }
      });
      const bound = await tx.payrollMonthLock.updateMany({ where: { month, version, status: "LOCKED", snapshotId: null }, data: { snapshotId: snap.id } });
      if (bound.count !== 1) throw new AppError(409, "The month changed while it was being locked. Refresh and try again.", { code: "PAYROLL_LOCK_CHANGED" });
      return { id: snap.id, contentHash, pendingItems: report.pending.total };
    });
  } catch (error) {
    await releaseClaim(month, version).catch((e) => console.error("[payroll-lock] release failed:", (e as Error).message));
    throw error;
  }

  const forced = force && stored.pendingItems > 0;
  await audit(actor.id, "attendance.payroll_month_locked", "PayrollMonthLock", month, {
    month,
    version,
    snapshotId: stored.id,
    contentHash: stored.contentHash,
    pendingItems: stored.pendingItems,
    forced
  });
  await tellAdmins(actor, month, "locked", forced ? `Locked with ${stored.pendingItems} pending item(s).` : "");
  return { state: await getLockState(month, now), contentHash: stored.contentHash, version, forced };
}

export async function unlockMonth(actor: Actor, month: string, rawReason: unknown, now: Date = new Date()): Promise<PayrollLockState> {
  assertPayrollRole(actor);
  monthRange(month);
  await assertLockFeature();
  const reason = parseReason(rawReason);
  if (reason === null) {
    throw new AppError(422, `Give a reason between ${REVOKE_REASON_MIN} and ${REVOKE_REASON_MAX} characters for unlocking ${payrollMonthLabel(month)}.`, { code: "PAYROLL_UNLOCK_REASON_REQUIRED" });
  }
  const row = await prisma.payrollMonthLock.findUnique({ where: { month } });
  if (row?.status !== "LOCKED") throw new AppError(409, `${payrollMonthLabel(month)} is not locked.`, { code: "PAYROLL_MONTH_NOT_LOCKED" });
  const { count } = await prisma.payrollMonthLock.updateMany({
    where: { month, status: "LOCKED", version: row.version },
    data: { status: "UNLOCKED", version: row.version + 1, unlockedById: actor.id, unlockedAt: now, unlockReason: reason }
  });
  if (count !== 1) throw new AppError(409, "The month changed while you were unlocking it. Refresh and try again.", { code: "PAYROLL_LOCK_CHANGED" });
  await audit(actor.id, "attendance.payroll_month_unlocked", "PayrollMonthLock", month, {
    month,
    fromVersion: row.version,
    toVersion: row.version + 1,
    snapshotId: row.snapshotId,
    reason
  });
  await tellAdmins(actor, month, "unlocked", reason);
  return getLockState(month, now);
}

/* ------------------------------------------------------------------ *
 * Notifications
 * ------------------------------------------------------------------ */

/** Active people in the payroll role, never an AI agent. */
async function payrollAdmins() {
  return prisma.user.findMany({
    where: { status: "ACTIVE", deletedAt: null, isAgent: false, role: { name: { in: [...PAYROLL_ROLE_NAMES] } } },
    select: { id: true, name: true, timezone: true }
  });
}

/** Every payroll admin but the actor hears that a month was locked or unlocked, with who and why. */
async function tellAdmins(actor: Actor, month: string, action: "locked" | "unlocked", reason: string): Promise<void> {
  try {
    const actorName = actor.name?.trim() || (await namesOf([actor.id])).get(actor.id) || "An administrator";
    const label = payrollMonthLabel(month);
    const title = `Payroll month ${label} was ${action}`;
    const reasonPrefix = action === "unlocked" ? "Reason: " : "";
    const reasonText = reason ? ` ${reasonPrefix}${reason}` : "";
    const body = `${actorName} ${action} ${label}.${reasonText}`;
    for (const a of await payrollAdmins()) {
      if (a.id === actor.id) continue;
      const name = a.name ?? "";
      await dispatchNotification({
        userId: a.id,
        category: "attendance.payroll_lock",
        title,
        body,
        link: LINK_PAYROLL,
        metadata: { month, action },
        email: {
          templateKey: "attendance.payroll_lock",
          vars: { name, month: label, action, actor: actorName, reason },
          fallback: { subject: title, html: templates.payrollLock({ name, month: label, action, actor: actorName, reason }) },
          text: `${title}\n\n${body}\n\n{{appUrl}}${LINK_PAYROLL}\n`
        }
      }).catch((error) => console.error("[payroll-lock] notice failed:", (error as Error).message));
    }
  } catch (error) {
    console.error("[payroll-lock] notices failed:", (error as Error).message);
  }
}

/** "2026-12" → "2026-11". Pure. */
export function previousMonthOf(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** The first day of `month` that is a workspace working weekday and not a default-calendar holiday. Pure. */
export function firstWorkingDay(month: string, workingDays: readonly number[], isHoliday: (d: string) => boolean): string {
  const { from, to } = monthRange(month);
  for (let d = from; d <= to; d = addDaysKey(d, 1)) {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (workingDays.includes(wd) && !isHoliday(d)) return d;
  }
  return from;
}

/** "3 items are still waiting: 2 leave requests and 1 open punch-out." Pure. */
export function pendingText(p: { leave: number; corrections: number; lateMarks: number; openPunches: number; total: number }): string {
  if (p.total === 0) return "Nothing is waiting: no pending leave, corrections, late marks or open punch-outs.";
  const part = (n: number, one: string, many: string) => {
    if (n <= 0) return null;
    return `${n} ${n === 1 ? one : many}`;
  };
  const parts = [
    part(p.leave, "leave request", "leave requests"),
    part(p.corrections, "correction", "corrections"),
    part(p.lateMarks, "late-mark proposal", "late-mark proposals"),
    part(p.openPunches, "open punch-out", "open punch-outs")
  ].filter((x): x is string => Boolean(x));
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  const verb = p.total === 1 ? "item is" : "items are";
  return `${p.total} ${verb} still waiting: ${list}.`;
}

async function claimReady(userId: string, period: string): Promise<boolean> {
  try {
    await prisma.attendanceInsightDismissal.create({ data: { userId, insightId: READY_CLAIM_ID, period } });
    return true;
  } catch (error) {
    if (isUnique(error)) return false;
    throw error;
  }
}

/**
 * "Last month is ready to review, N pending items" to each payroll admin, once per month (claimed
 * per admin and month), from READY_FROM_HOUR of the month's first working day in their own timezone.
 * Only while the lock feature is on; skipped for a month that is already locked. Returns how many
 * notices went out. Called from the reminder worker; never sends anything while the feature is off.
 */
export async function runPayrollReadyNotice(now: Date = new Date()): Promise<number> {
  const settings = await getAttendanceSettings();
  if (!settings?.payrollLockEnabled || !(await attendanceOrLeaveOn())) return 0;
  const admins = await payrollAdmins();
  if (admins.length === 0) return 0;
  const planning = await getPlanningSettings();
  const defaultCal = await prisma.holidayCalendar.findFirst({ where: { isDefault: true }, select: { id: true } });
  const pendingFor = new Map<string, Promise<PayrollReport["pending"] | null>>();
  let sent = 0;
  for (const a of admins) {
    const parts = zonedParts(now, a.timezone, serverTimezone);
    if (parts.hour < READY_FROM_HOUR) continue;
    const thisMonth = parts.dateKey.slice(0, 7);
    const holidays = defaultCal
      ? new Set((await prisma.holiday.findMany({ where: { calendarId: defaultCal.id, isOptional: false, date: { gte: new Date(`${thisMonth}-01T00:00:00Z`), lte: new Date(`${thisMonth}-15T00:00:00Z`) } }, select: { date: true } })).map((h) => h.date.toISOString().slice(0, 10)))
      : new Set<string>();
    if (parts.dateKey < firstWorkingDay(thisMonth, planning.workingDays, (d) => holidays.has(d))) continue;
    const month = previousMonthOf(thisMonth);
    if (!pendingFor.has(month)) pendingFor.set(month, readyPending(month, now));
    const pending = await pendingFor.get(month);
    if (!pending || !(await claimReady(a.id, month))) continue;
    const label = payrollMonthLabel(month);
    const text = pendingText(pending);
    const title = `${label} is ready for payroll review`;
    const name = a.name ?? "";
    try {
      await dispatchNotification({
        userId: a.id,
        category: "attendance.payroll_ready",
        title,
        body: text,
        link: LINK_PAYROLL,
        metadata: { month, pending: pending.total },
        email: {
          templateKey: "attendance.payroll_ready",
          vars: { name, month: label, pendingCount: pending.total, pendingText: text },
          fallback: { subject: title, html: templates.payrollReady({ name, month: label, pendingText: text }) },
          text: `${title}\n\n${text}\n\n{{appUrl}}${LINK_PAYROLL}\n`
        }
      });
      sent += 1;
    } catch (error) {
      console.error("[payroll-ready] notice failed:", (error as Error).message);
    }
  }
  return sent;
}

/** Pending counts for the notice, or null when the month is already locked (nothing to review). */
async function readyPending(month: string, now: Date): Promise<PayrollReport["pending"] | null> {
  const row = await prisma.payrollMonthLock.findUnique({ where: { month }, select: { status: true } });
  if (row?.status === "LOCKED") return null;
  return (await computePayrollMonth(month, { now })).report.pending;
}
