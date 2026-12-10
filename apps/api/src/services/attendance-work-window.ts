/**
 * THE working window of one person on one work date: when the day starts and ends, the lateness
 * grace, the break, the expected minutes, and whether the weekday is a working one. Pure.
 *
 * ONE RULE, EVERY SURFACE. The person's shift for that work date (attendance-shift.service.ts picks
 * it: own assignment beats the team's, newest effectiveFrom wins) when there is one, else the
 * WORKSPACE DAY:
 *   - start    = GlobalAttendanceSettings.expectedStartMinute (10:00 unless an admin changed it);
 *   - expected = the person's weekly capacity ÷ the workspace working days (the same per-day figure
 *                leave-calc.ts#expectedHours uses, so timesheet overtime and punch hours agree);
 *   - end      = start + that day length, clamped to 1h..23h so a capacity of 0 still has an end;
 *   - grace    = 0 (any minute after the start is late: the rule before grace existed).
 * The punch-out sweep, lateness (Who's in, the Team calendar, Insights, the punch pop-up) and worked
 * hours all ask this module, so "late" and "the day is over" mean the same thing everywhere.
 *
 * What this does NOT decide: holidays and leave (attendance-day-status.ts#resolveDayStatus owns the
 * day's status), and when an unpunched day turns ABSENT (still the end of the local day for the
 * workspace day, exactly as before; a shift turns ABSENT at the shift end).
 */
import { zonedWallTimeToUtc } from "../utils/recipient-time.js";
import { shiftCrossesMidnight, shiftEndUtc, shiftExpectedMinutes, weekdayOfDateKey, type ShiftWindow } from "./attendance-day-status.js";

/** The workspace's side of the window. weeklyCapacityHours is the PERSON's (their own, else the default). */
export interface WorkspaceDay {
  expectedStartMinute: number;
  weeklyCapacityHours: number;
  workingDays: readonly number[];
}

/** A shift as the resolver needs it (ResolvedShift satisfies this). */
export interface ShiftLike extends ShiftWindow {
  id: string;
  name: string;
  graceMinutes?: number;
}

export interface WorkWindow extends ShiftWindow {
  source: "SHIFT" | "WORKSPACE";
  shiftId: string | null;
  shiftName: string | null;
  /** Minutes after the start before a punch-in is late. */
  graceMinutes: number;
  /** Nominal expected minutes on a working day (shift span − break, or capacity ÷ working days). */
  expectedMinutes: number;
  /** The weekday is one of the window's working days. Holidays and leave are not looked at here. */
  isWorkingWeekday: boolean;
}

/** Weekly capacity ÷ working days, in minutes; 0 when the week has no working days. Pure. */
export function workspaceExpectedMinutes(weeklyHours: number, workingDays: readonly number[]): number {
  if (workingDays.length === 0) return 0;
  return Math.max(0, Math.round(((Number(weeklyHours) || 0) / workingDays.length) * 60));
}

/**
 * The workspace day as a shift window, for people with no shift: the expected start plus the
 * expected daily hours. The length is clamped to 1h..23h so a capacity of 0 (or a nonsense one)
 * still gives a day with an end. Pure.
 */
export function workspaceDayWindow(expectedStartMinute: number, weeklyHours: number, workingDays: readonly number[]): ShiftWindow {
  const perDayMinutes = Math.round(((Number(weeklyHours) || 40) / (workingDays.length || 5)) * 60);
  const length = Math.min(23 * 60, Math.max(60, perDayMinutes));
  const start = Math.min(1439, Math.max(0, Math.round(expectedStartMinute)));
  return { startMinute: start, endMinute: (start + length) % 1440, breakMinutes: 0, workingDays: [...workingDays] };
}

