/** The days of the roster (programme phase 9 D26). Imports nothing of HR: the attendance settings reach it (switch-off.ts). */
import { serverTimezone } from "../../config/env.js";
import { todayKeyFor } from "../attendance-day-status.js";

export const dateOf = (key: string) => new Date(`${key}T00:00:00.000Z`);
export const keyOf = (date: Date) => date.toISOString().slice(0, 10);
/** The workspace's day, as the rest of attendance reads it. */
export const rosterToday = (now: Date = new Date()): string => todayKeyFor(now, null, serverTimezone);
/** The last day that is locked for this person: the later of the workspace's day and their own. */
export function lockedUntil(timezone: string | null, now: Date): string {
  const [workspace, own] = [rosterToday(now), todayKeyFor(now, timezone, serverTimezone)];
  return own > workspace ? own : workspace;
}
