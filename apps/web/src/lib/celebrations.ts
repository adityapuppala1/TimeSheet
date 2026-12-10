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

/** "today", "tomorrow", "in 5 days"; earlier this week: "yesterday", "2 days ago". */
export function inDaysLabel(date: string, today: string): string {
  const n = daysUntil(date, today);
  if (n === 0) return "today";
  if (n < 0) return n === -1 ? "yesterday" : `${-n} days ago`;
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

/* ------------------------------------------------------------------ *
 * The card's labels
 * ------------------------------------------------------------------ */

/** The card's accent (components/ProfileCard.tsx): rose for a birthday, brand for an anniversary,
 *  gold for a milestone one (five years, ten or more). It drives the ring, the glow and the light. */
export function celebrationAccent(item: Pick<CelebrationPageItem, "kind"> & { years?: number }): "birthday" | "anniversary" | "milestone" {
  if (item.kind === "BIRTHDAY") return "birthday";
  const n = item.years ?? 0;
  return n === 5 || n >= 10 ? "milestone" : "anniversary";
}

/** The badge: "Birthday" or "5-year work anniversary". Never an age. */
export function occasionBadge(item: Pick<CelebrationPageItem, "kind" | "years">): string {
  if (item.kind === "BIRTHDAY") return "Birthday";
  const n = item.years ?? 0;
  return n >= 1 ? `${n}-year work anniversary` : "Work anniversary";
}

/** The chip on a milestone anniversary, or null: the first year, five years, ten years or more. */
export function milestoneLabel(item: Pick<CelebrationPageItem, "kind" | "years">): string | null {
  if (item.kind !== "ANNIVERSARY") return null;
  const n = item.years ?? 0;
  if (n === 1) return "First year";
  if (n === 5 || n >= 10) return "Milestone";
  return null;
}

/* ------------------------------------------------------------------ *
 * Receiving wishes
 * ------------------------------------------------------------------ */

/** The notification's `?occasion=birthday-2026-12-10` as a kind and a day, or null. */
export function parseOccasionParam(value: string | null | undefined): { kind: CelebrationPageItem["kind"]; date: string } | null {
  const m = /^(birthday|anniversary)-(\d{4}-\d{2}-\d{2})$/.exec(String(value ?? "").trim().toLowerCase());
  if (!m || Number.isNaN(at(m[2]).getTime()) || keyOf(at(m[2])) !== m[2]) return null;
  return { kind: m[1] === "birthday" ? "BIRTHDAY" : "ANNIVERSARY", date: m[2] };
}

/** Newest first, ties by id so the order never shuffles between refetches. */
export function newestFirst<T extends { id: string; createdAt: string }>(wishes: readonly T[]): T[] {
  return [...wishes].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

/** What the celebrant had already seen of one occasion's wishes (kept in this browser). */
export interface WishesSeen {
  count: number;
  /** createdAt of the newest wish seen, ISO; "" when none. */
  at: string;
}

export const NOTHING_SEEN: WishesSeen = { count: 0, at: "" };

/** How many arrived since: never negative (a deleted wish lowers the count). */
export function unseenCount(wishCount: number, seen: WishesSeen): number {
  return Math.max(0, wishCount - seen.count);
}

/** A wish is new when it is newer than the newest one seen. With nothing seen, all are new. */
export function isNewWish(createdAt: string, seen: WishesSeen): boolean {
  return createdAt > seen.at;
}

/** "just now", "5 min ago", "3 h ago", "yesterday", then "Tue 8 Dec". */
export function wishTimeLabel(createdAt: string, now: Date = new Date()): string {
  const t = new Date(createdAt);
  if (Number.isNaN(t.getTime())) return "";
  const mins = Math.floor((now.getTime() - t.getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  if (hours < 48) return "yesterday";
  return weekdayLabel(keyOf(t));
}
