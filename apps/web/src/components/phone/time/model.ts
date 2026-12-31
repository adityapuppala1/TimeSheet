/**
 * The pure parts of the phone screens for attendance and leave: what a month adds up to, which day asks for a fix, how two taps on a
 * calendar become a range, which requests stand under which chip, and the quick times of a correction. No React, no network.
 */
import type { MyHistoryDay } from "../../../services/attendance-api";
import type { LeaveBalance, LeaveHalf, LeaveRequestRow } from "../../../services/leave-api";

/** Minutes at work on a day: the server's figure where worked hours are on, else punch-out minus punch-in. An estimate is not counted. */
export function workedMinutes(d: Pick<MyHistoryDay, "punchInAt" | "punchOutAt" | "autoClosed" | "work">): number | null {
  if (d.work) return d.work.state === "MEASURED" || d.work.state === "DAY_OFF" ? d.work.workedMinutes : null;
  if (!d.punchInAt || !d.punchOutAt || d.autoClosed) return null;
  return Math.max(0, Math.floor((new Date(d.punchOutAt).getTime() - new Date(d.punchInAt).getTime()) / 60_000));
}

export interface MonthFigures {
  /** Days with a counted time, and their sum. */
  days: number;
  minutes: number;
  average: number;
  /** Share of punched days that were not late, in percent; null without a punch. */
  onTime: number | null;
  /** Past working days with no time logged. */
  notLogged: number;
}

export function monthFigures(all: readonly MyHistoryDay[], month: string, today: string): MonthFigures {
  const days = all.filter((d) => d.date.startsWith(month) && d.date <= today);
  const counted = days.map(workedMinutes).filter((m): m is number => m != null);
  const punched = days.filter((d) => d.punchInAt);
  const minutes = counted.reduce((a, b) => a + b, 0);
  return {
    days: counted.length,
    minutes,
    average: counted.length ? Math.round(minutes / counted.length) : 0,
    onTime: punched.length ? Math.round((punched.filter((d) => !d.late).length / punched.length) * 100) : null,
    notLogged: days.filter((d) => isNotLogged(d, today)).length
  };
}

/** A past working day somebody was in, or absent, with nothing on the timesheet. */
export function isNotLogged(d: MyHistoryDay, today: string): boolean {
  return d.isWorkingDay && d.date < today && d.hours == null && (d.status === "PRESENT" || d.status === "ABSENT");
}

/** The newest past day whose punch-out is missing or was filled in by the system. `running`: the day still being worked, a night shift past midnight. */
export function dayToFix(days: readonly MyHistoryDay[], today: string, running: string | null = null): MyHistoryDay | null {
  const open = days.filter((d) => d.date < today && d.date !== running && d.punchInAt && !d.revoked && (!d.punchOutAt || d.autoClosed));
  return open.sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
}

/** Two taps make a range: the first day, then the last. A tap before the first day, or after a range, starts again. */
export function pickRange(start: string, end: string, day: string): { start: string; end: string } {
  if (!start || start !== end || day < start) return { start: day, end: day };
  return { start, end: day };
}

type Chosen = { start: string; end: string; startHalf: LeaveHalf; endHalf: LeaveHalf };

/** A half belongs to the days it was chosen for: other days start as full days. The same days again keep it. */
export function daysAfterPick(current: Chosen, start: string, end: string): Chosen {
  if (start === current.start && end === current.end) return current;
  return { start, end, startHalf: "FULL", endHalf: "FULL" };
}

export type MineFilter = "UPCOMING" | "PAST" | "DECLINED";

/** Declined also holds what was cancelled; upcoming and past split the rest by the last day. */
export function mine<T extends Pick<LeaveRequestRow, "status" | "startDate" | "endDate">>(items: readonly T[], filter: MineFilter, today: string): T[] {
  const off = (r: T) => r.status === "REJECTED" || r.status === "CANCELLED";
  if (filter === "DECLINED") return items.filter(off).sort((a, b) => b.startDate.localeCompare(a.startDate));
  if (filter === "PAST") return items.filter((r) => !off(r) && r.endDate < today).sort((a, b) => b.startDate.localeCompare(a.startDate));
  return items.filter((r) => !off(r) && r.endDate >= today).sort((a, b) => a.startDate.localeCompare(b.startDate));
}

const round = (n: number) => Math.round(n * 10) / 10;

/** A balance as a bar: what is left of what the year gave. */
export function balanceBar(b: Pick<LeaveBalance, "accrued" | "carriedForward" | "adjusted" | "available" | "used" | "pending">): { left: number; total: number; share: number; note: string } {
  const total = Math.max(b.accrued + b.carriedForward + b.adjusted, b.available, 0);
  const note = [`${round(b.used)} taken`, ...(b.pending > 0 ? [`${round(b.pending)} waiting`] : [])].join(", ");
  return { left: round(b.available), total: round(total), share: total > 0 ? Math.max(0, Math.min(1, b.available / total)) : 0, note };
}

/** "HH:mm" for minutes after midnight. */
export const clockOfMinute = (minute: number) => `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** The shift's start and end as quick choices for a day the shift works on. */
export function shiftTimes(shift: { startMinute: number; endMinute: number; workingDays: number[] } | null | undefined, date: string): { start: string; end: string } | null {
  if (!shift) return null;
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (!shift.workingDays.includes(weekday)) return null;
  return { start: clockOfMinute(shift.startMinute), end: clockOfMinute(shift.endMinute) };
}

/** Minutes between two "HH:mm"; an earlier or equal end is the next morning, as the request reads it. */
export function spanMinutes(from: string, to: string): number | null {
  if (!from || !to) return null;
  const min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const d = min(to) - min(from);
  return d > 0 ? d : d + 1440;
}

/** "Tuesday, 12 January" for a key. */
export function longDay(dateKey: string): string {
  return new Date(`${dateKey}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}
