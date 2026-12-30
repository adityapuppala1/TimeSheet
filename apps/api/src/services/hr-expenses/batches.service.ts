/**
 * Paying expense claims (programme phase 7 D27, D28). A batch reserves approved claims of one currency while finance pays them in the
 * bank, then is marked paid as a whole or cancelled. A paid batch is final. Nobody reserves or pays their own claim, and nobody
 * one they approved while another payer could (approvedByActor).
 *
 * LOCKS: the claims in id order, then the batch, then the counter. A claim is in one open or paid batch at most (HrExpenseBatchClaim.liveKey).
 */
import type { Prisma } from "@prisma/client";
import { HR_EXPENSE_CSV_COLUMNS, hrExpenseBatchCreateSchema, hrExpenseBatchPaidSchema, hrSumMoney, permissions, type HrExpenseBatchRow, type HrExpenseBatchStatus, type HrExpenseBatchView } from "@timesheet/shared";
import { randomUUID } from "node:crypto";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { CSV_EOL, csvCell, UTF8_BOM } from "../../utils/csv.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { grants, holdsRoleWhere } from "../hr-recipients.js";
import { HR_ORG_PERSON_WHERE, hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { nextHrCodes } from "../hr-positions/position-shared.js";
import { tellHrExpense } from "../hr-support/notices.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { assertSalaryTakes } from "../hr-salary/expense-door.js";
import { claimBatched, claimForbidden, claimInvalid, claimNotFound, claimState, lockHrExpenseClaims, ownApproval, ownClaim, type HrExpenseClaimRecord } from "./access.js";
import { expenseRowsOf, projectNames } from "./claim-views.js";
import { moneyText } from "./money.js";
import { getHrExpenseSettings, isHrExpensePayer } from "./settings.js";

type Tx = Prisma.TransactionClient;
type BatchRecord = Prisma.HrExpenseBatchGetPayload<object>;

const batchNotFound = () => new AppError(404, "This payment batch was not found.", { code: "HR_EXPENSE_NOT_FOUND" });
const mixedCurrency = () => new AppError(409, "These claims are in different currencies. Pay each currency in its own batch.", { code: "HR_EXPENSE_MIXED_CURRENCY" });

async function assertPays(actor: HrHiringActor): Promise<void> {
  if (!isHrExpensePayer(actor, await getHrExpenseSettings())) throw claimForbidden();
}

/** Per claim, who approved the request that stands (not one from before it was sent back). */
async function approversOf(db: Tx, claimIds: readonly string[]): Promise<Map<string, Set<string | null>>> {
  const requests = await db.hrApprovalRequest.findMany({ where: { kind: "EXPENSE", subjectId: { in: [...claimIds] }, status: "APPROVED" }, select: { id: true, subjectId: true }, orderBy: { createdAt: "asc" } });
  // Oldest first: the last one written is the newest.
  const latest = new Map(requests.map((r) => [r.subjectId, r.id]));
  const steps = await db.hrApprovalStep.findMany({ where: { requestId: { in: [...latest.values()] }, status: "APPROVED" }, select: { requestId: true, personId: true } });
  return new Map([...latest].map(([claimId, requestId]) => [claimId, new Set(steps.filter((s) => s.requestId === requestId).map((s) => s.personId))]));
}

/** Everyone who may pay claims today (isHrExpensePayer), whichever role they act as now. */
async function activePayerIds(db: Tx): Promise<string[]> {
  const { payerIds } = await getHrExpenseSettings(db);
  const named = payerIds.length > 0 ? { id: { in: payerIds } } : holdsRoleWhere(grants(permissions.HR_CONFIG));
  return (await db.user.findMany({ where: { AND: [HR_ORG_PERSON_WHERE, named] }, select: { id: true } })).map((u) => u.id);
}

/**
 * The claims here that the actor approved: `refused` have another payer (active, not the claimant, not an approver of the claim),
 * `alone` have nobody else and may be paid by them, on record.
 */
async function approvedByActor(db: Tx, actor: HrHiringActor, claims: readonly HrExpenseClaimRecord[]): Promise<{ refused: string[]; alone: string[] }> {
  const approvers = await approversOf(db, claims.map((c) => c.id));
  const mine = claims.filter((c) => approvers.get(c.id)?.has(actor.id));
  if (mine.length === 0) return { refused: [], alone: [] };
  const payers = await activePayerIds(db);
  const hasAnother = (c: HrExpenseClaimRecord) => payers.some((id) => id !== c.personId && !approvers.get(c.id)!.has(id));
  return { refused: mine.filter(hasAnother).map((c) => c.code), alone: mine.filter((c) => !hasAnother(c)).map((c) => c.code) };
}

/** Refuses their own claims and the ones they approved; answers the codes they may pay only because nobody else can. */
async function assertMayPay(db: Tx, actor: HrHiringActor, claims: readonly HrExpenseClaimRecord[]): Promise<string[]> {
  if (claims.some((c) => c.personId === actor.id)) throw ownClaim();
  const { refused, alone } = await approvedByActor(db, actor, claims);
  if (refused.length > 0) throw ownApproval(refused);
  return alone;
}

const auditBatch = (tx: Tx, actor: HrHiringActor, action: string, b: Pick<BatchRecord, "id" | "code">, meta: Record<string, unknown> = {}) =>
  auditTx(tx, actor.id, `hr.expense_batch_${action}`, "HrExpenseBatch", b.id, { code: b.code, ...meta }, ipOf(actor));

const claimIdsOf = async (db: Tx, batchId: string) => (await db.hrExpenseBatchClaim.findMany({ where: { batchId }, select: { claimId: true } })).map((c) => c.claimId);
const dayText = (d: Date) => d.toISOString().slice(0, 10);

/* ---------- Reading ---------- */

const BATCHES_SHOWN = 200;

async function rowsOf(batches: readonly BatchRecord[]): Promise<HrExpenseBatchRow[]> {
  const [people, counts] = await Promise.all([loadHrOrgPeople(prisma, batches.map((b) => b.createdById)), prisma.hrExpenseBatchClaim.groupBy({ by: ["batchId"], where: { batchId: { in: batches.map((b) => b.id) } }, _count: { _all: true } })]);
  return batches.map((b) => ({
    id: b.id,
    code: b.code,
    status: b.status as HrExpenseBatchStatus,
    currency: b.currency,
    total: moneyText(b.total, b.currency),
    claims: counts.find((c) => c.batchId === b.id)?._count._all ?? 0,
    createdAt: b.createdAt.toISOString(),
    createdBy: hrOrgPersonOf(people, b.createdById),
    paidOn: b.paidOn && dayText(b.paidOn),
    reference: b.reference,
    salaryMonth: b.salaryMonth
  }));
}

export async function listHrExpenseBatches(actor: HrHiringActor): Promise<{ items: HrExpenseBatchRow[] }> {
  await assertPays(actor);
  return { items: await rowsOf(await prisma.hrExpenseBatch.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: BATCHES_SHOWN })) };
}

