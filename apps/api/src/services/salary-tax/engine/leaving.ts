/** Gratuity, leave encashment, and what of them is free of tax. */
import { serviceBetween, type Day } from "./dates.js";
import { PayrollStop, requireInput } from "./errors.js";
import type { Explanation } from "./explain.js";
import { fraction, least, multiply, round, rupees, showRupees, showValue, type Fraction, type Paise } from "./money.js";
import type { RuleBook, RuleEntry } from "./rule-book.js";

export const LEAVING_REASONS = ["RESIGNATION", "RETIREMENT", "TERMINATION", "FIXED_TERM_ENDED", "DEATH", "DISABLEMENT"] as const;
export type LeavingReason = (typeof LEAVING_REASONS)[number];

export interface GratuityFacts {
  joinedOn: Day;
  lastDay: Day;
  reason: LeavingReason;
  fixedTerm: boolean;
  /** Somebody has checked for breaks in service. Breaks are not worked out here. */
  continuousServiceConfirmed: boolean;
  /** Paid by the hour or piece, or only for a season: other formulas, not supported. */
  pieceRatedOrSeasonal: boolean;
}

function countedYears(rule: RuleEntry<"GRATUITY">, facts: GratuityFacts): { years: Fraction; told: string; enough: boolean } {
  const v = rule.values;
  const s = serviceBetween(facts.joinedOn, facts.lastDay);
  const told = `${s.years} years, ${s.months} months, ${s.days} days`;
  const always = facts.reason === "DEATH" || facts.reason === "DISABLEMENT";
  const needed = facts.fixedTerm ? v.fixedTermLeastYears : v.leastYears;
  const enough = always || s.years >= needed;
  let method: "ROUND_YEARS" | "MONTHS" = "ROUND_YEARS";
  if (facts.reason === "DEATH") method = v.deathMethod;
  else if (facts.fixedTerm) method = v.fixedTermMethod;
  if (method === "MONTHS") return { years: fraction(BigInt(s.years * 12 + s.months), 12n), told, enough };
  const more = s.months > 6 || (s.months === 6 && s.days > 0);
  return { years: fraction(BigInt(s.years + (more ? 1 : 0))), told, enough };
}

export interface GratuityResult {
  amount: Paise;
  /** By the formula, before the highest amount. */
  byFormula: Paise;
}

export function gratuity(input: { book: RuleBook; facts: GratuityFacts; lastWages: Paise }, explain: Explanation): GratuityResult {
  const { book, facts, lastWages } = input;
  requireInput(lastWages >= 0n, "The last wages are missing.");
  if (!facts.continuousServiceConfirmed) throw new PayrollStop("NEEDS_DECISION", "Nobody has confirmed that the service had no breaks.");
  if (facts.pieceRatedOrSeasonal) throw new PayrollStop("NEEDS_DECISION", "Gratuity for piece-rated or seasonal work is not supported.");
  const rule = book.one("GRATUITY", "IN", facts.lastDay, facts.lastDay);
  const v = rule.values;
  const { years, told, enough } = countedYears(rule, facts);
  if (!enough) {
    explain.add("GRATUITY", "Gratuity", `Service of ${told} is too short.`, 0n, [rule]);
    return { amount: 0n, byFormula: 0n };
  }
  const exact = multiply(multiply(fraction(lastWages), fraction(BigInt(v.daysForYear), BigInt(v.monthCountsAs))), years);
  const byFormula = round(exact, v.rounding);
  const amount = least(byFormula, rupees(v.most));
  const shownYears = years.d === 1n ? years.n.toString() : `${years.n}/${years.d}`;
  explain.add("GRATUITY", "Gratuity", `Service of ${told} counts as ${shownYears} years. ${showRupees(lastWages)} / ${v.monthCountsAs} x ${v.daysForYear} x ${shownYears} = ${showValue(exact)}, at most ${showRupees(rupees(v.most))}, rounded.`, amount, [rule]);
  return { amount, byFormula };
}

/** `halfDays`: the days to pay, in halves, so that half a day needs no decimals. */
export function leaveEncashment(input: { book: RuleBook; on: Day; halfDays: number; monthlyBase: Paise }, explain: Explanation): Paise {
  requireInput(Number.isInteger(input.halfDays) && input.halfDays >= 0 && input.monthlyBase >= 0n, "The leave to be paid is not complete.");
  const rule = input.book.one("LEAVE_ENCASHMENT", "COMPANY", input.on, input.on);
  const exact = multiply(fraction(input.monthlyBase, BigInt(rule.values.monthCountsAs)), fraction(BigInt(input.halfDays), 2n));
  return explain.add("LEAVE_ENCASHMENT", "Leave encashment", `${showRupees(input.monthlyBase)} / ${rule.values.monthCountsAs} x ${input.halfDays / 2} days = ${showValue(exact)}, rounded.`, round(exact, rule.values.rounding), [rule]);
}

export interface ExitExemptionInput {
  book: RuleBook;
  on: Day;
  gratuity: GratuityResult;
  leave: Paise;
  /** The average monthly salary of the last months, in the sense of the exemption, and the leave that may count, in half days. */
  averageSalary: Paise;
  leaveHalfDays: number;
  completedYears: number;
  /** Tax-free amounts used with earlier employers. */
  gratuityUsedBefore: Paise;
  leaveUsedBefore: Paise;
}

/** What of the payments is free of tax. The rest is taxed like salary. */
export function exitExemptions(input: ExitExemptionInput, explain: Explanation): { gratuity: Paise; leave: Paise } {
  const rule = input.book.one("EXIT_EXEMPTIONS", "IN", input.on, input.on);
  const v = rule.values;
  requireInput([input.leave, input.averageSalary, input.gratuityUsedBefore, input.leaveUsedBefore].every((a) => a >= 0n) && Number.isInteger(input.leaveHalfDays) && input.leaveHalfDays >= 0, "The figures for the exemptions are not complete.");
  const left = (limit: string, used: Paise) => (rupees(limit) > used ? rupees(limit) - used : 0n);
  const free = least(input.gratuity.amount, input.gratuity.byFormula, left(v.gratuityMost, input.gratuityUsedBefore));
  explain.add("GRATUITY_TAX_FREE", "Gratuity, free of tax", `The least of what is paid, the formula and ${showRupees(left(v.gratuityMost, input.gratuityUsedBefore))} still free.`, free, [rule]);
  const halfDays = Math.min(input.leaveHalfDays, input.completedYears * v.leaveDaysForYear * 2);
  const worth = round(multiply(fraction(input.averageSalary, BigInt(v.leaveMonthCountsAs)), fraction(BigInt(halfDays), 2n)), { unit: "0.01", mode: "HALF_UP" });
  const months = input.averageSalary * BigInt(v.leaveAverageMonths);
  const leave = least(input.leave, worth, months, left(v.leaveMost, input.leaveUsedBefore));
  explain.add("LEAVE_TAX_FREE", "Leave encashment, free of tax", `The least of what is paid, ${halfDays / 2} days worth ${showRupees(worth)}, ${v.leaveAverageMonths} months' salary ${showRupees(months)} and ${showRupees(left(v.leaveMost, input.leaveUsedBefore))} still free.`, leave, [rule]);
  return { gratuity: free, leave };
}