/** The window for `dateKey`: the shift when there is one, else the workspace day. Pure. */
export function workWindowFor(dateKey: string, shift: ShiftLike | null, workspace: WorkspaceDay): WorkWindow {
  const weekday = weekdayOfDateKey(dateKey);
  if (shift) {
    return {
      startMinute: shift.startMinute,
      endMinute: shift.endMinute,
      breakMinutes: shift.breakMinutes,
      workingDays: [...shift.workingDays],
      source: "SHIFT",
      shiftId: shift.id,
      shiftName: shift.name,
      graceMinutes: Math.max(0, Math.round(shift.graceMinutes ?? 0)),
      expectedMinutes: shiftExpectedMinutes(shift),
      isWorkingWeekday: shift.workingDays.includes(weekday)
    };
  }
  const w = workspaceDayWindow(workspace.expectedStartMinute, workspace.weeklyCapacityHours, workspace.workingDays);
  return {
    ...w,
    source: "WORKSPACE",
    shiftId: null,
    shiftName: null,
    graceMinutes: 0,
    expectedMinutes: workspaceExpectedMinutes(workspace.weeklyCapacityHours, workspace.workingDays),
    isWorkingWeekday: workspace.workingDays.includes(weekday)
  };
}

/** The instants the window starts and ends on `dateKey`, in the person's own zone. Pure. */
export function windowInstants(dateKey: string, w: ShiftWindow, timeZone: string | null | undefined, fallbackZone?: string | null): { startAt: Date; endAt: Date } {
  return {
    startAt: zonedWallTimeToUtc(dateKey, Math.floor(w.startMinute / 60), w.startMinute % 60, timeZone, fallbackZone),
    endAt: shiftEndUtc(dateKey, w, timeZone, fallbackZone)
  };
}

/**
 * Expected minutes on `dateKey` in REAL time. A shift that spans a daylight-saving change is an hour
 * longer or shorter than its wall-clock length, and punches are real instants, so the expectation
 * follows. The workspace day is a capacity, not a clock span, and does not move. Pure.
 */
export function expectedMinutesOn(dateKey: string, w: WorkWindow, timeZone: string | null | undefined, fallbackZone?: string | null): number {
  if (w.source !== "SHIFT") return w.expectedMinutes;
  const { startAt, endAt } = windowInstants(dateKey, w, timeZone, fallbackZone);
  const real = Math.round((endAt.getTime() - startAt.getTime()) / 60_000);
  const wall = shiftCrossesMidnight(w) ? w.endMinute + 1440 - w.startMinute : w.endMinute - w.startMinute;
  return Math.max(0, w.expectedMinutes + (real - wall));
}

/**
 * How many minutes after the window start a punch-in landed (0 = on time or early). `punchMinute`
 * is minutes after the person's local midnight; a night shift starts in the evening, so a punch
 * after midnight is counted from that evening's start (+1440). Pure.
 */
export function minutesAfterStart(punchMinute: number, startMinute: number): number {
  let minute = punchMinute;
  if (startMinute >= 720 && minute < startMinute - 720) minute += 1440;
  return Math.max(0, minute - startMinute);
}

/** Late = more than the grace after the start. With grace 0 that is the old "after the start". Pure. */
export function isLatePunch(punchMinute: number, w: Pick<WorkWindow, "startMinute" | "graceMinutes">): boolean {
  return minutesAfterStart(punchMinute, w.startMinute) > w.graceMinutes;
}

/** Workspace inputs every loader needs once per request. */
export interface WorkspaceBase {
  expectedStartMinute: number;
  defaultWeeklyCapacityHours: number;
  workingDays: readonly number[];
}

/** A person's WorkspaceDay: their own weekly capacity when set, else the workspace default. Pure. */
export function workspaceDayOf(base: WorkspaceBase, weeklyCapacityHours: number | { toString(): string } | null | undefined): WorkspaceDay {
  const own = weeklyCapacityHours == null ? null : Number(weeklyCapacityHours);
  return {
    expectedStartMinute: base.expectedStartMinute,
    weeklyCapacityHours: own != null && Number.isFinite(own) ? own : base.defaultWeeklyCapacityHours,
    workingDays: base.workingDays
  };
}
