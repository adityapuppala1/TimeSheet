/**
 * Where the run reads what a person's benefits add to or take from the pay: the approved lines of these people and this month, from the
 * Benefits module (hr-benefits/payroll.ts). While that module is off there are none. What the company pays to the insurer is not pay and
 * stays out.
 *
 *   allowance   an amount the company pays with the salary. The set-up must hold an approved pay part named BENEFIT_ALLOWANCE_PART.
 *   employee    the person's own share, agreed in writing when they chose the plan. A recovery within the limit for deductions.
 */
import type { HrBenefitPayrollLine } from "@timesheet/shared";
import { amountsFor } from "../hr-benefits/payroll.js";

export const BENEFIT_ALLOWANCE_PART = "Benefit allowance";
export interface BenefitAmount {
  /** Stable for the enrolment: a share that didn't fit is carried forward under it. */
  id: string;
  label: string;
  /** Anything but INR refuses the person: a salary is in rupees, and no amount is changed into them here. */
  currency: string;
  /** Text like "500.00", or null. */
  allowance: string | null;
  employee: string | null;
}
export type BenefitAmounts = (userIds: readonly string[], month: string) => Promise<ReadonlyMap<string, readonly BenefitAmount[]>>;

const some = (amount: string) => (Number(amount) === 0 ? null : amount);
/** Pure: the lines that change the pay. One that only the company pays for doesn't. */
export const benefitLines = (lines: readonly HrBenefitPayrollLine[]): BenefitAmount[] =>
  lines.map((l) => ({ id: l.enrolmentId, label: l.plan, currency: l.currency, allowance: some(l.allowance), employee: some(l.employee) })).filter((b) => b.allowance !== null || b.employee !== null);

const fromBenefits: BenefitAmounts = async (userIds, month) => new Map([...(await amountsFor(userIds, month))].map(([userId, lines]) => [userId, benefitLines(lines)]));
let source: BenefitAmounts = fromBenefits;
export const benefitAmounts: BenefitAmounts = (userIds, month) => source(userIds, month);
/** For tests. Null puts the Benefits module back. */
export function setBenefitAmounts(next: BenefitAmounts | null): void {
  source = next ?? fromBenefits;
}
