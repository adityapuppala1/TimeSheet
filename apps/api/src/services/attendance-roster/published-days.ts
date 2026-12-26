/**
 * WHAT: the published roster days as the shift rule reads them (programme phase 9 D25). Only attendance-shift.service.ts asks this.
 *
 * A published day that has begun keeps counting whatever is switched off later, because it was working time. A day still to come decides
 * nothing once the workspace has no attendance any more (switched off, or not in the plan): its rows wait for the plan to come back.
 * No rows: an empty map, and every answer of the shift rule stays as it was.
 *
 * COST: a workspace that does not use the roster pays no roster query. Nobody can publish while attendance or the roster is off, so the last
 * rostered day is read once and remembered until the settings row changes, and a question about later days is answered without the table.
 */
import { requireTenantContext } from "../../config/tenant-context.js";
import { prisma } from "../../config/prisma.js";
import { isPlanningCapabilityAllowed } from "../plan-limits.service.js";
import { dateOf, keyOf, lockedUntil, rosterToday } from "./days.js";

export interface PublishedShift {
  id: string;
  name: string;
  startMinute: number;
  endMinute: number;
  breakMinutes: number;
  graceMinutes: number;
  workingDays: number[];
}
export type PublishedDay = { kind: "OFF" } | { kind: "SHIFT"; shift: PublishedShift };

/** The id of a rostered shift whose own id was not kept, and of a day off without a usual shift. */
export const ROSTER_SHIFT_ID = "roster";

interface DayRow {
  kind: string;
  date: Date;
  shiftId: string | null;
  shiftName: string | null;
  startMinute: number | null;
  endMinute: number | null;
  breakMinutes: number | null;
  graceMinutes: number | null;
  shiftWeekdays: unknown;
}

const weekdaysOf = (value: unknown): number[] => (Array.isArray(value) ? value.filter((d): d is number => typeof d === "number") : []);
const withDay = (days: readonly number[], weekday: number): number[] => (days.includes(weekday) ? [...days] : [...days, weekday].sort((a, b) => a - b));

/** Pure: a row as a day. A shift without times cannot be judged, so it is left out and the usual shift counts. */
export function publishedDayOf(row: DayRow): PublishedDay | null {
  if (row.kind === "OFF") return { kind: "OFF" };
  if (row.startMinute === null || row.endMinute === null) return null;
  return {
    kind: "SHIFT",
    shift: {
      id: row.shiftId ?? ROSTER_SHIFT_ID,
      name: row.shiftName ?? "Rostered shift",
      startMinute: row.startMinute,
      endMinute: row.endMinute,
      breakMinutes: row.breakMinutes ?? 0,
      graceMinutes: row.graceMinutes ?? 0,
      workingDays: withDay(weekdaysOf(row.shiftWeekdays), row.date.getUTCDay())
    }
  };
}

/** The part of the attendance settings this needs. */
export interface RosterSettings {
  attendanceEnabled?: boolean;
  rosterEnabled?: boolean;
  updatedAt?: Date;
}
export interface RosterRead {
  /** The settings row, when the caller has read it already: it then costs nothing here. */
  settings?: RosterSettings | null;
  now?: Date;
}

const readSettings = (): Promise<RosterSettings | null> => prisma.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { attendanceEnabled: true, rosterEnabled: true, updatedAt: true } });

/** Per workspace, for the settings row of that moment. Every save of the settings makes it stale, so a roster switched on is never missed. */
const lastDays = new Map<string, { stamp: number; last: string | null }>();

/** Whether a row from `from` on can exist at all while nobody can publish. */
async function mayHaveRows(settings: RosterSettings, from: string): Promise<boolean> {
  if ((settings.attendanceEnabled && settings.rosterEnabled) || !(settings.updatedAt instanceof Date)) return true;
  const { orgId } = requireTenantContext();
  const stamp = settings.updatedAt.getTime();
  let known = lastDays.get(orgId);
  if (known?.stamp !== stamp) {
    const row = await prisma.attendanceRosterDay.findFirst({ orderBy: { date: "desc" }, select: { date: true } });
    known = { stamp, last: row === null ? null : keyOf(row.date) };
    lastDays.set(orgId, known);
  }
  return known.last !== null && from <= known.last;
}

const hasAttendance = async (settings: RosterSettings) => settings.attendanceEnabled === true && (await isPlanningCapabilityAllowed(requireTenantContext().orgId, "attendanceEnabled"));

/** Without the rows of days still to come, when attendance is gone. A colleague ahead of us may be working their row already (switch-off.ts). */
async function decidingRows<T extends { userId: string; date: Date }>(rows: T[], settings: RosterSettings, now: Date): Promise<T[]> {
  const today = rosterToday(now);
  const coming = rows.filter((r) => keyOf(r.date) > today);
  if (coming.length === 0 || (await hasAttendance(settings))) return rows;
  const people = await prisma.user.findMany({ where: { id: { in: [...new Set(coming.map((r) => r.userId))] } }, select: { id: true, timezone: true } });
  const until = new Map(people.map((p) => [p.id, lockedUntil(p.timezone, now)]));
  return rows.filter((r) => keyOf(r.date) <= (until.get(r.userId) ?? today));
}

/** Per person, per yyyy-mm-dd. One query on the unique key (person, day), and none where no row can be. */
export async function loadPublishedDays(userIds: readonly string[], from: string, to: string, read: RosterRead = {}): Promise<Map<string, Map<string, PublishedDay>>> {
  const out = new Map<string, Map<string, PublishedDay>>();
  const settings = read.settings ?? (await readSettings());
  if (settings === null || !(await mayHaveRows(settings, from))) return out;
  const date = from === to ? dateOf(from) : { gte: dateOf(from), lte: dateOf(to) };
  const rows = await prisma.attendanceRosterDay.findMany({
    where: { userId: { in: [...userIds] }, date },
    select: { userId: true, date: true, kind: true, shiftId: true, shiftName: true, startMinute: true, endMinute: true, breakMinutes: true, graceMinutes: true, shiftWeekdays: true }
  });
  for (const row of await decidingRows(rows, settings, read.now ?? new Date())) {
    const day = publishedDayOf(row);
    if (day === null) continue;
    const days = out.get(row.userId) ?? new Map<string, PublishedDay>();
    days.set(keyOf(row.date), day);
    out.set(row.userId, days);
  }
  return out;
}
