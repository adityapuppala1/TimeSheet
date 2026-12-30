/** The least charge of the provident fund for the whole company, beside the approved figures of a month and never inside them. */
import { HR_SALARY_FUND_CHARGE_TEXT, hrSalaryFundChargeQuerySchema, type HrSalaryFundCharge } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { adminShortfall, lastDay, openRuleBook, PayrollStop } from "../salary-tax/engine/index.js";
import { isSalaryApprovedByProfessional, loadLegalRules } from "../salary-tax/platform.js";
import { requireRight } from "./access.js";
import { amountText, salaryState, type SalaryActor } from "./core.js";
import { approvedRunsOf, openApprovedRun } from "./outputs.js";
import { standingOfRuns } from "./run-views.js";

/** Of the approved rule on the last day of the month. */
async function shortOf(month: string, charges: bigint): Promise<{ shortfall: bigint; rule: NonNullable<HrSalaryFundCharge["rule"]> }> {
  try {
    const book = openRuleBook(await loadLegalRules());
    const { id, source } = book.parts("PROVIDENT_FUND", "IN", lastDay(month), lastDay(month))[0].entry;
    return { shortfall: adminShortfall(book, month, charges), rule: { id, title: source.title, reference: source.reference } };
  } catch (error) {
    if (error instanceof PayrollStop) throw salaryState(error.message);
    throw error;
  }
}

export async function getSalaryFundCharge(actor: SalaryActor, raw: unknown): Promise<HrSalaryFundCharge> {
  await requireRight(actor, "prepare", "approve", "view", "files");
  const { month } = hrSalaryFundChargeQuerySchema.parse(raw);
  const runs = await approvedRunsOf(prisma, [month]);
  // Before that somebody's charge can still be missing.
  if (!runs.some((r) => r.kind === "MONTH")) throw salaryState(`The salary run of ${payrollMonthLabel(month)} is not approved yet.`);
  let [members, charges] = [0, 0n];
  for (const run of runs) {
    for (const { input, result } of (await openApprovedRun(run)).people) {
      const { memberFrom } = input.providentFund;
      if (!input.afterLeaving && memberFrom !== null && memberFrom <= lastDay(month)) members += 1;
      charges += result.employerCosts.filter((c) => c.code === "PF_ADMIN").reduce((t, c) => t + c.amount, 0n);
    }
  }
  const { shortfall, rule } = await shortOf(month, charges);
  return { month, members, charges: amountText(charges), shortfall: members === 0 ? null : amountText(shortfall), rule, text: HR_SALARY_FUND_CHARGE_TEXT, ...standingOfRuns(runs, await isSalaryApprovedByProfessional()) };
}
