/** Employees' State Insurance for one person and month. Contributions are on all wages earned, never only up to the ceiling: the ceiling decides who is covered. */
import { firstDay, lastDay, monthParts, type Day, type Month } from "./dates.js";
import { shareOf, type DayWeights } from "./day-shares.js";
import { PayrollStop } from "./errors.js";
import type { Explanation } from "./explain.js";
import { add, compare, fraction, multiply, percent, round, rupees, showRupees, showValue, ZERO, type Paise } from "./money.js";
import type { RuleBook } from "./rule-book.js";

export interface StateInsuranceFacts {
  /** The workplace is in an area and of a kind that the scheme covers. */
  workplaceCovered: boolean;
  /** Covered when the running contribution period began: stays covered until it ends, whatever the wages. */
  coveredEarlierInPeriod: boolean;
  disabled: boolean;
  /** The Government pays the employer's share for some disabled people for a time. */
  employerShareWaived: boolean;
}

export interface StateInsuranceInput {
  book: RuleBook;
  month: Month;
  facts: StateInsuranceFacts;
  wages: Paise;
  /** For a whole month at the pay of the person's first day in it, without overtime: compared with the ceiling. */
  ceilingWages: Paise;
  weights: DayWeights;
  firstDayAtWork: Day;
}

export function stateInsurance({ book, month, facts, wages, ceilingWages, weights, firstDayAtWork }: StateInsuranceInput, explain: Explanation): { employee: Paise; employer: Paise } {
  const nobody = { employee: 0n, employer: 0n };
  const parts = book.parts("STATE_INSURANCE", "IN", firstDay(month), lastDay(month));
  if (parts.length > 1 && parts.some((p) => p.entry.values.midMonth === "REFUSE")) throw new PayrollStop("RULE_CHANGES_MID_MONTH", `The rule for Employees' State Insurance changes on ${parts[1].from}, inside the month, and splitting the month is not approved.`);
  const rules = parts.map((p) => p.entry);
  if (!facts.workplaceCovered) {
    explain.add("ESI_NONE", "Employees' State Insurance", "The workplace is not covered.", 0n, rules);
    return nobody;
  }
  const deciding = (parts.find((p) => p.to >= firstDayAtWork) ?? parts[0]).entry.values;
  const ceiling = rupees(facts.disabled ? deciding.disabledWageCeiling : deciding.wageCeiling);
  if (!facts.coveredEarlierInPeriod && ceilingWages > ceiling) {
    explain.add("ESI_NONE", "Employees' State Insurance", `Wages for a whole month, ${showRupees(ceilingWages)}, are above the ceiling of ${showRupees(ceiling)}.`, 0n, rules);
    return nobody;
  }

  const total = { employee: ZERO, employer: ZERO };
  const how = { employee: [] as string[], employer: [] as string[] };
  for (const part of parts) {
    const on = multiply(fraction(wages), shareOf(weights, month, part.from, part.to));
    for (const [who, rate] of [["employee", part.entry.values.employeePercent], ["employer", part.entry.values.employerPercent]] as const) {
      total[who] = add(total[who], multiply(on, percent(rate)));
      how[who].push(`${rate}% of ${showValue(on)}`);
    }
  }
  const { rounding, employeeExemptDailyWage: low } = parts[parts.length - 1].entry.values;
  const daily = fraction(ceilingWages, BigInt(monthParts(month).days));
  const exempt = low !== null && compare(daily, fraction(rupees(low))) <= 0;
  const line = (who: "employee" | "employer", code: string, label: string, free: string | null) =>
    free === null ? explain.add(code, label, `${how[who].join(" + ")} = ${showValue(total[who])}, rounded.`, round(total[who], rounding), rules) : explain.add(code, label, free, 0n, rules);
  return {
    employee: line("employee", "ESI_EMPLOYEE", "Employees' State Insurance, own share", exempt ? `The daily wage is not above ${low}, so there is no own share.` : null),
    employer: line("employer", "ESI_EMPLOYER", "Employees' State Insurance, employer's share", facts.employerShareWaived ? "Paid by the Government for this person." : null)
  };
}
