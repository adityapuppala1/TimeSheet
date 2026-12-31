/**
 * Punch / leave guards: the copy and links the four guards share (leave form, punch-in pop-up,
 * the next-day nudge, the short-day hint). Pure, so the wording is tested once.
 */
import { durationText } from "./attendance-status";
import { ownClock } from "./own-clock";

type Half = "FULL" | "FIRST_HALF" | "SECOND_HALF";

/** "Thu 10 Dec" for a YYYY-MM-DD key. */
export function guardDay(dateKey: string): string {
  return new Date(`${dateKey}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

/** The Apply screen, pre-filled for one day (and a half, when given). */
export function applyLeaveLink(date: string, half?: "FIRST_HALF" | "SECOND_HALF"): string {
  const q = new URLSearchParams({ start: date, end: date });
  if (half) q.set("half", half);
  return `/app/attendance/leave?${q.toString()}`;
}

/** My attendance, opening the correction form for that day. */
export function correctionLink(date: string): string {
  return `/app/attendance?correct=${encodeURIComponent(date)}`;
}

/** Reads ?start&end&half off the Apply screen's URL; anything malformed is ignored. */
export function applyPrefill(search: string): { start: string; end: string; half: Half } | null {
  const q = new URLSearchParams(search);
  const ok = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const start = ok(q.get("start"));
  if (!start) return null;
  const end = ok(q.get("end")) ?? start;
  const halfRaw = q.get("half");
  const half: Half = halfRaw === "FIRST_HALF" || halfRaw === "SECOND_HALF" ? halfRaw : "FULL";
  return { start, end: end < start ? start : end, half: start === end ? half : "FULL" };
}

/** "You punched in at 09:02 on Thu 10 Dec." / "You punched in on 2 of these days (Tue 8 Dec, Thu 10 Dec)." */
export function overlapMessage(days: ReadonlyArray<{ date: string; punchInAt: string }>): string {
  if (days.length === 1) return `You punched in at ${ownClock(days[0].punchInAt)} on ${guardDay(days[0].date)}.`;
  const list = days.slice(0, 4).map((d) => guardDay(d.date)).join(", ") + (days.length > 4 ? ", …" : "");
  return `You punched in on ${days.length} of these days (${list}).`;
}

/** The approver's note. */
export function punchDaysNote(n: number | undefined): string | null {
  if (!n) return null;
  return n === 1 ? "Has a punch on 1 of these days" : `Has a punch on ${n} of these days`;
}

export function halfWord(half: Half): string {
  if (half === "FIRST_HALF") return "first half";
  if (half === "SECOND_HALF") return "second half";
  return "full day";
}

export function unexplainedMessage(date: string): string {
  return `No punch on ${guardDay(date)} and no leave. Apply for leave or request a correction.`;
}

export function shortDayMessage(s: { date: string; workedMinutes: number }): string {
  return `You worked ${durationText(s.workedMinutes)} on ${guardDay(s.date)}. Apply half-day leave?`;
}

/** "You're on approved leave today (Privilege leave)." / "... this morning (first half, Privilege leave)." */
export function leaveTodayLine(p: { leaveTypeName: string; half: Half }): string {
  if (p.half === "FIRST_HALF") return `You're on approved leave this morning (first half, ${p.leaveTypeName}).`;
  if (p.half === "SECOND_HALF") return `You're on approved leave this afternoon (second half, ${p.leaveTypeName}).`;
  return `You're on approved leave today (${p.leaveTypeName}).`;
}
