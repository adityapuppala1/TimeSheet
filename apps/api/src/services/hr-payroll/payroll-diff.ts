/**
 * HRMS phase 7 (plan 7 D4, D6, D7): the pure comparisons of a payroll month. No I/O.
 *
 * payrollRowsHash: what a lock request's reviewer saw (D4). The same figures always give the same hash: it covers the
 * rows, the register (the daily codes) and the leave types and rules they were built under, as canonical JSON (keys
 * sorted at every level; rows and register rows sorted by user id, leave types by code, so build order never counts), and
 * leaves out what does not change the inputs a provider gets: `generatedAt`, the pending item list (report.pending is
 * not an argument), and the display fields (name, email, department, designation; a leave type's name).
 * An approval whose settled month hashes differently refuses (409 PAYROLL_CHANGED_SINCE_REVIEW, Task 3).
 *
 * diffPayrollRows: "changed since lock" and the corrections file (D6). By user id: ADDED, REMOVED and CHANGED people,
 * each with the D9 columns that differ. Numbers compare in integer units (D7): days in half-days (Math.round(x * 2)),
 * hours in centi-hours (Math.round(x * 100)), counts as integers, so 0.1 + 0.2 style float noise never reads as a
 * change. Values in the output are normalised back (half-days / 2, centi-hours / 100). Order: employee code (people
 * without one last), then name, then user id, compared by code unit (never the locale), so the order is the same on
 * every server.
 */
import { createHash } from "node:crypto";
import { hrPayrollLeaveColumn, type HrPayrollColumnKey, type HrPayrollFixedColumnKey } from "@timesheet/shared";
import type { PayrollRegister, PayrollReport, PayrollRow } from "../payroll-export.service.js";

/** D7: a number of days as integer half-days. */
export function halfDays(x: number): number {
  return Math.round(x * 2);
}

/** D7: a number of hours as integer centi-hours. */
export function centiHours(x: number): number {
  return Math.round(x * 100);
}

/* ------------------------------------------------------------------ *
 * The hash
 * ------------------------------------------------------------------ */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Canonical JSON: object keys sorted, undefined members dropped (as JSON.stringify does), arrays in order. */
function canonical(value: unknown): Json {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map((v) => canonical(v));
  if (typeof value === "object") {
    const out: { [key: string]: Json } = {};
    for (const key of Object.keys(value as object).sort(byCodeUnit)) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonical(v);
    }
    return out;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") return value;
  return null;
}

/** Display only, never a payroll input: dropped from rows and register rows before hashing (Task 1 review SF3). */
const DISPLAY_FIELDS = ["name", "email", "department", "designation"] as const;

/** A row-like object without its display fields. */
function withoutDisplay(row: object): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...row };
  for (const key of DISPLAY_FIELDS) delete rest[key];
  return rest;
}

/** A copy in code-unit order of `key`, so the hash never depends on the order the month was built in. */
function sortedBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  return [...items].sort((a, b) => byCodeUnit(key(a), key(b)));
}

/** D4: the hash of a month's figures (see the header). 64 lowercase hex characters. */
export function payrollRowsHash(report: Pick<PayrollReport, "rows" | "leaveTypes" | "rules">, register: PayrollRegister): string {
  const body = {
    rows: sortedBy(report.rows, (r) => r.userId).map(withoutDisplay),
    leaveTypes: sortedBy(report.leaveTypes, (t) => t.code).map(withoutDisplay),
    rules: report.rules,
    register: { month: register.month, days: register.days, rows: sortedBy(register.rows, (r) => r.userId).map(withoutDisplay) }
  };
  return createHash("sha256").update(JSON.stringify(canonical(body)), "utf8").digest("hex");
}

/* ------------------------------------------------------------------ *
 * The diff
 * ------------------------------------------------------------------ */

export type HrPayrollDiffKind = "ADDED" | "REMOVED" | "CHANGED";

export type HrPayrollColumnValue = number | string | null;

export interface HrPayrollColumnChange {
  key: HrPayrollColumnKey;
  before: HrPayrollColumnValue;
  after: HrPayrollColumnValue;
}

