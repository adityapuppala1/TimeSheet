/**
 * Pure helpers for the person dialog on the Team board: the 7-day strip's time axis, the average
 * punch-in time, and the activity timeline's filter groups. Day statuses and the attendance % are NOT
 * decided here (lib/attendance-rollup.ts folds the server's verdicts).
 */
import { localMinuteOf } from "./attendance-status";

export const AXIS_START_MINUTE = 6 * 60;
export const AXIS_END_MINUTE = 22 * 60;

export interface BarSpan {
  /** Percent from the left of the axis. */
  left: number;
  /** Percent of the axis width, never below a visible sliver. */
  width: number;
  /** True when there is no punch-out yet: the bar is drawn as an open-ended one. */
  open: boolean;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Where a day's punch sits on the 06:00-22:00 axis. A punch outside the axis is pinned to its edge. */
export function barSpan(punchInAt: string, punchOutAt: string | null, now: Date = new Date()): BarSpan {
  const total = AXIS_END_MINUTE - AXIS_START_MINUTE;
  const start = clamp(localMinuteOf(punchInAt), AXIS_START_MINUTE, AXIS_END_MINUTE);
  const sameDay = punchOutAt && new Date(punchOutAt).toDateString() === new Date(punchInAt).toDateString();
  // A missing or next-day punch-out is open: today it runs to "now", otherwise to the axis end.
  const isToday = new Date(punchInAt).toDateString() === now.toDateString();
  let endRaw = AXIS_END_MINUTE;
  if (sameDay) endRaw = localMinuteOf(punchOutAt);
  else if (isToday) endRaw = now.getHours() * 60 + now.getMinutes();
  const end = clamp(endRaw, start, AXIS_END_MINUTE);
  const left = ((start - AXIS_START_MINUTE) / total) * 100;
  const width = Math.max(1.5, ((end - start) / total) * 100);
  return { left, width: Math.min(width, 100 - left), open: !sameDay };
}

/** Mean of local minutes after midnight; null for none. */
export function averageMinute(minutes: readonly number[]): number | null {
  return minutes.length ? Math.round(minutes.reduce((a, b) => a + b, 0) / minutes.length) : null;
}

/** 582 -> "09:42". */
export function minuteText(minute: number | null): string {
  if (minute == null) return "–";
  const h = Math.floor(minute / 60) % 24;
  return `${String(h).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

export type TimelineGroup = "ALL" | "PUNCHES" | "SIGNINS" | "TIMESHEETS" | "REMINDERS" | "OTHER";

export const TIMELINE_GROUPS: ReadonlyArray<{ value: TimelineGroup; label: string }> = [
  { value: "ALL", label: "All" },
  { value: "PUNCHES", label: "Punches" },
  { value: "SIGNINS", label: "Sign-ins" },
  { value: "TIMESHEETS", label: "Timesheets" },
  { value: "REMINDERS", label: "Reminders" },
  { value: "OTHER", label: "Leave & reasons" }
];

const GROUP_OF: Record<string, Exclude<TimelineGroup, "ALL">> = {
  PUNCH_IN: "PUNCHES",
  LOGIN: "SIGNINS",
  TIMESHEET_CREATED: "TIMESHEETS",
  TIMESHEET_SUBMITTED: "TIMESHEETS",
  TIMESHEET_UPDATED: "TIMESHEETS",
  REMINDER_EMAIL: "REMINDERS",
  LEAVE: "OTHER",
  MISSED_REASON: "OTHER"
};

export const groupOfKind = (kind: string): Exclude<TimelineGroup, "ALL"> => GROUP_OF[kind] ?? "OTHER";

export function filterTimeline<T extends { kind: string }>(events: readonly T[], group: TimelineGroup): T[] {
  return group === "ALL" ? [...events] : events.filter((e) => groupOfKind(e.kind) === group);
}

/** How many events each filter chip would show, so a chip never opens an empty list by surprise. */
export function groupCounts(events: ReadonlyArray<{ kind: string }>): Record<TimelineGroup, number> {
  const out: Record<TimelineGroup, number> = { ALL: events.length, PUNCHES: 0, SIGNINS: 0, TIMESHEETS: 0, REMINDERS: 0, OTHER: 0 };
  for (const e of events) out[groupOfKind(e.kind)] += 1;
  return out;
}

export interface TimelineRow<T extends { at: string; kind: string; detail: string | null }> {
  /** The first event of the run (the only one for a single event). */
  event: T;
  /** Every event in the run, oldest first; length 1 for an ungrouped row. */
  events: T[];
}

/**
 * Collapses consecutive sign-in events into one row ("Signed in x12"), so a burst of logins cannot bury
 * the one punch. Only LOGIN runs of two or more fold; only neighbours fold (a punch between two sign-ins
 * splits them) and a run keeps its own detail (the method) so "Password" and "SSO" stay apart.
 * Expects one day's events, oldest first.
 */
export function collapseSignIns<T extends { at: string; kind: string; detail: string | null }>(events: readonly T[]): Array<TimelineRow<T>> {
  const rows: Array<TimelineRow<T>> = [];
  for (const event of events) {
    const last = rows.at(-1);
    if (last && event.kind === "LOGIN" && last.event.kind === "LOGIN" && last.event.detail === event.detail) last.events.push(event);
    else rows.push({ event, events: [event] });
  }
  return rows;
}
