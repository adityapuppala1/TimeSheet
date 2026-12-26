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
 *
 * HRMS PLAN 7 (D4, D15, D17; the payroll module on). The two-person lock reuses this claim, settle and bind protocol
 * through lockMonth's `request` option (hr-payroll/payroll-lock-flow.ts is its only caller, after its own S2 checker
 * judgement, so the ADMIN role rule is not applied on that path):
 *   - the claim is conditional on the lock REQUEST too (the requester and the review hash), so an approval can never
 *     lock a month whose request was cancelled, sent back or re-sent meanwhile; a row at version 0 was never locked
 *     (it carries only a first request) and the first lock claims version 1; after a re-open (which bumped the
 *     version) the next lock claims that version, so the snapshots read 1, 2, 3...;
 *   - after the settle the month is hashed (payrollRowsHash) and compared with the hash the checker approved: a
 *     mismatch RELEASES the claim back to exactly the row it was (status, version, locker), marks the request stale
 *     and refuses 409 PAYROLL_CHANGED_SINCE_REVIEW;
 *   - the bind also clears the request columns and stores preparedById (the requester); the audit row is
 *     hr.payroll_month_locked and the notices are hr-payroll/payroll-notices.ts's (D17), never tellAdmins.
 *   - runPayrollReadyNotice goes to the hr:payroll holders (category hr.payroll_action, fixed-copy email) while the
 *     module is on; payroll-notices.ts and the module read are imported lazily, so the module-off path loads and runs
 *     exactly as before.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { zonedParts } from "../utils/recipient-time.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runInBackground } from "../utils/run-in-background.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { payrollRowsHash } from "./hr-payroll/payroll-diff.js";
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
import { ACTIVE_PERSON_WHERE } from "./people-visibility.service.js";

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

/** HRMS plan 7 D8, D9: how the month is computed (payroll-options.ts); both false, or absent, is the build as before. */
type ComputeFlags = { leavers?: boolean; hrColumns?: boolean };

