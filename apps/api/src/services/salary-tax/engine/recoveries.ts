/**
 * Loans and other recoveries. They come after the deductions the law requires, and only within what is left of the limit for deductions.
 * What does not fit is carried forward. It is never dropped, and never taken from gratuity or from repaid expenses.
 */
import { requireInput } from "./errors.js";
import type { Explanation } from "./explain.js";
import { fraction, least, multiply, percent, round, showRupees, type Paise } from "./money.js";
import type { RuleEntry } from "./rule-book.js";

/** The grounds of section 18(2) of the Code on Wages that this program knows. A recovery without one is refused. */
export const RECOVERY_GROUNDS = ["ABSENCE", "DAMAGE_OR_LOSS", "ACCOMMODATION", "AMENITY", "ADVANCE", "OVERPAYMENT", "LOAN", "COURT_ORDER", "COOPERATIVE_SOCIETY", "UNION_FEE", "AUTHORISED_IN_WRITING"] as const;
export type RecoveryGround = (typeof RECOVERY_GROUNDS)[number];

export interface Recovery {
  code: string;
  label: string;
  ground: RecoveryGround;
  amount: Paise;
}
export interface Loan {
  code: string;
  label: string;
  outstanding: Paise;
  instalment: Paise;
  /** As agreed, for a year. null: no interest. */
  yearlyInterestPercent: string | null;
}
export interface TakenLine {
  code: string;
  label: string;
  amount: Paise;
}
export interface Recovered {
  taken: TakenLine[];
  carriedForward: Recovery[];
  loans: Array<{ code: string; interest: Paise; paid: Paise; outstanding: Paise }>;
}

export function recover(input: { room: Paise; loans: readonly Loan[]; recoveries: readonly Recovery[]; settleLoans: boolean; policy: RuleEntry<"PAY_POLICY"> }, explain: Explanation): Recovered {
  const { loans, recoveries, settleLoans, policy } = input;
  requireInput(recoveries.every((r) => r.amount >= 0n && (RECOVERY_GROUNDS as readonly string[]).includes(r.ground)), "A recovery needs an amount and a ground the law knows.");
  requireInput(loans.every((l) => l.outstanding >= 0n && l.instalment >= 0n), "A loan can't have an amount below zero.");
  let room = input.room;
  const take = (due: Paise): Paise => {
    const amount = least(due, room);
    room -= amount;
    return amount;
  };
  const out: Recovered = { taken: [], carriedForward: [], loans: [] };
  for (const r of recoveries) {
    const amount = take(r.amount);
    const rest = r.amount - amount;
    explain.add(r.code, r.label, rest === 0n ? "The whole amount." : `${showRupees(r.amount)} is due. ${showRupees(rest)} does not fit in the limit and is carried forward.`, amount);
    out.taken.push({ code: r.code, label: r.label, amount });
    if (rest > 0n) out.carriedForward.push({ ...r, amount: rest });
  }
  for (const loan of loans) {
    const interest = loan.yearlyInterestPercent === null ? 0n : round(multiply(multiply(fraction(loan.outstanding), percent(loan.yearlyInterestPercent)), fraction(1n, 12n)), policy.values.loanInterestRounding);
    const owed = loan.outstanding + interest;
    const due = settleLoans ? owed : least(loan.instalment, owed);
    const paid = take(due);
    const outstanding = owed - paid;
    explain.add(loan.code, loan.label, `Outstanding ${showRupees(loan.outstanding)}, interest of the month ${showRupees(interest)}, due now ${showRupees(due)}. Left after this: ${showRupees(outstanding)}.`, paid, [policy]);
    out.taken.push({ code: loan.code, label: loan.label, amount: paid });
    out.loans.push({ code: loan.code, interest, paid, outstanding });
  }
  return out;
}
