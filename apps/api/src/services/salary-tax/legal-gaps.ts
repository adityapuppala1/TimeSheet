/** Which legal rules a month needs and doesn't have, by name. They belong to the installation: only its owner can approve one, so every text says so. */
import { HR_SALARY_LEGAL_WHO, HR_SALARY_STATE_LABELS, INDIA_STATE_NAMES } from "@timesheet/shared";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { firstDay, lastDay, nextMonth, openRuleBook, PayrollStop, ruleName, taxedIn, taxYearOf, yearOfMonth, type AnyRuleEntry, type PayMonthOf, type RuleBook, type RuleKind } from "./engine/index.js";

/** What every person needs, whatever the state. */
export const COUNTRY_RULES: ReadonlyArray<[RuleKind, string]> = [["WAGE_DEFINITION", "IN"], ["PROVIDENT_FUND", "IN"], ["STATE_INSURANCE", "IN"], ["DEDUCTION_LIMIT", "IN"], ["INCOME_TAX", "IN/NEW"]];
/** Of March, whose salary is paid in the next tax year: which year it belongs to, and so whether February is the last month of its year. */
export const YEAR_RULES: ReadonlyArray<[RuleKind, string]> = [["TAX_YEAR_OF_PAY", "IN"]];
/** The month a salary is paid in, when the set-up doesn't say the same month. */
export const paidIn: PayMonthOf = nextMonth;
/** Does the program need to be told which tax year this month belongs to? */
export const crossesTaxYear = (month: string, paid: PayMonthOf = paidIn): boolean => yearOfMonth(paid(month)) !== yearOfMonth(month);
/** The last month of the calendar's tax year. */
export const marchOf = (month: string): string => `${Number(yearOfMonth(month).slice(0, 4)) + 1}-03`;
export const stateRules = (state: string): Array<[RuleKind, string]> => [["PROFESSIONAL_TAX", state], ["LABOUR_WELFARE_FUND", state]];

const orStop = <T>(work: () => T): T | PayrollStop => {
  try {
    return work();
  } catch (error) {
    if (error instanceof PayrollStop) return error;
    throw error;
  }
};
const missing = (book: RuleBook, month: string, wanted: ReadonlyArray<[RuleKind, string]>): string[] =>
  wanted.flatMap(([kind, scope]) => (orStop(() => book.parts(kind, scope, firstDay(month), lastDay(month))) instanceof PayrollStop ? [ruleName(kind, scope)] : []));

