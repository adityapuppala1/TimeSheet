/**
 * Which tax year a month's salary belongs to. A year runs from April to March and is named by its first month ("2027-04").
 *
 * Only a salary that is paid after the end of the year of its month raises a question: March, paid in April. Does it belong to the year of
 * the salary month, or to the year of the payment? That is a question of law. The answer is a dated, approved entry (TAX_YEAR_OF_PAY);
 * without it such a month stops. Every other month needs no answer. Looking ahead or back at a March without an answer, the calculation
 * goes by the salary month: that March itself can't be worked out before the answer is there, and later months then follow it.
 */
import { firstDay, lastDay, monthParts, type Month } from "./dates.js";
import { PayrollStop } from "./errors.js";
import type { RuleBook, RuleEntry } from "./rule-book.js";

export interface TaxYear {
  name: Month;
  /** The first and the last month whose salary belongs to it. March to February, when both Marches belong to the year of their payment. */
  first: Month;
  last: Month;
}

const march = (year: number): Month => `${String(year).padStart(4, "0")}-03`;
const april = (year: number): Month => `${String(year).padStart(4, "0")}-04`;
/** By the calendar. */
export const yearOfMonth = (month: Month): Month => {
  const { y, m } = monthParts(month);
  return april(m < 4 ? y - 1 : y);
};
const answerFor = (book: RuleBook, month: Month): RuleEntry<"TAX_YEAR_OF_PAY"> => book.one("TAX_YEAR_OF_PAY", "IN", firstDay(month), lastDay(month));

/** `paidIn`: the month of the payment. Stops when it is in another year and no approved entry says which one counts. */
export function taxYearOf(book: RuleBook, month: Month, paidIn: Month = month): { name: Month; rule: RuleEntry<"TAX_YEAR_OF_PAY"> | null } {
  const [ofMonth, ofPayment] = [yearOfMonth(month), yearOfMonth(paidIn)];
  if (ofMonth === ofPayment) return { name: ofMonth, rule: null };
  const rule = answerFor(book, month);
  return { name: rule.values.follows === "PAYMENT_DAY" ? ofPayment : ofMonth, rule };
}

/** The month in which the salary of a month is paid. */
export type PayMonthOf = (month: Month) => Month;
/** By the approved entry. Without one: no. */
export function goesWithPayment(book: RuleBook, month: Month): boolean {
  try {
    return answerFor(book, month).values.follows === "PAYMENT_DAY";
  } catch (error) {
    if (error instanceof PayrollStop) return false;
    throw error;
  }
}
/** The months of a year. */
export function taxYearSpan(book: RuleBook, name: Month, paid: PayMonthOf): TaxYear {
  const { y } = monthParts(name);
  const [before, end] = [march(y), march(y + 1)];
  const moves = (month: Month) => paid(month) > month && goesWithPayment(book, month);
  return { name, first: moves(before) ? before : name, last: moves(end) ? `${end.slice(0, 5)}02` : end };
}
/** The month whose rules hold for the tax: a salary of March that belongs to the next year is taxed by the rules of that year. */
export const taxedIn = (month: Month, year: Month): Month => (year > month ? year : month);
