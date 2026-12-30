/**
 * An approved month is never edited. When something in it was wrong, the month is worked out AGAIN with its own rules and the corrected
 * facts, and the difference goes into the next open month: this is also how arrears of a late pay rise are found.
 *
 * `before` is the last version that was paid, with earlier corrections in it, or the same difference would be paid twice. Income tax is
 * not part of the difference: it belongs to the year and is estimated again in the current month. Loans and recoveries are not either.
 *
 * Contributions that were too high are never paid back before the authority has given them back, so what is right for a month and what was contributed for it can
 * differ. Both are kept, line by line: a later correction upwards first uses what lies too high already, and only the rest is missing.
 */
import { requireInput } from "./errors.js";
import { atLeastZero, sum, type Paise } from "./money.js";
import type { AmountLine, Correction, MonthResult } from "./month.js";

const CONTRIBUTIONS: ReadonlySet<string> = new Set(["PF_EMPLOYEE", "ESI_EMPLOYEE", "PROFESSIONAL_TAX", "WELFARE_FUND_EMPLOYEE"]);

/** What was really contributed for a month, by line. It rises with a correction and falls only when an authority has given something back. */
export interface Contributed {
  deductions: AmountLine[];
  employerCosts: AmountLine[];
}
/** A version of a month that was paid. Without `contributed` nothing was ever too high: its own lines are what was contributed. */
export type PaidMonth = MonthResult & { contributed?: Contributed };

const of = (lines: readonly AmountLine[], code: string) => sum(lines.filter((l) => l.code === code).map((l) => l.amount));
const above = (a: Paise, b: Paise): Paise => atLeastZero(a - b);
const NOT_ZERO = (l: AmountLine) => l.amount !== 0n;
const own = (r: MonthResult) => r.deductions.filter((l) => CONTRIBUTIONS.has(l.code));
const contributedOf = (r: PaidMonth): Contributed => r.contributed ?? { deductions: own(r), employerCosts: r.employerCosts };

/** `changes`: above zero missing, below zero newly too high. `usedUp`: was too high before, and is right now. */
function differences(before: readonly AmountLine[], paid: readonly AmountLine[], again: readonly AmountLine[]): { changes: AmountLine[]; usedUp: AmountLine[] } {
  const labels = [...new Map([...before, ...paid, ...again].map((l) => [l.code, l.label]))];
  const line = (amount: (code: string) => Paise) => labels.map(([code, label]) => ({ code, label, amount: amount(code) })).filter(NOT_ZERO);
  const excess = (code: string) => [above(of(paid, code), of(before, code)), above(of(paid, code), of(again, code))];
  return {
    changes: line((code) => {
      const [was, is] = excess(code);
      return above(of(again, code), of(paid, code)) - above(is, was);
    }),
    usedUp: line((code) => {
      const [was, is] = excess(code);
      return above(was, is);
    })
  };
}

/** What has been contributed once `again` is paid. */
export function contributedAfter(before: PaidMonth, again: MonthResult): Contributed {
  const paid = contributedOf(before);
  const most = (a: readonly AmountLine[], b: readonly AmountLine[]) =>
    [...new Map([...a, ...b].map((l) => [l.code, l.label]))].map(([code, label]) => {
      const [x, y] = [of(a, code), of(b, code)];
      return { code, label, amount: x > y ? x : y };
    });
  return { deductions: most(paid.deductions, own(again)), employerCosts: most(paid.employerCosts, again.employerCosts) };
}

/** What still lies too high with the authorities for this version of the month. */
export function stillTooHigh(month: PaidMonth): AmountLine[] {
  const paid = contributedOf(month);
  const over = (a: readonly AmountLine[], right: readonly AmountLine[]) => a.map((l) => ({ ...l, amount: above(l.amount, of(right, l.code)) }));
  return [...over(paid.deductions, month.deductions), ...over(paid.employerCosts, month.employerCosts)].filter(NOT_ZERO);
}
/** An authority has given something back: it isn't contributed any more. */
export function givenBack(month: PaidMonth, back: ReadonlyArray<{ code: string; amount: Paise }>): Contributed {
  const open = stillTooHigh(month);
  requireInput(back.length > 0 && new Set(back.map((l) => l.code)).size === back.length && back.every((l) => l.amount > 0n && l.amount <= of(open, l.code)), "More was given back than lies too high.");
  const less = (lines: readonly AmountLine[]) => lines.map((l) => ({ ...l, amount: l.amount - (back.find((b) => b.code === l.code)?.amount ?? 0n) }));
  const paid = contributedOf(month);
  return { deductions: less(paid.deductions), employerCosts: less(paid.employerCosts) };
}

/** Of what an authority gave back, the part that was taken from the pay of the person. */
export const ownPartOf = (back: readonly AmountLine[]): Paise => sum(back.filter((l) => CONTRIBUTIONS.has(l.code)).map((l) => l.amount));

/** null: nothing changed. */
export function correctionBetween(before: PaidMonth, again: MonthResult, reason: string): Correction | null {
  requireInput(before.month === again.month && before.example === again.example, "Only two versions of the same month can be compared.");
  requireInput(before.expensesTotal === again.expensesTotal, "Expenses are corrected with a new claim, not with a month.");
  const paid = contributedOf(before);
  const { changes: deductions, usedUp: ownUsed } = differences(own(before), paid.deductions, own(again));
  const { changes: employerCosts, usedUp: employerUsed } = differences(before.employerCosts, paid.employerCosts, again.employerCosts);
  const usedUp = [...ownUsed, ...employerUsed];
  const earnings = again.gross - before.gross;
  const taxable = again.taxable - before.taxable;
  if (earnings === 0n && taxable === 0n && deductions.length === 0 && employerCosts.length === 0 && usedUp.length === 0) return null;
  return { forMonth: before.month, reason, earnings, taxable, deductions, employerCosts, usedUp, net: earnings - sum(deductions.map((d) => d.amount)) };
}
