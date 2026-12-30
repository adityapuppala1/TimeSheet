/**
 * The final settlement: the last month, leave encashment, gratuity, notice pay, loans as a whole and other recoveries, in one result.
 *
 * Wages and gratuity have different last days for payment, so the gratuity is also shown on its own. Recoveries never touch it. Whether
 * gratuity may be forfeited, and whether notice is paid or taken, are decisions of people: they come in and are not worked out here.
 */
import { lastDay, serviceBetween } from "./dates.js";
import { PayrollStop, requireInput } from "./errors.js";
import { Explanation, type ExplainedLine } from "./explain.js";
import { exitExemptions, gratuity, leaveEncashment, type GratuityFacts, type GratuityResult } from "./leaving.js";
import { fraction, least, multiply, round, showRupees, type Paise } from "./money.js";
import { calculateMonth, wholeMonthWages, type MonthInput, type MonthResult, type OneOff } from "./month.js";
import type { Recovery, RecoveryGround } from "./recoveries.js";
import type { RuleBook } from "./rule-book.js";

/** Pay instead of notice to the person, with the class the company has approved for it, or pay for notice they did not serve. */
export type SettlementNotice = { days: number; monthlyBase: Paise; monthCountsAs: number } & (({ kind: "PAY" } & Pick<OneOff, "wageClass" | "taxable" | "professionalTax">) | { kind: "TAKE"; ground: RecoveryGround });

export interface SettlementInput {
  /** The month of the last working day. Its loans are settled as a whole. */
  lastMonth: Omit<MonthInput, "settleLoans">;
  gratuity: Omit<GratuityFacts, "joinedOn" | "lastDay">;
  leave: { halfDays: number; monthlyBase: Paise };
  exemptions: { averageSalary: Paise; gratuityUsedBefore: Paise; leaveUsedBefore: Paise };
  /** Held back from the gratuity by a decision of people. Without it: nothing. */
  gratuityWithheld?: "ALL" | Paise;
  notice?: SettlementNotice | null;
}

export interface SettlementResult {
  /** Everything, with the sums of the last month. */
  total: MonthResult;
  /** What `total` was worked out from: the last month with the payments on leaving in it. */
  input: MonthInput;
  /** What is paid, after anything held back. */
  gratuity: Paise;
  leaveEncashment: Paise;
  /** What is due with the last wages: the net pay without the gratuity, never below zero. */
  dueWithWages: Paise;
  /** How gratuity, leave and exemptions were found. The rest is in `total.explanation`. */
  explanation: ExplainedLine[];
}

const line = (code: string, label: string, amount: Paise, wageClass: OneOff["wageClass"], taxable: boolean): OneOff[] => (amount > 0n ? [{ code, label, amount, wageClass, taxable, professionalTax: false }] : []);

/** What is free of tax is measured on what is paid, not on what the formula gave. */
function afterWithheld(found: GratuityResult, withheld: "ALL" | Paise, explain: Explanation): GratuityResult {
  const amount = withheld === "ALL" ? found.amount : withheld;
  requireInput(amount >= 0n, "The amount held back can't be below zero.");
  if (amount === 0n) return found;
  if (amount > found.amount) throw new PayrollStop("INPUT_INVALID", "More is held back than the gratuity comes to. Correct the decision.");
  explain.add("GRATUITY_WITHHELD", "Gratuity held back", "By a written decision. It is not part of what is paid.", amount);
  return { ...found, amount: found.amount - amount };
}
function noticeOf(book: RuleBook, on: string, notice: SettlementNotice | null, explain: Explanation): { paid: OneOff[]; taken: Recovery[] } {
  if (notice === null) return { paid: [], taken: [] };
  const { days, monthlyBase, monthCountsAs } = notice;
  requireInput(Number.isInteger(days) && days > 0 && monthlyBase >= 0n && Number.isInteger(monthCountsAs) && monthCountsAs > 0, "The days of notice are not complete.");
  const policy = book.one("PAY_POLICY", "COMPANY", on, on);
  const amount = round(multiply(fraction(monthlyBase, BigInt(monthCountsAs)), fraction(BigInt(days))), policy.values.earningRounding);
  const [code, label] = notice.kind === "PAY" ? ["NOTICE_PAY", "Pay instead of notice"] : ["NOTICE_SHORT", "Notice not served"];
  explain.add(`${code}_DAYS`, label, `${showRupees(monthlyBase)} / ${monthCountsAs} x ${days} days, rounded.`, amount, [policy]);
  if (notice.kind === "TAKE") return { paid: [], taken: [{ code, label, ground: notice.ground, amount }] };
  const { wageClass, taxable, professionalTax } = notice;
  return { paid: [{ code, label, wageClass, taxable, professionalTax, amount }], taken: [] };
}

export function finalSettlement(book: RuleBook, input: SettlementInput): SettlementResult {
  const { lastMonth: m } = input;
  const on = m.lastWorkingDay;
  requireInput(on !== null && on.slice(0, 7) === m.month, "The settlement belongs in the month of the last working day.");
  const explain = new Explanation();
  const inForce = [...m.pay].reverse().find((p) => p.from <= on);
  requireInput(inForce !== undefined, "There is no pay for the last working day.");
  const wages = wholeMonthWages(book, m.month, inForce.components, m.providentFund, explain);
  const byRule = gratuity({ book, facts: { ...input.gratuity, joinedOn: m.joinedOn, lastDay: on }, lastWages: wages }, explain);
  const found = afterWithheld(byRule, input.gratuityWithheld ?? 0n, explain);
  const leave = leaveEncashment({ book, on, ...input.leave }, explain);
  const free = exitExemptions(
    { book, on: lastDay(m.month), gratuity: found, leave, ...input.exemptions, leaveHalfDays: input.leave.halfDays, completedYears: serviceBetween(m.joinedOn, on).years },
    explain
  );
  const notice = noticeOf(book, on, input.notice ?? null, explain);
  const lastMonth: MonthInput = {
    ...m,
    settleLoans: true,
    recoveries: [...m.recoveries, ...notice.taken],
    oneOffs: [
      ...m.oneOffs,
      ...notice.paid,
      ...line("LEAVE_ENCASHMENT_FREE", "Leave encashment, free of tax", free.leave, "OUTSIDE", false),
      ...line("LEAVE_ENCASHMENT_TAXED", "Leave encashment, taxed", leave - free.leave, "OUTSIDE", true),
      ...line("GRATUITY_FREE", "Gratuity, free of tax", free.gratuity, "EXIT_PAYMENT", false),
      ...line("GRATUITY_TAXED", "Gratuity, taxed", found.amount - free.gratuity, "EXIT_PAYMENT", true)
    ]
  };
  const total = calculateMonth(book, lastMonth);
  return { total, input: lastMonth, gratuity: found.amount, leaveEncashment: leave, dueWithWages: total.netPay - least(total.netPay, found.amount), explanation: explain.lines };
}
