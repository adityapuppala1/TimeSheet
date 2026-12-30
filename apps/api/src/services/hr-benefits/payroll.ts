/**
 * Benefits for payroll. `approvedBenefitAmounts` (one person) and `amountsFor` (many) are what a pay engine calls: they read, decide nothing and check no
 * permission, so their caller must have done that. What an employee pays, what the company pays and an allowance stay apart, and nothing
 * here says how any of them is taxed.
 *
 * WHICH MONTH: the cover in force on the last day of the month, or on the last working day of somebody who left in it (as pay is read,
 * hr-pay/export-columns.ts). A whole month each time, so a change inside a month never counts twice: of two covers of one kind, the one
 * that began last.
 */
import { HR_PAYROLL_BENEFIT_HEADS, hrSumMoney, permissions, type HrBenefitKind, type HrBenefitPayrollLine } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { amountsOf, benefitState, dateOf, earlier, lastDayOf, type HrBenefitActor, type Tx } from "./core.js";
import { inForceOn, leftOnOf } from "./rules.js";

/** By person, for a whole month of people at once. Nobody has a line while the module is off. */
export async function amountsFor(userIds: readonly string[], month: string): Promise<Map<string, HrBenefitPayrollLine[]>> {
  const out = new Map<string, HrBenefitPayrollLine[]>();
  if (userIds.length === 0 || !(await isHrmsModuleOn("benefits"))) return out;
  const last = lastDayOf(month);
  const [rows, users] = await Promise.all([
    prisma.hrBenefitEnrolment.findMany({ where: { userId: { in: [...userIds] }, status: "APPROVED", choice: "ENROL", startsOn: { lte: dateOf(last) } }, orderBy: [{ slot: "asc" }, { startsOn: "desc" }, { id: "asc" }] }),
    prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, lastWorkingDate: true } })
  ]);
  const plans = new Map((await prisma.hrBenefitPlan.findMany({ where: { id: { in: rows.flatMap((r) => r.planId ?? []) } }, select: { id: true, name: true, kind: true } })).map((p) => [p.id, p]));
  const leaves = new Map(users.map((u) => [u.id, u.lastWorkingDate]));
  const taken = new Set<string>();
  for (const r of rows) {
    const left = leaves.get(r.userId) ?? null;
    // Somebody who left before this month has nothing in it.
    const day = earlier(last, leftOnOf(r, left))!;
    const [plan, amounts] = [plans.get(r.planId ?? ""), amountsOf(r)];
    if (!plan || !amounts || day.slice(0, 7) !== month || !inForceOn(r, left, day)) continue;
    const once = `${r.userId}|${r.slot}`;
    if (taken.has(once)) continue;
    taken.add(once);
    out.set(r.userId, [...(out.get(r.userId) ?? []), { enrolmentId: r.id, planId: plan.id, plan: plan.name, kind: plan.kind as HrBenefitKind, ...amounts }]);
  }
  return out;
}

/** The approved deductions, company shares and allowances of one person in one month ("YYYY-MM"), one line per kind of cover. */
export const approvedBenefitAmounts = async (userId: string, month: string): Promise<HrBenefitPayrollLine[]> => (await amountsFor([userId], month)).get(userId) ?? [];

/* ---------- The existing payroll export ---------- */

export async function assertBenefitExportAllowed(actor: Pick<HrBenefitActor, "permissions">): Promise<void> {
  const refuse = (why: string) => new AppError(403, why, { code: "HR_PAYROLL_BENEFITS_FORBIDDEN" });
  if (!(await isHrmsModuleOn("benefits"))) throw refuse("Benefits are switched off.");
  if (!actor.permissions.includes(permissions.HR_BENEFITS)) throw refuse("You need access to benefits to export them.");
}
/** Pure: one row's cells. Amounts of two currencies are never added. */
export function benefitCells(lines: readonly HrBenefitPayrollLine[], name: string): string[] {
  const [first] = lines;
  if (!first) return HR_PAYROLL_BENEFIT_HEADS.map(() => "");
  if (lines.some((l) => l.currency !== first.currency)) throw benefitState(`${name} has benefits in two currencies, so they do not fit one column. Export without benefits.`, "HR_PAYROLL_BENEFIT_CURRENCIES");
  const sum = (key: "employee" | "employer" | "allowance") => hrSumMoney(lines.map((l) => l[key]), first.currency);
  return [first.currency, sum("employee"), sum("employer"), sum("allowance")];
}
export async function benefitColumnsFor(month: string, userIds: readonly string[]): Promise<{ heads: readonly string[]; cellsOf: (userId: string) => string[] }> {
  const amounts = await amountsFor(userIds, month);
  const names = new Map((await prisma.user.findMany({ where: { id: { in: [...amounts.keys()] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return { heads: HR_PAYROLL_BENEFIT_HEADS, cellsOf: (userId) => benefitCells(amounts.get(userId) ?? [], names.get(userId) ?? "Somebody") };
}

/** The payroll months from `day` on that are locked, or that were when the choice was approved. An approval changes none of them. */
export async function lockedMonthsFrom(db: Tx, day: string, approvedAt: Date | null): Promise<string[]> {
  const rows = await db.payrollMonthLock.findMany({ where: { month: { gte: day.slice(0, 7) }, status: "LOCKED", version: { gte: 1 }, ...(approvedAt === null ? {} : { lockedAt: { lt: approvedAt } }) }, orderBy: { month: "asc" }, select: { month: true } });
  return rows.map((r) => r.month);
}
