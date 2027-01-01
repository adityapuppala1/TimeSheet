/**
 * Calendar days and months as text, the one check behind every schema that takes them. Years 1900 to 2199: births and old records fit, and a
 * typing mistake or an attack ("9999-12-31", "0001-01-01") never reaches the work that is done for each day or month of a range.
 */
const DAY = /^(?:19|2[01])\d{2}-\d{2}-\d{2}$/;
/** "2026-11". */
export const MONTH_PATTERN = /^(?:19|2[01])\d{2}-(?:0[1-9]|1[0-2])$/;

/** "2026-11-30": a day that exists (no 31 February), in the years above. */
export function isRealDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const at = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}
export const isRealMonth = (value: unknown): value is string => typeof value === "string" && MONTH_PATTERN.test(value);
