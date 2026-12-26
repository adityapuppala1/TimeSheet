/** Expense numbers (programme phase 7), per currency: amounts of two currencies are never added. For hr:view and the payers. */
import { Prisma } from "@prisma/client";
import type { HrExpenseNumbers, HrNamed } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrPeriodOf } from "../hr-helpdesk/case-numbers.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { addDaysKey } from "../leave-calc.js";
import { claimForbidden, claimViewerOf, HR_EXPENSE_ACCEPTED } from "./access.js";
import { projectNames } from "./claim-views.js";
import { MoneyGroups, moneyText, sumText } from "./money.js";
import { getHrExpenseSettings, hrExpenseCategoryNamed } from "./settings.js";

interface SumLine {
  categoryId: string;
  converted: Prisma.Decimal;
  currency: string;
  projectId: string | null;
  personId: string;
}
/** The accepted lines of the period and nothing older: index on the line's date, then each line's claim by its id. */
const linesOf = ({ from, to }: { from: string; to?: string }) => {
  const until = to === undefined ? Prisma.empty : Prisma.sql`AND l.date <= ${to}`;
  return prisma.$queryRaw<SumLine[]>`
    SELECT l.categoryId, l.converted, c.currency, c.projectId, c.personId
    FROM HrExpenseLine l JOIN HrExpenseClaim c ON c.id = l.claimId
    WHERE l.date >= ${from} ${until} AND l.converted IS NOT NULL AND c.status IN (${Prisma.join([...HR_EXPENSE_ACCEPTED])})`;
};

type Sums = Pick<HrExpenseNumbers, "byCategory" | "byProject" | "byDepartment">;

/** Approved and paid lines dated in the period ("YYYY-MM-DD", both included; no end: until now). Also the expenses report (programme phase 9). */
export async function getHrExpenseSums(actor: HrHiringActor, period: { from: string; to?: string }): Promise<Sums> {
  const settings = await getHrExpenseSettings();
  const { seesAll, pays } = await claimViewerOf(actor, settings);
  if (!seesAll && !pays) throw claimForbidden();
  const lines = await linesOf(period);
  const [projects, people] = await Promise.all([
    projectNames([...new Set(lines.map((l) => l.projectId))]),
    prisma.user.findMany({ where: { id: { in: [...new Set(lines.map((l) => l.personId))] } }, select: { id: true, department: true } })
  ]);
  const departmentOf = new Map(people.map((p) => [p.id, p.department?.trim() || null]));

  const byCategory = new MoneyGroups<HrNamed>();
  const byProject = new MoneyGroups<HrNamed | null>();
  const byDepartment = new MoneyGroups<string | null>();
  for (const line of lines) {
    const amount = moneyText(line.converted, line.currency);
    const department = departmentOf.get(line.personId) ?? null;
    byCategory.add(line.categoryId, hrExpenseCategoryNamed(settings, line.categoryId), line.currency, amount);
    byProject.add(line.projectId ?? "", projects.get(line.projectId ?? "") ?? null, line.currency, amount);
    byDepartment.add(department ?? "", department, line.currency, amount);
  }
  return {
    byCategory: byCategory.list().map((s) => ({ category: s.key, currency: s.currency, amount: sumText(s) })),
    byProject: byProject.list().map((s) => ({ project: s.key, currency: s.currency, amount: sumText(s) })),
    byDepartment: byDepartment.list().map((s) => ({ department: s.key, currency: s.currency, amount: sumText(s) }))
  };
}

export async function getHrExpenseNumbers(actor: HrHiringActor, query: unknown): Promise<HrExpenseNumbers> {
  const days = hrPeriodOf(query);
  const sums = await getHrExpenseSums(actor, { from: addDaysKey(hrChecklistToday(), 1 - days) });
  const [waiting, toPay] = await Promise.all([
    prisma.hrExpenseClaim.count({ where: { status: "PENDING" } }),
    prisma.hrExpenseClaim.findMany({ where: { status: "APPROVED", total: { not: null } }, select: { currency: true, total: true } })
  ]);
  const approved = new MoneyGroups<null>();
  for (const c of toPay) if (c.total) approved.add("", null, c.currency, moneyText(c.total, c.currency));
  return { days, waiting, approvedNotPaid: approved.list().map((s) => ({ currency: s.currency, amount: sumText(s), claims: s.claims })), ...sums };
}