export interface HrPayrollRowDiff {
  userId: string;
  /** From the newer row (the older one for REMOVED). For display only; never compared. */
  name: string;
  employeeCode: string | null;
  kind: HrPayrollDiffKind;
  /** CHANGED: the columns that differ. ADDED: every column with a value (before null). REMOVED: every column with a
   *  value (after null). In the canonical column order, leave columns in code order. */
  columns: HrPayrollColumnChange[];
}

type Unit = "text" | "days" | "hours" | "count";
/** A raw or integer-unit column value: a number, a text (a code, a day, a status) or null (not set, or the column off). */
type RawValue = number | string | null;

/** The compared D9 columns (the bank and name columns are not inputs that change pay), with their units. */
const COMPARED: ReadonlyArray<readonly [Exclude<HrPayrollFixedColumnKey, "name">, Unit]> = [
  ["employeeCode", "text"],
  ["joinDate", "text"],
  ["lastWorkingDate", "text"],
  ["status", "text"],
  ["calendarDays", "days"],
  ["workingDays", "days"],
  ["paidDays", "days"],
  ["lopDays", "days"],
  ["halfDays", "days"],
  ["overtimeHours", "hours"],
  ["lateMarks", "count"],
  ["wfhDays", "days"]
];
/** Where the leave columns go: right after lopDays (HR_PAYROLL_COLUMNS' leave slot). */
const LEAVE_AFTER = "lopDays";

const num = (x: number | undefined | null): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);

/** The raw value of one fixed column on a row (undefined optional columns read as null). */
function rawFixed(row: PayrollRow, key: Exclude<HrPayrollFixedColumnKey, "name">): RawValue {
  switch (key) {
    case "employeeCode":
      return row.employeeCode;
    case "joinDate":
      return row.joinDate;
    case "lastWorkingDate":
      return row.hr?.lastWorkingDate ?? null;
    case "status":
      return row.hr?.status ?? null;
    case "calendarDays":
      return row.calendarDays;
    case "workingDays":
      return row.workingDays;
    case "paidDays":
      return row.payableDays;
    case "lopDays":
      return row.lossOfPayDays;
    case "halfDays":
      return row.halfDays;
    case "overtimeHours":
      return num(row.overtimeHours);
    case "lateMarks":
      return num(row.lateCount);
    case "wfhDays":
      return num(row.hr?.wfhDays);
    default:
      // The bank, PAN and other display columns are not compared.
      return null;
  }
}

/** A value in its integer unit (for comparing), or the text itself. */
function inUnit(value: RawValue, unit: Unit): RawValue {
  if (value === null || typeof value === "string") return value;
  if (unit === "days") return halfDays(value);
  if (unit === "hours") return centiHours(value);
  return Math.round(value);
}

/** An integer-unit value back to its output form (D7: half-days / 2, centi-hours / 100). */
function fromUnit(value: RawValue, unit: Unit): HrPayrollColumnValue {
  if (value === null || typeof value === "string") return value;
  if (unit === "days") return value / 2;
  if (unit === "hours") return value / 100;
  return value;
}

/**
 * One column's normalised value on a row, for the export and the corrections file (Task 2): a fixed column key, or
 * `leave:<CODE>` (0 when the row has none of that type). Numbers come out exact to D7's units.
 */
export function payrollColumnValue(row: PayrollRow, key: HrPayrollColumnKey): HrPayrollColumnValue {
  if (key.startsWith("leave:")) return fromUnit(halfDays(row.leave[key.slice("leave:".length)] ?? 0), "days");
  const entry = COMPARED.find(([k]) => k === key);
  if (!entry) return null;
  return fromUnit(inUnit(rawFixed(row, entry[0]), entry[1]), entry[1]);
}

/** One compared column: its key, its value in integer units (or text), and its unit. */
type UnitColumn = [HrPayrollColumnKey, RawValue, Unit];

/** The compared columns of a row in canonical order, given the leave codes in play. */
function columnsOf(row: PayrollRow, leaveCodes: readonly string[]): UnitColumn[] {
  const out: UnitColumn[] = [];
  for (const [key, unit] of COMPARED) {
    out.push([key, inUnit(rawFixed(row, key), unit), unit]);
    if (key === LEAVE_AFTER) {
      for (const code of leaveCodes) out.push([hrPayrollLeaveColumn(code), halfDays(row.leave[code] ?? 0), "days"]);
    }
  }
  return out;
}

