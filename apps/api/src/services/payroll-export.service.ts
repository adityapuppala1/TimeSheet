/**
 * 7.0.0 — the monthly payroll report: one row per person for a calendar month. 7.x (Round 5) makes it
 * payroll-ready: shift-aware days, a reconciling day bucket per person, late marks, worked hours,
 * pending items, payable days, a daily register (muster roll), and a month lock (payroll-lock.service.ts).
 *
 * THE MONTH. A month is each person's OWN calendar days: work dates are recorded in the person's
 * timezone (a night shift counts on the day it started) and leave dates are calendar days, so
 * "2026-11" is 1-30 November for everyone, judged on their local clock. "Not yet due" (a day that is
 * not over in the person's zone) is therefore per person; a month can be locked only once it is over
 * in every timezone (payroll-lock.service.ts#monthIsOver).
 *
 * ONE DAY, ONE BUCKET (classifyDay). Every calendar day of a person lands in exactly one bucket, half
 * days split 0.5 / 0.5, so for every row:
 *
 *   calendarDays = present + leaveDays + holidays + weeklyOffs + absent + notApplicable + notYetDue + untracked
 *
 *   weeklyOff     not a working weekday of THAT day's working window (the person's shift, else the
 *                 workspace working days). A holiday on a weekly off is a weekly off.
 *   holiday       a holiday (their calendar; optional holidays only when opted into) on a working day
 *   leaveDays     approved leave on a working day (FULL = 1, a half = 0.5), whatever its type
 *   present       punched on a working day (0.5 on a half day of leave)
 *   absent        a working day that is OVER with no punch and no leave (0.5 on a half day of leave),
 *                 "absent (unapproved)": NOT unpaid unless payrollAbsentIsUnpaid is on
 *   notApplicable before the person's joining date (User.joinDate); with `leavers` (HRMS plan 7 D8, the
 *                 payroll module on) also every day AFTER the last working day of a person who has LEFT
 *                 (INACTIVE with User.lastWorkingDate). See WHO IS IN THE MONTH below.
 *   notYetDue     a working day that is not over yet in the person's own timezone
 *   untracked     a working day with no punch while attendance is off (a leave-only workspace)
 *
 *   workingDays   = calendarDays − weeklyOffs − holidays − notApplicable
 *
 * LEAVE BY TYPE (leave, paidLeave, unpaidLeave, compOffTaken) is what was DEBITED: the leave days above
 * by type, plus weekends / holidays a type's sandwich rule debited (sandwichDays). That is why
 * unpaidLeave may exceed the unpaid share of leaveDays.
 *
 * PAYABLE DAYS (the formula is also written into the CSV's Notes section):
 *
 *   lossOfPayDays = unpaidLeave + lateMarkUnpaidDays + (payrollAbsentIsUnpaid ? absent : 0)
 *   payableDays   = max(0, calendarDays − notApplicable − lossOfPayDays)
 *
 * LEAVE YEAR CLOSED: a month whose leave year has ended, or been settled by the year-end rollover,
 * is FLAGGED (`leaveYearClosed: true`, and a column in the CSV). Late changes to a closed year are
 * re-settled into the next one (leave-settlement.service.ts), so a payroll run for that month should
 * be treated as final; the flag says so rather than silently returning numbers that may differ from
 * an earlier export.
 *
 * WHO IS IN THE MONTH (HRMS plan 7 D8). Two modes, chosen by the caller (hr-payroll/payroll-options.ts):
 *   - without `leavers` (the payroll module off, and every caller before HRMS): the counted people (active,
 *     not deleted, not an AI agent) whose joining date is not after the month. Deactivated people are not
 *     listed, and a last working day cuts nothing. This is today's behaviour, byte for byte.
 *   - with `leavers` (the payroll module on): also the people who LEFT in or after the month (INACTIVE, not
 *     deleted, human, User.lastWorkingDate on or after the month's first day), and for them only the days
 *     after the last working day are not applicable. An ACTIVE person's lastWorkingDate never cuts a day
 *     (spec C11: stale values exist), and a deactivated person with no last working day stays out; the
 *     report counts those (`inactiveWithoutLastDay`, people last changed since the month began) so the
 *     month page can say so. `rules.leavers` / `rules.hrColumns` record how the month was built.
 * With `hrColumns` (D9) each row carries `hr`: the person's status in the month (NEW joined in it, LEAVER
 * their last working day is in it, else ACTIVE), their last working day (when on or after the month's
 * first day) and their approved work-from-home days on working days of the month. Never on the public API.
 *
 * Never a reason, a note, a location, a birth date or face data: payroll needs counts. Employee code,
 * name, email, department, designation and joining date are the only personal columns.
 */
import type { Prisma } from "@prisma/client";
import type { HrPayrollPersonStatus } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { isUnexplainedDay, resolveDayStatus, todayKeyFor, type AttendanceDayStatus } from "./attendance-day-status.js";
import { loadHolidays, workspaceBaseOf } from "./attendance-team.service.js";
import { attendanceOrLeaveOn } from "./leave-capacity.service.js";
import { addDaysKey, dayPortions, leaveYearBounds, leaveYearOf, type LeaveHalf } from "./leave-calc.js";
import { overtimeHoursForPeriod } from "./attendance-overtime.service.js";
import { getPlanningSettings } from "./planning.service.js";
import { COUNTED_PEOPLE, EMPLOYEE_WHERE, NOT_DEACTIVATED } from "./people-visibility.service.js";
import { CSV_EOL, UTF8_BOM, csvCell } from "../utils/csv.js";
import { shiftsForUsersInRange, workWindowLookup } from "./attendance-shift.service.js";
import type { LeaveDayVerdict } from "./leave-counted-days.js";
import { leaveTotals, loadMonthLeave, spanOf, type MonthLeave } from "./payroll-leave.js";
import { expectedMinutesOn } from "./attendance-work-window.js";
import { workDayOf, workHoursRulesOf, workTotals } from "./attendance-work-hours.js";
import { lateMarkMonthSummary, type LateMarkMonthSummary } from "./attendance-late-mark.service.js";
import { withTeamFilters, type TeamFilters } from "./attendance-team-filters.service.js";
import { dayKeysOf } from "./wfh-calc.js";

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;
const weekday = (k: string) => new Date(`${k}T12:00:00Z`).getUTCDay();
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** Pending items listed in the report for the review panel (the counts are always complete). */
export const PENDING_ITEMS_CAP = 100;

export interface PendingCounts {
  /** Leave requests still PENDING that overlap the month. */
  leave: number;
  /** Attendance corrections still PENDING for a day in the month. */
  corrections: number;
  /** Late-mark proposals still PROPOSED for the month. */
  lateMarks: number;
  /** Punch-ins in the month with no punch-out. */
  openPunches: number;
}

export type PendingKind = "LEAVE" | "CORRECTION" | "LATE_MARK" | "OPEN_PUNCH";

export interface PendingItem {
  kind: PendingKind;
  id: string;
  userId: string;
  name: string;
  /** The day (or the first day) it is about. */
  date: string;
  /** Where it is decided in the app. */
  link: string;
}

export interface PayrollRow {
  userId: string;
  name: string;
  email: string;
  employeeCode: string | null;
  workingDays: number;
  holidays: number;
  present: number;
  absent: number;
  leave: Record<string, number>;
  paidLeave: number;
  unpaidLeave: number;
  compOffTaken: number;
  compOffEarned: number;
  loggedHours: number;
  /** 7.0.0: only while overtime is on (approved hours, or computed when approval is off). */
  overtimeHours?: number;
  /** 7.0.0: only while some leave type has the sandwich rule on (weekends / holidays debited as leave). */
  sandwichDays?: number;
  /** This person's leave year is closed: it has ended, or the rollover has settled their balances. */
  leaveYearClosed: boolean;