async function loadBatch(actor: HrHiringActor, id: string): Promise<{ batch: BatchRecord; claims: HrExpenseClaimRecord[] }> {
  await assertPays(actor);
  const batch = await prisma.hrExpenseBatch.findUnique({ where: { id } });
  if (!batch) throw batchNotFound();
  return { batch, claims: await prisma.hrExpenseClaim.findMany({ where: { id: { in: await claimIdsOf(prisma, id) } }, orderBy: { code: "asc" } }) };
}

export async function getHrExpenseBatch(actor: HrHiringActor, id: string): Promise<HrExpenseBatchView> {
  const { batch, claims } = await loadBatch(actor, id);
  const [row] = await rowsOf([batch]);
  const open = batch.status === "OPEN";
  const barred = claims.some((c) => c.personId === actor.id) || (open && (await approvedByActor(prisma, actor, claims)).refused.length > 0);
  return { ...row, items: await expenseRowsOf(claims), can: { markPaid: open && !barred && batch.salaryMonth === null, cancel: open && batch.salaryRunId === null, download: batch.status !== "CANCELLED" && batch.salaryMonth === null } };
}

/** For the bank run. Cells are safe in a spreadsheet; it holds no bank details. */
export async function hrExpenseBatchCsv(actor: HrHiringActor, id: string): Promise<{ name: string; text: string }> {
  const { batch, claims } = await loadBatch(actor, id);
  if (batch.status === "CANCELLED") throw claimState("This batch was cancelled, so there is nothing to pay.");
  if (batch.salaryMonth !== null) throw claimState("This batch is paid with the salary, so there is no file for the bank: it would be paid twice.");
  const [people, projects] = await Promise.all([prisma.user.findMany({ where: { id: { in: claims.map((c) => c.personId) } }, select: { id: true, name: true, employeeCode: true } }), projectNames(claims.map((c) => c.projectId))]);
  const lines = claims.map((c) => {
    const person = people.find((p) => p.id === c.personId);
    const amount = (value: HrExpenseClaimRecord["total"]) => (value === null ? "" : moneyText(value, c.currency));
    return [batch.code, person?.employeeCode ?? "", person?.name ?? "Former user", c.code, c.title, projects.get(c.projectId ?? "")?.name ?? "", c.currency, amount(c.total), amount(c.billableTotal), c.approvedAt ? hrChecklistToday(c.approvedAt) : ""];
  });
  await auditBatch(prisma, actor, "downloaded", batch, { rows: lines.length });
  return { name: `${batch.code}.csv`, text: UTF8_BOM + [[...HR_EXPENSE_CSV_COLUMNS], ...lines].map((cells) => cells.map((cell) => csvCell(cell)).join(",") + CSV_EOL).join("") };
}

/* ---------- Writing ---------- */

