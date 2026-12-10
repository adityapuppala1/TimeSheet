/**
 * Pure maths for the Team calendar's attendance view (Week and Month).
 *
 * NOTHING HERE DECIDES A DAY'S STATUS. The server's shared resolver (attendance-day-status.ts, read
 * through GET /attendance/day-grid) already says WEEKEND / HOLIDAY / LEAVE / PRESENT / ABSENT / PENDING;
 * this file only picks a cell to draw and folds those statuses into counts. The attendance % is the
 * server's own definition (attendance-analytics.service.ts presenceRate): PRESENT / (PRESENT + ABSENT).
 * Weekends, holidays, approved full-day leave and a day that is not over yet (PENDING, future) are
 * therefore never in the denominator.
 *
 * Late is not a server status: it is PRESENT plus "punched in after the expected start", and only
 * exists when the admin switched lateness on (the same rule as attendance-status.ts).
 */
import type { DayGridDay } from "../services/attendance-api";
import { minutesLate } from "./attendance-status";

export type CellKind = "PRESENT" | "LATE" | "HALF" | "ABSENT" | "LEAVE" | "LEAVE_PENDING" | "HOLIDAY" | "WEEKEND" | "NOT_YET" | "FUTURE" | "UNKNOWN";

export interface Lateness {
  enabled: boolean;
  expectedStartMinute: number;
}

export interface CellInput {
  date: string;
  today: string;
  /** The server's verdict for this person and day; undefined when the person is not in the grid. */
  day: (DayGridDay & { punchInAt?: string; punchOutAt?: string | null; autoClosed?: boolean }) | undefined;
  /** An unapproved (PENDING) leave request covers this day. */
  pendingLeave: boolean;
  lateness: Lateness | null;
}

export interface Cell {
  kind: CellKind;
  hours: number | null;
  punchInAt: string | null;
  punchOutAt: string | null;
  /** 7.x: the punch-out was closed automatically at the shift end, so `hours` is an estimate. */
  autoClosed: boolean;
  leaveCode: string | null;
  holidayName: string | null;
}

/** Hours between two instants, one decimal; null when there is no punch-out yet. */
export function punchHours(punchInAt: string | null | undefined, punchOutAt: string | null | undefined): number | null {
  if (!punchInAt || !punchOutAt) return null;
  const ms = Date.parse(punchOutAt) - Date.parse(punchInAt);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.round((ms / 3_600_000) * 10) / 10;
}

export function cellFor(input: CellInput): Cell {
  const { day, date, today, pendingLeave, lateness } = input;
  const base: Cell = {
    kind: "UNKNOWN",
    hours: punchHours(day?.punchInAt, day?.punchOutAt),
    punchInAt: day?.punchInAt ?? null,
    punchOutAt: day?.punchOutAt ?? null,
    autoClosed: Boolean(day?.autoClosed),
    leaveCode: day?.leaveTypeCode ?? null,
    holidayName: day?.holidayName ?? null
  };
  if (!day) return base;
  switch (day.status) {
    case "WEEKEND":
      return { ...base, kind: "WEEKEND" };
    case "HOLIDAY":
      return { ...base, kind: "HOLIDAY" };
    case "LEAVE":
      return { ...base, kind: "LEAVE" };
    case "PRESENT": {
      if (day.halfDay) return { ...base, kind: "HALF" };
      // The server judges each day against its own window (shift start + grace); the workspace start
      // is only the fallback for a day it did not judge.
      const late = lateness?.enabled && (day.late ?? minutesLate(day.punchInAt, lateness.expectedStartMinute) > 0);
      return { ...base, kind: late ? "LATE" : "PRESENT" };
    }
    case "ABSENT":
      return { ...base, kind: pendingLeave ? "LEAVE_PENDING" : "ABSENT" };
    default:
      if (pendingLeave) return { ...base, kind: "LEAVE_PENDING" };
      return { ...base, kind: date > today ? "FUTURE" : "NOT_YET" };
  }
}

export interface PersonRollup {
  /** Working days that are over and count: present + absent. */
  elapsed: number;
  present: number;
  late: number;
  absent: number;
  /** Approved leave days; a half day counts 0.5. */
  leaveDays: number;
  hours: number;
  /** 0-100, whole number; null when no working day has elapsed. */
  pct: number | null;
}

export function pctOf(present: number, elapsed: number): number | null {
  return elapsed > 0 ? Math.round((present / elapsed) * 100) : null;
}

export function rollupPerson(cells: readonly Cell[]): PersonRollup {
  let present = 0;
  let late = 0;
  let absent = 0;
  let leaveDays = 0;
  let hours = 0;
  for (const c of cells) {
    if (c.kind === "PRESENT" || c.kind === "LATE" || c.kind === "HALF") present += 1;
    if (c.kind === "LATE") late += 1;
    if (c.kind === "ABSENT") absent += 1;
    if (c.kind === "LEAVE") leaveDays += 1;
    if (c.kind === "HALF") leaveDays += 0.5;
    if (c.hours) hours += c.hours;
  }
  const elapsed = present + absent;
  return { elapsed, present, late, absent, leaveDays, hours: Math.round(hours * 10) / 10, pct: pctOf(present, elapsed) };
}

export interface TeamRollup {
  /** Pooled across the team (total present / total elapsed), so a person with one day does not skew it. */
  pct: number | null;
  late: number;
  leaveDays: number;
  absent: number;
  people: number;
}

export function rollupTeam(people: readonly PersonRollup[]): TeamRollup {
  const present = people.reduce((n, p) => n + p.present, 0);
  const elapsed = people.reduce((n, p) => n + p.elapsed, 0);
  return {
    pct: pctOf(present, elapsed),
    late: people.reduce((n, p) => n + p.late, 0),
    leaveDays: people.reduce((n, p) => n + p.leaveDays, 0),
    absent: people.reduce((n, p) => n + p.absent, 0),
    people: people.length
  };
}

export interface DayPresence {
  present: number;
  absent: number;
  leave: number;
  /** present + absent + leave: everyone who owed the day or was excused for it. */
  total: number;
}

/** One day's team presence from that day's cells, one per person. */
export function presenceOn(cells: readonly Cell[]): DayPresence {
  let present = 0;
  let absent = 0;
  let leave = 0;
  for (const c of cells) {
    if (c.kind === "PRESENT" || c.kind === "LATE" || c.kind === "HALF") present += 1;
    else if (c.kind === "ABSENT") absent += 1;
    else if (c.kind === "LEAVE" || c.kind === "LEAVE_PENDING") leave += 1;
  }
  return { present, absent, leave, total: present + absent + leave };
}