  /* ---- 7.x payroll-ready (Round 5): every field below is additive ---- */
  department: string | null;
  designation: string | null;
  /** YYYY-MM-DD, or null when no joining date is set. */
  joinDate: string | null;
  calendarDays: number;
  weeklyOffs: number;
  leaveDays: number;
  notApplicable: number;
  notYetDue: number;
  untracked: number;
  /** Days with HALF a day of approved leave. */
  halfDays: number;
  /** Punched on a weekly off or a holiday. */
  workedOnDayOff: number;
  /** Absent days nothing explains (no reason, no correction, no pending leave): isUnexplainedDay. */
  unexplainedDays: number;
  /** Days whose punch-out the sweep closed automatically: their hours are estimates. */
  autoClosedDays: number;
  /** Only while lateness or late marks are on. */
  lateCount?: number;
  /** Only while late marks are on (or the month has proposals): CONFIRMED days taken from a balance. */
  lateMarkDeductionDays?: number;
  /** Only while late marks are on (or the month has proposals): CONFIRMED days no balance covered. */
  lateMarkUnpaidDays?: number;
  /** Only while worked hours from punches are on: measured days only (estimates never count). */
  workOvertimeHours?: number;
  workShortHours?: number;
  /** Absent days counted as unpaid (0 unless payrollAbsentIsUnpaid). */
  absentUnpaid: number;
  lossOfPayDays: number;
  payableDays: number;
  pending: PendingCounts;
  pendingTotal: number;
  /** HRMS plan 7 D8, D9: the HR columns, present only when the month was built with `hrColumns` (the payroll module on).
   *  Never on the public API (publicPayrollReport strips it from a locked snapshot's rows). */
  hr?: PayrollRowHr;
}

/** Plan 7 D9: the HR columns of one row: the person's status in the month, their last working day and WFH days. */
export interface PayrollRowHr {
  status: HrPayrollPersonStatus;
  /** YYYY-MM-DD, or null when no last working day is set. */
  lastWorkingDate: string | null;
  wfhDays: number;
}

export interface PayrollTotals {
  people: number;
  calendarDays: number;
  workingDays: number;
  present: number;
  leaveDays: number;
  paidLeave: number;
  unpaidLeave: number;
  holidays: number;
  weeklyOffs: number;
  absent: number;
  notApplicable: number;
  notYetDue: number;
  untracked: number;
  unexplainedDays: number;
  autoClosedDays: number;
  lateCount: number;
  lateMarkDeductionDays: number;
  lateMarkUnpaidDays: number;
  workOvertimeHours: number;
  workShortHours: number;
  loggedHours: number;
  lossOfPayDays: number;
  payableDays: number;
  pendingItems: number;
}

export interface PayrollReport {
  month: string;
  from: string;
  to: string;
  leaveYear: number;
  /** True only when every row's leave year is closed: the export is final for everyone in it. */
  leaveYearClosed: boolean;
  leaveTypes: Array<{ code: string; name: string; isPaid: boolean }>;
  /** 7.0.0: present only while overtime is on. Weeks count in the month their Monday falls in. */
  overtime?: { basis: "APPROVED" | "COMPUTED" };
  /** 7.0.0: true while some leave type has the sandwich rule on; adds the sandwich-days column. */
  sandwichRule?: boolean;
  rows: PayrollRow[];

  /* ---- 7.x payroll-ready (Round 5) ---- */
  generatedAt: string;
  /** What shaped the numbers, so a reader of a stored snapshot knows the rules it was built under. */
  rules: {
    absentIsUnpaid: boolean;
    workHours: boolean;
    lateMarks: boolean;
    lateness: boolean;
    attendance: boolean;
    /** HRMS plan 7 D8: present (both keys) only when the month was built with `leavers` or `hrColumns`. */
    leavers?: boolean;
    hrColumns?: boolean;
  };
  /** HRMS plan 7 D8: with `leavers` only. Deactivated people with no last working day (not in the month), counted
   *  among those last changed since the month began. */
  inactiveWithoutLastDay?: number;
  pending: PendingCounts & { total: number; items: PendingItem[] };
  totals: PayrollTotals;
}

export interface PayrollRegisterRow {
  userId: string;
  employeeCode: string | null;
  name: string;
  department: string | null;
  /** One short code per day of the month (REGISTER_LEGEND). */
  codes: string[];
}

export interface PayrollRegister {
  month: string;
  days: string[];
  rows: PayrollRegisterRow[];
}

/** Pure: "2026-11" → first and last day. */
export function monthRange(month: string): { from: string; to: string } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new AppError(422, "Pass month as YYYY-MM.");
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/* ------------------------------------------------------------------ *
 * One day (pure)
 * ------------------------------------------------------------------ */

/** The register's codes. A leave code is "L:" + the type code, so a type coded "P" cannot pass for present. */
export const REGISTER_LEGEND: ReadonlyArray<[string, string]> = [
  ["P", "Present"],
  ["P*", "Present; the punch-out was closed automatically, so the hours are an estimate"],
  ["A", "Absent (unapproved): a working day that is over with no punch and no approved leave"],
  ["L:XX", "Approved leave of type XX for the whole day (e.g. L:PL)"],
  ["L:XX/2+P", "Half a day of leave of type XX; the other half present (+A absent, +NY not yet due, +NT not tracked)"],
  ["H", "Holiday on a working day"],
  ["H+P", "Holiday, punched anyway (worked on a day off)"],
  ["WO", "Weekly off (the person's shift, else the workspace working days); a holiday on a weekly off is WO"],
  ["WO+P", "Weekly off, punched anyway (worked on a day off)"],
  ["NA", "Not applicable: before the joining date"],
  ["NY", "Not yet due: the day is not over in the person's own timezone"],
  ["NT", "Not tracked: attendance is off, so no punch was expected"]
];

/** D8: with leavers, "NA" also covers the days after a leaver's last working day. Without, the legend as before. Pure. */
export function registerLegendFor(rules: Pick<PayrollReport["rules"], "leavers">): ReadonlyArray<[string, string]> {
  if (!rules.leavers) return REGISTER_LEGEND;
  return REGISTER_LEGEND.map(([code, meaning]): [string, string] => (code === "NA" ? [code, "Not applicable: before the joining date, or after the last working day of someone who has left"] : [code, meaning]));
}

export interface DayClass {
  code: string;
  present: number;
  absent: number;
  leave: number;
  holiday: number;
  weeklyOff: number;
  notApplicable: number;
  notYetDue: number;
  untracked: number;
  /** Counted as a working day (not a weekly off, holiday or before joining). */
  working: boolean;
  half: boolean;
  workedOnDayOff: boolean;
}

export interface DayClassInput {
  /** resolveDayStatus for this day (shift-aware, holiday, the leave below, the punch, the clock). */
  status: AttendanceDayStatus;
  beforeJoin: boolean;
  leave: { type: string; half: LeaveHalf } | null;
  punched: boolean;
  autoClosed: boolean;
  /** The rest of a half day of leave is off, not absent: the roster took the day away, or another request covers it without counting it. */
  restOff?: boolean;
  /** Attendance is on: an unpunched working day that is over is ABSENT; off, it is not tracked. */
  attendanceOn: boolean;
}

const ZERO_DAY = { present: 0, absent: 0, leave: 0, holiday: 0, weeklyOff: 0, notApplicable: 0, notYetDue: 0, untracked: 0, half: false, workedOnDayOff: false };

/** The non-leave part of a working day (all of it, or the half not on leave): its bucket and code. */
function restOfDay(a: DayClassInput): { field: "present" | "absent" | "notYetDue" | "untracked" | "weeklyOff"; code: string } {
  if (a.status === "PRESENT") return { field: "present", code: a.autoClosed ? "P*" : "P" };
  if (a.restOff) return { field: "weeklyOff", code: "WO" };
  if (a.status === "ABSENT" && a.attendanceOn) return { field: "absent", code: "A" };
  if (a.status === "PENDING") return { field: "notYetDue", code: "NY" };
  return { field: "untracked", code: "NT" };
}

