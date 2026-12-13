/**
 * Pure helpers for the holiday calendar editor: group by month, format day keys, summarise.
 * Dates are "YYYY-MM-DD" day keys; they are formatted from UTC noon so no timezone ever shifts the day.
 */
export interface HolidayLike {
  date: string;
  isOptional: boolean;
}

const keyOf = (date: string) => date.slice(0, 10);
const atNoon = (date: string) => new Date(`${keyOf(date)}T12:00:00Z`);

/** "Thu 1 Jan" */
export function holidayDateLabel(date: string): string {
  const d = atNoon(date);
  const wd = d.toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
  const rest = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return `${wd} ${rest}`;
}

/** "January 2026" */
export function holidayMonthLabel(date: string): string {
  return atNoon(date).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

export interface HolidayMonth<T extends HolidayLike> {
  /** "2026-01" */
  key: string;
  label: string;
  items: T[];
}

/** Holidays sorted by date and grouped by calendar month. */
export function groupHolidaysByMonth<T extends HolidayLike>(holidays: readonly T[]): Array<HolidayMonth<T>> {
  const sorted = [...holidays].sort((a, b) => keyOf(a.date).localeCompare(keyOf(b.date)));
  const out: Array<HolidayMonth<T>> = [];
  for (const h of sorted) {
    const key = keyOf(h.date).slice(0, 7);
    let group = out.at(-1);
    if (group?.key !== key) {
      group = { key, label: holidayMonthLabel(h.date), items: [] };
      out.push(group);
    }
    group.items.push(h);
  }
  return out;
}

/** "10 public holidays · 8 optional (any 2 a year)" */
export function holidaySummary(holidays: readonly HolidayLike[], maxOptionalPerYear?: number | null): string {
  if (holidays.length === 0) return "No holidays yet";
  const optional = holidays.filter((h) => h.isOptional).length;
  const fixed = holidays.length - optional;
  const parts = [`${fixed} public ${fixed === 1 ? "holiday" : "holidays"}`];
  if (optional > 0) {
    const cap = maxOptionalPerYear == null ? "" : ` (any ${maxOptionalPerYear} a year)`;
    parts.push(`${optional} optional${cap}`);
  }
  return parts.join(" · ");
}

/** The people line beside a calendar name. */
export function calendarAssignmentLine(isDefault: boolean, assigned: number): string {
  if (isDefault) {
    const base = "Default: applies to everyone without another calendar";
    return assigned > 0 ? `${base} · ${assigned} assigned directly` : base;
  }
  return `${assigned} ${assigned === 1 ? "person" : "people"} assigned`;
}
