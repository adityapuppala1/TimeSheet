/** Calendar days as "YYYY-MM-DD" text. Pure: no clock, no time zone. Days are counted from 1 March of year 0, so leap years need no table. */
import { PayrollStop, requireInput } from "./errors.js";

// eslint-disable-next-line sonarjs/redundant-type-aliases -- names the concept at every call site
export type Day = string;
/** "YYYY-MM". */
// eslint-disable-next-line sonarjs/redundant-type-aliases -- names the concept at every call site
export type Month = string;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysIn = (y: number, m: number): number => {
  if (m === 2) return isLeap(y) ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
};
const pad = (v: number) => String(v).padStart(2, "0");

export function partsOf(day: Day): { y: number; m: number; d: number } {
  const parts = DAY.exec(day);
  if (parts === null) throw new PayrollStop("INPUT_INVALID", "A day must be written like 2026-09-17.");
  const [y, m, d] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  requireInput(m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m), "That day does not exist.");
  return { y, m, d };
}

export function dayNumber(day: Day): number {
  const { y, m, d } = partsOf(day);
  const years = m <= 2 ? y - 1 : y;
  const months = (m + 9) % 12;
  return 365 * years + Math.floor(years / 4) - Math.floor(years / 100) + Math.floor(years / 400) + Math.floor((months * 306 + 5) / 10) + d - 1;
}

export const dayAfter = (day: Day): Day => {
  const { y, m, d } = partsOf(day);
  if (d < daysIn(y, m)) return `${day.slice(0, 8)}${pad(d + 1)}`;
  return m === 12 ? `${String(y + 1).padStart(4, "0")}-01-01` : `${day.slice(0, 5)}${pad(m + 1)}-01`;
};

export function monthParts(month: Month): { y: number; m: number; days: number } {
  const parts = MONTH.exec(month);
  if (parts === null) throw new PayrollStop("INPUT_INVALID", "A month must be written like 2026-09.");
  const [y, m] = [Number(parts[1]), Number(parts[2])];
  return { y, m, days: daysIn(y, m) };
}

export const firstDay = (month: Month): Day => `${month}-01`;
export const lastDay = (month: Month): Day => `${month}-${pad(monthParts(month).days)}`;
export const monthDays = (month: Month): Day[] => Array.from({ length: monthParts(month).days }, (_, i) => `${month}-${pad(i + 1)}`);

export const nextMonth = (month: Month): Month => {
  const { y, m } = monthParts(month);
  return m === 12 ? `${String(y + 1).padStart(4, "0")}-01` : `${month.slice(0, 5)}${pad(m + 1)}`;
};
/** The months of the tax year that follow `month`, up to `yearEnd` (March, if nothing is said) and stopping at the month of `last` when somebody is leaving. */
export function monthsLeftInTaxYear(month: Month, last: Day | null, yearEnd?: Month): Month[] {
  const out: Month[] = [];
  let { y, m } = monthParts(month);
  const end = yearEnd ?? `${m <= 3 ? y : y + 1}-03`;
  while (`${y}-${pad(m)}` < end) {
    [y, m] = m === 12 ? [y + 1, 1] : [y, m + 1];
    const next = `${y}-${pad(m)}`;
    if (last !== null && next > last.slice(0, 7)) break;
    out.push(next);
  }
  return out;
}

export interface Service {
  years: number;
  months: number;
  days: number;
}
/** Completed years, months and days from the first to the last day, both counted: 1 April to 31 March is one year. */
export function serviceBetween(first: Day, last: Day): Service {
  requireInput(first <= last, "The last day is before the first day.");
  const from = partsOf(first);
  const to = partsOf(dayAfter(last));
  let months = (to.y - from.y) * 12 + (to.m - from.m);
  let days = to.d - from.d;
  if (days < 0) {
    months -= 1;
    // Days since the start day last came round. In a shorter month somebody who began on the 31st starts anew on its last day.
    const y = from.y + Math.floor((from.m - 1 + months) / 12);
    const m = ((from.m - 1 + months) % 12) + 1;
    days = daysIn(y, m) - Math.min(from.d, daysIn(y, m)) + to.d;
  }
  return { years: Math.floor(months / 12), months: months % 12, days };
}
