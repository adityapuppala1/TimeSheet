/** What comes next for the person, put in one line by time. Built from what Home has already read. No React, so it is unit-tested. */

export interface NextItem {
  key: string;
  /** Milliseconds; a date without a time counts as its end. */
  at: number;
  title: string;
  text: string;
  to: string;
}

const SHOWN = 4;
const WEEK = 7 * 24 * 60 * 60_000;

/** A plain date is the end of that day, so it stands after the things with a time. */
export function instantOf(value: string): number {
  const [y, m, d] = value.split("-").map(Number);
  if (value.length === 10) return new Date(y!, m! - 1, d, 23, 59).getTime();
  return Date.parse(value);
}

/** The soonest of the coming week, nothing that has passed. */
export function inTimeOrder(items: readonly NextItem[], now: number): NextItem[] {
  return items
    .filter((i) => i.at >= now && i.at - now <= WEEK)
    .sort((a, b) => a.at - b.at)
    .slice(0, SHOWN);
}
