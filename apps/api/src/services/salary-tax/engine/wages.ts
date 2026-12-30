/**
 * "Wages" in the sense of the labour codes, worked out from the parts of somebody's pay.
 *
 * Basic pay, dearness allowance and retaining allowance always count. The payments the law lists as excluded don't, but only up to a
 * share of all remuneration: what lies above that share is ADDED BACK. Nothing forces basic pay up to half.
 *
 * Two uses, one method: PF, ESI and gratuity need SOCIAL_SECURITY; the limit for deductions needs PAYMENT, where conveyance, house rent,
 * awards and overtime count as wages (second proviso).
 *
 * Which class a pay component belongs to is a decision for the payroll professional, stored with the component. Nothing is guessed
 * from its name.
 */
import { requireInput } from "./errors.js";
import type { Explanation } from "./explain.js";
import { atLeastZero, fraction, least, multiply, percent, round, showRupees, sum, type Paise } from "./money.js";
import type { RuleEntry } from "./rule-book.js";

export const WAGE_CLASSES = [
  "BASIC",
  "DEARNESS",
  "RETAINING",
  /** Other remuneration that counts as wages. */
  "COUNTED",
  /** The excluded payments, with the letter of the clause. */
  "BONUS_BY_LAW", // (a)
  "AMENITY", // (b)
  "CONVEYANCE", // (d)
  "SPECIAL_EXPENSES", // (e)
  "HOUSE_RENT", // (f)
  "AWARD", // (g)
  "OVERTIME", // (h)
  "COMMISSION", // (i)
  /** Gratuity, retrenchment pay and other payments on leaving, (j) and (k): never wages and never in the comparison. */
  "EXIT_PAYMENT",
  "IN_KIND",
  /** Not remuneration in this sense at all, for example the repayment of an expense. */
  "OUTSIDE"
] as const;
export type WageClass = (typeof WAGE_CLASSES)[number];

const ALWAYS: ReadonlySet<WageClass> = new Set(["BASIC", "DEARNESS", "RETAINING", "COUNTED"]);
const FOR_PAYMENT: ReadonlySet<WageClass> = new Set(["CONVEYANCE", "HOUSE_RENT", "AWARD", "OVERTIME"]);
const APART: ReadonlySet<WageClass> = new Set(["EXIT_PAYMENT", "OUTSIDE", "IN_KIND"]);

export interface WagePart {
  wageClass: WageClass;
  amount: Paise;
}
export type WagePurpose = "SOCIAL_SECURITY" | "PAYMENT";

export interface WageInput {
  parts: readonly WagePart[];
  purpose: WagePurpose;
  rule: RuleEntry<"WAGE_DEFINITION">;
  /** The employer's own PF contribution, when the rule counts it among the excluded payments. */
  employerPf?: Paise;
}

/** `code` and `label` name the line in the explanation; without an explanation the figure is an intermediate one. */
export function wagesOf({ parts, purpose, rule, employerPf }: WageInput, explain?: { to: Explanation; code: string; label: string }): Paise {
  const { values } = rule;
  requireInput(!values.employerPfCounts || employerPf !== undefined, "The rule for wages counts the employer's PF contribution, but it was not given.");
  const counts = (c: WageClass) => ALWAYS.has(c) || (purpose === "PAYMENT" && FOR_PAYMENT.has(c));
  const of = (test: (c: WageClass) => boolean) => sum(parts.filter((p) => test(p.wageClass)).map((p) => p.amount));

  const counted = of(counts);
  const excluded = of((c) => !counts(c) && !APART.has(c)) + (values.employerPfCounts ? (employerPf ?? 0n) : 0n);
  const all = counted + excluded;
  const limit = round(multiply(fraction(all), percent(values.exclusionLimitPercent)), values.rounding);
  const addedBack = atLeastZero(excluded - limit);
  const inKind = of((c) => c === "IN_KIND");
  const inKindCounted = least(inKind, round(multiply(fraction(counted + addedBack), percent(values.inKindLimitPercent)), values.rounding));
  const wages = counted + addedBack + inKindCounted;

  if (explain) {
    const steps = [
      `Counted pay ${showRupees(counted)}. Excluded payments ${showRupees(excluded)} of ${showRupees(all)} in all.`,
      `${values.exclusionLimitPercent}% of all is ${showRupees(limit)}, so ${showRupees(addedBack)} is added back.`
    ];
    if (inKind > 0n) steps.push(`Pay in kind ${showRupees(inKind)}, of which ${showRupees(inKindCounted)} counts.`);
    explain.to.add(explain.code, explain.label, steps.join(" "), wages, [rule]);
  }
  return wages;
}
