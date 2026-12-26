/**
 * HRMS phase 7 (plan 7 D3, D4, D13, D18, D19): People > Payroll's month list and month page, and the lock checker rule.
 *
 * THE STATE is derived, never stored (D3), from PayrollMonthLock (at most one row per month) and the engine:
 *   OPEN             no row, or UNLOCKED with no lock request (a version-0 row is a first request, never a lock);
 *   LOCK_REQUESTED   UNLOCKED with lockRequestedById set;
 *   LOCKED           LOCKED (version = the bound snapshot's; null while a claim is still being stored: "Locking...");
 *   REOPEN_REQUESTED LOCKED with a PENDING, unexpired PAYROLL_REOPEN for the month.
 * A month that is not over everywhere (monthIsOver, UTC-12) is OPEN with over: false, and cannot be sent for lock.
 *
 * THE LOCK CHECKER (D4, judgeLockChecker): an hr:approve holder (the active role) who is not the requester, judged by the
 * engine's S2 rule (checkerVerdict, HELD roles; a SUPER_ADMIN only through the fallback, with nobody else able). The
 * requester never approves, even as SUPER_ADMIN: 403 HR_PAYROLL_SELF_APPROVE. Facts are read fresh from the database.
 * Gap fixes B1/B2 (2026-12-16): lockApproverVerdict adds the re-lock rule (HR_PAYROLL_LOCK_OWN_CHANGE for someone whose
 * own figures changed since the last lock, who also stops counting against the fallback). The page carries viewerRow
 * (the caller's own row, highlighted; changedSinceLastLock), isViewer on the people-check lines, and, for hr:payroll,
 * approvers: who can still approve the waiting lock request or re-open (eligible / viaFallback / none). The month list
 * judges a waiting re-lock the same way, computing the month only for an approver with such a request.
 *
 * WHO SEES WHAT (D13, D19):
 *   - hr:payroll: every month in the window, the page, the version history, the send-back, the re-open request id;
 *   - hr:approve without hr:payroll: only months whose lock request they could decide (the approval view: the people
 *     check, the totals, the request and its note), never the export flags or the re-open request;
 *   - anyone else: 403 HR_PAYROLL_FORBIDDEN (the routes gate on the keys first).
 * Views carry `state`, `over`, `expired` and `daysWaiting`, so the web never reads the browser clock (D18).
 *
 * Plain reads, no locks (D15). The payroll mode (a control-plane read) is read once per call, never in a transaction.
 */
import {
  HR_CHANGE_TTL_DAYS,
  HR_PAYROLL_LIST_MONTHS,
  permissions,
  resolveHeldRoles,
  type HrPayrollApprovers,
  type HrPayrollMonthState,
  type HrPayrollMonthSummary,
  type HrPayrollMonthView,
  type HrPayrollPersonLine,
  type HrPayrollPersonStatus,
  type HrPayrollViewerRow,
  type HrPersonRef,
  type RoleName
} from "@timesheet/shared";
import type { PayrollMonthLock } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { serverTimezone } from "../../config/env.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { zonedParts } from "../../utils/recipient-time.js";
import { checkerVerdict, sameUserId } from "../hr-change/eligibility.js";
import { deciderSummary, eligibleCheckerIds, getHrChangeRequestView, hrChangeDeciderSummary } from "../hr-change/hr-change.service.js";
import type { HrActor, HrCheckerRefusal } from "../hr-change/registry.js";
import { HR_WORKSPACE_SUBJECT_ID } from "../hr-change/workspace-subject.js";
import { getHrmsSettings } from "../hrms-settings.service.js";
import { computePayrollMonth, monthRange, type PayrollReport, type PayrollRow } from "../payroll-export.service.js";
import { isPayrollLockRequired, monthIsOver } from "../payroll-lock.service.js";
import { HR_PAYROLL_FORBIDDEN_MESSAGE, payrollModeOf, type PayrollMode } from "./payroll-access.js";
import { changedSinceLastLock, hasPreviousLock, readLockedMonth } from "./payroll-changes.js";
import { payrollChecklistOf } from "./payroll-checklist.js";
import { payrollComputeOptions } from "./payroll-options.js";
import { ACTIVE_PERSON_WHERE } from "../people-visibility.service.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/* ------------------------------------------------------------------ *
 * The lock checker (D4)
 * ------------------------------------------------------------------ */

