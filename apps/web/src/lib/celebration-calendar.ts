/**
 * The Celebrations calendar's pure rules (pages/Celebrations.tsx → Calendar view). A month is a
 * Monday-first grid of weeks (the same builder the My attendance heat-map uses), each day carrying
 * the people celebrating on it. Day and month only: nothing here reads or builds a year of birth.
 */
import { addDayKeys, buildMonthGrid, monthBounds, monthOf, shiftMonth, type MonthCell } from "./attendance-calendar";
import type { CelebrationPageItem } from "../components/attendance/Celebrations";

/** How far from the current month the calendar may browse, either way (the API enforces the same). */
export const CALENDAR_MONTHS = 12;

/** Avatars in a day's stack, the "+N" bubble included: a cell stays one row tall however many celebrate. */
export const STACK_SLOTS = 5;
/** A day's list gets a search box once it holds more people than this. */
export const SEARCH_THRESHOLD = 8;

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

/** Whether `month` ("YYYY-MM") is within CALENDAR_MONTHS of the month holding `today`. */
export function monthInWindow(month: string, today: string): boolean {
  return Math.abs(monthIndex(month) - monthIndex(monthOf(today))) <= CALENDAR_MONTHS;
}

/** The month after stepping `delta` from `month`, or `month` itself when that would leave the window. */
export function stepMonth(month: string, delta: number, today: string): string {
  const next = shiftMonth(month, delta);
  return monthInWindow(next, today) ? next : month;
}

/** Birthdays first, then anniversaries (longest service first), then by name: one stable order for a day. */
export function sortDay<T extends Pick<CelebrationPageItem, "kind" | "years" | "name">>(items: readonly T[]): T[] {
  const rank = (i: T) => (i.kind === "BIRTHDAY" ? 0 : 1);
  return [...items].sort((a, b) => rank(a) - rank(b) || (b.years ?? 0) - (a.years ?? 0) || a.name.localeCompare(b.name));
}

export interface CelebrationDay<T> extends Omit<MonthCell<T[]>, "data"> {
  items: T[];
}

/** Weeks of seven days (Monday first) for `month`, each day with its people. Days outside the month are padding with none. */
export function buildCelebrationMonth<T extends Pick<CelebrationPageItem, "date" | "kind" | "years" | "name">>(month: string, today: string, items: readonly T[]): Array<Array<CelebrationDay<T>>> {
  const byDay = new Map<string, T[]>();
  for (const item of items) byDay.set(item.date, [...(byDay.get(item.date) ?? []), item]);
  return buildMonthGrid<T[]>(month, today, (d) => byDay.get(d)).map((week) =>
    week.map(({ data, ...cell }) => ({ ...cell, items: sortDay(data ?? []) }))
  );
}

/** A day of two or more as a stack: the avatars that fit, and how many hide behind the "+N" bubble (which takes the last slot). */
export function splitStack<T>(items: readonly T[], slots = STACK_SLOTS): { shown: T[]; hidden: T[] } {
  return items.length <= slots ? { shown: [...items], hidden: [] } : { shown: items.slice(0, slots - 1), hidden: items.slice(slots - 1) };
}

/** A day's people in the two groups the list shows: birthdays, then work anniversaries. */
export function groupDay<T extends Pick<CelebrationPageItem, "kind">>(items: readonly T[]): { birthdays: T[]; anniversaries: T[] } {
  return { birthdays: items.filter((i) => i.kind === "BIRTHDAY"), anniversaries: items.filter((i) => i.kind !== "BIRTHDAY") };
}

/** "3 birthdays · 2 anniversaries" (a zero is left out; "1 birthday"). */
export function dayCounts<T extends Pick<CelebrationPageItem, "kind">>(items: readonly T[]): string {
  const { birthdays, anniversaries } = groupDay(items);
  const parts: string[] = [];
  if (birthdays.length) parts.push(`${birthdays.length} ${birthdays.length === 1 ? "birthday" : "birthdays"}`);
  if (anniversaries.length) parts.push(`${anniversaries.length} ${anniversaries.length === 1 ? "anniversary" : "anniversaries"}`);
  return parts.join(" · ");
}

/** The long list's search: name or job title, any case. An empty query keeps everyone. */
export function filterPeople<T extends { name: string; designation?: string | null }>(items: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter((i) => i.name.toLowerCase().includes(q) || (i.designation ?? "").toLowerCase().includes(q));
}

/** The phone agenda: only the days of `month` that have someone, in date order. */
export function buildAgenda<T extends Pick<CelebrationPageItem, "date" | "kind" | "years" | "name">>(month: string, items: readonly T[]): Array<{ date: string; items: T[] }> {
  const { from, to } = monthBounds(month);
  const byDay = new Map<string, T[]>();
  for (const item of items) if (item.date >= from && item.date <= to) byDay.set(item.date, [...(byDay.get(item.date) ?? []), item]);
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, list]) => ({ date, items: sortDay(list) }));
}

/** The first name shown in a day cell. */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

/** Move a focused day by arrow key (Home/End: the week's Monday/Sunday), staying inside the month. Null = stay. */
export function moveDay(date: string, key: string, month: string): string | null {
  const { from, to } = monthBounds(month);
  const delta: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  let next: string | null = null;
  if (key in delta) next = addDayKeys(date, delta[key]);
  else if (key === "Home") next = addDayKeys(date, -((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7));
  else if (key === "End") next = addDayKeys(date, 6 - ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7));
  return next && next >= from && next <= to ? next : null;
}