export async function createHrExpenseBatch(actor: HrHiringActor, body: unknown): Promise<HrExpenseBatchView> {
  const { claimIds, salaryMonth = null } = hrExpenseBatchCreateSchema.parse(body);
  await assertPays(actor);
  await assertHrmsModuleEnabled("expenses");
  if (salaryMonth !== null) await assertHrmsModuleEnabled("salary");
  const id = randomUUID();
  await hrOrgTransaction(
    async (tx) => {
      const claims = await lockHrExpenseClaims(tx, claimIds);
      // Payers see approved and paid claims: any other is unknown to them.
      if (claims.length !== claimIds.length || claims.some((c) => c.status !== "APPROVED" && c.status !== "PAID")) throw claimNotFound();
      await assertMayPay(tx, actor, claims);
      if (claims.some((c) => c.status !== "APPROVED")) throw claimState("One of these claims is paid already.");
      if ((await tx.hrExpenseBatchClaim.count({ where: { liveKey: { in: claimIds } } })) > 0) throw claimBatched();
      const [{ currency }] = claims;
      if (claims.some((c) => c.currency !== currency)) throw mixedCurrency();
      if (salaryMonth !== null) await assertSalaryTakes(tx, salaryMonth, currency);
      const total = hrSumMoney(claims.map((c) => (c.total === null ? "0" : moneyText(c.total, currency))), currency);
      const [code] = await nextHrCodes(tx, "EXPENSE_BATCH");
      const batch = await tx.hrExpenseBatch.create({ data: { id, code, status: "OPEN", currency, total, createdById: actor.id, salaryMonth } });
      await tx.hrExpenseBatchClaim.createMany({ data: claims.map((c) => ({ batchId: id, claimId: c.id, liveKey: c.id })) });
      await auditBatch(tx, actor, "created", batch, { claims: claims.map((c) => c.code), ...(salaryMonth === null ? {} : { salaryMonth }) });
    },
    (names) => (names.some((n) => n.includes("liveKey")) ? claimBatched() : null)
  );
  return getHrExpenseBatch(actor, id);
}

/** Its claims, then the batch itself, locked; still open. */
async function lockOpenBatch(tx: Tx, id: string): Promise<{ batch: BatchRecord; claims: HrExpenseClaimRecord[] }> {
  // The claims of a batch never change, so they can be read before they are locked.
  const claims = await lockHrExpenseClaims(tx, await claimIdsOf(tx, id));
  await tx.$queryRaw`SELECT id FROM \`HrExpenseBatch\` WHERE id = ${id} FOR UPDATE`;
  const batch = await tx.hrExpenseBatch.findUnique({ where: { id } });
  if (!batch) throw batchNotFound();
  if (batch.status !== "OPEN") throw claimState(batch.status === "PAID" ? "This batch is paid already." : "This batch was cancelled.");
  return { batch, claims };
}

/** Works while the module is off: the money has left the bank. */
export async function payHrExpenseBatch(actor: HrHiringActor, id: string, body: unknown): Promise<HrExpenseBatchView> {
  const { paidOn, reference } = hrExpenseBatchPaidSchema.parse(body);
  await assertPays(actor);
  if (paidOn > hrChecklistToday()) throw claimInvalid("The day it was paid cannot be in the future.");
  const paid = await hrOrgTransaction(async (tx) => {
    const { batch, claims } = await lockOpenBatch(tx, id);
    if (batch.salaryMonth !== null) throw claimState("This batch is paid with the salary, so it can't be paid here as well. Cancel it to pay it by hand.");
    const alone = await assertMayPay(tx, actor, claims);
    await tx.hrExpenseClaim.updateMany({ where: { id: { in: claims.map((c) => c.id) } }, data: { status: "PAID", paidAt: new Date(), version: { increment: 1 } } });
    await tx.hrExpenseBatch.update({ where: { id }, data: { status: "PAID", paidOn: new Date(`${paidOn}T00:00:00.000Z`), reference: reference || null, paidById: actor.id }, select: { id: true } });
    await auditBatch(tx, actor, "paid", batch, { claims: claims.map((c) => c.code) });
    if (alone.length > 0) await auditBatch(tx, actor, "paid_own_approval", batch, { claims: alone });
    return claims;
  });
  for (const claim of paid) tellHrExpense(claim.personId, claim, "PAID");
  return getHrExpenseBatch(actor, id);
}

/** Its claims are free again. Works while the module is off. */
export async function cancelHrExpenseBatch(actor: HrHiringActor, id: string): Promise<HrExpenseBatchView> {
  await assertPays(actor);
  await hrOrgTransaction(async (tx) => {
    const { batch } = await lockOpenBatch(tx, id);
    if (batch.salaryRunId !== null) throw claimState("An approved salary run pays this batch, so it can't be cancelled.");
    await tx.hrExpenseBatchClaim.updateMany({ where: { batchId: id }, data: { liveKey: null } });
    await tx.hrExpenseBatch.update({ where: { id }, data: { status: "CANCELLED" }, select: { id: true } });
    await auditBatch(tx, actor, "cancelled", batch);
  });
  return getHrExpenseBatch(actor, id);
}