export const HR_PAYROLL_SELF_APPROVE: HrCheckerRefusal = Object.freeze({
  code: "HR_PAYROLL_SELF_APPROVE",
  message: "Someone else must approve the lock you asked for."
});
export const HR_PAYROLL_NOT_CHECKER: HrCheckerRefusal = Object.freeze({
  code: "HR_PAYROLL_NOT_CHECKER",
  message: "You can't approve payroll locks."
});
/** Gap fix B2 (2026-12-16): the same rule as the re-open (D5), for a re-lock. */
export const HR_PAYROLL_LOCK_OWN_CHANGE: HrCheckerRefusal = Object.freeze({
  code: "HR_PAYROLL_LOCK_OWN_CHANGE",
  message: "Your own payroll figures changed since the last lock. Someone else must approve this lock."
});

export interface LockCheckerFacts {
  /** The ACTIVE role's permission keys. */
  permissions: readonly string[];
  /** The caller as an active human (canonical id, HELD roles); null for anyone else. */
  me: { id: string; name: string; heldRoles: string[] } | null;
  /** Roles granted hr:approve. */
  approveRoleNames: string[];
  /** Active humans holding a non-super-admin approve role. */
  regularIds: string[];
  fallbackOn: boolean;
}

const ACTIVE_HUMAN = ACTIVE_PERSON_WHERE;

/** The caller's facts for judgeLockChecker, read fresh. Only an hr:approve holder's pool is read. */
export async function loadLockCheckerFacts(actor: HrActor): Promise<LockCheckerFacts> {
  const user = await prisma.user.findFirst({
    where: { id: actor.id, ...ACTIVE_HUMAN },
    select: { id: true, name: true, role: { select: { name: true } }, userRoles: { select: { role: { select: { name: true } } } } }
  });
  const me = user
    ? { id: user.id, name: user.name, heldRoles: resolveHeldRoles(user.role.name as RoleName, user.userRoles.map((r) => r.role.name as RoleName)) as string[] }
    : null;
  if (!actor.permissions.includes(permissions.HR_APPROVE)) return { permissions: actor.permissions, me, approveRoleNames: [], regularIds: [], fallbackOn: false };
  const [roles, pool, settings] = await Promise.all([
    prisma.role.findMany({ where: { permissions: { some: { permission: { key: permissions.HR_APPROVE } } } }, select: { name: true } }),
    eligibleCheckerIds([]),
    getHrmsSettings()
  ]);
  return { permissions: actor.permissions, me, approveRoleNames: roles.map((r) => r.name), regularIds: pool.regular, fallbackOn: settings.checkerFallbackToSuperAdmin };
}

export type LockApproverVerdict = { refusal: HrCheckerRefusal; viaFallback: false } | { refusal: null; viaFallback: boolean };

/** `id` is in the changed set (lower-cased ids; null = no baseline, nobody). */
const inChanged = (changed: ReadonlySet<string> | null, id: string): boolean => changed?.has(id.toLowerCase()) === true;

/**
 * D4 + gap fixes B1/B2 (2026-12-16): may this caller APPROVE a lock asked for by `requesterId`, and through the fallback?
 * `ownChanged` is changedSinceLastLock (null for a first lock): those people may not approve (403
 * HR_PAYROLL_LOCK_OWN_CHANGE, after the S2 rule) and are not counted as others who could, so with every regular approver
 * changed a free super admin decides through the fallback (never one whose own figures changed). Pure.
 */
export function lockApproverVerdict(f: LockCheckerFacts, requesterId: string, ownChanged: ReadonlySet<string> | null = null): LockApproverVerdict {
  const refused = (refusal: HrCheckerRefusal): LockApproverVerdict => ({ refusal, viaFallback: false });
  if (!f.permissions.includes(permissions.HR_APPROVE) || !f.me) return refused(HR_PAYROLL_NOT_CHECKER);
  const me = f.me;
  // Before the S2 rule: the requester never approves, whatever roles they hold (SUPER_ADMIN included).
  if (sameUserId(me.id, requesterId)) return refused(HR_PAYROLL_SELF_APPROVE);
  const others = f.regularIds.filter((id) => !sameUserId(id, requesterId) && !sameUserId(id, me.id) && !inChanged(ownChanged, id));
  const verdict = checkerVerdict({
    actorId: me.id,
    actorHeldRoles: me.heldRoles,
    makerId: requesterId,
    subjectUserId: HR_WORKSPACE_SUBJECT_ID,
    approveRoleNames: f.approveRoleNames,
    otherCheckerCount: others.length,
    fallbackOn: f.fallbackOn
  });
  if (!verdict.ok) return refused(verdict.code === "HR_NOT_CHECKER" ? HR_PAYROLL_NOT_CHECKER : { code: verdict.code, message: verdict.message });
  if (inChanged(ownChanged, me.id)) return refused(HR_PAYROLL_LOCK_OWN_CHANGE);
  return { refusal: null, viaFallback: verdict.viaFallback };
}

