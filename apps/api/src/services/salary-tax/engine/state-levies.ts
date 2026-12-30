/**
 * Professional tax and the labour welfare fund. Both belong to a state. A state without an approved entry is refused, also one that has no
 * such tax: somebody must have approved "none" first.
 */
import { firstDay, lastDay, monthParts, type Day, type Month } from "./dates.js";
import { PayrollStop, requireInput } from "./errors.js";
import type { Explanation } from "./explain.js";
import { rupees, showRupees, type Paise } from "./money.js";
import type { RuleBook, RuleEntry } from "./rule-book.js";
import { stateInWords } from "./rule-values.js";

export interface StateFacts {
  /** The state of the workplace, for example "IN-KA". */
  state: string;
  /** The group of the state's slabs that applies, for example "WOMEN". ANY is used when the state has no such group. */
  taxGroup: string;
  professionalTaxExemptReason?: string;
  welfareFundExemptReason?: string;
}

const checkState = (state: string) => requireInput(/^IN-[A-Z]{2}$/.test(state), "The state of the workplace is missing.");

/** The tax for one calendar month (1 to 12) on that month's salary. */
function slabTax(rule: RuleEntry<"PROFESSIONAL_TAX">, group: string, month: number, salary: Paise): Paise {
  const { values } = rule;
  if (values.type === "NONE") return 0n;
  const found = values.groups.find((g) => g.group === group) ?? values.groups.find((g) => g.group === "ANY");
  if (!found) throw new PayrollStop("NEEDS_DECISION", "The state has different professional tax for different groups, and none of them fits what is recorded.");
  const slab = [...found.slabs].reverse().find((s) => (s.inclusive ? salary >= rupees(s.from) : salary > rupees(s.from))) ?? found.slabs[0];
  return rupees(slab.months.find((m) => m.month === month)?.tax ?? slab.tax);
}

export function professionalTax(input: { book: RuleBook; month: Month; facts: StateFacts; salary: Paise }, explain: Explanation): Paise {
  const { book, month, facts, salary } = input;
  checkState(facts.state);
  const rule = book.one("PROFESSIONAL_TAX", facts.state, firstDay(month), lastDay(month));
  const add = (how: string, amount: Paise) => explain.add("PROFESSIONAL_TAX", "Professional tax", how, amount, [rule]);
  if (rule.values.type === "NONE") return add(`${stateInWords(facts.state)} has no professional tax.`, 0n);
  if (facts.professionalTaxExemptReason) return add(`Exempt: ${facts.professionalTaxExemptReason}.`, 0n);
  if (salary <= 0n) return add("No salary in this month.", 0n);
  return add(`${stateInWords(facts.state)}, salary of the month ${showRupees(salary)}.`, slabTax(rule, facts.taxGroup, monthParts(month).m, salary));
}

/** For the estimate of the year: the same rule on a whole month's salary in the months to come. */
export function professionalTaxAhead(input: { book: RuleBook; month: Month; facts: StateFacts; salary: Paise; ahead: readonly Month[] }): Paise {
  const { book, month, facts, salary, ahead } = input;
  const rule = book.one("PROFESSIONAL_TAX", facts.state, firstDay(month), lastDay(month));
  if (facts.professionalTaxExemptReason) return 0n;
  return ahead.reduce((total, m) => total + slabTax(rule, facts.taxGroup, monthParts(m).m, salary), 0n);
}

/** `lastWorkingDay` null: stays. Most states ask only for people on the register on the last day of the month. */
export function welfareFund(input: { book: RuleBook; month: Month; facts: StateFacts; lastWorkingDay: Day | null }, explain: Explanation): { employee: Paise; employer: Paise } {
  const { book, month, facts, lastWorkingDay } = input;
  checkState(facts.state);
  const rule = book.one("LABOUR_WELFARE_FUND", facts.state, firstDay(month), lastDay(month));
  const { values } = rule;
  let why: string | null = null;
  if (values.type === "NONE") why = `${stateInWords(facts.state)} has no labour welfare fund.`;
  else if (facts.welfareFundExemptReason) why = `Exempt: ${facts.welfareFundExemptReason}.`;
  else if (!values.months.includes(monthParts(month).m)) why = "Not collected in this month.";
  else if (values.employedOnLastDay && lastWorkingDay !== null && lastWorkingDay < lastDay(month)) why = "Only for people employed on the last day of the month.";
  if (values.type === "NONE" || why !== null) {
    explain.add("WELFARE_FUND_EMPLOYEE", "Labour welfare fund", why ?? "", 0n, [rule]);
    return { employee: 0n, employer: 0n };
  }
  return {
    employee: explain.add("WELFARE_FUND_EMPLOYEE", "Labour welfare fund, own share", `${stateInWords(facts.state)}: a fixed amount in this month.`, rupees(values.employee), [rule]),
    employer: explain.add("WELFARE_FUND_EMPLOYER", "Labour welfare fund, employer's share", `${stateInWords(facts.state)}: a fixed amount in this month.`, rupees(values.employer), [rule])
  };
}