/** The bucket(s) one calendar day falls in; the units always add up to exactly 1. Pure. */
export function classifyDay(a: DayClassInput): DayClass {
  if (a.beforeJoin) return { ...ZERO_DAY, code: "NA", notApplicable: 1, working: false };
  if (a.status === "WEEKEND") return { ...ZERO_DAY, code: a.punched ? "WO+P" : "WO", weeklyOff: 1, working: false, workedOnDayOff: a.punched };
  if (a.status === "HOLIDAY") return { ...ZERO_DAY, code: a.punched ? "H+P" : "H", holiday: 1, working: false, workedOnDayOff: a.punched };
  if (a.status === "LEAVE") return { ...ZERO_DAY, code: `L:${a.leave?.type ?? "?"}`, leave: 1, working: true };
  const rest = restOfDay(a);
  const halfType = a.leave && a.leave.half !== "FULL" ? a.leave.type : null;
  if (!halfType) return { ...ZERO_DAY, code: rest.code, working: true, [rest.field]: 1 };
  return { ...ZERO_DAY, code: `L:${halfType}/2+${rest.code}`, working: true, half: true, leave: 0.5, [rest.field]: 0.5 };
}

/** The reconciliation invariant for one row: every calendar day in exactly one bucket. Pure. */
export function reconciles(r: Pick<PayrollRow, "calendarDays" | "present" | "leaveDays" | "holidays" | "weeklyOffs" | "absent" | "notApplicable" | "notYetDue" | "untracked">): boolean {
  return r2(r.present + r.leaveDays + r.holidays + r.weeklyOffs + r.absent + r.notApplicable + r.notYetDue + r.untracked) === r.calendarDays;
}

/** lossOfPayDays and payableDays (see the header). Pure. */
export function payableOf(r: { calendarDays: number; notApplicable: number; unpaidLeave: number; absent: number; lateMarkUnpaidDays?: number }, absentIsUnpaid: boolean) {
  const absentUnpaid = absentIsUnpaid ? r.absent : 0;
  const lossOfPayDays = r2(r.unpaidLeave + (r.lateMarkUnpaidDays ?? 0) + absentUnpaid);
  return { absentUnpaid, lossOfPayDays, payableDays: Math.max(0, r2(r.calendarDays - r.notApplicable - lossOfPayDays)) };
}

/** Column totals over a set of rows (a filtered snapshot recomputes them). Pure. */
export function totalsOf(rows: readonly PayrollRow[]): PayrollTotals {
  const sum = (pick: (r: PayrollRow) => number | undefined) => r2(rows.reduce((s, r) => s + (pick(r) ?? 0), 0));
  return {
    people: rows.length,
    calendarDays: sum((r) => r.calendarDays),
    workingDays: sum((r) => r.workingDays),
    present: sum((r) => r.present),
    leaveDays: sum((r) => r.leaveDays),
    paidLeave: sum((r) => r.paidLeave),
    unpaidLeave: sum((r) => r.unpaidLeave),
    holidays: sum((r) => r.holidays),
    weeklyOffs: sum((r) => r.weeklyOffs),
    absent: sum((r) => r.absent),
    notApplicable: sum((r) => r.notApplicable),
    notYetDue: sum((r) => r.notYetDue),
    untracked: sum((r) => r.untracked),
    unexplainedDays: sum((r) => r.unexplainedDays),
    autoClosedDays: sum((r) => r.autoClosedDays),
    lateCount: sum((r) => r.lateCount),
    lateMarkDeductionDays: sum((r) => r.lateMarkDeductionDays),
    lateMarkUnpaidDays: sum((r) => r.lateMarkUnpaidDays),
    workOvertimeHours: sum((r) => r.workOvertimeHours),
    workShortHours: sum((r) => r.workShortHours),
    loggedHours: sum((r) => r.loggedHours),
    lossOfPayDays: sum((r) => r.lossOfPayDays),
    payableDays: sum((r) => r.payableDays),
    pendingItems: sum((r) => r.pendingTotal)
  };
}

/* ------------------------------------------------------------------ *
 * The month
 * ------------------------------------------------------------------ */

export interface PayrollOptions {
  now?: Date;
  /** The public API's one-person filter: an email or an employee code. */
  employee?: string;
  /** Department / manager / location, ANDed onto everyone counted (attendance-team-filters.service.ts). */
  filters?: TeamFilters | null;
  /** HRMS plan 7 D8: list the people who left in the month (true exactly when the payroll module is on). */
  leavers?: boolean;
  /** HRMS plan 7 D9: add each row's `hr` columns (true exactly when the payroll module is on, never on the public API). */
  hrColumns?: boolean;
}

export async function buildPayrollReport(month: string, opts: PayrollOptions = {}): Promise<PayrollReport> {
  return (await computePayrollMonth(month, opts)).report;
}

const PERSON_SELECT = {
  id: true,
  name: true,
  email: true,
  employeeCode: true,
  timezone: true,
  holidayCalendarId: true,
  managerId: true,
  weeklyCapacityHours: true,
  department: true,
  designation: true,
  joinDate: true,
  // HRMS plan 7 D8: who has left (status) and their last working day. Read by the leavers mode and the HR columns only.
  status: true,
  lastWorkingDate: true
} as const;

const LINK_APPROVALS = "/app/attendance/team";

const dayStart = (key: string) => new Date(`${key}T00:00:00Z`);

/** D8: an employee who has left (deactivated, not deleted) with a last working day on or after `from`. */
const leftSince = (from: string) => ({ status: "INACTIVE" as const, deletedAt: null, ...EMPLOYEE_WHERE, lastWorkingDate: { gte: dayStart(from) } });

/** The one-person filter of the public API: an email or an employee code. */
function employeeMatch(opts: PayrollOptions): { OR: Array<{ email: string } | { employeeCode: string }> } | null {
  const employee = opts.employee?.trim().slice(0, 191);
  return employee ? { OR: [{ email: employee.toLowerCase() }, { employeeCode: employee }] } : null;
}

/** Everybody in the month's last locked version, whatever is locked now. Empty: the month was never locked. */
export async function snapshotUserIds(month: string): Promise<Set<string>> {
  return new Set((await lastSnapshotPeople(month)).map((r) => r.userId));
}
export async function lastSnapshotPeople(month: string): Promise<Array<{ userId: string; name: string }>> {
  const last = await prisma.payrollMonthSnapshot.findFirst({ where: { month }, orderBy: { version: "desc" }, select: { report: true } });
  if (!last) return [];
  const { report } = JSON.parse(last.report) as { report: PayrollReport };
  return report.rows.map(({ userId, name }) => ({ userId, name }));
}

/**
 * External people who were employees when the month was locked: a recount keeps them, so re-tagging somebody later never takes them out of
 * a month that was already settled with them in it. A SYSTEM account is no person and is not kept.
 */
async function keptFromSnapshot(from: string): Promise<string[]> {
  const external = await prisma.user.findMany({ where: { accountType: "EXTERNAL" }, select: { id: true } });
  if (external.length === 0) return [];
  const held = await snapshotUserIds(from.slice(0, 7));
  return external.filter((u) => held.has(u.id)).map((u) => u.id);
}

/** Who the month is about, before the join-date cut: the counted people, plus (D8) the people who left, plus `kept`. */
function peopleWhere(from: string, opts: PayrollOptions, kept: readonly string[]): Prisma.UserWhereInput {
  const match = employeeMatch(opts);
  const who: Prisma.UserWhereInput[] = [{ ...COUNTED_PEOPLE }];
  if (kept.length) who.push({ ...NOT_DEACTIVATED, id: { in: [...kept] } });
  if (opts.leavers) {
    who.push(leftSince(from));
    if (kept.length) who.push({ status: "INACTIVE", deletedAt: null, id: { in: [...kept] }, lastWorkingDate: { gte: dayStart(from) } });
  }
  // One kind of person only: the where clause exactly as before HRMS.
  if (who.length === 1) return { ...COUNTED_PEOPLE, ...(match ?? {}) };
  return match ? { AND: [{ OR: who }, match] } : { OR: who };
}

/** Counted people (filters ANDed on), and with `leavers` the people who left (D8), minus anyone whose joining date is
 *  after the month. */
