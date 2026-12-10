/**
 * Worked hours from punches, as the screens say them. The numbers are the server's
 * (attendance-work-hours.ts); this only words them. Pure.
 *
 * An auto-closed day is an ESTIMATE: its hours are shown with "estimate" and never as overtime or
 * short. An open day (no punch-out yet) and a day with no punch say nothing.
 */
import type { WorkDay, WorkTotals } from "../services/attendance-api";
import { durationText } from "./attendance-status";

/** People with at least this many short days in the range are listed under "Needs attention" (server: REPEATED_SHORT_DAYS). */
export const REPEATED_SHORT_DAYS = 3;

/** "8h 05m worked · 1h 05m overtime", "6h 10m worked · 1h 50m short", "3h 00m on a day off", "8h 00m (estimate)". Null = nothing to say. */
export function workDayText(work: WorkDay | null | undefined): string | null {
  if (work?.workedMinutes == null) return null;
  const worked = durationText(work.workedMinutes);
  if (work.state === "ESTIMATE") return `${worked} (estimate: punch-out closed automatically)`;
  if (work.state === "DAY_OFF") return work.overtimeMinutes > 0 ? `${worked} on a day off, counted as overtime` : `${worked} on a day off`;
  if (work.overtimeMinutes > 0) return `${worked} worked · ${durationText(work.overtimeMinutes)} overtime`;
  if (work.shortMinutes > 0) return `${worked} worked · ${durationText(work.shortMinutes)} short`;
  return `${worked} worked`;
}

export type WorkMarkerTone = "overtime" | "short" | "dayoff" | "estimate";

/** The compact Who's in marker: "+1h 05m", "−45m", "Day off 3h 00m", "≈8h 00m". Null = no marker. */
export function workMarker(work: WorkDay | null | undefined): { tone: WorkMarkerTone; text: string; label: string } | null {
  if (work?.workedMinutes == null) return null;
  if (work.state === "ESTIMATE") return { tone: "estimate", text: `≈${durationText(work.workedMinutes)}`, label: `About ${durationText(work.workedMinutes)}: punch-out closed automatically, not counted` };
  if (work.overtimeMinutes > 0) return { tone: "overtime", text: `+${durationText(work.overtimeMinutes)}`, label: `${durationText(work.overtimeMinutes)} overtime` };
  if (work.shortMinutes > 0) return { tone: "short", text: `−${durationText(work.shortMinutes)}`, label: `${durationText(work.shortMinutes)} short of the expected day` };
  if (work.dayOffMinutes > 0) return { tone: "dayoff", text: `Day off ${durationText(work.dayOffMinutes)}`, label: `${durationText(work.dayOffMinutes)} worked on a day off` };
  return null;
}

/** "38h 30m of 40h 00m · 2h 15m overtime · 1 short day · 1 estimate" for a week or a range. */
export function workTotalsText(t: WorkTotals): string {
  const parts = [`${durationText(t.workedMinutes)} of ${durationText(t.expectedMinutes)}`];
  if (t.overtimeMinutes > 0) parts.push(`${durationText(t.overtimeMinutes)} overtime`);
  if (t.shortDays > 0) parts.push(`${t.shortDays} short ${t.shortDays === 1 ? "day" : "days"}`);
  if (t.dayOffMinutes > 0) parts.push(`${durationText(t.dayOffMinutes)} on days off`);
  if (t.estimateDays > 0) parts.push(`${t.estimateDays} ${t.estimateDays === 1 ? "estimate" : "estimates"} not counted`);
  return parts.join(" · ");
}

/** Hours with one decimal for a CSV cell ("" when the feature is off). */
export function csvHours(minutes: number | null | undefined): string {
  return minutes == null ? "" : String(Math.round(minutes / 6) / 10);
}
