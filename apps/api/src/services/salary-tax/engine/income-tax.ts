/**
 * Income tax on salary: the tax of a year under one regime, and the part to deduct this month.
 *
 * Steps of the year, each a line of the explanation: income after exemptions and deductions, rounded; tax by slabs; rebate, with its easing
 * just above the limit; surcharge, held down just above each step; cess; rounding. The figure is an estimate that is made again every month.
 */
import { PayrollStop, requireInput } from "./errors.js";
import type { Explanation } from "./explain.js";
import { add, atLeastZero, compare, divide, fraction, least, most, multiply, percent, round, rupees, showRupees, showValue, smaller, subtract, sum, ZERO, type Fraction, type Paise } from "./money.js";
import type { RuleEntry } from "./rule-book.js";

export const TAX_REGIMES = ["NEW", "OLD"] as const;
export type TaxRegime = (typeof TAX_REGIMES)[number];
type TaxRule = RuleEntry<"INCOME_TAX">;

export interface TaxClaim {
  /** A code the rule lists. An unknown one stops the calculation. */
  code: string;
  label: string;
  amount: Paise;
}

export interface YearInput {
  /** Before exemptions and deductions, from every employer of the year. */
  salary: Paise;
  professionalTax: Paise;
  claims: readonly TaxClaim[];
  otherIncome: Paise;
  /** A loss from a house, as a positive amount. */
  houseLoss: Paise;
  /** The age that counts for the year. */
  age: number;
  resident: boolean;
}

export interface YearTax {
  income: Paise;
  bySlabs: Paise;
  rebate: Paise;
  surcharge: Paise;
  cess: Paise;
  tax: Paise;
}

function slabsFor(rule: TaxRule, age: number, resident: boolean) {
  // The higher free amounts for older people are for residents only.
  const counted = resident ? age : 0;
  const { ages } = rule.values;
  return ([...ages].reverse().find((a) => counted >= a.fromAge) ?? ages[0]).slabs;
}

function taxBySlabs(slabs: ReturnType<typeof slabsFor>, income: Paise): Fraction {
  return slabs.reduce((total, slab, i) => {
    const from = rupees(slab.from);
    const to = i + 1 < slabs.length ? least(income, rupees(slabs[i + 1].from)) : income;
    return to > from ? add(total, multiply(fraction(to - from), percent(slab.percent))) : total;
  }, ZERO);
}

const surchargeStep = (rule: TaxRule, income: Paise) => [...rule.values.surcharge].reverse().find((s) => income > rupees(s.above));

/** The surcharge, never so high that tax and surcharge rise by more than the income above the step. */
function surchargeOn(rule: TaxRule, slabs: ReturnType<typeof slabsFor>, income: Paise, tax: Fraction): Fraction {
  const step = surchargeStep(rule, income);
  if (!step) return ZERO;
  const full = multiply(tax, percent(step.percent));
  const limit = rupees(step.above);
  const atStep = taxBySlabs(slabs, limit);
  const before = surchargeStep(rule, limit);
  const most = add(add(atStep, before ? multiply(atStep, percent(before.percent)) : ZERO), fraction(income - limit));
  const held = subtract(most, tax);
  return compare(held, ZERO) > 0 ? smaller(full, held) : ZERO;
}

function rebateOn(rule: TaxRule, income: Paise, tax: Fraction, resident: boolean): Fraction {
  if (!resident) return ZERO;
  const { incomeLimit, most, easesAboveLimit } = rule.values.rebate;
  const above = income - rupees(incomeLimit);
  if (above <= 0n) return smaller(tax, fraction(rupees(most)));
  const eased = subtract(tax, fraction(above));
  return easesAboveLimit && compare(eased, ZERO) > 0 ? eased : ZERO;
}

