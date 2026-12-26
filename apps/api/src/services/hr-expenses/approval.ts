/** Expense claims on the approval engine (programme phase 7 D25): what hr-approval-requests/subjects.ts needs of them. */
import type { Prisma } from "@prisma/client";
import { moneyOrNull } from "./money.js";

type Tx = Prisma.TransactionClient;

export async function lockHrExpenseClaim(tx: Tx, id: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM \`HrExpenseClaim\` WHERE id = ${id} FOR UPDATE`;
}

/** The claim's own status once its request ended. The claim is locked, and cannot change while its request is PENDING. */
export async function settleHrExpenseApproval(tx: Tx, id: string, end: "APPROVED" | "REJECTED" | "WITHDRAWN"): Promise<void> {
  const status = { APPROVED: "APPROVED", REJECTED: "REJECTED", WITHDRAWN: "DRAFT" }[end];
  const at = { APPROVED: { approvedAt: new Date() }, REJECTED: {}, WITHDRAWN: { submittedAt: null } }[end];
  await tx.hrExpenseClaim.update({ where: { id }, data: { status, ...at, version: { increment: 1 } }, select: { id: true } });
}

export async function describeHrExpenses(db: Tx, ids: string[]) {
  const rows = await db.hrExpenseClaim.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, title: true, personId: true, currency: true, total: true } });
  const people = await db.user.findMany({ where: { id: { in: rows.map((r) => r.personId) } }, select: { id: true, department: true } });
  return new Map(
    rows.map((r) => {
      const value = moneyOrNull(r.total, r.currency);
      const facts = { code: r.code, title: r.title, department: people.find((p) => p.id === r.personId)?.department ?? null, openings: 0, amount: value === null ? null : { currency: r.currency, value } };
      return [r.id, facts];
    })
  );
}