async function loadPeople(from: string, to: string, opts: PayrollOptions) {
  const kept = await keptFromSnapshot(from);
  const people = await prisma.user.findMany({ where: withTeamFilters(peopleWhere(from, opts, kept), opts.filters), select: PERSON_SELECT, orderBy: { name: "asc" }, take: 10_000 });
  // Not employed yet: not in this month's payroll.
  return people.filter((p) => !p.joinDate || toKey(p.joinDate) <= to);
}

export interface PayrollLeftOut {
  userId: string;
  name: string;
  /** In the month's last locked version and not in it now. */
  wasLocked: boolean;
  /** Tagged External, with attendance, leave or hours in the month. */
  external: boolean;
}

/**
 * Who a reader may miss in an open month: people of its last locked version who are not in it any more, and External people with
 * attendance, leave or hours in it. Whatever the filters: this is about the whole month, which is what a lock keeps.
 */
export async function payrollLeftOut(month: string, opts: Pick<PayrollOptions, "leavers"> = {}): Promise<PayrollLeftOut[]> {
  const { from, to } = monthRange(month);
  const days = { gte: dayStart(from), lte: dayStart(to) };
  const [people, before, external] = await Promise.all([
    loadPeople(from, to, { leavers: opts.leavers }),
    lastSnapshotPeople(month),
    prisma.user.findMany({
      where: {
        accountType: "EXTERNAL",
        deletedAt: null,
        OR: [
          { attendanceRecords: { some: { workDate: days } } },
          { leaveRequests: { some: { status: { in: ["PENDING", "APPROVED"] }, startDate: { lte: days.lte }, endDate: { gte: days.gte } } } },
          { timesheets: { some: { deletedAt: null, workDate: days } } }
        ]
      },
      select: { id: true, name: true }
    })
  ]);
  const counted = new Set(people.map((p) => p.id));
  const out = new Map<string, PayrollLeftOut>();
  for (const p of before) if (!counted.has(p.userId)) out.set(p.userId, { ...p, wasLocked: true, external: false });
  for (const p of external) if (!counted.has(p.id)) out.set(p.id, { userId: p.id, name: p.name, wasLocked: out.has(p.id), external: true });
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * D8: deactivated humans with no last working day, not employed after the month, and last changed since the month began
 * (there is no deactivation date, so this bounds the count to people who may have worked in it). Not in the month; the
 * month page counts them. The same team filters and one-person filter as the month.
 */
async function countInactiveWithoutLastDay(from: string, to: string, opts: PayrollOptions): Promise<number> {
  const match = employeeMatch(opts);
  const base: Prisma.UserWhereInput = {
    status: "INACTIVE",
    deletedAt: null,
    ...EMPLOYEE_WHERE,
    lastWorkingDate: null,
    updatedAt: { gte: dayStart(from) },
    OR: [{ joinDate: null }, { joinDate: { lte: dayStart(to) } }]
  };
  return prisma.user.count({ where: withTeamFilters(match ? { AND: [base, match] } : base, opts.filters) });
}

/** D9: approved work-from-home days per person inside [from, to] (the request's own working-day list). */
async function loadWfhDays(ids: readonly string[], from: string, to: string): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (ids.length === 0) return out;
  const rows = await prisma.workFromHomeRequest.findMany({
    where: { userId: { in: [...ids] }, status: "APPROVED", startDate: { lte: dayStart(to) }, endDate: { gte: dayStart(from) } },
    // The days only: never the reason or the decision note.
    select: { userId: true, dayKeys: true },
    take: 50_000
  });
  for (const r of rows) {
    const set = out.get(r.userId) ?? new Set<string>();
    for (const d of dayKeysOf(r.dayKeys)) if (d >= from && d <= to) set.add(d);
    out.set(r.userId, set);
  }
  return out;
}

/** A stored day: a Date from the database, a "YYYY-MM-DD" from a snapshot row, or not set. */
type DayValue = Date | string | null;

/** D8, D9: a person's status in the month and the last working day shown (a stale one before the month is not). Pure. */
export function personStatusOf(p: { joinDate: DayValue; lastWorkingDate: DayValue }, from: string, to: string): { status: HrPayrollPersonStatus; lastWorkingDate: string | null } {
  const key = (v: DayValue) => (v instanceof Date ? toKey(v) : v);
  const join = key(p.joinDate);
  const last = key(p.lastWorkingDate);
  const lastShown = last && last >= from ? last : null;
  if (lastShown && lastShown <= to) return { status: "LEAVER", lastWorkingDate: lastShown };
  if (join && join >= from && join <= to) return { status: "NEW", lastWorkingDate: lastShown };
  return { status: "ACTIVE", lastWorkingDate: lastShown };
}

type MonthPerson = Awaited<ReturnType<typeof loadPeople>>[number];

/** Everything one month needs, in one round of queries. */
async function loadMonthFacts(people: readonly MonthPerson[], from: string, to: string, leaveYear: number, leaveEnabled: boolean) {
  const ids = people.map((p) => p.id);
  const none = ids.length === 0;
  const inMonth = { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) };
  const overlaps = { startDate: { lte: inMonth.lte }, endDate: { gte: inMonth.gte } };
  const leaveOn = !none && leaveEnabled;
  const [holidayOf, records, leaves, timesheets, compOffs, types, settled, shiftOf, pendingLeave, corrections, reasons] = await Promise.all([
    loadHolidays(people.map((p) => p.holidayCalendarId), from, to),
    none
      ? []
      : prisma.attendanceRecord.findMany({
          where: { userId: { in: ids }, workDate: inMonth, voidedAt: null },
          // Never lat/lng/ip/face: payroll needs the times and the auto-close marker only.
          select: { id: true, userId: true, workDate: true, punchInAt: true, punchOutAt: true, autoClosedAt: true }
        }),
    leaveOn
      ? prisma.leaveRequest.findMany({
          where: { userId: { in: ids }, status: "APPROVED", ...overlaps },
          select: { userId: true, startDate: true, endDate: true, startHalf: true, endHalf: true, days: true, countedDays: true, leaveType: { select: { code: true, isPaid: true, sandwichRule: true, countCalendarDays: true } } }
        })
      : [],
    none ? [] : prisma.timesheet.findMany({ where: { userId: { in: ids }, workDate: inMonth, status: { not: "REJECTED" }, deletedAt: null }, select: { userId: true, totalHours: true } }),
    none ? [] : prisma.compOffRequest.findMany({ where: { userId: { in: ids }, status: "APPROVED", workDate: inMonth }, select: { userId: true, days: true } }),
    prisma.leaveType.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { code: true, name: true, isPaid: true, sandwichRule: true } }),
    // Per person: one person's rollover says nothing about anybody else's balances.
    none ? [] : prisma.leaveBalanceLedger.findMany({ where: { userId: { in: ids }, leaveYear, idempotencyKey: { startsWith: "EXPIRY:" } }, select: { userId: true } }),
    // The same shift lookup every attendance surface uses, so "working day" means the same everywhere.
    shiftsForUsersInRange(people, from, to),
    leaveOn
      ? prisma.leaveRequest.findMany({ where: { userId: { in: ids }, status: "PENDING", ...overlaps }, select: { id: true, userId: true, startDate: true, endDate: true, startHalf: true, endHalf: true } })
      : [],
    none ? [] : prisma.attendanceRegularizationRequest.findMany({ where: { userId: { in: ids }, status: { in: ["PENDING", "APPROVED"] }, workDate: inMonth }, select: { id: true, userId: true, workDate: true, status: true } }),
    // The reason CODE only, to tell an explained absence from an unexplained one. Never the note.
    none ? [] : prisma.missedDayReason.findMany({ where: { userId: { in: ids }, workDate: inMonth }, select: { userId: true, workDate: true } })
  ]);
  return { ids, holidayOf, records, leaves, timesheets, compOffs, types, settled, shiftOf, pendingLeave, corrections, reasons };
}

type MonthRecord = { id: string; userId: string; workDate: Date; punchInAt: Date | null; punchOutAt: Date | null; autoClosedAt: Date | null };

