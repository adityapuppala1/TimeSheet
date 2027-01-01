/**
 * The holidays of the workspace's calendars with their designs, and the one that a person's phone Home shows today.
 *
 * Nothing links a holiday to its design but its name (packages/shared/src/welcome-moments.ts#holidayKey): uploading, renaming or deleting
 * holidays needs no step here. A stored design is checked again each time it is read; one that fails is as if it were not there.
 */
import { builtInFor, checkHolidayRecipe, GENERIC_HOLIDAY, holidayKey, recipeForDate, type HolidayMoment, type HolidayRecipe } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { serverTimezone } from "../../config/env.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { findHoliday } from "../attendance-punch.service.js";
import { getAttendanceSettings } from "../attendance-settings.service.js";
import { attendanceOrLeaveOn } from "../leave-capacity.service.js";
import { COUNTED_PEOPLE } from "../people-visibility.service.js";

const dayOf = (key: string) => new Date(`${key}T00:00:00Z`);

/** A stored design, or null when there is none or it is not fit to show. */
export function storedRecipe(stored: unknown, holidayName: string): HolidayRecipe | null {
  if (stored === null || stored === undefined) return null;
  const checked = checkHolidayRecipe(stored, holidayName);
  return checked.ok ? checked.recipe : null;
}

/** What Home shows for a holiday: the saved design, else the one that comes with the app. */
export const liveRecipe = (stored: unknown, holidayName: string): HolidayRecipe => storedRecipe(stored, holidayName) ?? builtInFor(holidayName).recipe;

/** Today's holiday of the person's own calendar, an optional one only when they took it. Nobody else's calendar is named. */
export async function holidayMomentFor(userId: string, now: Date): Promise<HolidayMoment | null> {
  if (!(await getAttendanceSettings()).holidayWelcomeEnabled || !(await attendanceOrLeaveOn())) return null;
  const me = await prisma.user.findFirst({ where: { AND: [COUNTED_PEOPLE, { id: userId }] }, select: { timezone: true, holidayCalendarId: true } });
  if (!me) return null;
  const date = todayKeyFor(now, me.timezone, serverTimezone);
  // One indexed row first: on most days no calendar has a holiday, and whose calendar is whose need not be worked out.
  if (!(await prisma.holiday.findFirst({ where: { date: dayOf(date) }, select: { id: true } }))) return null;
  const holiday = await findHoliday(me.holidayCalendarId, date, userId);
  if (!holiday) return null;
  const key = holidayKey(holiday.name);
  const saved = await prisma.holidayWelcome.findUnique({ where: { key }, select: { enabled: true, liveRecipe: true } });
  if (saved?.enabled === false) return null;
  return { key, name: holiday.name, date, recipe: recipeForDate(liveRecipe(saved?.liveRecipe, holiday.name), date) };
}

export interface CalendarHoliday {
  key: string;
  title: string;
  dates: Array<{ date: string; optional: boolean; calendars: string[] }>;
  /** The app has a design for this name. */
  known: boolean;
}

interface Row {
  date: Date;
  name: string;
  isOptional: boolean;
  calendar: { name: string };
}

/** Pure: one entry a holiday, in the order of their next dates. `rows` are sorted by date. */
export function groupHolidays(rows: readonly Row[], today: string): CalendarHoliday[] {
  const byKey = new Map<string, Row[]>();
  for (const row of rows) {
    const key = holidayKey(row.name);
    byKey.set(key, [...(byKey.get(key) ?? []), row]);
  }
  const entries = [...byKey].map(([key, list]) => {
    const keyOf = (r: Row) => r.date.toISOString().slice(0, 10);
    const next = list.find((r) => keyOf(r) >= today);
    const dates = new Map<string, CalendarHoliday["dates"][number]>();
    for (const r of list) {
      const id = `${keyOf(r)}|${r.isOptional}`;
      const entry = dates.get(id) ?? { date: keyOf(r), optional: r.isOptional, calendars: [] };
      entry.calendars.push(r.calendar.name);
      dates.set(id, entry);
    }
    const title = (next ?? list[list.length - 1]).name;
    // Those that are over come last.
    return { order: next ? keyOf(next) : `9${keyOf(list[0])}`, holiday: { key, title, dates: [...dates.values()], known: builtInFor(title).key !== GENERIC_HOLIDAY.key } };
  });
  return entries.sort((a, b) => a.order.localeCompare(b.order) || a.holiday.title.localeCompare(b.holiday.title)).map((e) => e.holiday);
}

/** Every holiday of this and the next year in any calendar. */
export async function calendarHolidays(now: Date): Promise<CalendarHoliday[]> {
  const today = todayKeyFor(now, null, serverTimezone);
  const year = Number(today.slice(0, 4));
  const rows = await prisma.holiday.findMany({
    where: { date: { gte: dayOf(`${year}-01-01`), lte: dayOf(`${year + 1}-12-31`) } },
    select: { date: true, name: true, isOptional: true, calendar: { select: { name: true } } },
    orderBy: [{ date: "asc" }, { name: "asc" }, { id: "asc" }]
  });
  return groupHolidays(rows, today);
}
