/** Expense claims as the API shows them (programme phase 7 D24, D26). */
import type { Prisma } from "@prisma/client";
import {
  HR_EXPENSE_PAGE_SIZE,
  hrExpenseScopes,
  hrExpenseStatuses,
  type HrExpenseClaimView,
  type HrExpenseList,
  type HrExpenseRow,
  type HrExpenseScope,
  type HrExpenseSettingsInput,
  type HrExpenseStatus,
  type HrNamed,
  type HrReceiptView
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { latestHrApproval } from "../hr-approval-requests/views.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { openHrText } from "../hr-support/seal.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { claimForbidden, claimViewerOf, HR_EXPENSE_ACCEPTED, isEditable, loadClaimFor, type ClaimViewer, type HrExpenseClaimRecord } from "./access.js";
import { checksOf, loadClaimParts, totalsOf } from "./claim-facts.js";
import { moneyOrNull } from "./money.js";
import { getHrExpenseSettings, hrExpenseCategoryNamed } from "./settings.js";

/* ---------- Rows ---------- */

export async function projectNames(ids: Iterable<string | null>): Promise<Map<string, HrNamed>> {
  const wanted = [...new Set(ids)].filter((id): id is string => id !== null);
  if (wanted.length === 0) return new Map();
  return new Map((await prisma.project.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true } })).map((p) => [p.id, p]));
}

/** claim id -> who it waits for now. */
async function waitingOf(claims: readonly HrExpenseClaimRecord[]): Promise<Map<string, string | null>> {
  const pending = claims.filter((c) => c.status === "PENDING").map((c) => c.id);
  if (pending.length === 0) return new Map();
  const requests = await prisma.hrApprovalRequest.findMany({ where: { kind: "EXPENSE", status: "PENDING", subjectId: { in: pending } }, select: { id: true, subjectId: true } });
  const steps = await prisma.hrApprovalStep.findMany({ where: { requestId: { in: requests.map((r) => r.id) }, status: "PENDING" }, select: { requestId: true, personId: true } });
  return new Map(requests.map((r) => [r.subjectId, steps.find((s) => s.requestId === r.id)?.personId ?? null]));
}

export async function expenseRowsOf(claims: readonly HrExpenseClaimRecord[]): Promise<HrExpenseRow[]> {
  if (claims.length === 0) return [];
  const [projects, waiting, counts] = await Promise.all([
    projectNames(claims.map((c) => c.projectId)),
    waitingOf(claims),
    prisma.hrExpenseLine.groupBy({ by: ["claimId"], where: { claimId: { in: claims.map((c) => c.id) } }, _count: { _all: true } })
  ]);
  const people = await loadHrOrgPeople(prisma, [...claims.map((c) => c.personId), ...waiting.values()]);
  return claims.map((c) => ({
    id: c.id,
    code: c.code,
    title: c.title,
    person: hrOrgPersonOf(people, c.personId),
    project: projects.get(c.projectId ?? "") ?? null,
    status: c.status as HrExpenseStatus,
    currency: c.currency,
    total: moneyOrNull(c.total, c.currency),
    lines: counts.find((n) => n.claimId === c.id)?._count._all ?? 0,
    createdAt: c.createdAt.toISOString(),
    submittedAt: c.submittedAt?.toISOString() ?? null,
    waitingFor: hrOrgPersonOf(people, waiting.get(c.id) ?? null)
  }));
}

/* ---------- Lists ---------- */

const listQuery = z.object({
  scope: z.enum(hrExpenseScopes).default("mine"),
  status: z.enum(hrExpenseStatuses).optional(),
  q: z.string().trim().max(120).optional(),
  page: z
    .string()
    .regex(/^[1-9]\d{0,4}$/)
    .optional()
    .transform((p) => (p === undefined ? 1 : parseInt(p, 10)))
});

/** What each scope lists, for someone who may ask for it. */
async function scopeWhere({ actor, seesAll, pays }: ClaimViewer, scope: HrExpenseScope): Promise<Prisma.HrExpenseClaimWhereInput> {
  if (scope === "mine") return { personId: actor.id };
  if (scope === "all") {
    if (!seesAll) throw claimForbidden();
    return {};
  }
  if (!pays) throw claimForbidden();
  // To be paid: approved, and in no batch yet.
  const batched = await prisma.hrExpenseBatchClaim.findMany({ where: { liveKey: { not: null }, batchId: { in: (await prisma.hrExpenseBatch.findMany({ where: { status: "OPEN" }, select: { id: true } })).map((b) => b.id) } }, select: { claimId: true } });
  return { status: { in: [...HR_EXPENSE_ACCEPTED] }, id: { notIn: batched.map((b) => b.claimId) } };
}