/** D4: may this caller approve (or send back) a lock asked for by `requesterId`? Null = yes. Pure. Send back and page
 *  access use it without `ownChanged` (a checker whose own figures changed may still send the request back). */
export function judgeLockChecker(f: LockCheckerFacts, requesterId: string, ownChanged: ReadonlySet<string> | null = null): HrCheckerRefusal | null {
  return lockApproverVerdict(f, requesterId, ownChanged).refusal;
}

/** B1/B2: who can approve this lock request: the regular approvers and (fallback on) the super admins, minus the
 *  requester and everyone whose own figures changed since the last lock. Pure. */
export function lockApprovers(pool: { regular: readonly string[]; superAdmins: readonly string[] }, requesterId: string, ownChanged: ReadonlySet<string> | null, fallbackOn: boolean): HrPayrollApprovers {
  const free = (ids: readonly string[]) => ids.filter((id) => !sameUserId(id, requesterId) && !inChanged(ownChanged, id)).length;
  return deciderSummary(free(pool.regular), fallbackOn ? free(pool.superAdmins) : 0);
}

/** B2: changedSinceLastLock for the month as it is now (the module-on computation an approval uses); null for a month
 *  never locked, without computing anything. */
export async function lockOwnChangesNow(month: string, now: Date): Promise<Set<string> | null> {
  if (!(await hasPreviousLock(month))) return null;
  const { report } = await computePayrollMonth(month, { now, ...payrollComputeOptions({ hrms: true }) });
  return changedSinceLastLock(month, report);
}

/* ------------------------------------------------------------------ *
 * The state (D3)
 * ------------------------------------------------------------------ */

type LockRow = Pick<
  PayrollMonthLock,
  | "month"
  | "status"
  | "version"
  | "snapshotId"
  | "lockedById"
  | "lockedAt"
  | "lockRequestedById"
  | "lockRequestedAt"
  | "lockReviewHash"
  | "lockForce"
  | "lockNote"
  | "lockReviewStaleAt"
  | "lockSentBackAt"
  | "lockSentBackById"
  | "lockSentBackReason"
>;

export function monthStateOf(row: Pick<LockRow, "status" | "lockRequestedById"> | null, reopenPending: boolean): HrPayrollMonthState {
  if (row?.status === "LOCKED") return reopenPending ? "REOPEN_REQUESTED" : "LOCKED";
  return row?.lockRequestedById ? "LOCK_REQUESTED" : "OPEN";
}

/** D4: a lock request older than HR_CHANGE_TTL_DAYS is expired (read lazily; no sweep). Pure. */
export function lockRequestExpired(row: Pick<LockRow, "lockRequestedAt">, now: Date): boolean {
  return Boolean(row.lockRequestedAt) && now.getTime() - (row.lockRequestedAt as Date).getTime() >= HR_CHANGE_TTL_DAYS * DAY_MS;
}

const isRequested = (row: LockRow | null): row is LockRow & { lockRequestedById: string } => row?.status === "UNLOCKED" && Boolean(row.lockRequestedById);

/** The pending (unexpired) PAYROLL_REOPEN request ids, by month. */
async function pendingReopens(months: readonly string[], now: Date): Promise<Map<string, string>> {
  if (months.length === 0) return new Map();
  const rows = await prisma.hrChangeRequest.findMany({
    where: { kind: "PAYROLL_REOPEN", status: "PENDING", expiresAt: { gt: now }, field: { in: [...months] } },
    select: { id: true, field: true }
  });
  return new Map(rows.map((r) => [r.field, r.id]));
}

async function refsOf(ids: Iterable<string | null | undefined>): Promise<Map<string, HrPersonRef>> {
  const list = [...new Set([...ids].filter((id): id is string => Boolean(id)))];
  if (list.length === 0) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true, avatarUrl: true } });
  return new Map(rows.map((r) => [r.id.toLowerCase(), { id: r.id, name: r.name, avatarUrl: r.avatarUrl }]));
}

const refFrom = (refs: Map<string, HrPersonRef>, id: string | null | undefined): HrPersonRef | null =>
  id ? (refs.get(id.toLowerCase()) ?? { id, name: "Former user", avatarUrl: null }) : null;

