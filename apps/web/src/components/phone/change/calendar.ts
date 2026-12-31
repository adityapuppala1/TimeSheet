/**
 * The change calendar's days and times, in the reader's own time zone like the change page itself. Both calendars use these and
 * say which zone it is.
 */
import { formatDayMonth } from "../../../lib/format";

export const zoneName = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Midnight of the day `offset` days from today. */
export function localDay(offset: number): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d;
}

/** The next midnight: not always 24 hours on, where clocks change. */
export function nextDay(day: Date): number {
  const d = new Date(day);
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

const two = (n: number) => String(n).padStart(2, "0");

/** "2027-01-06" of a local day. `toISOString` would give the day before, east of Greenwich. */
export const dayKey = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

export function onDay(start: string, end: string, day: Date): boolean {
  return Date.parse(start) < nextDay(day) && Date.parse(end) > day.getTime();
}

/** "22:00 – 23:00", with the day where the window crosses midnight. */
export function timeSpan(start: string, end: string): string {
  const [a, b] = [new Date(start), new Date(end)];
  const same = dayKey(a) === dayKey(b);
  const stamp = (v: Date) => {
    const time = `${two(v.getHours())}:${two(v.getMinutes())}`;
    return same ? time : `${formatDayMonth(v)}, ${time}`;
  };
  return `${stamp(a)} – ${stamp(b)}`;
}
