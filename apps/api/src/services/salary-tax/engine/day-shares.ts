/** Shares a month's amount out over its days, for a rule that changes, or a membership that begins, inside the month. */
import { dayNumber, monthDays, type Day, type Month } from "./dates.js";
import { add, divide, fraction, ZERO, type Fraction } from "./money.js";

/** What was earned on each day of the month, in any unit: only the proportions matter. */
export type DayWeights = ReadonlyMap<Day, Fraction>;

export const daysBetween = (from: Day, to: Day): bigint => BigInt(dayNumber(to) - dayNumber(from) + 1);

/** The share of the month's earnings that falls on `from` to `to`. With nothing earned by day, every calendar day counts the same. */
export function shareOf(weights: DayWeights, month: Month, from: Day, to: Day): Fraction {
  const days = monthDays(month);
  const earned = days.reduce((total, d) => add(total, weights.get(d) ?? ZERO), ZERO);
  const inside = days.filter((d) => d >= from && d <= to);
  if (earned.n === 0n) return fraction(BigInt(inside.length), BigInt(days.length));
  return divide(
    inside.reduce((total, d) => add(total, weights.get(d) ?? ZERO), ZERO),
    earned
  );
}
