/**
 * HRMS phase 7 (plan 7 D13, D14): "My payroll days", a person's own row from each LOCKED payroll snapshot.
 *
 * THE RULES (D13):
 *   - LOCKED MONTHS ONLY, never live figures: a month counts when its PayrollMonthLock row is LOCKED with a snapshot bound,
 *     and the figures are that bound snapshot's. A month re-opened for corrections (UNLOCKED, its old versions kept) is not
 *     shown until it is locked again; a month waiting for lock approval (a version-0 row) never was locked. Nothing here
 *     ever calls computePayrollMonth.
 *   - THE CALLER'S OWN ROW ONLY: the person is the LOADED User row (a human, not deleted), and a snapshot row is theirs when
 *     its userId is that row's canonical id (case folded, as sameUserId compares), never an id from input. Another person's
 *     row, a name, an email, a code, bank and PAN (never in a snapshot: D10), a lock note, a send-back reason or an unlock
 *     reason are never returned.
 *   - BOUNDED PARSING: a snapshot is read only when its JSON is at most SNAPSHOT_MAX_CHARS, its rows are exactly its stored
 *     rowCount (at most SNAPSHOT_MAX_ROWS) and its leave types at most LEAVE_TYPES_MAX. Anything else is a damaged snapshot,
 *     which is SKIPPED (logged by month and code), never a 500 on a person's own page.
 *   - A PROCESS CACHE keyed by (orgId, snapshot id): snapshots are immutable (D3), so one parse serves every person. It holds
 *     each row's figures only (never a name), and is bounded (SNAPSHOT_CACHE_MAX entries, cleared when full).
 *   - With payroll off the view is { enabled: false, months: [] } (the web card hides). Download my data (D14) uses
 *     payrollDaysOf for EVERY snapshot held (older versions and re-opened months too, each labelled: final review SF2),
 *     with no module gate (plan 6 D1: the right of access outlives a switch-off). The LOCKED-only rule is the view's.
 *   - NOT AUDITED: a person reading their own figures is not a PII access (D16).
 *
 * The figures follow D7 exactly as the export does (payrollColumnValue): days in exact halves, hours to 2 decimals. Late
 * marks and overtime are null when the month was built with them off; a snapshot locked with the module off (no HR
 * columns) gives WFH days 0 and the status from the join day.
 */
