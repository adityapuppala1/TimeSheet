/**
 * Worked hours from punches: per day, punch-in to punch-out against the expected day, and the
 * overtime or shortfall when the difference passes a threshold. Pure; the loaders (My attendance,
 * Who's in, the Team calendar, Insights) feed it what they already load.
 *
 * INFORMATIONAL ONLY. No pay, no leave balance, no approval: the timesheet-based overtime
 * (attendance-overtime.service.ts, claims and payroll) is a separate measure and is not touched.
 * OFF by default (GlobalAttendanceSettings.workHoursEnabled): while off, no surface carries a single
 * new field.
 *
 * ONE DAY:
 *   - expected = the working window's minutes (attendance-work-window.ts: the shift, else the
 *     workspace day) in real time; HALF on a half day of approved leave; 0 on a weekly off, a
 *     holiday or a full day of leave;
 *   - worked   = punch-out − punch-in, less the shift's break (the only break rule that exists);
 *   - overtime = worked − expected, when that is MORE than the overtime threshold (the whole excess
 *     is shown, the threshold only decides whether it counts);
 *   - short    = expected − worked, when that is MORE than the short threshold.
 *   - Work on a day off: shown separately as "worked on a day off", or counted whole as overtime
 *     when the workspace says so (workHoursDayOffAsOvertime). Never short.
 *   - An AUTO-CLOSED day (the sweep closed a forgotten punch-out at the shift end) is an ESTIMATE:
 *     its hours are shown, flagged, and never counted: no overtime, no short, not in any total.
 *   - An OPEN day (punched in, not out) and a day with no punch are not measured.
 *
 * A WEEK is the workspace week (Monday start, like timesheet overtime; leave-calc.ts#weekStartOf) of
 * work dates, which are already the person's own local days (and a night shift's start date).
 * Totals add up the MEASURED days only, so an absence, an open day or an estimate never shows up as
 * hours short: they are counted, not measured.
 */
import type { AttendanceDayStatus } from "./attendance-day-status.js";
import { weekStartOf } from "./leave-calc.js";

export interface WorkHoursRules {
  overtimeAfterMinutes: number;
  shortAfterMinutes: number;
  dayOffAsOvertime: boolean;
}

/** MEASURED: a real punch-in and punch-out on a day owed. DAY_OFF: the same on a day not owed. */
export type WorkDayState = "MEASURED" | "DAY_OFF" | "ESTIMATE" | "OPEN" | "NONE";

export interface WorkDayInput {
  status: AttendanceDayStatus;
  /** A HALF day of approved leave on this working day: half the day is owed. */
  halfLeave?: boolean;
  punchInAt: Date | null;
  punchOutAt: Date | null;
  /** AttendanceRecord.autoClosedAt is set: the punch-out is the sweep's guess. */
  autoClosed: boolean;
  /** The window's expected minutes on this date (expectedMinutesOn). */
  expectedMinutes: number;
  /** The window's break, deducted from the punched span. */
  breakMinutes: number;
}

export interface WorkDay {
  state: WorkDayState;
  /** Null when there is nothing to measure (no punch, or still open). Set, but not counted, on an ESTIMATE. */
  workedMinutes: number | null;
  expectedMinutes: number;
  overtimeMinutes: number;
  shortMinutes: number;
  /** Worked on a weekly off / holiday / full leave, shown on its own (0 when it counts as overtime). */
  dayOffMinutes: number;
}

const DAY_OFF: ReadonlySet<AttendanceDayStatus> = new Set(["WEEKEND", "HOLIDAY", "LEAVE"]);

/** Punch-out − punch-in less the break, in whole minutes, never below 0. Pure. */
export function punchedMinutes(punchInAt: Date, punchOutAt: Date, breakMinutes: number): number {
  const span = Math.round((punchOutAt.getTime() - punchInAt.getTime()) / 60_000);
  return Math.max(0, span - Math.max(0, breakMinutes));
}