export async function payrollExport(
  month: string,
  opts: { now?: Date; filters?: TeamFilters | null; employee?: string } & ComputeFlags = {}
): Promise<PayrollExport> {
  monthRange(month);
  const snap = await lockedSnapshot(month);
  if (!snap) {
    const { leavers, hrColumns, ...base } = opts;
    const { report, register } = await computePayrollMonth(month, { ...base, ...computeFlagsOf({ leavers, hrColumns }) });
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

/**
 * Plan 7 D2 (runtime rule): while the HRMS payroll module is on the month lock is REQUIRED, whatever the stored
 * GlobalAttendanceSettings.payrollLockEnabled says (a tenant whose module was on before the settings save that turns the
 * flag on, or one re-upgraded, may still hold false). The one rule is payroll-month-guard.service.ts#isPayrollLockOn
 * (the stored flag OR the stored payroll switch); this name is kept for the HRMS callers.
 */
export async function isPayrollLockRequired(): Promise<boolean> {
  return isPayrollLockOn();
}

/**
 * Plan 7 D2 (self-heal): the STORED flag on, when it is still off. Called with the module on (payrollModeOf, the daily
 * hr-payroll worker, the lock flow), so the stored value catches up with the rule. Never turns it off. Audited
 * hr.payroll_lock_enforced { payrollLockEnabled: { from, to } } (actor undefined for a system run). True when it changed.
 */
export async function healPayrollLockFlag(actorId?: string): Promise<boolean> {
  if ((await getAttendanceSettings())?.payrollLockEnabled) return false;
  await prisma.globalAttendanceSettings.upsert({ where: { id: "global" }, update: { payrollLockEnabled: true }, create: { id: "global", payrollLockEnabled: true } });
  await audit(actorId, "hr.payroll_lock_enforced", "GlobalAttendanceSettings", "global", { payrollLockEnabled: { from: false, to: true } });
  return true;
}

/**
 * Plan 7 D2, D4: the HRMS lock flow's switch check. The caller has already gated the module (so the lock is required);
 * attendance or leave must be on, and when the stored flag is still off it is turned on here, before anything is sent or
 * claimed (the guards already honour the module through isPayrollLockOn; this keeps the stored value in step). Never turns the flag off. Audited hr.payroll_lock_enforced { payrollLockEnabled: { from, to } }.
 */
export async function assertLockRequiredForHrms(actorId: string): Promise<void> {
  if (!(await attendanceOrLeaveOn())) throw new AppError(403, "Attendance & Leave is off for this workspace.");
  await healPayrollLockFlag(actorId);
}

const alreadyLocked = (month: string) => new AppError(409, `${payrollMonthLabel(month)} is already locked.`, { code: "PAYROLL_MONTH_ALREADY_LOCKED" });

/** Plan 7 D4: the lock request an approval claims against (the requester and the hash the checker approved). */
export interface LockRequestClaim {
  requestedById: string;
  reviewHash: string;
  /** The checker lacks hr:payroll (an approver-only checker, D13): a pending-items refusal carries counts only. */
  pendingCountsOnly?: boolean;
  /**
   * Gap fix B2 (2026-12-16): the checker judged again on the SETTLED month, inside the claim window (after the hash
   * matched), with facts read now. A throw releases the claim back as it was and leaves the request in place (never
   * marked stale: the figures did not move, the checker may not approve them); the answer says whether the approval
   * went through the S2 fallback (audited as viaFallback).
   */
  verifySettled?: (settled: { report: PayrollReport; register: PayrollRegister }) => Promise<{ viaFallback: boolean }>;
}

/** Plan 7 D4: the request columns, cleared when the month locks, is sent back or the request is cancelled. */
export const CLEARED_LOCK_REQUEST = {
  lockRequestedById: null,
  lockRequestedAt: null,
  lockReviewHash: null,
  lockForce: false,
  lockNote: null,
  lockReviewStaleAt: null
} as const satisfies Prisma.PayrollMonthLockUpdateManyMutationInput;

/** Plan 7 D4: the last send-back, cleared when a month locks or is sent again. */
export const CLEARED_SENT_BACK = {
  lockSentBackAt: null,
  lockSentBackById: null,
  lockSentBackReason: null
} as const satisfies Prisma.PayrollMonthLockUpdateManyMutationInput;

/** A LOCKED row with no snapshot, claimed longer ago than STALE_CLAIM_MS: a claim a crash left behind. Pure. */
export function isStaleClaim(row: { status: string; snapshotId: string | null; lockedAt: Date | null }, now: Date): boolean {
  return row.status === "LOCKED" && !row.snapshotId && Boolean(row.lockedAt) && now.getTime() - (row.lockedAt as Date).getTime() > STALE_CLAIM_MS;
}

const lockRequestChanged = () =>
  new AppError(409, "The request changed. Refresh and check it again.", { code: "PAYROLL_LOCK_REQUEST_CHANGED" });

/** A claim: the version it took, and what releasing it writes back (null: the legacy release, status only). */
interface Claim {
  version: number;
  wasNew: boolean;
  restore: Prisma.PayrollMonthLockUpdateManyMutationInput | null;
}

/**
 * Plan 7 D4: the claim of an APPROVED lock request. Conditional on the request as the checker approved it (requester and
 * review hash), so a cancel, a send-back or a re-send that landed first leaves nothing to claim (409). Version: never
 * below 1 (a version-0 row was never locked), never below a stored snapshot + 1, and otherwise the row's own version (a
 * re-open already bumped it). A stale crashed claim of the same request is taken over as before (version + 1).
 */
async function claimRequested(month: string, actor: Actor, now: Date, request: LockRequestClaim): Promise<Claim> {
  const existing = await prisma.payrollMonthLock.findUnique({ where: { month } });
  if (!existing) throw lockRequestChanged();
  const ofRequest = { lockRequestedById: request.requestedById, lockReviewHash: request.reviewHash };
  if (existing.status === "LOCKED") {
    if (!isStaleClaim(existing, now)) throw alreadyLocked(month);
    const next = existing.version + 1;
    const { count } = await prisma.payrollMonthLock.updateMany({
      where: { month, status: "LOCKED", version: existing.version, snapshotId: null, ...ofRequest },
      data: { version: next, lockedById: actor.id, lockedAt: now }
    });
    if (count !== 1) throw alreadyLocked(month);
    return { version: next, wasNew: false, restore: null };
  }
  const newest = await prisma.payrollMonthSnapshot.findFirst({ where: { month }, orderBy: { version: "desc" }, select: { version: true } });
  const next = Math.max(1, existing.version, (newest?.version ?? 0) + 1);
  const { count } = await prisma.payrollMonthLock.updateMany({
    where: { month, status: "UNLOCKED", version: existing.version, ...ofRequest },
    data: { status: "LOCKED", version: next, lockedById: actor.id, lockedAt: now, snapshotId: null }
  });
  if (count !== 1) {
    const now2 = await prisma.payrollMonthLock.findUnique({ where: { month }, select: { status: true } });
    throw now2?.status === "LOCKED" ? alreadyLocked(month) : lockRequestChanged();
  }
  // A release puts the row back exactly as it was, so the request can still be approved (or re-sent).
  return { version: next, wasNew: false, restore: { status: "UNLOCKED", version: existing.version, lockedById: existing.lockedById, lockedAt: existing.lockedAt } };
}

/** Of two admins locking at once, exactly one gets the claim; the other gets 409. Returns the claimed version. */
async function claimLock(month: string, actor: Actor, now: Date, request?: LockRequestClaim): Promise<Claim> {
  if (request) return claimRequested(month, actor, now, request);
  const existing = await prisma.payrollMonthLock.findUnique({ where: { month } });
  if (!existing) {
    try {
      await prisma.payrollMonthLock.create({ data: { month, status: "LOCKED", version: 1, lockedById: actor.id, lockedAt: now } });
      return { version: 1, wasNew: true, restore: null };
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
    return { version: next, wasNew: false, restore: null };
  }
  const { count } = await prisma.payrollMonthLock.updateMany({
    where: { month, status: "UNLOCKED", version: existing.version },
    data: { status: "LOCKED", version: next, lockedById: actor.id, lockedAt: now, snapshotId: null }
  });
  if (count !== 1) throw alreadyLocked(month);
  return { version: next, wasNew: false, restore: null };
}

/** Undo a claim whose snapshot was never stored, so the month is open again (plan 7 D4: an approval's claim is put
 *  back exactly as the row was, `restore`). */
async function releaseClaim(month: string, version: number, restore: Prisma.PayrollMonthLockUpdateManyMutationInput | null = null): Promise<void> {
  await prisma.payrollMonthLock.updateMany({ where: { month, version, status: "LOCKED", snapshotId: null }, data: restore ?? { status: "UNLOCKED" } });
}

export interface LockResult {
  state: PayrollLockState;
  contentHash: string;
  version: number;
  forced: boolean;
}

/** `countsOnly`: the items (names and days) left out, for a caller who may not see the month's rows (D13). */
export function pendingRefusal(month: string, pending: PayrollReport["pending"], countsOnly = false): AppError {
  const counts = { leave: pending.leave, corrections: pending.corrections, lateMarks: pending.lateMarks, openPunches: pending.openPunches, total: pending.total };
  return new AppError(
    409,
    `${payrollMonthLabel(month)} has ${pending.total} pending item(s). Clear them, or lock anyway.`,
    { code: "PAYROLL_PENDING_ITEMS", details: countsOnly ? { pending: counts } : { pending: counts, items: pending.items } }
  );
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Only the two compute flags, and only when true: a false or absent flag is not passed at all, so the module-off
 *  computation is called exactly as before. */
function computeFlagsOf(opts: ComputeFlags): ComputeFlags {
  return { ...(opts.leavers === true ? { leavers: true } : {}), ...(opts.hrColumns === true ? { hrColumns: true } : {}) };
}

/**
 * The month as it stands once writes that passed their guard before the claim have committed: computed
 * until two passes, `settleMs` apart, are identical. Called only with the claim in place, so no new
 * write can start; only one already past its guard can still land.
 */
async function settledMonth(
  month: string,
  now: Date,
  settleMs: number,
  flags: ComputeFlags = {}
): Promise<{ report: PayrollReport; register: PayrollRegister; reportJson: string }> {
  const pass = async () => {
    const { report, register } = await computePayrollMonth(month, { now, ...computeFlagsOf(flags) });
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

const CHANGED_SINCE_REVIEW = "PAYROLL_CHANGED_SINCE_REVIEW";
const changedSinceReview = () =>
  new AppError(409, "The figures changed after this was sent for approval. Ask for it to be sent again.", { code: CHANGED_SINCE_REVIEW });

/** Plan 7 D4: the request whose figures moved is marked stale ("Send again" clears it). Conditional on the request as
 *  approved, so a re-send that landed meanwhile is never marked. Never throws (logged by code): the 409 stands anyway. */
async function markRequestStale(month: string, request: LockRequestClaim, now: Date): Promise<void> {
  try {
    await prisma.payrollMonthLock.updateMany({
      where: { month, status: "UNLOCKED", lockRequestedById: request.requestedById, lockReviewHash: request.reviewHash },
      data: { lockReviewStaleAt: now }
    });
  } catch (error) {
    console.error(`[payroll-lock] marking ${month} stale failed: ${errorCodeOf(error)}`);
  }
}

async function assertMayLock(actor: Actor, month: string, request: LockRequestClaim | null, now: Date): Promise<void> {
  if (!request) assertPayrollRole(actor);
  monthRange(month);
  if (request) await assertLockRequiredForHrms(actor.id);
  else await assertLockFeature();
  if (!monthIsOver(month, now)) throw new AppError(422, `${payrollMonthLabel(month)} is not over in every timezone yet, so it cannot be locked.`, { code: "PAYROLL_MONTH_NOT_OVER" });
}

interface SnapshotContent {
  reportJson: string;
  summaryCsv: string;
  registerCsv: string;
  contentHash: string;
  rows: number;
  pending: number;
}

/** The snapshot insert and the conditional bind, in one transaction. The HRMS path also clears the request. */
async function bindSnapshot(
  month: string,
  version: number,
  c: SnapshotContent,
  who: { force: boolean; actorId: string; preparedById: string | null; now: Date }
): Promise<{ id: string; contentHash: string; pendingItems: number }> {
  return prisma.$transaction(async (tx) => {
    const snap = await tx.payrollMonthSnapshot.create({
      data: {
        month,
        version,
        report: c.reportJson,
        summaryCsv: c.summaryCsv,
        registerCsv: c.registerCsv,
        contentHash: c.contentHash,
        rowCount: c.rows,
        pendingItems: c.pending,
        forced: who.force && c.pending > 0,
        lockedById: who.actorId,
        lockedAt: who.now,
        ...(who.preparedById ? { preparedById: who.preparedById } : {})
      }
    });
    const bound = await tx.payrollMonthLock.updateMany({
      where: { month, version, status: "LOCKED", snapshotId: null },
      data: { snapshotId: snap.id, ...(who.preparedById ? { ...CLEARED_LOCK_REQUEST, ...CLEARED_SENT_BACK } : {}) }
    });
    if (bound.count !== 1) throw new AppError(409, "The month changed while it was being locked. Refresh and try again.", { code: "PAYROLL_LOCK_CHANGED" });
    return { id: snap.id, contentHash: c.contentHash, pendingItems: c.pending };
  });
}

/** Plan 7 D16, D17: ids, versions and hashes only; the outcome notices after the commit, in the background. */
async function announceHrmsLock(
  actorId: string,
  month: string,
  version: number,
  stored: { id: string; contentHash: string },
  preparedById: string,
  forced: boolean,
  viaFallback = false
): Promise<void> {
  // B1/B2: whether the approval went through the S2 super-admin fallback.
  await audit(actorId, "hr.payroll_month_locked", "PayrollMonthLock", month, {
    month,
    version,
    snapshotId: stored.id,
    contentHash: stored.contentHash,
    preparedById,
    forced,
    viaFallback
  });
  runInBackground(
    import("./hr-payroll/payroll-notices.js").then((n) => n.noticeLockOutcome(month, "locked", actorId, preparedById)),
    "hr-payroll-locked-notice"
  );
}

/**
 * Locks a month. `request` (plan 7 D4) is the two-person path: an APPROVED lock request, passed only by
 * hr-payroll/payroll-lock-flow.ts after its S2 checker judgement (the checker is an hr:approve holder, not an ADMIN, so
 * the ADMIN role rule is not applied there). It claims only the row carrying that request, refuses when the settled
 * month no longer hashes to `request.reviewHash` (the claim is released back as it was and the request marked stale),
 * stores the requester as preparedById, clears the request in the bind, and audits and notifies the HRMS way.
 */
export async function lockMonth(
  actor: Actor,
  month: string,
  opts: { force?: boolean; settleMs?: number; request?: LockRequestClaim } & ComputeFlags = {},
  now: Date = new Date()
): Promise<LockResult> {
  const request = opts.request ?? null;
  await assertMayLock(actor, month, request, now);
  const force = opts.force === true;
  // A cheap refusal before anything is claimed: the admin sees what is waiting.
  if (!force) {
    const pre = await computePayrollMonth(month, { now, ...computeFlagsOf(opts) });
    if (pre.report.pending.total > 0) throw pendingRefusal(month, pre.report.pending, request?.pendingCountsOnly === true);
  }

  const { version, restore } = await claimLock(month, actor, now, request ?? undefined);
  let stored: { id: string; contentHash: string; pendingItems: number };
  let viaFallback = false;
  try {
    // The claim is in place: every guard refuses changes from here. What is still in flight settles
    // before the month is taken as locked (see IN-FLIGHT WRITES in the header).
    const { report, register, reportJson } = await settledMonth(month, now, opts.settleMs ?? SETTLE_MS, opts);
    // Plan 7 D4: the checker approved these exact figures; anything else is refused, never locked.
    if (request && payrollRowsHash(report, register) !== request.reviewHash) throw changedSinceReview();
    if (request?.verifySettled) viaFallback = (await request.verifySettled({ report, register })).viaFallback;
    if (!force && report.pending.total > 0) throw pendingRefusal(month, report.pending, request?.pendingCountsOnly === true);
    const actorName = actor.name?.trim() || (await namesOf([actor.id])).get(actor.id) || "An administrator";
    const stamp: LockStamp = { version, lockedByName: actorName, lockedAt: now.toISOString() };
    const summaryCsv = payrollSummaryCsv(report, stamp);
    const registerCsv = payrollRegisterCsv(register, report, stamp);
    const contentHash = snapshotHash(reportJson, summaryCsv, registerCsv);
    stored = await bindSnapshot(month, version, { reportJson, summaryCsv, registerCsv, contentHash, rows: report.rows.length, pending: report.pending.total }, {
      force,
      actorId: actor.id,
      preparedById: request?.requestedById ?? null,
      now
    });
  } catch (error) {
    await releaseClaim(month, version, restore).catch((e) => console.error("[payroll-lock] release failed:", errorCodeOf(e)));
    if (request && (error as { code?: string } | null)?.code === CHANGED_SINCE_REVIEW) await markRequestStale(month, request, now);
    throw error;
  }

  const forced = force && stored.pendingItems > 0;
  if (request) {
    await announceHrmsLock(actor.id, month, version, stored, request.requestedById, forced, viaFallback);
    return { state: await getLockState(month, now), contentHash: stored.contentHash, version, forced };
  }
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
  // With Attendance & Leave off (a plan change, say) nobody could switch the month lock on again, so a locked month still opens.
  if (await attendanceOrLeaveOn()) await assertLockFeature();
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
    where: { ...ACTIVE_PERSON_WHERE, role: { name: { in: [...PAYROLL_ROLE_NAMES] } } },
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
  // skipDuplicates, not create + catch P2002: "already claimed" is the normal answer on every tick, and Prisma logs a
  // thrown unique violation as an error before any catch runs. The unique key still decides the race.
  const { count } = await prisma.attendanceInsightDismissal.createMany({ data: [{ userId, insightId: READY_CLAIM_ID, period }], skipDuplicates: true });
  return count === 1;
}

/**
 * "Last month is ready to review, N pending items" to each payroll admin, once per month (claimed
 * per admin and month), from READY_FROM_HOUR of the month's first working day in their own timezone.
 * Only while the lock feature is on; skipped for a month that is already locked. Returns how many
 * notices went out. Called from the reminder worker; never sends anything while the feature is off.
 */
export async function runPayrollReadyNotice(now: Date = new Date()): Promise<number> {
  const settings = await getAttendanceSettings();
  // Plan 7 D17: with the payroll module on, the lock is required and the payroll team (hr:payroll holders) hears it,
  // never ADMIN.
  const hrms = await hrPayrollModuleOn();
  if (!(await isPayrollLockOn(settings)) || !(await attendanceOrLeaveOn())) return 0;
  const notices = hrms ? await import("./hr-payroll/payroll-notices.js") : null;
  const admins = notices ? await notices.payrollTeam() : await payrollAdmins();
  if (admins.length === 0) return 0;
  const planning = await getPlanningSettings();
  const defaultCal = await prisma.holidayCalendar.findFirst({ where: { isDefault: true }, select: { id: true } });
  const pendingFor = new Map<string, Promise<PayrollReport["pending"] | null>>();
  let sent = 0;
  for (const a of admins) {
    const month = await readyMonthFor(a.timezone, now, planning.workingDays, defaultCal?.id ?? null);
    if (!month) continue;
    if (!pendingFor.has(month)) pendingFor.set(month, readyPending(month, now));
    const pending = await pendingFor.get(month);
    if (!pending || !(await claimReady(a.id, month))) continue;
    const text = pendingText(pending);
    const ok = notices ? await notices.noticeMonthReady(a, month, text) : await legacyReadyNotice(a, month, pending.total, text);
    if (ok) sent += 1;
  }
  return sent;
}

/** The month to review for a person, once it is past READY_FROM_HOUR of this month's first working day in their zone. */
async function readyMonthFor(timezone: string | null, now: Date, workingDays: readonly number[], calendarId: string | null): Promise<string | null> {
  const parts = zonedParts(now, timezone, serverTimezone);
  if (parts.hour < READY_FROM_HOUR) return null;
  const thisMonth = parts.dateKey.slice(0, 7);
  const holidays = calendarId
    ? new Set((await prisma.holiday.findMany({ where: { calendarId, isOptional: false, date: { gte: new Date(`${thisMonth}-01T00:00:00Z`), lte: new Date(`${thisMonth}-15T00:00:00Z`) } }, select: { date: true } })).map((h) => h.date.toISOString().slice(0, 10)))
    : new Set<string>();
  if (parts.dateKey < firstWorkingDay(thisMonth, workingDays, (d) => holidays.has(d))) return null;
  return previousMonthOf(thisMonth);
}

/** The ready notice as it was before the payroll module (ADMIN and SUPER_ADMIN). True when it went out. */
async function legacyReadyNotice(a: { id: string; name: string | null }, month: string, pendingTotal: number, text: string): Promise<boolean> {
  const label = payrollMonthLabel(month);
  const title = `${label} is ready for payroll review`;
  const name = a.name ?? "";
  try {
    await dispatchNotification({
      userId: a.id,
      category: "attendance.payroll_ready",
      title,
      body: text,
      link: LINK_PAYROLL,
      metadata: { month, pending: pendingTotal },
      email: {
        templateKey: "attendance.payroll_ready",
        vars: { name, month: label, pendingCount: pendingTotal, pendingText: text },
        fallback: { subject: title, html: templates.payrollReady({ name, month: label, pendingText: text }) },
        text: `${title}\n\n${text}\n\n{{appUrl}}${LINK_PAYROLL}\n`
      }
    });
    return true;
  } catch (error) {
    console.error("[payroll-ready] notice failed:", (error as Error).message);
    return false;
  }
}

/**
 * Plan 7 D17: is the HRMS payroll module on? A control-plane read, made once per run, never inside a transaction. A
 * failed read (logged by code) answers false: the notice then goes to the audience it always had, as before the module
 * existed. It is a pending-items reminder, never a figure.
 */
async function hrPayrollModuleOn(): Promise<boolean> {
  try {
    const { isHrmsModuleOn } = await import("./hrms-settings.service.js");
    return await isHrmsModuleOn("payroll");
  } catch (error) {
    console.error(`[payroll-ready] payroll module read failed: ${errorCodeOf(error)}`);
    return false;
  }
}

/** Pending counts for the notice, or null when the month is already locked (nothing to review). */
async function readyPending(month: string, now: Date): Promise<PayrollReport["pending"] | null> {
  const row = await prisma.payrollMonthLock.findUnique({ where: { month }, select: { status: true } });
  if (row?.status === "LOCKED") return null;
  return (await computePayrollMonth(month, { now })).report.pending;
}