/** What every person's day needs to be classified. */
interface MonthContext {
  days: readonly string[];
  now: Date;
  attendanceOn: boolean;
  /** D8: the days after a leaver's last working day are not applicable. */
  leavers: boolean;
  workingDays: number[];
  holidayOf: Awaited<ReturnType<typeof loadHolidays>>;
  recordBy: ReadonlyMap<string, MonthRecord>;
  leave: MonthLeave;
  windowOf: ReturnType<typeof workWindowLookup>;
  reasonDays: ReadonlySet<string>;
  correctionDays: ReadonlySet<string>;
  pendingLeaveDays: ReadonlySet<string>;
  rules: ReturnType<typeof workHoursRulesOf>;
}

interface PersonDay {
  d: string;
  key: string;
  record: MonthRecord | undefined;
  status: ReturnType<typeof resolveDayStatus>;
  window: ReturnType<MonthContext["windowOf"]>;
  c: DayClass;
  /** Before the joining date, or (D8, leavers only) after a leaver's last working day: not applicable. */
  notEmployed: boolean;
}

type DayStatus = ReturnType<typeof resolveDayStatus>;

/**
 * The status of a day some request decides by its stored days (leave-counted-days.ts); without one, the ordinary answer. Not counted then: a
 * weekly off, never a day to be absent on. Counted then: a day of work with its leave, also when the roster has taken the day away since,
 * and then nobody was to work the other half of a half day.
 */
function statusByLeave(verdict: LeaveDayVerdict | undefined, dateKey: string, ask: (workingDays: number[] | null) => DayStatus): { status: DayStatus; restOff: boolean } {
  const usual = ask(null);
  if (verdict === undefined) return { status: usual, restOff: false };
  if (verdict.works === false) return { status: usual.status === "HOLIDAY" ? usual : ask([]), restOff: false };
  const status = verdict.works ? ask([weekday(dateKey)]) : usual;
  return { status, restOff: Boolean(status.leaveHalf) && (verdict.restOff || usual.status === "WEEKEND") };
}

/** Each calendar day of the month for one person: its status (shift-aware) and its bucket. */
function personDays(p: MonthPerson, ctx: MonthContext): PersonDay[] {
  const joinKey = p.joinDate ? toKey(p.joinDate) : null;
  // D8: only a person who has LEFT (INACTIVE) is cut after their last working day; an ACTIVE one never is (C11).
  const lastKey = ctx.leavers && p.status === "INACTIVE" && p.lastWorkingDate ? toKey(p.lastWorkingDate) : null;
  return ctx.days.map((d) => {
    const key = `${p.id}|${d}`;
    const record = ctx.recordBy.get(key);
    const window = ctx.windowOf(p.id, d);
    const leave = ctx.leave.leaveDay(p.id, d);
    const { status, restOff } = statusByLeave(ctx.leave.verdicts.get(key), d, (workingDays) =>
      resolveDayStatus({
        dateKey: d,
        workingDays: workingDays ?? ctx.workingDays,
        holiday: ctx.holidayOf(p.holidayCalendarId, d, p.id),
        leave,
        punchedIn: Boolean(record),
        now: ctx.now,
        timeZone: p.timezone,
        fallbackZone: serverTimezone,
        shift: window.source === "SHIFT" ? { ...window, workingDays: workingDays ?? window.workingDays } : null
      })
    );
    const notEmployed = Boolean(joinKey && d < joinKey) || Boolean(lastKey && d > lastKey);
    const c = classifyDay({ status: status.status, beforeJoin: notEmployed, leave, restOff, punched: Boolean(record), autoClosed: Boolean(record?.autoClosedAt), attendanceOn: ctx.attendanceOn });
    // The half nobody was to work needs no explanation and no hours either.
    return { d, key, record, status: restOff && !record ? { ...status, status: "WEEKEND" as const } : status, window, c, notEmployed };
  });
}

const sumDays = (list: readonly PersonDay[], pick: (x: PersonDay) => number) => r2(list.reduce((s, x) => s + pick(x), 0));
const countDays = (list: readonly PersonDay[], keep: (x: PersonDay) => boolean) => list.filter(keep).length;

/** One day's worked-hours input (attendance-work-hours.ts). */
function workInputOf(x: PersonDay, p: MonthPerson) {
  return {
    status: x.status.status,
    halfLeave: Boolean(x.status.leaveHalf),
    punchInAt: x.record?.punchInAt ?? null,
    punchOutAt: x.record?.punchOutAt ?? null,
    autoClosed: Boolean(x.record?.autoClosedAt),
    expectedMinutes: expectedMinutesOn(x.d, x.window, p.timezone, serverTimezone),
    breakMinutes: x.window.breakMinutes
  };
}

/** The day buckets and day flags of one person's month. */
function dayFacts(list: readonly PersonDay[], p: MonthPerson, ctx: MonthContext) {
  const employed = list.filter((x) => !x.notEmployed);
  const unexplained = (x: PersonDay) =>
    isUnexplainedDay(x.status.status, { punched: Boolean(x.record), reason: ctx.reasonDays.has(x.key), correction: ctx.correctionDays.has(x.key), pendingLeave: ctx.pendingLeaveDays.has(x.key) });
  const rules = ctx.rules;
  return {
    calendarDays: list.length,
    // Less the half of a day on half a day of leave that nobody was to work (DayClassInput.restOff).
    workingDays: r2(countDays(list, (x) => x.c.working) - sumDays(list, (x) => (x.c.working ? x.c.weeklyOff : 0))),
    present: sumDays(list, (x) => x.c.present),
    absent: sumDays(list, (x) => x.c.absent),
    leaveDays: sumDays(list, (x) => x.c.leave),
    holidays: sumDays(list, (x) => x.c.holiday),
    weeklyOffs: sumDays(list, (x) => x.c.weeklyOff),
    notApplicable: sumDays(list, (x) => x.c.notApplicable),
    notYetDue: sumDays(list, (x) => x.c.notYetDue),
    untracked: sumDays(list, (x) => x.c.untracked),
    halfDays: countDays(list, (x) => x.c.half),
    workedOnDayOff: countDays(list, (x) => x.c.workedOnDayOff),
    unexplainedDays: ctx.attendanceOn ? countDays(employed, unexplained) : 0,
    autoClosedDays: countDays(employed, (x) => Boolean(x.record?.autoClosedAt)),
    counted: new Set(list.filter((x) => x.c.working).map((x) => x.d)),
    notEmployed: new Set(list.filter((x) => x.notEmployed).map((x) => x.d)),
    work: rules ? workTotals(employed.map((x) => workDayOf(workInputOf(x, p), rules))) : null
  };
}

/** The late-mark and worked-hours columns of one row (each present only while it means something). */
function optionalColumns(lateRow: LateMarkMonthSummary | undefined, late: LateFacts, work: ReturnType<typeof workTotals> | null) {
  return {
    ...(late.lateness ? { lateCount: lateRow?.lateCount ?? 0 } : {}),
    ...(late.marks ? { lateMarkDeductionDays: lateRow?.confirmedDeductionDays ?? 0, lateMarkUnpaidDays: lateRow?.unpaidDays ?? 0 } : {}),
    ...(work ? { workOvertimeHours: r2(work.overtimeMinutes / 60), workShortHours: r2(work.shortMinutes / 60) } : {})
  };
}

