/** What the anonymiser and Download my data do with somebody's expense claims (programme phase 7 D32). */
import type { Prisma } from "@prisma/client";
import { HR_EXPENSE_STATUS_LABELS, type HrExpenseStatus } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { openHrText } from "../hr-support/seal.js";
import { projectNames } from "./claim-views.js";
import { moneyOrNull, moneyText } from "./money.js";
import { getHrExpenseSettings, hrExpenseCategoryNamed } from "./settings.js";

type Tx = Prisma.TransactionClient;

export const expenseEraseItems = async (db: Tx, userId: string): Promise<string[]> => (await db.hrExpenseClaim.findMany({ where: { personId: userId, erasedAt: null }, select: { id: true } })).map((c) => c.id);

/**
 * Whether a claim of theirs still waits for a decision or for its money. Erasing takes the receipts and the notes, so a claim that is not
 * finished could not be decided any more, and an approved one would be paid without anything that says what for.
 */
export const hasOpenExpenseClaim = async (db: Tx, userId: string): Promise<boolean> => (await db.hrExpenseClaim.count({ where: { personId: userId, status: { in: ["PENDING", "APPROVED"] } } })) > 0;

/** Titles, notes, reasons, comments and receipts go. Amounts, dates, categories and projects stay for the books. */
export async function eraseExpensesTx(tx: Tx, ids: readonly string[], erasedText: string, now: Date): Promise<void> {
  const claimId = { in: [...ids] };
  // The claims first: the lock order of access.ts.
  await tx.hrExpenseClaim.updateMany({ where: { id: claimId }, data: { title: erasedText, returnNote: null, erasedAt: now, version: { increment: 1 } } });
  await tx.hrExpenseLine.updateMany({ where: { claimId }, data: { note: erasedText, reason: "" } });
  await tx.hrExpenseReceipt.updateMany({ where: { claimId, shreddedAt: null }, data: { nameEnc: null, sourceSha256: null, sha256: null, dataKeyEnc: null, shreddedAt: now } });
  const requests = await tx.hrApprovalRequest.findMany({ where: { kind: "EXPENSE", subjectId: claimId }, select: { id: true } });
  await tx.hrApprovalStep.updateMany({ where: { requestId: { in: requests.map((r) => r.id) } }, data: { note: null } });
}

export const EXPENSE_EXPORT_KEYS = ["code", "title", "project", "status", "currency", "total", "sentOn", "approvedOn", "paidOn", "sentBackNote"] as const;
export const EXPENSE_LINE_EXPORT_KEYS = ["claim", "date", "category", "amount", "currency", "converted", "units", "note", "reason", "billable", "receipts"] as const;
type ExportRow<K extends string> = Record<K, string | boolean | null>;

const day = (at: Date | null) => at?.toISOString().slice(0, 10) ?? null;

/** Every claim of theirs, whoever reads the file: hr:view may open them all, and HR's edition needs it. */
export async function expensesForExport(userId: string): Promise<{ claims: ExportRow<(typeof EXPENSE_EXPORT_KEYS)[number]>[]; lines: ExportRow<(typeof EXPENSE_LINE_EXPORT_KEYS)[number]>[] }> {
  const claims = await prisma.hrExpenseClaim.findMany({ where: { personId: userId, erasedAt: null }, orderBy: { createdAt: "asc" } });
  if (claims.length === 0) return { claims: [], lines: [] };
  const claimId = { in: claims.map((c) => c.id) };
  const [settings, projects, lines, receipts] = await Promise.all([
    getHrExpenseSettings(),
    projectNames(claims.map((c) => c.projectId)),
    prisma.hrExpenseLine.findMany({ where: { claimId }, orderBy: [{ claimId: "asc" }, { seq: "asc" }] }),
    prisma.hrExpenseReceipt.findMany({ where: { claimId, shreddedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true, claimId: true, lineId: true, nameEnc: true } })
  ]);
  const claimOf = new Map(claims.map((c) => [c.id, c]));
  return {
    claims: claims.map((c) => ({
      code: c.code,
      title: c.title,
      project: c.projectId === null ? null : (projects.get(c.projectId)?.name ?? null),
      status: HR_EXPENSE_STATUS_LABELS[c.status as HrExpenseStatus],
      currency: c.currency,
      total: moneyOrNull(c.total, c.currency),
      sentOn: day(c.submittedAt),
      approvedOn: day(c.approvedAt),
      paidOn: day(c.paidAt),
      sentBackNote: c.returnNote
    })),
    lines: lines.map((l) => {
      const claim = claimOf.get(l.claimId)!;
      const names = receipts.filter((r) => r.claimId === l.claimId && r.lineId === l.lineId).map((r) => openHrText("HrReceiptFile", r.id, "name", r.nameEnc) ?? "file");
      return {
        claim: claim.code,
        date: day(l.date),
        category: hrExpenseCategoryNamed(settings, l.categoryId).name,
        amount: moneyText(l.amount, l.currency),
        currency: l.currency,
        converted: moneyOrNull(l.converted, claim.currency),
        units: l.units?.toString() ?? null,
        note: l.note || null,
        reason: l.reason || null,
        billable: l.billable,
        receipts: names.join("; ") || null
      };
    })
  };
}