import {
  HR_PAYROLL_SELF_MONTHS_MAX,
  hrPayrollPersonStatuses,
  isHrPayrollMonth,
  type HrMyPayrollMonth,
  type HrMyPayrollView,
  type HrPayrollPersonStatus
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import type { PayrollRow } from "../payroll-export.service.js";
import { payrollColumnValue } from "./payroll-diff.js";

const LOG = "[hr-payroll-self]";
/** D13: the default window when the query names none. */
export const HR_PAYROLL_SELF_MONTHS_DEFAULT = 12;
export const HR_PAYROLL_SELF_MONTHS_MESSAGE = `Choose between 1 and ${HR_PAYROLL_SELF_MONTHS_MAX} months.`;
/** Bounds on one snapshot's parse (see the header). */
const SNAPSHOT_MAX_CHARS = 64 * 1024 * 1024;
const SNAPSHOT_MAX_ROWS = 100_000;
const LEAVE_TYPES_MAX = 500;
const SNAPSHOT_CACHE_MAX = 200;
/** Download my data: every locked month, bounded only against a runaway table (50 years). */
const ALL_MONTHS_MAX = 600;
/** Snapshot JSON read per query, so a 24-month view never holds 24 large reports in memory at once. */
const REPORT_BATCH = 4;

const invalid = () => new AppError(422, HR_PAYROLL_SELF_MONTHS_MESSAGE, { code: "HR_PAYROLL_SELF_INVALID" });

/** `?months=` (validate() discards its parse): absent -> 12; "1".."24" -> that; anything else, or any other key, 422. */
export function parsePayrollSelfQuery(query: unknown): number {
  if (query === undefined || query === null) return HR_PAYROLL_SELF_MONTHS_DEFAULT;
  if (typeof query !== "object" || Array.isArray(query)) throw invalid();
  const record = query as Record<string, unknown>;
  if (Object.keys(record).some((k) => k !== "months")) throw invalid();
  const raw = record.months;
  if (raw === undefined) return HR_PAYROLL_SELF_MONTHS_DEFAULT;
  if (typeof raw !== "string" || !/^\d{1,2}$/.test(raw)) throw invalid();
  const n = Number(raw);
  if (n < 1 || n > HR_PAYROLL_SELF_MONTHS_MAX) throw invalid();
  return n;
}

/** The `n` months before the current UTC month, newest first. The current month is never locked (monthIsOver is UTC-12). */
export function payrollSelfWindow(n: number, now: Date): string[] {
  const out: string[] = [];
  for (let i = 1; i <= n; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * One snapshot's figures, per person (cached)
 * ------------------------------------------------------------------ */

type Figures = Omit<HrMyPayrollMonth, "month" | "version" | "lockedAt">;
/** A parsed snapshot: each person's figures by lowercase user id. */
type SnapshotIndex = Map<string, Figures>;

const snapshotCache = new Map<string, SnapshotIndex | null>();

/** Tests only. */
export function clearPayrollSelfCacheForTests(): void {
  snapshotCache.clear();
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const numberOf = (row: PayrollRow, key: Parameters<typeof payrollColumnValue>[1]): number => finite(payrollColumnValue(row, key)) ?? 0;

/** A row's status: the HR column when the month was built with it (D8), else from the join day. */
function statusOf(row: PayrollRow, month: string): HrPayrollPersonStatus {
  const stored = row.hr?.status;
  if (typeof stored === "string" && (hrPayrollPersonStatuses as readonly string[]).includes(stored)) return stored;
  const join = typeof row.joinDate === "string" ? row.joinDate : null;
  return join?.slice(0, 7) === month ? "NEW" : "ACTIVE";
}

function figuresOf(row: PayrollRow, month: string, leaveNames: ReadonlyMap<string, string>, leaveOrder: readonly string[]): Figures {
  const leave: Figures["leave"] = [];
  const taken = isObject(row.leave) ? row.leave : {};
  const codes = [...leaveOrder, ...Object.keys(taken).filter((c) => !leaveNames.has(c)).sort()];
  for (const code of codes) {
    const days = finite(payrollColumnValue(row, `leave:${code}`));
    if (days !== null && days > 0) leave.push({ code, name: leaveNames.get(code) ?? code, days });
  }
  const lateMarks = finite(payrollColumnValue(row, "lateMarks"));
  const overtimeHours = finite(payrollColumnValue(row, "overtimeHours"));
  return {
    status: statusOf(row, month),
    calendarDays: numberOf(row, "calendarDays"),
    workingDays: numberOf(row, "workingDays"),
    paidDays: numberOf(row, "paidDays"),
    lopDays: numberOf(row, "lopDays"),
    halfDays: numberOf(row, "halfDays"),
    wfhDays: numberOf(row, "wfhDays"),
    leave,
    lateMarks,
    overtimeHours
  };
}

/** The stored report of a snapshot within the bounds (see the header), or null: damaged. */
function boundedReport(month: string, report: unknown, rowCount: unknown): { rows: unknown[]; leaveTypes: unknown } | null {
  if (typeof report !== "string" || report.length > SNAPSHOT_MAX_CHARS) return null;
  if (typeof rowCount !== "number" || !Number.isInteger(rowCount) || rowCount < 0 || rowCount > SNAPSHOT_MAX_ROWS) return null;
  let stored: unknown;
  try {
    stored = JSON.parse(report);
  } catch {
    return null;
  }
  const body = isObject(stored) && isObject(stored.report) ? stored.report : null;
  if (!body || body.month !== month || !Array.isArray(body.rows) || body.rows.length !== rowCount) return null;
  return { rows: body.rows, leaveTypes: body.leaveTypes };
}

/** The leave types' names by code, in the report's order (bounded). */
function leaveNamesOf(leaveTypes: unknown): Map<string, string> {
  const names = new Map<string, string>();
  const types = Array.isArray(leaveTypes) ? leaveTypes.slice(0, LEAVE_TYPES_MAX) : [];
  for (const t of types) if (isObject(t) && typeof t.code === "string" && typeof t.name === "string") names.set(t.code, t.name);
  return names;
}

/** The bounded parse (see the header). null: damaged, skipped. */
function indexOf(month: string, report: unknown, rowCount: unknown): SnapshotIndex | null {
  const body = boundedReport(month, report, rowCount);
  if (!body) return null;
  const leaveNames = leaveNamesOf(body.leaveTypes);
  const leaveOrder = [...leaveNames.keys()];
  const index: SnapshotIndex = new Map();
  for (const row of body.rows) {
    if (!isObject(row) || typeof row.userId !== "string") return null;
    index.set(row.userId.toLowerCase(), figuresOf(row as unknown as PayrollRow, month, leaveNames, leaveOrder));
  }
  return index;
}

/** One batch of snapshots read and parsed; a damaged one is null (logged by month and code). */
async function readBatch(batch: ReadonlyArray<{ id: string; month: string }>): Promise<Array<[string, SnapshotIndex | null]>> {
  const rows = await prisma.payrollMonthSnapshot.findMany({ where: { id: { in: batch.map((s) => s.id) } }, select: { id: true, report: true, rowCount: true } });
  return batch.map((s) => {
    const row = rows.find((r) => r.id === s.id);
    const index = row ? indexOf(s.month, row.report, row.rowCount) : null;
    if (index === null) console.error(`${LOG} skipped the ${s.month} snapshot: HR_PAYROLL_SNAPSHOT_UNREADABLE`);
    return [s.id, index];
  });
}

/** The parsed snapshots by id, from the cache or read (in small batches) and parsed once. */
async function snapshotIndexes(snaps: ReadonlyArray<{ id: string; month: string }>): Promise<Map<string, SnapshotIndex | null>> {
  const org = requireTenantContext().orgId;
  const out = new Map<string, SnapshotIndex | null>();
  const missing: Array<{ id: string; month: string }> = [];
  for (const s of snaps) {
    const key = `${org}:${s.id}`;
    if (snapshotCache.has(key)) out.set(s.id, snapshotCache.get(key) ?? null);
    else missing.push(s);
  }
  for (let i = 0; i < missing.length; i += REPORT_BATCH) {
    for (const [id, index] of await readBatch(missing.slice(i, i + REPORT_BATCH))) {
      if (snapshotCache.size >= SNAPSHOT_CACHE_MAX) snapshotCache.clear();
      snapshotCache.set(`${org}:${id}`, index);
      out.set(id, index);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * The locked months of a person
 * ------------------------------------------------------------------ */

/** The canonical id of a human (not deleted) user, or null. Never an agent. */
async function personId(userId: string): Promise<string | null> {
  const row = await prisma.user.findFirst({ where: { id: userId, deletedAt: null, isAgent: false }, select: { id: true } });
  return row?.id ?? null;
}

function newestFirst(a: { month: string }, b: { month: string }): number {
  if (a.month === b.month) return 0;
  return a.month < b.month ? 1 : -1;
}

/** The person's row from each LOCKED month (all of them, or those in `months`), newest first. */
async function lockedDaysOf(canonicalId: string, months: readonly string[] | null): Promise<HrMyPayrollMonth[]> {
  const locks = await prisma.payrollMonthLock.findMany({
    where: { status: "LOCKED", snapshotId: { not: null }, ...(months ? { month: { in: [...months] } } : {}) },
    select: { month: true, snapshotId: true },
    orderBy: { month: "desc" },
    take: ALL_MONTHS_MAX
  });
  const ids = locks.map((l) => l.snapshotId).filter((id): id is string => typeof id === "string");
  if (ids.length === 0) return [];
  const metas = await prisma.payrollMonthSnapshot.findMany({ where: { id: { in: ids } }, select: { id: true, month: true, version: true, lockedAt: true } });
  const byId = new Map(metas.map((m) => [m.id, m]));
  const bound = locks
    .map((l) => (l.snapshotId ? byId.get(l.snapshotId) : undefined))
    .filter((m): m is NonNullable<typeof m> => m !== undefined && isHrPayrollMonth(m.month));
  // A snapshot bound to another month's lock row would be a damaged table: never read across months.
  const sane = bound.filter((m) => locks.some((l) => l.snapshotId === m.id && l.month === m.month));
  const indexes = await snapshotIndexes(sane);
  const out: HrMyPayrollMonth[] = [];
  for (const meta of sane) {
    const index = indexes.get(meta.id);
    if (!index) continue;
    // The loaded row's canonical id against the stored row ids, compared as sameUserId does (case folded).
    const mine = index.get(canonicalId.toLowerCase());
    if (!mine) continue;
    out.push({ month: meta.month, version: meta.version, lockedAt: meta.lockedAt.toISOString(), ...structuredClone(mine) });
  }
  return out.sort(newestFirst);
}

/** GET /api/hr/profile/me/payroll?months=: the caller's own locked months, newest first (D13). */
export async function getMyPayrollView(actor: { id: string }, query: unknown, now: Date = new Date()): Promise<HrMyPayrollView> {
  const n = parsePayrollSelfQuery(query);
  if (!(await isHrmsModuleOn("payroll"))) return { enabled: false, months: [] };
  const me = await personId(actor.id);
  if (!me) return { enabled: true, months: [] };
  return { enabled: true, months: await lockedDaysOf(me, payrollSelfWindow(n, now)) };
}

/**
 * Which snapshot this is for its month, in Download my data (final review SF2): the one the month is locked on now, an
 * older version a later lock replaced, or the newest version of a month that is not locked now (re-opened).
 */
export type HrPayrollHeldVersion = "CURRENT" | "SUPERSEDED" | "REOPENED";
export type HrPayrollHeldMonth = HrMyPayrollMonth & { held: HrPayrollHeldVersion };
/** Download my data: every snapshot, bounded only against a runaway table. */
const ALL_SNAPSHOTS_MAX = 2400;

/** The person's row from EVERY snapshot held (every version, re-opened months too), newest month then version first. */
async function heldDaysOf(canonicalId: string): Promise<HrPayrollHeldMonth[]> {
  const snaps = (
    await prisma.payrollMonthSnapshot.findMany({
      select: { id: true, month: true, version: true, lockedAt: true },
      orderBy: [{ month: "desc" }, { version: "desc" }],
      take: ALL_SNAPSHOTS_MAX
    })
  ).filter((s) => isHrPayrollMonth(s.month));
  if (snaps.length === 0) return [];
  const months = [...new Set(snaps.map((s) => s.month))];
  const locks = await prisma.payrollMonthLock.findMany({ where: { month: { in: months } }, select: { month: true, status: true, snapshotId: true } });
  const lockOf = new Map(locks.map((l) => [l.month, l]));
  const newest = new Map<string, number>();
  for (const s of snaps) newest.set(s.month, Math.max(newest.get(s.month) ?? s.version, s.version));
  const indexes = await snapshotIndexes(snaps);
  const out: HrPayrollHeldMonth[] = [];
  for (const s of snaps) {
    const mine = indexes.get(s.id)?.get(canonicalId.toLowerCase());
    if (!mine) continue;
    const lock = lockOf.get(s.month);
    const locked = lock?.status === "LOCKED";
    let held: HrPayrollHeldVersion = "REOPENED";
    if (locked && lock.snapshotId === s.id) held = "CURRENT";
    else if (locked || s.version < (newest.get(s.month) ?? s.version)) held = "SUPERSEDED";
    out.push({ month: s.month, version: s.version, lockedAt: s.lockedAt.toISOString(), held, ...structuredClone(mine) });
  }
  return out;
}

/**
 * Download my data (D14; final review SF2): the person's row from EVERY snapshot held, not only the current locked
 * version: older versions and re-opened months are still personal data held. Each carries `held`. No module gate (plan 6
 * D1). The self VIEW (getMyPayrollView) still shows only the current LOCKED version of each month.
 */
export async function payrollDaysOf(userId: string): Promise<HrPayrollHeldMonth[]> {
  const me = await personId(userId);
  return me ? heldDaysOf(me) : [];
}

/** D14, the HR edition: every snapshot version of these months (who locked it, when), newest first. */
export async function payrollVersionHistory(months: readonly string[]): Promise<Array<{ month: string; version: number; lockedAt: Date; lockedById: string }>> {
  if (months.length === 0) return [];
  return prisma.payrollMonthSnapshot.findMany({
    where: { month: { in: [...months] } },
    select: { month: true, version: true, lockedAt: true, lockedById: true },
    orderBy: [{ month: "desc" }, { version: "desc" }]
  });
}