function claimsAllowed(rule: TaxRule, claims: readonly TaxClaim[], explain: Explanation): Paise {
  requireInput(new Set(claims.map((c) => c.code)).size === claims.length, "A tax claim is listed twice.");
  return sum(
    claims.map((claim) => {
      requireInput(claim.amount >= 0n, "A tax claim can't be below zero.");
      const known = rule.values.claims.find((c) => c.code === claim.code);
      if (!known) throw new PayrollStop("NEEDS_DECISION", `The approved rule does not say whether the claim ${claim.code} counts.`);
      const cap = known.limit === null ? claim.amount : rupees(known.limit);
      const amount = known.allowed ? least(claim.amount, cap) : 0n;
      const limit = known.limit === null ? "no limit" : `limit ${known.limit}`;
      return explain.add(`TAX_CLAIM_${claim.code}`, claim.label, known.allowed ? `Claimed ${showRupees(claim.amount)}, ${limit}.` : `Claimed ${showRupees(claim.amount)}. This regime does not allow it.`, amount, [rule]);
    })
  );
}

/** Is so much more than the highest rate of the entry takes of this salary? By the entry's own slabs, so no figure of the law is written here. */
export function isAboveHighestRate(rule: TaxRule, taken: Paise, salary: Paise): boolean {
  const rates = rule.values.ages.flatMap((a) => a.slabs.map((s) => percent(s.percent)));
  const highest = rates.reduce((a, b) => (compare(a, b) >= 0 ? a : b));
  return compare(fraction(taken), multiply(fraction(salary), highest)) > 0;
}

const CENT = { unit: "0.01", mode: "HALF_UP" } as const;

export function taxForYear(rule: TaxRule, year: YearInput, explain: Explanation): YearTax {
  const v = rule.values;
  requireInput([year.salary, year.professionalTax, year.otherIncome, year.houseLoss].every((a) => a >= 0n) && Number.isInteger(year.age) && year.age >= 0, "The figures for the tax year are not complete.");
  const claimed = claimsAllowed(rule, year.claims, explain);
  const standard = explain.add("TAX_STANDARD_DEDUCTION", "Standard deduction", `${v.standardDeduction}, or the salary if that is less.`, least(rupees(v.standardDeduction), year.salary), [rule]);
  const professional = v.professionalTaxDeductible ? year.professionalTax : 0n;
  const loss = v.houseLossAllowed ? least(year.houseLoss, rupees(v.houseLossLimit)) : 0n;
  const exact = most(0n, year.salary - standard - professional - claimed + year.otherIncome - loss);
  const income = explain.add(
    "TAX_INCOME",
    "Income that is taxed",
    `Salary ${showRupees(year.salary)} - standard deduction ${showRupees(standard)} - professional tax ${showRupees(professional)} - claims ${showRupees(claimed)} + other income ${showRupees(year.otherIncome)} - house loss ${showRupees(loss)}, rounded.`,
    round(fraction(exact), v.incomeRounding),
    [rule]
  );

  const slabs = slabsFor(rule, year.age, year.resident);
  const bySlabs = taxBySlabs(slabs, income);
  const parts = slabs.flatMap((s, i) => {
    const to = i + 1 < slabs.length ? least(income, rupees(slabs[i + 1].from)) : income;
    return to > rupees(s.from) ? [`${s.percent}% of ${showRupees(to - rupees(s.from))}`] : [];
  });
  explain.add("TAX_BY_SLABS", "Tax by slabs", parts.join(" + ") || "No income.", round(bySlabs, CENT), [rule]);
  const rebate = rebateOn(rule, income, bySlabs, year.resident);
  const eased = v.rebate.easesAboveLimit ? ", and eased just above it" : "";
  explain.add("TAX_REBATE", "Rebate", year.resident ? `For an income up to ${v.rebate.incomeLimit}, at most ${v.rebate.most}${eased}.` : "Residents only.", round(rebate, CENT), [rule]);
  const afterRebate = subtract(bySlabs, rebate);
  const surcharge = surchargeOn(rule, slabs, income, afterRebate);
  const step = surchargeStep(rule, income);
  explain.add("TAX_SURCHARGE", "Surcharge", step ? `${step.percent}% above ${step.above}, held down just above the step.` : "The income is below the first step.", round(surcharge, CENT), [rule]);
  const withSurcharge = add(afterRebate, surcharge);
  const cess = multiply(withSurcharge, percent(v.cessPercent));
  explain.add("TAX_CESS", "Health and education cess", `${v.cessPercent}% of ${showValue(withSurcharge)}.`, round(cess, CENT), [rule]);
  const tax = explain.add("TAX_FOR_YEAR", "Tax for the year", `${showValue(withSurcharge)} + ${showValue(cess)}, rounded.`, round(add(withSurcharge, cess), v.taxRounding), [rule]);
  return { income, bySlabs: round(bySlabs, CENT), rebate: round(rebate, CENT), surcharge: round(surcharge, CENT), cess: round(cess, CENT), tax };
}