function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Code (none last), then name, then user id. */
function byCodeThenName(a: HrPayrollRowDiff, b: HrPayrollRowDiff): number {
  if (a.employeeCode !== b.employeeCode) {
    if (a.employeeCode === null) return 1;
    if (b.employeeCode === null) return -1;
    return byCodeUnit(a.employeeCode, b.employeeCode);
  }
  return byCodeUnit(a.name, b.name) || byCodeUnit(a.userId, b.userId);
}

const leaveCodesOf = (rows: readonly PayrollRow[]) => rows.flatMap((r) => Object.keys(r.leave));

/** One side only: every column with a value (ADDED: before null; REMOVED: after null). */
function oneSided(row: PayrollRow, kind: "ADDED" | "REMOVED", leaveCodes: readonly string[]): HrPayrollRowDiff {
  const columns: HrPayrollColumnChange[] = [];
  for (const [key, value, unit] of columnsOf(row, leaveCodes)) {
    if (value === null || value === 0) continue;
    const v = fromUnit(value, unit);
    columns.push(kind === "ADDED" ? { key, before: null, after: v } : { key, before: v, after: null });
  }
  return { userId: row.userId, name: row.name, employeeCode: row.employeeCode, kind, columns };
}

function changed(before: PayrollRow, after: PayrollRow, leaveCodes: readonly string[]): HrPayrollRowDiff | null {
  const old = columnsOf(before, leaveCodes);
  const now = columnsOf(after, leaveCodes);
  const columns: HrPayrollColumnChange[] = [];
  for (const [i, [key, value, unit]] of now.entries()) {
    const was = old[i][1];
    if (was !== value) columns.push({ key, before: fromUnit(was, unit), after: fromUnit(value, unit) });
  }
  if (columns.length === 0) return null;
  return { userId: after.userId, name: after.name, employeeCode: after.employeeCode, kind: "CHANGED", columns };
}

/** D6: what changed between two computations of a month (the locked snapshot's rows and a live or newer one). */
export function diffPayrollRows(before: readonly PayrollRow[], after: readonly PayrollRow[]): HrPayrollRowDiff[] {
  const leaveCodes = [...new Set([...leaveCodesOf(before), ...leaveCodesOf(after)])].sort(byCodeUnit);
  const oldById = new Map(before.map((r) => [r.userId, r]));
  const newIds = new Set(after.map((r) => r.userId));
  const out: HrPayrollRowDiff[] = [];
  for (const row of after) {
    const was = oldById.get(row.userId);
    if (!was) {
      out.push(oneSided(row, "ADDED", leaveCodes));
      continue;
    }
    const diff = changed(was, row, leaveCodes);
    if (diff) out.push(diff);
  }
  for (const row of before) if (!newIds.has(row.userId)) out.push(oneSided(row, "REMOVED", leaveCodes));
  return out.sort(byCodeThenName);
}

/**
 * Gap fix B2 (2026-12-16): the people (user ids, lower-cased) whose own row differs between a month's last locked version
 * (`previous`, the snapshot's report) and `live`: ADDED, REMOVED or CHANGED in any compared column. `live` is compared the
 * way the previous lock was built: a lock taken without the HR columns (rules.hrColumns) is compared without them, so
 * switching the module on is nobody's own change. Pure.
 */
export function changedPayrollUserIds(previous: Pick<PayrollReport, "rows" | "rules">, live: Pick<PayrollReport, "rows">): Set<string> {
  const hrColumns = (previous.rules as PayrollReport["rules"] & { hrColumns?: boolean }).hrColumns === true;
  const comparable = (rows: readonly PayrollRow[]): PayrollRow[] => (hrColumns ? [...rows] : rows.map(({ hr: _hr, ...rest }) => rest));
  return new Set(diffPayrollRows(comparable(previous.rows), comparable(live.rows)).map((d) => d.userId.toLowerCase()));
}