/** The summary report and the daily register, from one load. */
export async function computePayrollMonth(month: string, opts: PayrollOptions = {}): Promise<{ report: PayrollReport; register: PayrollRegister }> {
  if (!(await attendanceOrLeaveOn())) throw new AppError(403, "Attendance & Leave is off for this workspace.");
  const now = opts.now ?? new Date();
  const { from, to } = monthRange(month);
  const [settings, planning] = await Promise.all([getAttendanceSettings(), getPlanningSettings()]);
  const startMonth = settings.leaveYearStartMonth ?? 1;
  const leaveYear = leaveYearOf(from, startMonth);
  const attendanceOn = Boolean(settings.attendanceEnabled);
  const absentIsUnpaid = Boolean(settings.payrollAbsentIsUnpaid);

  const leavers = opts.leavers === true;
  const hrColumns = opts.hrColumns === true;
  const people = await loadPeople(from, to, opts);
  const f = await loadMonthFacts(people, from, to, leaveYear, Boolean(settings.leaveEnabled));
  const wfh = hrColumns ? await loadWfhDays(f.ids, from, to) : null;
  const overtime = await overtimeHoursForPeriod(f.ids, from, to);
  const late = await lateFacts(month, f.ids, settings, now);

  const hours = new Map<string, number>();
  for (const t of f.timesheets) hours.set(t.userId, (hours.get(t.userId) ?? 0) + Number(t.totalHours));
  const earned = new Map<string, number>();
  for (const c of f.compOffs) earned.set(c.userId, (earned.get(c.userId) ?? 0) + Number(c.days));
  const pendingLeaveDays = new Set<string>();
  for (const r of f.pendingLeave) for (const d of dayPortions(spanOf(r)).keys()) pendingLeaveDays.add(`${r.userId}|${d}`);
  const calendarOf = new Map(people.map((p) => [p.id, p.holidayCalendarId]));
  const plainDays = { workingDays: planning.workingDays, isHoliday: (id: string, d: string) => Boolean(f.holidayOf(calendarOf.get(id) ?? null, d, id)) };
  const days: string[] = [];
  for (let d = from; d <= to; d = addDaysKey(d, 1)) days.push(d);
  const ctx: MonthContext = {
    days,
    now,
    attendanceOn,
    leavers,
    workingDays: planning.workingDays,
    holidayOf: f.holidayOf,
    recordBy: new Map(f.records.map((r) => [`${r.userId}|${toKey(r.workDate)}`, r])),
    leave: await loadMonthLeave(f.leaves, from, to, plainDays, { settings, now }),
    windowOf: workWindowLookup(people, (id, d) => f.shiftOf.get(id)?.(d) ?? null, workspaceBaseOf(settings, planning)),
    reasonDays: new Set(f.reasons.map((r) => `${r.userId}|${toKey(r.workDate)}`)),
    correctionDays: new Set(f.corrections.map((c) => `${c.userId}|${toKey(c.workDate)}`)),
    pendingLeaveDays,
    rules: workHoursRulesOf(settings)
  };
  const compOffCode = settings.compOffLeaveTypeCode ?? "CO";
  const sandwichRule = f.types.some((t) => Boolean(t.sandwichRule));
  const yearEnded = leaveYearBounds(leaveYear, startMonth).to < todayKeyFor(now, null, serverTimezone);
  const settledFor = new Set(f.settled.map((s) => s.userId));
  const pendingBy = pendingCountsBy({ pendingLeave: f.pendingLeave, corrections: f.corrections, records: f.records, late: late.byUser });
  const registerRows: PayrollRegisterRow[] = [];

  const rows: PayrollRow[] = people.map((p) => {
    const list = personDays(p, ctx);
    const facts = dayFacts(list, p, ctx);
    const isHoliday = (d: string) => Boolean(f.holidayOf(p.holidayCalendarId, d, p.id));
    const totals = leaveTotals(
      ctx.leave.of(p.id),
      { from, to, counted: (d) => facts.counted.has(d), notEmployed: (d) => facts.notEmployed.has(d) },
      { workingDays: planning.workingDays, worksOn: (d) => ctx.leave.rosterWorks(p.id, d), isHoliday }
    );
    const lateRow = late.byUser.get(p.id);
    const extra = optionalColumns(lateRow, late, facts.work);
    const unpaidLeave = r2(totals.unpaid);
    const pay = payableOf({ calendarDays: facts.calendarDays, notApplicable: facts.notApplicable, unpaidLeave, absent: facts.absent, lateMarkUnpaidDays: extra.lateMarkUnpaidDays }, absentIsUnpaid);
    const pending = pendingBy(p.id);
    const department = p.department?.trim() || null;
    const hr = wfh ? hrColumnsOf(p, list, wfh.get(p.id), from, to) : null;
    registerRows.push({ userId: p.id, employeeCode: p.employeeCode ?? null, name: p.name, department, codes: list.map((x) => x.c.code) });
    return {
      userId: p.id,
      name: p.name,
      email: p.email,
      employeeCode: p.employeeCode ?? null,
      workingDays: facts.workingDays,
      holidays: facts.holidays,
      present: facts.present,
      absent: facts.absent,
      leave: totals.byType,
      paidLeave: r2(totals.paid),
      unpaidLeave,
      compOffTaken: totals.byType[compOffCode] ?? 0,
      compOffEarned: r2(earned.get(p.id) ?? 0),
      loggedHours: r2(hours.get(p.id) ?? 0),
      ...(overtime ? { overtimeHours: overtime.hours.get(p.id) ?? 0 } : {}),
      ...(sandwichRule ? { sandwichDays: totals.sandwich } : {}),
      leaveYearClosed: yearEnded || settledFor.has(p.id),
      department,
      designation: p.designation?.trim() || null,
      joinDate: p.joinDate ? toKey(p.joinDate) : null,
      calendarDays: facts.calendarDays,
      weeklyOffs: facts.weeklyOffs,
      leaveDays: facts.leaveDays,
      notApplicable: facts.notApplicable,
      notYetDue: facts.notYetDue,
      untracked: facts.untracked,
      halfDays: facts.halfDays,
      workedOnDayOff: facts.workedOnDayOff,
      unexplainedDays: facts.unexplainedDays,
      autoClosedDays: facts.autoClosedDays,
      ...extra,
      ...pay,
      pending,
      pendingTotal: pending.leave + pending.corrections + pending.lateMarks + pending.openPunches,
      ...(hr ? { hr } : {})
    };
  });

  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const report: PayrollReport = {
    month,
    from,
    to,
    leaveYear,
    leaveYearClosed: yearEnded || (rows.length > 0 && rows.every((r) => r.leaveYearClosed)),
    leaveTypes: f.types.map((t) => ({ code: t.code, name: t.name, isPaid: t.isPaid })),
    ...(overtime ? { overtime: { basis: overtime.basis } } : {}),
    ...(sandwichRule ? { sandwichRule: true } : {}),
    rows,
    generatedAt: now.toISOString(),
    rules: {
      absentIsUnpaid,
      workHours: Boolean(ctx.rules),
      lateMarks: late.marks,
      lateness: late.lateness,
      attendance: attendanceOn,
      // D8: how the month was built, only when it was built the HRMS way (module off: the keys as before).
      ...(leavers || hrColumns ? { leavers, hrColumns } : {})
    },
    pending: pendingSummary(rows, pendingItems({ pendingLeave: f.pendingLeave, corrections: f.corrections, records: f.records, late: late.byUser, nameOf })),
    totals: totalsOf(rows),
    ...(leavers ? { inactiveWithoutLastDay: await countInactiveWithoutLastDay(from, to, opts) } : {})
  };
  return { report, register: { month, days, rows: registerRows } };
}

/** D9: one row's HR columns. WFH days count only working days of the month the person was employed on and not on a
 *  full day of leave. */
function hrColumnsOf(p: MonthPerson, list: readonly PersonDay[], wfhDays: ReadonlySet<string> | undefined, from: string, to: string): PayrollRowHr {
  const { status, lastWorkingDate } = personStatusOf(p, from, to);
  const days = wfhDays ? list.filter((x) => wfhDays.has(x.d) && x.c.working && x.c.leave < 1).length : 0;
  return { status, lastWorkingDate, wfhDays: days };
}

/** D2: the public API never carries the HR fields. A locked snapshot built the HRMS way still holds `hr` on its rows,
 *  `rules.leavers` / `rules.hrColumns` and `inactiveWithoutLastDay`, so the public path strips all of them. A report
 *  with none of them (module off) is returned as it is. Pure. */