/** Why no run of this month can be worked out, or null. One text for the set-up, the button and the calculation. */
export function legalStop(rules: readonly AnyRuleEntry[], month: string, paid: PayMonthOf = paidIn): string | null {
  const book = orStop(() => openRuleBook(rules));
  if (book instanceof PayrollStop) return `${book.message} ${HR_SALARY_LEGAL_WHO}`;
  const names = missing(book, month, COUNTRY_RULES);
  if (names.length > 0) return `These legal rules are not approved for ${payrollMonthLabel(month)}: ${names.join(", ")}. ${HR_SALARY_LEGAL_WHO}`;
  if (crossesTaxYear(month, paid)) return yearStop(book, month, paid);
  const open = month.endsWith("-02") ? openQuestion(book, month, paid) : null;
  return open === null ? null : `${open} Without the answer ${payrollMonthLabel(month)} can't be worked out: it may be the last salary of its tax year, and then all the tax that is left is due. ${MISSING_YEAR} ${HR_SALARY_LEGAL_WHO}`;
}
const MISSING_YEAR = `Missing: ${YEAR_RULES.map(([kind, scope]) => ruleName(kind, scope)).join(", ")}.`;
/** The next March is paid in another tax year, and nothing approved says to which it belongs. */
function openQuestion(book: RuleBook, month: string, paid: PayMonthOf): string | null {
  const march = marchOf(month);
  if (!crossesTaxYear(march, paid) || !(orStop(() => taxYearOf(book, march, paid(march))) instanceof PayrollStop)) return null;
  return `The salary of ${payrollMonthLabel(march)} is paid in ${payrollMonthLabel(paid(march))}, in another tax year, and no approved legal rule says which of the two years its tax belongs to.`;
}
/** What a final settlement needs beside the rules of its month, each on the day it is used. null: it is all there. */
export function leavingStop(rules: readonly AnyRuleEntry[], day: string): string | null {
  const book = orStop(() => openRuleBook(rules));
  if (book instanceof PayrollStop) return `${book.message} ${HR_SALARY_LEGAL_WHO}`;
  const wanted: ReadonlyArray<[RuleKind, string]> = [["LEAVING_PAY_DAYS", day], ["GRATUITY", day], ["EXIT_EXEMPTIONS", lastDay(day.slice(0, 7))]];
  const names = wanted.flatMap(([kind, on]) => (orStop(() => book.one(kind, "IN", on, on)) instanceof PayrollStop ? [ruleName(kind, "IN")] : []));
  return names.length === 0 ? null : `A final settlement can't be worked out for this last working day. These legal rules are not approved: ${names.join(", ")}. ${HR_SALARY_LEGAL_WHO}`;
}
/** Said from the first month of the tax year on, while there is still time. February and March stop (`legalStop`). */
export function yearWarning(rules: readonly AnyRuleEntry[], month: string, paid: PayMonthOf = paidIn): string[] {
  const book = orStop(() => openRuleBook(rules));
  if (book instanceof PayrollStop || month.endsWith("-02") || month.endsWith("-03")) return [];
  const [open, march] = [openQuestion(book, month, paid), marchOf(month)];
  const february = payrollMonthLabel(`${march.slice(0, 5)}02`);
  return open === null ? [] : [`${open} ${february} and ${payrollMonthLabel(march)} can't be worked out before it is answered. ${MISSING_YEAR} ${HR_SALARY_LEGAL_WHO}`];
}
/** The salary of March. Which year it belongs to is a question of law, so nothing is worked out before an approved entry answers it. */
function yearStop(book: RuleBook, month: string, paid: PayMonthOf): string | null {
  const year = orStop(() => taxYearOf(book, month, paid(month)));
  if (year instanceof PayrollStop) return `The salary of ${payrollMonthLabel(month)} is paid in ${payrollMonthLabel(paid(month))}, in another tax year. No approved legal rule says which of the two years its tax belongs to, so it can't be worked out yet. ${MISSING_YEAR} ${HR_SALARY_LEGAL_WHO}`;
  const at = taxedIn(month, year.name);
  const names = missing(book, at, COUNTRY_RULES.filter(([kind]) => kind === "INCOME_TAX"));
  return names.length === 0 ? null : `The tax of ${payrollMonthLabel(month)} follows the rules of ${payrollMonthLabel(at)}. These legal rules are not approved for ${payrollMonthLabel(at)}: ${names.join(", ")}. ${HR_SALARY_LEGAL_WHO}`;
}
/** The tax year of a salary that is paid in this month. null: nothing approved says it. */
export function taxYearNamed(rules: readonly AnyRuleEntry[], month: string, paid: string): string | null {
  const name = orStop(() => taxYearOf(openRuleBook(rules.filter((r) => r.kind === "TAX_YEAR_OF_PAY")), month, paid).name);
  return name instanceof PayrollStop ? null : name;
}
/** States somebody works in whose rules are not approved: only their people are refused. */
export function legalStatesMissing(rules: readonly AnyRuleEntry[], month: string, states: readonly string[]): string[] {
  const book = orStop(() => openRuleBook(rules));
  if (book instanceof PayrollStop) return [];
  return states.flatMap((state) => {
    const place = INDIA_STATE_NAMES[state] ?? state;
    // Nobody could approve rules the program doesn't have.
    if (!(state in HR_SALARY_STATE_LABELS)) return [`People in ${place} can't be worked out. Salary and tax knows the rules of these states so far: ${Object.values(HR_SALARY_STATE_LABELS).join(", ")}.`];
    const names = missing(book, month, stateRules(state));
    return names.length === 0 ? [] : [`People in ${place} can't be worked out for ${payrollMonthLabel(month)}. Not approved: ${names.join(", ")}. ${HR_SALARY_LEGAL_WHO}`];
  });
}