export function workDayOf(input: WorkDayInput, rules: WorkHoursRules): WorkDay {
  const dayOff = DAY_OFF.has(input.status);
  const owed = Math.max(0, Math.round(input.expectedMinutes));
  let expected = owed;
  if (dayOff) expected = 0;
  else if (input.halfLeave) expected = Math.round(owed / 2);
  const none = { workedMinutes: null, expectedMinutes: expected, overtimeMinutes: 0, shortMinutes: 0, dayOffMinutes: 0 };
  if (!input.punchInAt) return { state: "NONE", ...none };
  if (!input.punchOutAt) return { state: "OPEN", ...none };
  const worked = punchedMinutes(input.punchInAt, input.punchOutAt, input.breakMinutes);
  // Never credit anything from a guess: the hours are shown, flagged, and counted nowhere.
  if (input.autoClosed) return { state: "ESTIMATE", ...none, workedMinutes: worked };
  if (dayOff) {
    return rules.dayOffAsOvertime
      ? { state: "DAY_OFF", workedMinutes: worked, expectedMinutes: 0, overtimeMinutes: worked, shortMinutes: 0, dayOffMinutes: 0 }
      : { state: "DAY_OFF", workedMinutes: worked, expectedMinutes: 0, overtimeMinutes: 0, shortMinutes: 0, dayOffMinutes: worked };
  }
  const diff = worked - expected;
  return {
    state: "MEASURED",
    workedMinutes: worked,
    expectedMinutes: expected,
    overtimeMinutes: diff > Math.max(0, rules.overtimeAfterMinutes) ? diff : 0,
    shortMinutes: -diff > Math.max(0, rules.shortAfterMinutes) ? -diff : 0,
    dayOffMinutes: 0
  };
}

export interface WorkTotals {
  /** Measured days only (MEASURED + DAY_OFF). */
  workedMinutes: number;
  expectedMinutes: number;
  overtimeMinutes: number;
  shortMinutes: number;
  dayOffMinutes: number;
  measuredDays: number;
  overtimeDays: number;
  shortDays: number;
  /** Auto-closed days: shown, never counted. */
  estimateDays: number;
  openDays: number;
}

export function emptyWorkTotals(): WorkTotals {
  return { workedMinutes: 0, expectedMinutes: 0, overtimeMinutes: 0, shortMinutes: 0, dayOffMinutes: 0, measuredDays: 0, overtimeDays: 0, shortDays: 0, estimateDays: 0, openDays: 0 };
}

/** Adds one day into running totals (mutates `into`). Pure apart from that. */
export function addWorkDay(into: WorkTotals, d: WorkDay): WorkTotals {
  if (d.state === "ESTIMATE") into.estimateDays += 1;
  if (d.state === "OPEN") into.openDays += 1;
  if (d.state !== "MEASURED" && d.state !== "DAY_OFF") return into;
  into.measuredDays += 1;
  into.workedMinutes += d.workedMinutes ?? 0;
  into.expectedMinutes += d.expectedMinutes;
  into.overtimeMinutes += d.overtimeMinutes;
  into.shortMinutes += d.shortMinutes;
  into.dayOffMinutes += d.dayOffMinutes;
  if (d.overtimeMinutes > 0) into.overtimeDays += 1;
  if (d.shortMinutes > 0) into.shortDays += 1;
  return into;
}

export function workTotals(days: Iterable<WorkDay>): WorkTotals {
  const t = emptyWorkTotals();
  for (const d of days) addWorkDay(t, d);
  return t;
}

export interface WorkWeek extends WorkTotals {
  /** The Monday the week starts on. */
  weekStart: string;
}

/** Days (keyed by work date) rolled up per workspace week, oldest first. Pure. */
export function workWeeks(days: ReadonlyArray<{ date: string; work: WorkDay }>): WorkWeek[] {
  const byWeek = new Map<string, WorkTotals>();
  for (const d of days) {
    const week = weekStartOf(d.date);
    let totals = byWeek.get(week);
    if (!totals) {
      totals = emptyWorkTotals();
      byWeek.set(week, totals);
    }
    addWorkDay(totals, d.work);
  }
  return [...byWeek.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([weekStart, t]) => ({ weekStart, ...t }));
}

/** The rules while the feature is on, else null (every caller's "off = nothing new" check). */
export function workHoursRulesOf(settings: {
  workHoursEnabled?: boolean | null;
  workHoursOvertimeAfterMinutes?: number | null;
  workHoursShortAfterMinutes?: number | null;
  workHoursDayOffAsOvertime?: boolean | null;
} | null | undefined): WorkHoursRules | null {
  if (!settings?.workHoursEnabled) return null;
  return {
    overtimeAfterMinutes: Number(settings.workHoursOvertimeAfterMinutes ?? 30),
    shortAfterMinutes: Number(settings.workHoursShortAfterMinutes ?? 30),
    dayOffAsOvertime: Boolean(settings.workHoursDayOffAsOvertime)
  };
}

/** Repeated short days in a range put a person on Insights' "Needs attention". */
export const REPEATED_SHORT_DAYS = 3;