export function publicPayrollReport(report: PayrollReport): PayrollReport {
  const hasHr = report.rows.some((r) => r.hr !== undefined);
  const hasRules = "leavers" in report.rules || "hrColumns" in report.rules;
  if (!hasHr && !hasRules && !("inactiveWithoutLastDay" in report)) return report;
  const out: Partial<PayrollReport> = { ...report };
  delete out.inactiveWithoutLastDay;
  const rules = { ...report.rules };
  delete rules.leavers;
  delete rules.hrColumns;
  out.rules = rules;
  out.rows = report.rows.map((r) => {
    const rest: Partial<PayrollRow> = { ...r };
    delete rest.hr;
    return rest as PayrollRow;
  });
  return out as PayrollReport;
}

interface LateFacts {
  /** Show the late count (lateness or late marks on). */
  lateness: boolean;
  /** Show the late-mark deduction columns (the rule is on, or the month has proposals). */
  marks: boolean;
  byUser: Map<string, LateMarkMonthSummary>;
}

/** Late counts and late-mark deductions (attendance-late-mark.service.ts#lateMarkMonthSummary). */
async function lateFacts(month: string, ids: readonly string[], settings: { latenessEnabled?: boolean | null; lateMarkEnabled?: boolean | null }, now: Date): Promise<LateFacts> {
  const lateness = Boolean(settings.latenessEnabled || settings.lateMarkEnabled);
  // Confirmed deductions stay a payroll fact after the rule is switched off.
  const marks = Boolean(settings.lateMarkEnabled) || (ids.length > 0 && (await prisma.attendanceLateMark.count({ where: { month, userId: { in: [...ids] }, status: { not: "VOID" } } })) > 0);
  if (ids.length === 0 || (!lateness && !marks)) return { lateness, marks, byUser: new Map() };
  const summary = await lateMarkMonthSummary(month, { userIds: ids, now });
  return { lateness, marks, byUser: new Map(summary.map((s) => [s.userId, s])) };
}

interface PendingSources {
  pendingLeave: ReadonlyArray<{ id: string; userId: string; startDate: Date }>;
  corrections: ReadonlyArray<{ id: string; userId: string; workDate: Date; status: string }>;
  records: ReadonlyArray<{ id: string; userId: string; workDate: Date; punchOutAt: Date | null }>;
  late: ReadonlyMap<string, LateMarkMonthSummary>;
}

/** Per person: what is still waiting in the month. */
function pendingCountsBy(s: PendingSources): (userId: string) => PendingCounts {
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  const leave = new Map<string, number>();
  const corr = new Map<string, number>();
  const open = new Map<string, number>();
  for (const r of s.pendingLeave) bump(leave, r.userId);
  for (const c of s.corrections) if (c.status === "PENDING") bump(corr, c.userId);
  for (const r of s.records) if (!r.punchOutAt) bump(open, r.userId);
  return (userId) => ({
    leave: leave.get(userId) ?? 0,
    corrections: corr.get(userId) ?? 0,
    lateMarks: (s.late.get(userId)?.proposals ?? []).filter((m) => m.status === "PROPOSED").length,
    openPunches: open.get(userId) ?? 0
  });
}

/** The first PENDING_ITEMS_CAP pending items, oldest day first, each with where it is decided. */
function pendingItems(s: PendingSources & { nameOf: ReadonlyMap<string, string> }): PendingItem[] {
  const items: PendingItem[] = [];
  const name = (id: string) => s.nameOf.get(id) ?? "";
  for (const r of s.pendingLeave) items.push({ kind: "LEAVE", id: r.id, userId: r.userId, name: name(r.userId), date: toKey(r.startDate), link: LINK_APPROVALS });
  for (const c of s.corrections) if (c.status === "PENDING") items.push({ kind: "CORRECTION", id: c.id, userId: c.userId, name: name(c.userId), date: toKey(c.workDate), link: LINK_APPROVALS });
  for (const [userId, l] of s.late) {
    for (const m of l.proposals) if (m.status === "PROPOSED") items.push({ kind: "LATE_MARK", id: m.id, userId, name: name(userId), date: m.lateDates[0] ?? `${l.month}-01`, link: LINK_APPROVALS });
  }
  for (const r of s.records) if (!r.punchOutAt) items.push({ kind: "OPEN_PUNCH", id: r.id, userId: r.userId, name: name(r.userId), date: toKey(r.workDate), link: LINK_APPROVALS });
  return items.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)).slice(0, PENDING_ITEMS_CAP);
}

function pendingSummary(rows: readonly PayrollRow[], items: PendingItem[]): PayrollReport["pending"] {
  const sum = (k: keyof PendingCounts) => rows.reduce((s, r) => s + r.pending[k], 0);
  const counts = { leave: sum("leave"), corrections: sum("corrections"), lateMarks: sum("lateMarks"), openPunches: sum("openPunches") };
  return { ...counts, total: counts.leave + counts.corrections + counts.lateMarks + counts.openPunches, items };
}

/* ------------------------------------------------------------------ *
 * CSV
 * ------------------------------------------------------------------ */

/** The report as CSV: one column per leave type, then the totals. UTF-8 BOM and CRLF for Excel. */
export function payrollCsv(report: PayrollReport): string {
  const head = [
    "Month",
    "Employee code",
    "Name",
    "Email",
    "Working days",
    "Holidays",
    "Present",
    "Absent",
    ...report.leaveTypes.map((t) => `Leave ${t.code}${t.isPaid ? "" : " (unpaid)"}`),
    "Paid leave",
    "Unpaid leave (LOP)",
    "Comp-off taken",
    "Comp-off earned",
    "Logged hours",
    ...(report.overtime ? [report.overtime.basis === "APPROVED" ? "Overtime hours (approved)" : "Overtime hours"] : []),
    ...(report.sandwichRule ? ["Sandwich days (weekends/holidays debited, included in leave)"] : []),
    "Leave year closed"
  ];
  const lines = [head.map(csvCell).join(",")];
  for (const r of report.rows) {
    // csvCell neutralises a spreadsheet formula prefix (after trimming): this file is opened in Excel by payroll.
    lines.push(
      [
        report.month,
        r.employeeCode,
        r.name,
        r.email,
        r.workingDays,
        r.holidays,
        r.present,
        r.absent,
        ...report.leaveTypes.map((t) => r.leave[t.code] ?? 0),
        r.paidLeave,
        r.unpaidLeave,
        r.compOffTaken,
        r.compOffEarned,
        r.loggedHours,
        ...(report.overtime ? [r.overtimeHours ?? 0] : []),
        ...(report.sandwichRule ? [r.sandwichDays ?? 0] : []),
        r.leaveYearClosed ? "yes" : "no"
      ]
        .map(csvCell)
        .join(",")
    );
  }
  return UTF8_BOM + lines.join(CSV_EOL) + CSV_EOL;
}

/** Who and when, for the Notes line of a locked export. */
export interface LockStamp {
  version: number;
  lockedByName: string;
  lockedAt: string;
}

/** The Notes / legend lines shared by both exports: the definitions a payroll reader needs. Pure. */
export function payrollNotes(report: Pick<PayrollReport, "month" | "rules" | "generatedAt">, lock: LockStamp | null): string[] {
  return [
    lock
      ? `Status: LOCKED payroll month, snapshot version ${lock.version}, locked by ${lock.lockedByName} at ${lock.lockedAt}. Re-exports return these exact figures.`
      : `Status: live figures (not locked), generated at ${report.generatedAt}.`,
    `Month: ${report.month}, each person's own calendar days in their own timezone (punches are dated in the person's timezone; a night shift counts on the day it started).`,
    "Calendar days = Present + Leave days + Holidays + Weekly offs + Absent + Not applicable + Not yet due + Not tracked (half days split 0.5 / 0.5).",
    "Working days = Calendar days - Weekly offs - Holidays - Not applicable. Weekly offs follow each person's shift; people without one follow the workspace working days.",
    "Holidays are holidays on a working day; a holiday on a weekly off is counted as a weekly off.",
    "Leave by type, Paid leave and Unpaid leave are what was debited: leave on working days plus weekends or holidays a sandwich rule debited.",
    `Absent (unapproved) = working days that are over with no punch and no approved leave. ${report.rules.absentIsUnpaid ? "They ARE counted as unpaid (the workspace setting is on)." : "They are NOT counted as unpaid (the workspace setting is off): payroll decides."}`,
    `Loss of pay days = Unpaid leave + Late-mark unpaid days${report.rules.absentIsUnpaid ? " + Absent" : ""}.`,
    "Payable days = Calendar days - Not applicable - Loss of pay days.",
    `Not applicable = days before the joining date${report.rules.leavers ? ", and days after the last working day of someone who has left" : ""}. Not yet due = days not over yet in the person's timezone. Not tracked = attendance is off.`,
    "Half days = days with half a day of approved leave. Worked on day off = punched on a weekly off or a holiday.",
    "Auto-closed days: punch-outs closed automatically; their hours are estimates and never count as overtime or short hours.",
    "Pending items = leave requests and corrections still waiting, proposed late marks and punch-ins with no punch-out, when this file was made."
  ];
}

