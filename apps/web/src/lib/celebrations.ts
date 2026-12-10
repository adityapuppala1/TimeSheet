/**
 * V28 Celebrations page: the pure rules the page renders from (pages/Celebrations.tsx). Dates are
 * the "YYYY-MM-DD" day an occasion falls on this year, read in UTC so no time zone can move them.
 * Labels carry a weekday, day and month, never a year.
 */
import type { CelebrationPageItem } from "../components/attendance/Celebrations";

export type CelebrationTab = "ALL" | "BIRTHDAY" | "ANNIVERSARY";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86_400_000;
const at = (key: string) => new Date(`${key}T00:00:00Z`);
const keyOf = (d: Date) => d.toISOString().slice(0, 10);

export function filterByTab<T extends Pick<CelebrationPageItem, "kind">>(items: T[], tab: CelebrationTab): T[] {
  return tab === "ALL" ? items : items.filter((i) => i.kind === tab);
}

/** "Fri 11 Dec". */
export function weekdayLabel(date: string): string {
  const d = at(date);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

export function daysUntil(date: string, today: string): number {
  return Math.round((at(date).getTime() - at(today).getTime()) / DAY_MS);
}

/** "today", "tomorrow", "in 5 days". */
export function inDaysLabel(date: string, today: string): string {
  const n = daysUntil(date, today);
  if (n <= 0) return "today";
  return n === 1 ? "tomorrow" : `in ${n} days`;
}

/** Monday of the week holding `date`. */
export function mondayOf(date: string): string {
  const d = at(date);
  return keyOf(new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS));
}

/** "Coming up", one group per week (Monday first), in date order. */
export function groupByWeek<T extends Pick<CelebrationPageItem, "date">>(items: T[]): Array<{ weekStart: string; label: string; items: T[] }> {
  const groups = new Map<string, T[]>();
  for (const item of [...items].sort((a, b) => a.date.localeCompare(b.date))) {
    const k = mondayOf(item.date);
    groups.set(k, [...(groups.get(k) ?? []), item]);
  }
  return [...groups.entries()].map(([weekStart, list]) => {
    const d = at(weekStart);
    return { weekStart, label: `Week of ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`, items: list };
  });
}

/** The first occasion after today, for "Next up" when nobody has one today. */
export function nextUp<T extends Pick<CelebrationPageItem, "date">>(items: T[], today: string): T | undefined {
  return [...items].sort((a, b) => a.date.localeCompare(b.date)).find((i) => i.date > today);
}

/** The hero's line: "Happy birthday" or "5 years with us today". Never an age. */
export function heroLine(item: Pick<CelebrationPageItem, "kind" | "years" | "isMe">): string {
  if (item.kind === "BIRTHDAY") return item.isMe ? "Happy birthday to you" : "Happy birthday";
  const n = Math.max(1, item.years ?? 1);
  return `${n} ${n === 1 ? "year" : "years"} with us today`;
}

/** The card's occasion line: "Birthday" or "Work anniversary · 5 years". */
export function occasionLine(item: Pick<CelebrationPageItem, "kind" | "years">): string {
  if (item.kind === "BIRTHDAY") return "Birthday";
  const n = item.years ?? 0;
  if (n < 1) return "Work anniversary";
  return `Work anniversary · ${n} ${n === 1 ? "year" : "years"}`;
}

export const WISH_MAX = 280;

/** Characters as the server counts them (code points, so an emoji is one). */
export function wishLength(text: string): number {
  return [...text.trim()].length;
}