export async function listHrExpenses(actor: HrHiringActor, query: unknown): Promise<HrExpenseList> {
  const { scope, status = scope === "pay" ? "APPROVED" : undefined, q, page } = listQuery.parse(query);
  const named = q && scope !== "mine" ? (await prisma.user.findMany({ where: { name: { contains: q } }, select: { id: true }, take: 200 })).map((u) => u.id) : [];
  const where: Prisma.HrExpenseClaimWhereInput = {
    AND: [await scopeWhere(await claimViewerOf(actor), scope), status ? { status } : {}, q ? { OR: [{ code: { contains: q } }, { title: { contains: q } }, { personId: { in: named } }] } : {}]
  };
  const orderBy: Prisma.HrExpenseClaimOrderByWithRelationInput[] = scope === "pay" && status === "APPROVED" ? [{ approvedAt: "asc" }, { id: "asc" }] : [{ createdAt: "desc" }, { id: "desc" }];
  const [total, rows] = await Promise.all([prisma.hrExpenseClaim.count({ where }), prisma.hrExpenseClaim.findMany({ where, orderBy, skip: (page - 1) * HR_EXPENSE_PAGE_SIZE, take: HR_EXPENSE_PAGE_SIZE })]);
  return { items: await expenseRowsOf(rows), total, page };
}

/* ---------- One claim ---------- */

async function receiptViews(claimId: string): Promise<Array<HrReceiptView & { lineId: string }>> {
  const rows = await prisma.hrExpenseReceipt.findMany({ where: { claimId, shreddedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, lineId: true, nameEnc: true, sizeBytes: true, mime: true } });
  return rows.map(({ nameEnc, ...r }) => ({ ...r, name: openHrText("HrReceiptFile", r.id, "name", nameEnc) ?? "file" }));
}

/** The batch that holds it, while that is open or paid. */
export async function liveBatchOf(db: Prisma.TransactionClient, claimId: string) {
  const link = await db.hrExpenseBatchClaim.findUnique({ where: { liveKey: claimId }, select: { batchId: true } });
  return link && db.hrExpenseBatch.findUnique({ where: { id: link.batchId } });
}

const dayOrNull = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

export async function getHrExpense(actor: HrHiringActor, id: string): Promise<HrExpenseClaimView> {
  const settings = await getHrExpenseSettings();
  const viewer = await claimViewerOf(actor, settings);
  return viewOf(viewer, await loadClaimFor(viewer, id), settings);
}

/** For the payer who has just sent it back: with that it has left what payers see, and this shows it once more. */
export async function getHrExpenseAfterReturn(actor: HrHiringActor, id: string): Promise<HrExpenseClaimView> {
  const settings = await getHrExpenseSettings();
  return viewOf(await claimViewerOf(actor, settings), await prisma.hrExpenseClaim.findUniqueOrThrow({ where: { id } }), settings);
}

async function viewOf(viewer: ClaimViewer, row: HrExpenseClaimRecord, settings: HrExpenseSettingsInput): Promise<HrExpenseClaimView> {
  const { actor } = viewer;
  const { id } = row;
  const claim = await loadClaimParts(prisma, row, settings);
  const moduleOn = await isHrmsModuleOn("expenses");
  const [checks, receipts, approval, batch, [base]] = await Promise.all([checksOf(prisma, claim, settings, viewer), receiptViews(id), latestHrApproval(prisma, "EXPENSE", id, actor, moduleOn), liveBatchOf(prisma, id), expenseRowsOf([row])]);
  const people = await loadHrOrgPeople(prisma, [row.returnedById]);
  const mine = row.personId === actor.id;
  const editable = isEditable(row.status);
  const { converted, total, billableTotal } = totalsOf(row.currency, claim.lines, claim.rates);
  const foreign = [...new Set(claim.lines.map((l) => l.currency))].filter((c) => c !== row.currency);
  return {
    ...base,
    // Of a draft, by today's company rates; of a sent one, as it was sent.
    total: editable ? total : base.total,
    lines: claim.lines.length,
    version: row.version,
    items: claim.lines.map(({ receipts: _count, ...line }) => ({
      ...line,
      category: hrExpenseCategoryNamed(settings, line.categoryId),
      converted: converted.get(line.id) ?? null,
      receipts: receipts.filter((r) => r.lineId === line.id).map(({ id, name, sizeBytes, mime }): HrReceiptView => ({ id, name, sizeBytes, mime }))
    })),
    rates: foreign.map((currency) => {
      const inForce = claim.rates.find((r) => r.currency === currency);
      return { currency, rate: inForce?.rate ?? null, fixed: inForce?.fixed ?? false };
    }),
    // The person is not told how the project's budget stands.
    checks: mine ? checks.filter((c) => c.code !== "PROJECT_OVER_BUDGET") : checks,
    billableTotal,
    approval,
    returned: row.returnedAt === null || row.status !== "REJECTED" ? null : { at: row.returnedAt.toISOString(), by: hrOrgPersonOf(people, row.returnedById), note: row.returnNote ?? "" },
    payment: batch && { batchId: batch.id, code: batch.code, paidOn: dayOrNull(batch.paidOn), reference: batch.reference },
    can: {
      edit: mine && editable && moduleOn,
      submit: mine && editable && moduleOn && claim.lines.length > 0,
      withdraw: mine && row.status === "PENDING",
      remove: mine && row.status === "DRAFT",
      returnToPerson: viewer.pays && !mine && row.status === "APPROVED" && batch === null
    }
  };
}