export interface MonthShareInput {
  /** Tax for the year. */
  tax: Paise;
  /** Deducted before this month: by this employer, an earlier one and others. */
  deducted: Paise;
  /** Months that still come after this one. */
  monthsAhead: number;
  /** Salary up to and with this month, and for the whole year: used by the average rate. */
  salaryToDate: Paise;
  salaryOfYear: Paise;
  /** The pay left after the other deductions the law requires. More is never taken: the rest waits for later months. */
  atMost: Paise;
}

/**
 * An earlier employer may have deducted paise, and the approved rounding of a month can be whole rupees. The last month then takes the rest
 * as that rounding says, and what remains, never more than half its unit, is named and not taken: another amount would break the entry.
 */
function leftOver(rule: TaxRule, { tax, deducted, monthsAhead }: MonthShareInput, due: Paise): string {
  const gap = tax - deducted - due;
  if (monthsAhead > 0 || tax < deducted || gap === 0n) return "";
  return ` The approved rounding (${rule.values.monthlyRounding.unit}) leaves the year ${showRupees(gap < 0n ? -gap : gap)} ${gap > 0n ? "short" : "over"}: that belongs in the tax return.`;
}

/** The part of the year's tax for this month. Never below zero: tax deducted too much comes back with the tax return or in later months. */
export function taxForMonth(rule: TaxRule, input: MonthShareInput, explain: Explanation): { taken: Paise; notTaken: Paise } {
  const { tax, deducted, monthsAhead, salaryToDate, salaryOfYear, atMost } = input;
  requireInput(deducted >= 0n && atMost >= 0n && monthsAhead >= 0 && salaryToDate <= salaryOfYear, "The figures for this month's tax are not complete.");
  const byRate = rule.values.monthlyMethod === "AVERAGE_RATE" && monthsAhead > 0 && salaryOfYear > 0n;
  const share = byRate ? subtract(multiply(fraction(tax), divide(fraction(salaryToDate), fraction(salaryOfYear))), fraction(deducted)) : fraction(tax - deducted, BigInt(monthsAhead + 1));
  const how = byRate
    ? `Tax of the year ${showRupees(tax)} x salary so far ${showRupees(salaryToDate)} / salary of the year ${showRupees(salaryOfYear)}, less ${showRupees(deducted)} deducted before.`
    : `Tax of the year ${showRupees(tax)} less ${showRupees(deducted)} deducted before, shared by ${monthsAhead + 1} months.`;
  const due = atLeastZero(round(share, rule.values.monthlyRounding));
  const taken = due <= atMost ? due : round(fraction(atMost), { unit: rule.values.monthlyRounding.unit, mode: "DOWN" });
  const more = tax < deducted ? " More was deducted than is due, so nothing is deducted now." : "";
  const less = taken < due ? ` ${showRupees(due)} is due, but only ${showRupees(atMost)} of pay is left after the other deductions the law requires.` : "";
  explain.add("INCOME_TAX", "Income tax", `${how}${more}${less}${leftOver(rule, input, due)}`, taken, [rule]);
  return { taken, notTaken: due - taken };
}