/** The current month and the 11 before it, newest first, by the server zone's day (D18). */
export function payrollListMonths(now: Date): string[] {
  const current = zonedParts(now, serverTimezone, serverTimezone).dateKey.slice(0, 7);
  let [y, m] = current.split("-").map(Number);
  const out: string[] = [];
  for (let i = 0; i < HR_PAYROLL_LIST_MONTHS; i++) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

/** A row's status in the month: the HR column when the month was built with it (Task 2), else from the join day. */
export function personStatusOf(row: PayrollRow, month: string): HrPayrollPersonStatus {
  if (row.hr) return row.hr.status;
  const { from, to } = monthRange(month);
  return row.joinDate && row.joinDate >= from && row.joinDate <= to ? "NEW" : "ACTIVE";
}

function peopleCounts(report: Pick<PayrollReport, "rows" | "month">): { people: number; newPeople: number; leavers: number } {
  let newPeople = 0;
  let leavers = 0;
  for (const r of report.rows) {
    const s = personStatusOf(r, report.month);
    if (s === "NEW") newPeople += 1;
    else if (s === "LEAVER") leavers += 1;
  }
  return { people: report.rows.length, newPeople, leavers };
}

/** Snapshots never change (D3), so their counts are cached per tenant and snapshot id. Bounded. */
const snapshotCountCache = new Map<string, { people: number; newPeople: number; leavers: number }>();
const SNAPSHOT_COUNT_CACHE_MAX = 500;

async function snapshotCounts(ids: readonly string[]): Promise<Map<string, { people: number; newPeople: number; leavers: number }>> {
  const org = requireTenantContext().orgId;
  const out = new Map<string, { people: number; newPeople: number; leavers: number }>();
  const missing: string[] = [];
  for (const id of ids) {
    const hit = snapshotCountCache.get(`${org}:${id}`);
    if (hit) out.set(id, hit);
    else missing.push(id);
  }
  if (missing.length > 0) {
    const rows = await prisma.payrollMonthSnapshot.findMany({ where: { id: { in: missing } }, select: { id: true, report: true } });
    for (const row of rows) {
      const counts = peopleCounts((JSON.parse(row.report) as { report: PayrollReport }).report);
      if (snapshotCountCache.size >= SNAPSHOT_COUNT_CACHE_MAX) snapshotCountCache.clear();
      snapshotCountCache.set(`${org}:${row.id}`, counts);
      out.set(row.id, counts);
    }
  }
  return out;
}

/** Tests only. */
export function clearPayrollViewCachesForTests(): void {
  snapshotCountCache.clear();
}

/* ------------------------------------------------------------------ *
 * The list
 * ------------------------------------------------------------------ */

const forbidden = () => new AppError(403, HR_PAYROLL_FORBIDDEN_MESSAGE, { code: "HR_PAYROLL_FORBIDDEN" });

/** Can the caller approve this lock request right now (a checker, unexpired, not stale)? A re-lock is judged on who
 *  changed since the last lock (B1/B2), which needs the month computed: only for an approver with such a request. */
async function waitsFor(facts: LockCheckerFacts, row: LockRow | null, now: Date): Promise<boolean> {
  if (!isRequested(row) || lockRequestExpired(row, now) || row.lockReviewStaleAt) return false;
  if (!facts.permissions.includes(permissions.HR_APPROVE) || !facts.me) return false;
  return lockApproverVerdict(facts, row.lockRequestedById, await lockOwnChangesNow(row.month, now)).refusal === null;
}

/** Whether the engine would let this caller decide the re-open (its own S2 rules and refuseChecker). Never throws. */
async function canDecideReopen(actor: HrActor, requestId: string | undefined): Promise<boolean> {
  if (!requestId || !actor.permissions.includes(permissions.HR_APPROVE) || !actor.permissions.includes(permissions.HR_PAYROLL)) return false;
  try {
    return (await getHrChangeRequestView(actor, requestId)).canDecide;
  } catch {
    return false;
  }
}

/**
 * GET /api/hr/payroll/months: the last 12 months (plus any older month whose lock request waits), newest first. An
 * hr:approve holder without hr:payroll gets only the months whose lock request they could decide.
 */
export async function listPayrollMonths(actor: HrActor, now: Date = new Date()): Promise<HrPayrollMonthSummary[]> {
  const payroll = actor.permissions.includes(permissions.HR_PAYROLL);
  if (!payroll && !actor.permissions.includes(permissions.HR_APPROVE)) throw forbidden();
  const window = payrollListMonths(now);
  const requested = await prisma.payrollMonthLock.findMany({ where: { status: "UNLOCKED", lockRequestedById: { not: null } }, select: { month: true } });
  const all = [...new Set([...window, ...requested.map((r) => r.month)])].sort().reverse();
  const [rows, facts] = await Promise.all([prisma.payrollMonthLock.findMany({ where: { month: { in: all } } }), loadLockCheckerFacts(actor)]);
  const rowOf = new Map(rows.map((r) => [r.month, r as LockRow]));
  const decidable = (m: string) => {
    const row = rowOf.get(m) ?? null;
    return isRequested(row) && judgeLockChecker(facts, row.lockRequestedById) === null;
  };
  const months = payroll ? all : all.filter(decidable);
  if (months.length === 0) return [];

  const kept = months.map((m) => rowOf.get(m) ?? null);
  const snapshotIds = kept.flatMap((r) => (r?.status === "LOCKED" && r.snapshotId ? [r.snapshotId] : []));
  const [reopens, snaps, counts, refs] = await Promise.all([
    payroll ? pendingReopens(months, now) : Promise.resolve(new Map<string, string>()),
    snapshotIds.length ? prisma.payrollMonthSnapshot.findMany({ where: { id: { in: snapshotIds } }, select: { id: true, version: true } }) : Promise.resolve([]),
    snapshotCounts(snapshotIds),
    refsOf(kept.map((r) => (r?.status === "LOCKED" ? r.lockedById : null)))
  ]);
  const ctx: SummaryContext = { actor, payroll, facts, now, reopens, refs, counts, versionOf: new Map(snaps.map((s) => [s.id, s.version])) };
  const out: HrPayrollMonthSummary[] = [];
  for (const [i, month] of months.entries()) out.push(await summaryOf(month, kept[i], ctx));
  return out;
}

interface SummaryContext {
  actor: HrActor;
  payroll: boolean;
  facts: LockCheckerFacts;
  now: Date;
  reopens: Map<string, string>;
  refs: Map<string, HrPersonRef>;
  counts: Map<string, PeopleCounts>;
  versionOf: Map<string, number>;
}

async function summaryOf(month: string, row: LockRow | null, c: SummaryContext): Promise<HrPayrollMonthSummary> {
  const reopenId = c.reopens.get(month);
  const state = monthStateOf(row, Boolean(reopenId));
  const waiting = (await waitsFor(c.facts, row, c.now)) || (state === "REOPEN_REQUESTED" && (await canDecideReopen(c.actor, reopenId)));
  const snapshotId = row?.status === "LOCKED" ? row.snapshotId : null;
  return {
    month,
    state,
    over: monthIsOver(month, c.now),
    ...lockedFacts(row, c.refs, snapshotId ? (c.versionOf.get(snapshotId) ?? null) : null),
    ...countsOrNull(snapshotId ? c.counts.get(snapshotId) : undefined),
    checklist: c.payroll ? await payrollChecklistOf(month) : null,
    waitingForCaller: waiting
  };
}

type PeopleCounts = { people: number; newPeople: number; leavers: number };

const countsOrNull = (c: PeopleCounts | null | undefined) => ({ people: c?.people ?? null, newPeople: c?.newPeople ?? null, leavers: c?.leavers ?? null });

/** Who locked it and when: only while the month is LOCKED. */
function lockedFacts(row: LockRow | null, refs: Map<string, HrPersonRef>, version: number | null) {
  if (row?.status !== "LOCKED") return { version: null, lockedAt: null, lockedBy: null };
  return { version, lockedAt: row.lockedAt?.toISOString() ?? null, lockedBy: refFrom(refs, row.lockedById) };
}

/* ------------------------------------------------------------------ *
 * The month page
 * ------------------------------------------------------------------ */

/** The month's figures: its snapshot when locked (null while a lock is still being stored), else a live computation. */
async function monthFigures(month: string, row: LockRow | null, mode: PayrollMode, now: Date): Promise<PayrollReport | null> {
  if (row?.status === "LOCKED") return row.snapshotId ? (await readLockedMonth(month)).report : null;
  const opts = payrollComputeOptions(mode);
  const flags = { ...(opts.leavers ? { leavers: true } : {}), ...(opts.hrColumns ? { hrColumns: true } : {}) };
  return (await computePayrollMonth(month, { now, ...flags })).report;
}

async function peopleCheckOf(month: string, report: PayrollReport | null, viewerId: string): Promise<HrPayrollMonthView["peopleCheck"]> {
  if (!report) return { joined: [], leaving: [], inactiveWithoutLastDay: 0, withoutBankDetails: 0 };
  const lines = report.rows.map((r) => ({ row: r, status: personStatusOf(r, month) }));
  const shown = lines.filter((l) => l.status !== "ACTIVE");
  const ids = report.rows.map((r) => r.userId);
  const [refs, banked] = await Promise.all([
    refsOf(shown.map((l) => l.row.userId)),
    ids.length ? prisma.employeeProfile.findMany({ where: { userId: { in: ids }, bankAccountLast4: { not: null } }, select: { userId: true } }) : Promise.resolve([])
  ]);
  const line = (l: { row: PayrollRow; status: HrPayrollPersonStatus }): HrPayrollPersonLine => ({
    // A person the workspace no longer holds keeps the name the month itself carries.
    user: refs.get(l.row.userId.toLowerCase()) ?? { id: l.row.userId, name: l.row.name, avatarUrl: null },
    employeeCode: l.row.employeeCode,
    status: l.status,
    joinDate: l.row.joinDate,
    lastWorkingDate: l.row.hr?.lastWorkingDate ?? null,
    // B2: the caller's own line is highlighted.
    isViewer: sameUserId(l.row.userId, viewerId)
  });
  const inactiveWithoutLastDay = (report as PayrollReport & { inactiveWithoutLastDay?: number }).inactiveWithoutLastDay ?? 0;
  return {
    joined: shown.filter((l) => l.status === "NEW").map(line),
    leaving: shown.filter((l) => l.status === "LEAVER").map(line),
    inactiveWithoutLastDay,
    withoutBankDetails: Math.max(0, ids.length - new Set(banked.map((b) => b.userId.toLowerCase())).size)
  };
}

/**
 * GET /api/hr/payroll/:month: the page. hr:payroll sees every month; an hr:approve holder without it only a month whose
 * lock request they could decide (else 403 HR_PAYROLL_FORBIDDEN), and the answer to their own approve or send back.
 */
export async function getPayrollMonthView(
  actor: HrActor,
  month: string,
  now: Date = new Date(),
  opts: { decidedByCaller?: boolean } = {}
): Promise<HrPayrollMonthView> {
  const { payroll, approver, row, facts, mode, requested, checkerRefusal } = await pageAccess(actor, month, opts.decidedByCaller === true);
  const { reopens, report, snaps, lockOn, settings, refs } = await loadPage(month, row, mode, payroll, now);
  const reopenId = reopens.get(month) ?? null;
  const state = monthStateOf(row, Boolean(reopenId));
  const over = monthIsOver(month, now);
  const current = row?.status === "LOCKED" && row.snapshotId ? (snaps.find((s) => s.id === row.snapshotId) ?? null) : null;
  const viewerId = facts.me?.id ?? actor.id;
  const { request, approveRefusal, approvers, viewerRow } = await reviewOf({
    month,
    row,
    report,
    facts,
    viewerId,
    requested,
    approver,
    payroll,
    state,
    reopenId,
    fallbackOn: settings.checkerFallbackToSuperAdmin,
    hrms: mode.hrms,
    now
  });
  const reopenWaiting = state === "REOPEN_REQUESTED" && (await canDecideReopen(actor, reopenId ?? undefined));

  return {
    month,
    state,
    over,
    ...lockedFacts(row, refs, current?.version ?? null),
    ...countsOrNull(report ? peopleCounts(report) : null),
    checklist: payroll ? await payrollChecklistOf(month) : null,
    waitingForCaller: (requested && approver && approveRefusal === null) || reopenWaiting,
    totals: totalsOfView(report),
    peopleCheck: await peopleCheckOf(month, report, viewerId),
    lockRequest: request ? lockRequestOf(request.row, refs, now, request) : null,
    sentBack: payroll && state === "OPEN" ? sentBackOf(row, refs) : null,
    reopenRequestId: payroll ? reopenId : null,
    versions: payroll ? versionsOf(snaps, refs) : [],
    can: canOf({
      payroll,
      approver,
      hrms: mode.hrms,
      lockOn,
      over,
      state,
      requested,
      isRequester: request?.isRequester === true,
      hasSnapshot: current !== null,
      checkerOk: checkerRefusal === null,
      approveOk: approveRefusal === null,
      exportBank: actor.permissions.includes(permissions.HR_SENSITIVE_VIEW) && settings.includeBankInPayrollExport
    }),
    approveRefusal,
    viewerRow,
    approvers
  };
}

interface ReviewContext {
  month: string;
  row: LockRow | null;
  report: PayrollReport | null;
  facts: LockCheckerFacts;
  viewerId: string;
  requested: boolean;
  approver: boolean;
  payroll: boolean;
  state: HrPayrollMonthState;
  reopenId: string | null;
  fallbackOn: boolean;
  /** The page's figures were computed with the module on (payrollComputeOptions({ hrms: true })). */
  hrms: boolean;
  now: Date;
}

/** The waiting request as this caller reviews it, with gap fixes B1/B2: who changed since the month's last lock (on the
 *  figures shown, live while the month is not locked), the approve refusal that implies, who can still approve, and the
 *  caller's own row. */
async function reviewOf(c: ReviewContext) {
  const locked = c.row?.status === "LOCKED";
  const request = c.requested ? requestFacts(c.row as RequestedRow, c.viewerId, c.now) : null;
  // Judged on the module-on computation an approval uses: the page's own figures are that only while the module is on
  // (with it off they lack the HR columns and leavers, and would read as everyone's change).
  let sinceLastLock: Set<string> | null = null;
  if (!locked && c.report) sinceLastLock = c.hrms ? await changedSinceLastLock(c.month, c.report) : await lockOwnChangesNow(c.month, c.now);
  const approveRefusal =
    request && c.approver ? approveRefusalOf(judgeLockChecker(c.facts, request.row.lockRequestedById, sinceLastLock), request.expired, request.stale) : null;
  const approvers = c.payroll ? await approversOf(c.state, request?.row ?? null, c.reopenId, sinceLastLock, c.fallbackOn, c.now) : null;
  return { request, approveRefusal, approvers, viewerRow: viewerRowOf(c.month, c.report, c.viewerId, sinceLastLock, locked) };
}

/** B2: the caller's own row in the month, highlighted in the review. Pure. */
function viewerRowOf(month: string, report: PayrollReport | null, viewerId: string, sinceLastLock: ReadonlySet<string> | null, locked: boolean): HrPayrollViewerRow | null {
  const r = report?.rows.find((x) => sameUserId(x.userId, viewerId));
  if (!r) return null;
  return {
    // The person's own row: their name as the month carries it (they are the caller, so always someone the workspace holds).
    user: { id: r.userId, name: r.name, avatarUrl: null },
    employeeCode: r.employeeCode,
    status: personStatusOf(r, month),
    joinDate: r.joinDate,
    lastWorkingDate: r.hr?.lastWorkingDate ?? null,
    isViewer: true,
    paidDays: r.payableDays,
    lopDays: r.lossOfPayDays,
    changedSinceLastLock: locked || sinceLastLock === null ? null : inChanged(sinceLastLock, r.userId)
  };
}

/** B1/B2: who can approve what waits on this month (hr:payroll callers only). Null when nothing waits, or the re-open's
 *  answer is unknown (its payload unreadable). Never throws: a failure reads as unknown. */
async function approversOf(
  state: HrPayrollMonthState,
  request: RequestedRow | null,
  reopenId: string | null,
  sinceLastLock: ReadonlySet<string> | null,
  fallbackOn: boolean,
  now: Date
): Promise<HrPayrollApprovers | null> {
  try {
    if (state === "LOCK_REQUESTED" && request) return lockApprovers(await eligibleCheckerIds([]), request.lockRequestedById, sinceLastLock, fallbackOn);
    if (state === "REOPEN_REQUESTED" && reopenId) return await hrChangeDeciderSummary(reopenId, now);
  } catch (error) {
    console.error(`[hr-payroll] approvers unavailable: ${errorCodeOf(error)}`);
  }
  return null;
}

const totalsOfView = (report: PayrollReport | null): HrPayrollMonthView["totals"] => ({
  paidDays: report?.totals.payableDays ?? 0,
  lopDays: report?.totals.lossOfPayDays ?? 0,
  pendingItems: report?.pending.total ?? 0
});

interface CanFacts {
  payroll: boolean;
  approver: boolean;
  hrms: boolean;
  lockOn: boolean;
  over: boolean;
  state: HrPayrollMonthState;
  requested: boolean;
  isRequester: boolean;
  /** LOCKED with its snapshot bound. */
  hasSnapshot: boolean;
  checkerOk: boolean;
  approveOk: boolean;
  exportBank: boolean;
}

/** The page's buttons. Pure; the server re-checks every one of them on the write. */
function canOf(f: CanFacts): HrPayrollMonthView["can"] {
  const waitingForApprover = f.requested && f.approver;
  return {
    sendForLock: f.payroll && f.hrms && f.lockOn && f.over && f.state === "OPEN",
    approveLock: f.hrms && waitingForApprover && f.approveOk,
    sendBack: waitingForApprover && f.checkerOk,
    cancelRequest: f.payroll && f.isRequester,
    askReopen: f.payroll && f.hrms && f.state === "LOCKED" && f.hasSnapshot,
    export: f.payroll,
    exportBank: f.payroll && f.exportBank,
    viewChanges: f.payroll && f.hasSnapshot
  };
}

/**
 * Who may read the page (hr:payroll; or hr:approve for a lock request they could decide). decidedByCaller: the answer
 * to the checker who has just approved or sent back this month (the request is gone by now); they get the same
 * restricted page, once, never the exports or the history.
 */
async function pageAccess(actor: HrActor, month: string, decidedByCaller: boolean) {
  monthRange(month);
  const payroll = actor.permissions.includes(permissions.HR_PAYROLL);
  const approver = actor.permissions.includes(permissions.HR_APPROVE);
  if (!payroll && !approver) throw forbidden();
  const [found, facts, mode] = await Promise.all([prisma.payrollMonthLock.findUnique({ where: { month } }), loadLockCheckerFacts(actor), payrollModeOf()]);
  const row = (found as LockRow | null) ?? null;
  const requested = isRequested(row);
  const checkerRefusal = requested ? judgeLockChecker(facts, row.lockRequestedById) : HR_PAYROLL_NOT_CHECKER;
  if (!payroll && checkerRefusal !== null && !decidedByCaller) throw forbidden();
  return { payroll, approver, row, facts, mode, requested, checkerRefusal };
}

async function loadPage(month: string, row: LockRow | null, mode: PayrollMode, payroll: boolean, now: Date) {
  const [reopens, report, snaps, lockOn, settings] = await Promise.all([
    payroll ? pendingReopens([month], now) : Promise.resolve(new Map<string, string>()),
    monthFigures(month, row, mode, now),
    prisma.payrollMonthSnapshot.findMany({
      where: { month, version: { gt: 0 } },
      orderBy: { version: "desc" },
      take: 20,
      select: { id: true, version: true, lockedAt: true, lockedById: true, preparedById: true, contentHash: true, forced: true }
    }),
    isPayrollLockRequired(),
    getHrmsSettings()
  ]);
  const refs = await refsOf([row?.lockedById, row?.lockRequestedById, row?.lockSentBackById, ...snaps.flatMap((s) => [s.lockedById, s.preparedById])]);
  return { reopens, report, snaps, lockOn, settings, refs };
}

type RequestedRow = LockRow & { lockRequestedById: string };

/** The waiting lock request as the caller sees it. Pure. */
function requestFacts(row: RequestedRow, callerId: string, now: Date) {
  return { row, expired: lockRequestExpired(row, now), stale: Boolean(row.lockReviewStaleAt), isRequester: sameUserId(callerId, row.lockRequestedById) };
}

/** Why this approver cannot approve the waiting request (null = they can). Pure. */
function approveRefusalOf(checkerRefusal: HrCheckerRefusal | null, expired: boolean, stale: boolean): HrPayrollMonthView["approveRefusal"] {
  if (checkerRefusal) return { ...checkerRefusal };
  if (expired) return { code: "PAYROLL_LOCK_REQUEST_EXPIRED", message: "This request expired. Ask for it to be sent again." };
  if (stale) return { code: "PAYROLL_CHANGED_SINCE_REVIEW", message: "The figures changed after this was sent for approval. Ask for it to be sent again." };
  return null;
}

function lockRequestOf(row: LockRow, refs: Map<string, HrPersonRef>, now: Date, flags: { stale: boolean; expired: boolean }): NonNullable<HrPayrollMonthView["lockRequest"]> {
  const at = row.lockRequestedAt;
  return {
    requestedBy: refFrom(refs, row.lockRequestedById) as HrPersonRef,
    requestedAt: (at ?? now).toISOString(),
    force: row.lockForce,
    note: row.lockNote,
    reviewHash: row.lockReviewHash ?? "",
    stale: flags.stale,
    expired: flags.expired,
    daysWaiting: at ? Math.max(0, Math.floor((now.getTime() - at.getTime()) / DAY_MS)) : 0
  };
}

function sentBackOf(row: LockRow | null, refs: Map<string, HrPersonRef>): HrPayrollMonthView["sentBack"] {
  if (!row?.lockSentBackAt || !row.lockSentBackById) return null;
  return { by: refFrom(refs, row.lockSentBackById) as HrPersonRef, at: row.lockSentBackAt.toISOString(), reason: row.lockSentBackReason ?? "" };
}

type SnapshotLine = { version: number; lockedAt: Date; lockedById: string; preparedById: string | null; contentHash: string; forced: boolean };

function versionsOf(snaps: readonly SnapshotLine[], refs: Map<string, HrPersonRef>): HrPayrollMonthView["versions"] {
  return snaps.map((s) => ({
    version: s.version,
    lockedAt: s.lockedAt.toISOString(),
    lockedBy: refFrom(refs, s.lockedById),
    preparedBy: refFrom(refs, s.preparedById),
    contentHash: s.contentHash,
    forced: s.forced
  }));
}
