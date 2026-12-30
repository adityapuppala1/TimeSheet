/** The yearly statutory bonus. The percent between the least and the most follows from the company's surplus, which is decided outside. */
import type { Day, Month } from "./dates.js";
import { PayrollStop, requireInput } from "./errors.js";
import type { Explanation } from "./explain.js";
import { add, compare, fraction, most, multiply, percent, round, rupees, showPercent, showRupees, showValue, ZERO, type Fraction, type Paise } from "./money.js";
import type { RuleBook } from "./rule-book.js";
import type { RuleValues } from "./rule-values.js";

export interface BonusMonth {
  month: Month;
  /** The wages for a whole month, and what was earned of them. */
  monthlyWages: Paise;
  earnedWages: Paise;
  /** The minimum wage for this work, for a month. */
  minimumWage: Paise;
}

/** Stops when the percent lies outside the approved rule. */
export function assertBonusPercent({ leastPercent, mostPercent }: Pick<RuleValues<"BONUS">, "leastPercent" | "mostPercent">, chosen: string): void {
  const rate = percent(chosen);
  const [low, high] = [compare(rate, percent(leastPercent)) < 0, compare(rate, percent(mostPercent)) > 0];
  if (!low && !high) return;
  // The least can be a fraction that no decimal number meets, and then "8.33" is too little as well.
  throw new PayrollStop("INPUT_INVALID", `The bonus must be between ${showPercent(leastPercent)}% and ${showPercent(mostPercent)}%.${low ? " Leave the percent empty for exactly the least." : ""}`);
}
/** No month counts, whatever else is known: the wages lie above the limit in each. */
export const isAboveBonusLimit = ({ eligibleUpTo }: Pick<RuleValues<"BONUS">, "eligibleUpTo">, months: readonly Pick<BonusMonth, "monthlyWages">[]): boolean => months.every((m) => m.monthlyWages > rupees(eligibleUpTo));

/** Months above the wage limit don't count. `on` is the last day of the accounting year: its rule is used. */
export function statutoryBonus(input: { book: RuleBook; on: Day; months: readonly BonusMonth[]; daysWorked: number; percent: string }, explain: Explanation): Paise {
  const rule = input.book.one("BONUS", "IN", input.on, input.on);
  const v = rule.values;
  const rate = percent(input.percent);
  assertBonusPercent(v, input.percent);
  requireInput(input.months.every((m) => m.earnedWages >= 0n && m.monthlyWages > 0n && m.earnedWages <= m.monthlyWages && m.minimumWage >= 0n), "The wages for the bonus are not complete.");
  const counted = input.months.filter((m) => m.monthlyWages <= rupees(v.eligibleUpTo));
  if (counted.length === 0) return explain.add("BONUS", "Statutory bonus", `The wages are above ${showRupees(rupees(v.eligibleUpTo))} in every month.`, 0n, [rule]);
  if (input.daysWorked < v.leastDaysWorked) return explain.add("BONUS", "Statutory bonus", `Worked ${input.daysWorked} days, fewer than ${v.leastDaysWorked}.`, 0n, [rule]);
  const base = counted.reduce<Fraction>((total, m) => {
    const cap = rupees(v.calculatedUpTo);
    const full = m.monthlyWages > cap ? most(cap, m.minimumWage) : m.monthlyWages;
    return add(total, multiply(fraction(full), fraction(m.earnedWages, m.monthlyWages)));
  }, ZERO);
  const exact = multiply(base, rate);
  const amount = most(round(exact, v.rounding), rupees(v.leastAmount));
  return explain.add("BONUS", "Statutory bonus", `${showPercent(input.percent)}% of ${showValue(base)} in ${counted.length} months, at least ${showRupees(rupees(v.leastAmount))}, rounded.`, amount, [rule]);
}
