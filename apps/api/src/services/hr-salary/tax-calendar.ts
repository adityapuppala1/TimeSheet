/**
 * The tax year of each salary month, by the approved entry for March (engine/tax-year.ts). Where nothing answers it, the month goes with
 * its own year: such a March is stopped before anything is worked out (legal-gaps.ts), so this only names a year for lists and dates.
 */
import { goesWithPayment, openRuleBook, PayrollStop, taxedIn, taxYearOf, taxYearSpan, type AnyRuleEntry, type PayMonthOf, type RuleBook, type TaxYear } from "../salary-tax/engine/index.js";
import { prisma } from "../../config/prisma.js";
import { loadLegalRules } from "../salary-tax/platform.js";
import { monthShift, taxYearStart, type Tx } from "./core.js";
import { loadPayMonths } from "./setup.js";

export interface TaxCalendar {
  yearOf(month: string): TaxYear;
  span(year: string): TaxYear;
  /** The first month a person can name an earlier employer's salary of. When payment counts, that is March, whatever this company's own day of payment is. */
  declaredFrom(year: string): string;
  /** The month whose tax rules hold for this salary. */
  taxedIn(month: string): string;
}
const orElse = <T>(work: () => T, other: T): T => {
  try {
    return work();
  } catch (error) {
    if (error instanceof PayrollStop) return other;
    throw error;
  }
};
export function taxCalendar(legal: readonly AnyRuleEntry[], paid: PayMonthOf): TaxCalendar {
  const book: RuleBook = orElse(() => openRuleBook(legal.filter((e) => e.kind === "TAX_YEAR_OF_PAY")), openRuleBook([]));
  const nameOf = (month: string) => orElse(() => taxYearOf(book, month, paid(month)).name, taxYearStart(month));
  const span = (year: string) => taxYearSpan(book, year, paid);
  const declaredFrom = (year: string) => (goesWithPayment(book, monthShift(year, -1)) ? monthShift(year, -1) : year);
  return { yearOf: (month) => span(nameOf(month)), span, declaredFrom, taxedIn: (month) => taxedIn(month, nameOf(month)) };
}
export const loadTaxCalendar = async (db: Tx = prisma): Promise<TaxCalendar> => taxCalendar(await loadLegalRules(), await loadPayMonths(db));