/** The payroll-ready summary: one row per person, a TOTAL row, then a Notes section. Pure. */
export function payrollSummaryCsv(report: PayrollReport, lock: LockStamp | null = null): string {
  const r = report.rules;
  const anyUntracked = report.rows.some((x) => x.untracked > 0);
  const head = [
    "Month",
    "Employee code",
    "Name",
    "Email",
    "Department",
    "Designation",
    "Join date",
    "Calendar days",
    "Working days",
    "Present",
    "Half days",
    "Leave days",
    ...report.leaveTypes.map((t) => `Leave ${t.code}${t.isPaid ? "" : " (unpaid)"}`),
    "Paid leave",
    "Unpaid leave (LOP)",
    "Holidays",
    "Weekly offs",
    "Worked on day off",
    "Absent (unapproved)",
    "Unexplained days",
    "Not applicable",
    "Not yet due",
    ...(anyUntracked ? ["Not tracked"] : []),
    ...(r.lateness ? ["Late count"] : []),
    ...(r.lateMarks ? ["Late-mark deduction days (confirmed)", "Late-mark unpaid days"] : []),
    ...(r.workHours ? ["Overtime hours (worked)", "Short hours (worked)"] : []),
    "Auto-closed days (estimates)",
    "Comp-off taken",
    "Comp-off earned",
    "Logged hours",
    ...(report.overtime ? [report.overtime.basis === "APPROVED" ? "Overtime hours (approved claims)" : "Overtime hours (timesheets)"] : []),
    ...(report.sandwichRule ? ["Sandwich days"] : []),
    "Pending items",
    "Loss of pay days",
    "Payable days",
    "Leave year closed"
  ];
  const line = (cells: unknown[]) => cells.map(csvCell).join(",");
  const cellsOf = (x: PayrollRow) => [
    report.month,
    x.employeeCode,
    x.name,
    x.email,
    x.department,
    x.designation,
    x.joinDate,
    x.calendarDays,
    x.workingDays,
    x.present,
    x.halfDays,
    x.leaveDays,
    ...report.leaveTypes.map((t) => x.leave[t.code] ?? 0),
    x.paidLeave,
    x.unpaidLeave,
    x.holidays,
    x.weeklyOffs,
    x.workedOnDayOff,
    x.absent,
    x.unexplainedDays,
    x.notApplicable,
    x.notYetDue,
    ...(anyUntracked ? [x.untracked] : []),
    ...(r.lateness ? [x.lateCount ?? 0] : []),
    ...(r.lateMarks ? [x.lateMarkDeductionDays ?? 0, x.lateMarkUnpaidDays ?? 0] : []),
    ...(r.workHours ? [x.workOvertimeHours ?? 0, x.workShortHours ?? 0] : []),
    x.autoClosedDays,
    x.compOffTaken,
    x.compOffEarned,
    x.loggedHours,
    ...(report.overtime ? [x.overtimeHours ?? 0] : []),
    ...(report.sandwichRule ? [x.sandwichDays ?? 0] : []),
    x.pendingTotal,
    x.lossOfPayDays,
    x.payableDays,
    x.leaveYearClosed ? "yes" : "no"
  ];
  const lines = [line(head), ...report.rows.map((x) => line(cellsOf(x)))];
  // The TOTAL row: the same columns summed, text columns blank.
  const t = totalsOf(report.rows);
  const typeTotal = (code: string) => r2(report.rows.reduce((s, x) => s + (x.leave[code] ?? 0), 0));
  const sum = (pick: (x: PayrollRow) => number | undefined) => r2(report.rows.reduce((s, x) => s + (pick(x) ?? 0), 0));
  lines.push(
    line([
      "TOTAL",
      "",
      `${t.people} people`,
      "",
      "",
      "",
      "",
      t.calendarDays,
      t.workingDays,
      t.present,
      sum((x) => x.halfDays),
      t.leaveDays,
      ...report.leaveTypes.map((lt) => typeTotal(lt.code)),
      t.paidLeave,
      t.unpaidLeave,
      t.holidays,
      t.weeklyOffs,
      sum((x) => x.workedOnDayOff),
      t.absent,
      t.unexplainedDays,
      t.notApplicable,
      t.notYetDue,
      ...(anyUntracked ? [t.untracked] : []),
      ...(r.lateness ? [t.lateCount] : []),
      ...(r.lateMarks ? [t.lateMarkDeductionDays, t.lateMarkUnpaidDays] : []),
      ...(r.workHours ? [t.workOvertimeHours, t.workShortHours] : []),
      t.autoClosedDays,
      sum((x) => x.compOffTaken),
      sum((x) => x.compOffEarned),
      t.loggedHours,
      ...(report.overtime ? [sum((x) => x.overtimeHours)] : []),
      ...(report.sandwichRule ? [sum((x) => x.sandwichDays)] : []),
      t.pendingItems,
      t.lossOfPayDays,
      t.payableDays,
      ""
    ])
  );
  lines.push("", line(["Notes"]), ...payrollNotes(report, lock).map((n) => line([n])));
  return UTF8_BOM + lines.join(CSV_EOL) + CSV_EOL;
}

/** The register column each code counts in ("H+P" is a holiday, "P*" present), and how much. */
const REGISTER_COLUMN: Readonly<Record<string, "P" | "A" | "H" | "WO" | "NA">> = { P: "P", "P*": "P", A: "A", H: "H", "H+P": "H", WO: "WO", "WO+P": "WO", NA: "NA" };

/** P / A / L / H / WO / NA day counts of one register row; a half day of leave splits 0.5 / 0.5. Pure. */
export function registerCounts(codes: readonly string[]): number[] {
  const n = { P: 0, A: 0, L: 0, H: 0, WO: 0, NA: 0 };
  for (const c of codes) {
    const at = c.indexOf("/2+");
    const unit = at >= 0 ? 0.5 : 1;
    const rest = at >= 0 ? c.slice(at + 3) : c;
    if (c.startsWith("L:")) n.L += unit;
    const column = REGISTER_COLUMN[rest];
    if (column) n[column] += unit;
  }
  return [n.P, n.A, n.L, n.H, n.WO, n.NA];
}

/** The daily register (muster roll): one row per person, one column per day, then the legend. Pure. */
export function payrollRegisterCsv(register: PayrollRegister, report: Pick<PayrollReport, "month" | "rules" | "generatedAt">, lock: LockStamp | null = null): string {
  const line = (cells: unknown[]) => cells.map(csvCell).join(",");
  const head = ["Employee code", "Name", "Department", ...register.days.map((d) => `${d.slice(8)} ${WEEKDAY[weekday(d)]}`), "P", "A", "L", "H", "WO", "NA"];
  const lines = [line(head), ...register.rows.map((x) => line([x.employeeCode, x.name, x.department, ...x.codes, ...registerCounts(x.codes)]))];
  lines.push("", line(["Legend"]), ...registerLegendFor(report.rules).map(([code, meaning]) => line([code, meaning])));
  lines.push("", line(["Notes"]), ...payrollNotes(report, lock).map((n) => line([n])));
  return UTF8_BOM + lines.join(CSV_EOL) + CSV_EOL;
}
