/**
 * Both regimes on the person's own figures, with every step of the sum. It says which taxes come out and nothing about which to choose.
 *
 * It rests on salary (the approved months and the agreed pay), so it follows the switch of "My salary": off, and it isn't there. The
 * calculation is the same as a run's, for the next month of the tax year that isn't approved, and nothing is stored.
 */
import { HR_SALARY_TAX_NO_ADVICE, HR_SALARY_TAX_REGIME_LABELS, hrSalaryTaxRegimes, hrSalaryTaxYearSchema, type HrSalaryTaxCompare, type HrSalaryTaxRegime, type HrSalaryTaxSide } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { calculateMonth, PayrollStop, rupees, type MonthResult, type RuleBook } from "../salary-tax/engine/index.js";
import { isSalaryApprovedByProfessional, notCheckedText } from "../salary-tax/platform.js";
import { requireOwnResults } from "./access.js";
import { amountText, salaryAudit, salaryState, type SalaryActor } from "./core.js";
import { gatherEstimate, MonthStop } from "./gather.js";
import { rulesOfYear } from "./my-tax.js";
import { nextSalaryMonth } from "./setup.js";
import { loadTaxCalendar } from "./tax-calendar.js";
import { claimLabel, claimRule, currentTaxYear, isConfirmedOnly, jobsOf, loadTaxDays, loadTaxRecords, onlyProvenIn, type TaxRecord, type TaxRules } from "./tax-record.js";
import { daysInWords } from "./words.js";

const ASK_HR = "This can't be worked out with what is recorded now. Ask HR.";
/** What the person can do something about. Everything else is the company's set-up, and its words are not for them. */
const OWN_PROBLEMS: Readonly<Record<string, string>> = {
  NO_PAN: "HR has no PAN of you, and tax without a PAN is not supported. Add it to your profile or ask HR.",
  NO_BIRTH_DATE: "The tax depends on your age, and HR doesn't have your date of birth."
};
const NOT_YET = "The company's salary set-up isn't finished for this tax year, so nothing can be compared yet. Ask HR.";

export const isTaxStep = (code: string) => code === "TAX_SALARY" || code === "TAX_STANDARD_DEDUCTION" || code === "TAX_INCOME" || code === "TAX_BY_SLABS" || code === "TAX_REBATE" || code === "TAX_SURCHARGE" || code === "TAX_CESS" || code === "TAX_FOR_YEAR" || code.startsWith("TAX_CLAIM_");
const sideOf = (regime: HrSalaryTaxRegime, r: MonthResult): HrSalaryTaxSide => ({
  regime,
  problem: null,
  steps: r.explanation.filter((e) => isTaxStep(e.code)).map((e) => ({ code: e.code, label: e.label, amount: amountText(e.amount), how: daysInWords(e.how) })),
  tax: amountText(r.yearTax.tax)
});
/** What was declared and the sums leave out or count in a way that isn't obvious: one line each. */
function alsoSaid(record: TaxRecord | null, rules: TaxRules): string[] {
  if (record === null) return [];
  const unconfirmed = [...new Set(record.claims.filter((c) => c.details.accepted === null && isConfirmedOnly(rules, c.details.code)).map((c) => claimLabel(rules, c.details.code)))];
  return [
    ...(unconfirmed.length > 0 ? [`Not in it: ${unconfirmed.join(", ")}, because HR hasn't entered a confirmed amount yet.`] : []),
    ...(jobsOf(record).some((job) => rupees(job.details.taxable) > 0n) ? [`"So far" in the salary includes what your earlier employer paid you.`] : [])
  ];
}
const without = (regime: HrSalaryTaxRegime, problem: string): HrSalaryTaxSide => ({ regime, problem, steps: [], tax: null });

function sideFor(regime: HrSalaryTaxRegime, rules: TaxRules, record: TaxRecord | null, estimate: { book: RuleBook; inputFor: Awaited<ReturnType<typeof gatherEstimate>>["inputFor"] }): HrSalaryTaxSide {
  const name = HR_SALARY_TAX_REGIME_LABELS[regime].toLowerCase();
  if (rules[regime] === null) return without(regime, `The rules of the ${name} are not approved for this tax year yet.`);
  const unknown = [...new Set((record?.claims ?? []).map((c) => c.details.code))].filter((code) => claimRule(rules[regime], code) === null);
  // Rules that do say a claim doesn't count name it as not allowed, and its step says so. Without a word it isn't known.
  if (unknown.length > 0) return without(regime, `It isn't known whether this counts in the ${name}, because its approved rules don't name it: ${unknown.map((c) => claimLabel(rules, c)).join(", ")}.`);
  const input = estimate.inputFor(regime);
  if ("text" in input) return without(regime, OWN_PROBLEMS[input.code] ?? ASK_HR);
  try {
    return sideOf(regime, calculateMonth(estimate.book, input));
  } catch (error) {
    if (error instanceof PayrollStop) return without(regime, ASK_HR);
    throw error;
  }
}

export async function compareTaxRegimes(actor: SalaryActor, asked?: string): Promise<HrSalaryTaxCompare> {
  await requireOwnResults(actor);
  const year = asked === undefined ? currentTaxYear() : hrSalaryTaxYearSchema.parse(asked);
  if (year !== currentTaxYear()) throw salaryState("Only this tax year can be compared.");
  const days = await loadTaxDays(prisma, year);
  if (days === null) throw salaryState("Your company has not opened tax declarations.");
  const joined = (await prisma.user.findUnique({ where: { id: actor.id }, select: { joinDate: true } }))?.joinDate?.toISOString().slice(0, 7) ?? year;
  const calendar = await loadTaxCalendar();
  const { first, last } = calendar.span(year);
  const month = [await nextSalaryMonth(), first, joined].sort((a, b) => a.localeCompare(b)).at(-1)!;
  if (month > last) throw salaryState("Every salary of this tax year is approved, so there is nothing left to compare.");
  const [record = null] = await loadTaxRecords(prisma, { userId: actor.id, taxYear: year });
  const [rules, approved] = [await rulesOfYear(year), await isSalaryApprovedByProfessional()];
  const estimate = await gatherEstimate(prisma, actor.id, month, record).catch((error: unknown) => {
    if (error instanceof MonthStop) throw salaryState(NOT_YET);
    throw error;
  });
  await salaryAudit(prisma, actor, "own_tax_compared", "HrSalaryDeclaration", record?.id ?? "own", { subjectUserId: actor.id, year });
  return {
    year,
    notChecked: notCheckedText(approved),
    noAdvice: HR_SALARY_TAX_NO_ADVICE,
    basis: [
      `Your approved salary of this tax year so far, and your agreed pay as it is today for every month from ${payrollMonthLabel(month)}.`,
      onlyProvenIn(month, days, calendar) ? "Of your claims, only what HR has accepted." : "Your claims as you declared them. What HR has decided counts as decided.",
      "Not in it: unpaid days, payments made once, a change of your pay later, and income from anywhere else.",
      ...alsoSaid(record, rules)
    ],
    sides: hrSalaryTaxRegimes.map((regime) => sideFor(regime, rules, record, estimate))
  };
}
