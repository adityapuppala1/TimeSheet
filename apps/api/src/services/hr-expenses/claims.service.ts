/**
 * Expense claims: writing, sending and taking back (programme phase 7 D22 to D28).
 *
 * LOCKS (D28): the settings in share mode, claim rows in id order, the approval request, the batch, the code counter. Sending locks every
 * claim of the person, so two sent at once cannot both fit under one day's limit. Saves name the version they were looking at.
 */
import type { Prisma } from "@prisma/client";
import {
  canChangeHrSettings,
  HR_RECEIPTS_PER_LINE,
  hrExpenseClaimSchema,
  hrExpenseReturnSchema,
  hrExpenseVersionSchema,
  permissions,
  type HrChainTestResult,
  type HrExpenseAccess,
  type HrExpenseClaimInput,
  type HrExpenseClaimView,
  type HrExpenseOptions,
  type HrExpenseSettingsInput
} from "@timesheet/shared";
import { randomUUID } from "node:crypto";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import { noApprover, openHrApproval, tellHrApproval, withdrawHrApproval, type HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may } from "../hr-approval-requests/views.js";
import { HR_RECEIPT_FILE_ENTITY } from "../hr-documents/document-store.js";
import { hrSupportAiOn } from "../hr-organisation/ai-features.js";
import { loadHrApprovalChain, loadHrChainFacts } from "../hr-organisation/approval-chains.service.js";
import { resolveHrApprovalChain } from "../hr-organisation/chain-resolver.js";
import { hrOrgPersonOf, hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { nextHrCodes } from "../hr-positions/position-shared.js";
import { readHrSupportFile, removeShreddedHrSupportFiles, STORED_HR_SUPPORT_FILE, withHrSupportFiles, type HrSupportUpload } from "../hr-support/files.js";
import { tellHrExpense } from "../hr-support/notices.js";
import { assertHrKeysReady, sealHrText } from "../hr-support/seal.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { claimBatched, claimChanged, claimForbidden, claimInvalid, claimNotFound, claimState, claimViewerOf, isEditable, loadClaimFor, loadOwnClaim, lockHrExpenseClaims, lockOwnClaim, ownClaim, type HrExpenseClaimRecord } from "./access.js";
import { checksOf, loadClaimParts, ratesInForce, totalsOf, type ClaimLine, type ClaimRate, type Totals } from "./claim-facts.js";
import { getHrExpense, getHrExpenseAfterReturn, liveBatchOf } from "./claim-views.js";
import { isWithinRules, stopsSending } from "./expense-checks.js";
import { fitsMoneyColumn } from "./money.js";
import { getHrExpenseSettings, hrExpenseCategoryOf, isHrExpensePayer, shareHrExpenseSettingsTx } from "./settings.js";
import { assertEmployeeById } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;
const MOVED = { version: { increment: 1 } } as const;
const sentAlready = () => claimState("This claim has been sent, so it cannot be changed. Withdraw it first.");

const auditClaim = (tx: Tx, actor: HrHiringActor, action: string, c: Pick<HrExpenseClaimRecord, "id" | "code" | "personId">, meta: Record<string, unknown> = {}) =>
  auditTx(tx, actor.id, `hr.expense_${action}`, "HrExpenseClaim", c.id, { code: c.code, subjectUserId: c.personId, ...meta }, ipOf(actor));

/* ---------- The page and the form ---------- */

export async function getHrExpenseAccess(actor: HrHiringActor): Promise<HrExpenseAccess> {
  const [expenses, settings, own] = await Promise.all([isHrmsModuleOn("expenses"), getHrExpenseSettings(), prisma.hrExpenseClaim.count({ where: { personId: actor.id } })]);
  return { expenses, hasClaims: own > 0, pays: isHrExpensePayer(actor, settings), seesAll: may(actor, permissions.HR_VIEW), configure: canChangeHrSettings(actor) };
}

const PROJECT_OPEN = { deletedAt: null, status: "ACTIVE" } as const;

export async function getHrExpenseOptions(actor: HrHiringActor): Promise<HrExpenseOptions> {
  const [settings, projects, ai] = await Promise.all([
    getHrExpenseSettings(),
    prisma.project.findMany({ where: { ...PROJECT_OPEN, assignments: { some: { userId: actor.id } } }, orderBy: { name: "asc" }, select: { id: true, name: true, clientName: true } }),
    hrSupportAiOn()
  ]);
  const { currency, categories, fixedRates, receiptAbove, windowDays, lateRule } = settings;
  return { currency, categories: categories.filter((c) => !c.archived), projects: projects.map(({ clientName, ...p }) => ({ ...p, client: clientName })), fixedRates, receiptAbove, windowDays, lateRule, readReceipt: ai.receiptFill };
}

/* ---------- Saving a draft ---------- */

async function assertProject(tx: Tx, personId: string, projectId: string | null, was: string | null): Promise<void> {
  if (projectId === null || projectId === was) return;
  const known = await tx.project.count({ where: { id: projectId, ...PROJECT_OPEN, assignments: { some: { userId: personId } } } });
  if (known === 0) throw claimInvalid("Choose a project you work on.");
}

/** The lines as they are kept: a category without a unit has no number of units. */
function linesOf(input: HrExpenseClaimInput, settings: HrExpenseSettingsInput, was: readonly ClaimLine[]): ClaimLine[] {
  return input.lines.map((l) => {
    const category = hrExpenseCategoryOf(settings, l.categoryId);
    // One that was archived since stays on its line until sending asks for another.
    if (!category && !was.some((w) => w.id === l.id && w.categoryId === l.categoryId)) throw claimInvalid("Choose a category from the list.");
    return { ...l, units: category?.unit ? l.units : null, receipts: 0 };
  });
}

function assertFits({ converted, total }: Totals): void {
  if ([...converted.values(), total].some((amount) => amount !== null && !fitsMoneyColumn(amount))) throw claimInvalid("An amount on this claim is too large. Check the amounts and rates.");
}

async function writeLines(tx: Tx, claimId: string, lines: readonly ClaimLine[], rates: readonly ClaimRate[], { converted }: Totals): Promise<void> {
  await tx.hrExpenseLine.deleteMany({ where: { claimId } });
  await tx.hrExpenseLine.createMany({
    data: lines.map((l, i) => ({
      claimId,
      lineId: l.id,
      seq: i + 1,
      date: new Date(`${l.date}T00:00:00.000Z`),
      categoryId: l.categoryId,
      amount: l.amount,
      currency: l.currency,
      rate: rates.find((r) => r.currency === l.currency)?.rate ?? null,
      converted: converted.get(l.id) ?? null,
      units: l.units,
      note: l.note,
      reason: l.reason,
      billable: l.billable
    }))
  });
}

const SHREDDED = { nameEnc: null, dataKeyEnc: null, sourceSha256: null } as const;
/** Unreadable with this commit: the key goes. The bytes follow with the daily sweep. */
const shredReceipts = (tx: Tx, where: Prisma.HrExpenseReceiptWhereInput) => tx.hrExpenseReceipt.updateMany({ where: { ...where, shreddedAt: null }, data: { ...SHREDDED, shreddedAt: new Date() } });

const asJson = (rates: readonly ClaimRate[]) => rates as unknown as Prisma.InputJsonValue;

/** Everything a save writes, worked out from what was sent. */
function planned(input: HrExpenseClaimInput, currency: string, settings: HrExpenseSettingsInput, was: readonly ClaimLine[]) {
  const lines = linesOf(input, settings, was);
  const rates = ratesInForce(currency, lines.map((l) => l.currency), input.rates, settings);
  const totals = totalsOf(currency, lines, rates);
  assertFits(totals);
  const { total, billableTotal } = totals;
  return { lines, rates, totals, data: { title: input.title, projectId: input.projectId, rates: asJson(rates), total, billableTotal } };
}

export async function createHrExpense(actor: HrHiringActor, body: unknown): Promise<HrExpenseClaimView> {
  const input = hrExpenseClaimSchema.parse(body);
  await assertHrmsModuleEnabled("expenses");
  await assertEmployeeById(actor.id);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    const settings = await shareHrExpenseSettingsTx(tx);
    await assertProject(tx, actor.id, input.projectId, null);
    const { currency } = settings;
    const { lines, rates, totals, data } = planned(input, currency, settings, []);
    const [code] = await nextHrCodes(tx, "EXPENSE");
    const row = await tx.hrExpenseClaim.create({ data: { ...data, id, code, personId: actor.id, status: "DRAFT", currency } });
    await writeLines(tx, id, lines, rates, totals);
    await auditClaim(tx, actor, "created", row, { lines: lines.length });
  });
  return getHrExpense(actor, id);
}

export async function saveHrExpense(actor: HrHiringActor, id: string, body: unknown): Promise<HrExpenseClaimView> {
  const input = hrExpenseClaimSchema.parse(body);
  await loadOwnClaim(actor, id);
  await assertHrmsModuleEnabled("expenses");
  await hrOrgTransaction(async (tx) => {
    const settings = await shareHrExpenseSettingsTx(tx);
    const row = await lockOwnClaim(tx, actor, id, input.version);
    if (!isEditable(row.status)) throw sentAlready();
    await assertProject(tx, actor.id, input.projectId, row.projectId);
    const { lines: was } = await loadClaimParts(tx, row, settings);
    const { lines, rates, totals, data } = planned(input, row.currency, settings, was);
    await writeLines(tx, id, lines, rates, totals);
    await shredReceipts(tx, { claimId: id, lineId: { notIn: lines.map((l) => l.id) } });
    await tx.hrExpenseClaim.update({ where: { id }, data: { ...data, ...MOVED }, select: { id: true } });
    await auditClaim(tx, actor, "updated", row, { lines: lines.length });
  });
  return getHrExpense(actor, id);
}

/** A draft and its receipts go for good. Works while the module is off. */
export async function deleteHrExpense(actor: HrHiringActor, id: string): Promise<void> {
  await loadOwnClaim(actor, id);
  await hrOrgTransaction(async (tx) => {
    const row = await lockOwnClaim(tx, actor, id);
    if (row.status !== "DRAFT") throw claimState("Only a draft can be deleted.");
    await shredReceipts(tx, { claimId: id });
    await tx.hrExpenseLine.deleteMany({ where: { claimId: id } });
    await tx.hrExpenseClaim.delete({ where: { id }, select: { id: true } });
    await auditClaim(tx, actor, "deleted", row);
  });
}

/* ---------- Receipts ---------- */

export async function addHrReceipt(actor: HrHiringActor, id: string, lineId: string, upload: HrSupportUpload): Promise<HrExpenseClaimView> {
  await loadOwnClaim(actor, id);
  await assertHrmsModuleEnabled("expenses");
  assertHrKeysReady();
  const lineFor = async (tx: Tx) => {
    if ((await tx.hrExpenseLine.count({ where: { claimId: id, lineId } })) === 0) throw claimNotFound();
    if ((await tx.hrExpenseReceipt.count({ where: { claimId: id, lineId, shreddedAt: null } })) >= HR_RECEIPTS_PER_LINE) throw claimInvalid(`Add up to ${HR_RECEIPTS_PER_LINE} receipts to one expense.`);
  };
  await lineFor(prisma);
  await withHrSupportFiles([upload], HR_RECEIPT_FILE_ENTITY, (held) =>
    hrOrgTransaction(async (tx) => {
      const row = await lockOwnClaim(tx, actor, id);
      if (!isEditable(row.status)) throw sentAlready();
      await lineFor(tx);
      await held.attachTx(tx);
      const [{ id: receiptId, name, mime, sizeBytes, sourceSha256, sha256, storageKey, dataKeyEnc }] = held.files;
      await tx.hrExpenseReceipt.create({ data: { id: receiptId, claimId: id, lineId, nameEnc: sealHrText("HrReceiptFile", receiptId, "name", name), mime, sizeBytes, sourceSha256, sha256, storageKey, dataKeyEnc }, select: { id: true } });
      await auditClaim(tx, actor, "receipt_added", row, { receiptId });
    })
  );
  return getHrExpense(actor, id);
}

export async function removeHrReceipt(actor: HrHiringActor, id: string, receiptId: string): Promise<HrExpenseClaimView> {
  await loadOwnClaim(actor, id);
  await assertHrmsModuleEnabled("expenses");
  await hrOrgTransaction(async (tx) => {
    const row = await lockOwnClaim(tx, actor, id);
    if (!isEditable(row.status)) throw sentAlready();
    const { count } = await shredReceipts(tx, { id: receiptId, claimId: id });
    if (count === 0) throw claimNotFound();
    await auditClaim(tx, actor, "receipt_removed", row, { receiptId });
  });
  return getHrExpense(actor, id);
}

export async function openHrReceipt(actor: HrHiringActor, id: string, receiptId: string): Promise<{ bytes: Buffer; mime: string; name: string }> {
  const row = await loadClaimFor(await claimViewerOf(actor), id);
  const file = await prisma.hrExpenseReceipt.findFirst({ where: { id: receiptId, claimId: id, shreddedAt: null }, select: STORED_HR_SUPPORT_FILE });
  if (!file) throw claimNotFound();
  // On record before anything is sent.
  await auditClaim(prisma, actor, "receipt_opened", row, { receiptId });
  const opened = await readHrSupportFile(file, HR_RECEIPT_FILE_ENTITY);
  if (!opened) throw claimNotFound();
  return opened;
}

/** The bytes first, then the row: nothing points at a receipt that was taken off its claim. */
export const sweepShreddedReceipts = () =>
  removeShreddedHrSupportFiles(
    (afterId, take) => prisma.hrExpenseReceipt.findMany({ where: { id: { gt: afterId }, shreddedAt: { not: null }, storageKey: { not: null } }, orderBy: { id: "asc" }, take, select: { id: true, storageKey: true } }),
    (id) => prisma.hrExpenseReceipt.deleteMany({ where: { id, shreddedAt: { not: null } } })
  );

/* ---------- Sending, and taking back ---------- */

/**
 * Who would be asked, before it is sent. Writes nothing. The project's budget is left out of the question: with it, a claimant could try
 * amounts until the path changes and read off how much money the project has left. So one more approver may be asked than is shown here.
 */
export async function previewHrExpensePath(actor: HrHiringActor, id: string): Promise<HrChainTestResult> {
  const row = await loadOwnClaim(actor, id);
  if (!isEditable(row.status)) throw sentAlready();
  const settings = await getHrExpenseSettings();
  const checks = await checksOf(prisma, await loadClaimParts(prisma, row, settings), settings, await claimViewerOf(actor, settings));
  const chain = await loadHrApprovalChain(prisma, "EXPENSE");
  const loaded = await loadHrChainFacts(prisma, chain, { kind: "EXPENSE", requesterId: actor.id, inBudget: isWithinRules(checks.filter((c) => c.code !== "PROJECT_OVER_BUDGET")) });
  if (!loaded) throw noApprover();
  const { steps, blocked } = resolveHrApprovalChain(chain, loaded.facts);
  return { steps: steps.map(({ approver, outcome, personId }) => ({ approver, outcome, person: hrOrgPersonOf(loaded.people, personId) })), blocked };
}

export async function submitHrExpense(actor: HrHiringActor, id: string, body: unknown): Promise<HrExpenseClaimView> {
  const { version } = hrExpenseVersionSchema.parse(body);
  await loadOwnClaim(actor, id);
  await assertHrmsModuleEnabled("expenses");
  await assertEmployeeById(actor.id);
  const requestId = await hrOrgTransaction(async (tx) => {
    const settings = await shareHrExpenseSettingsTx(tx);
    await lockHrExpenseClaims(tx, (await tx.hrExpenseClaim.findMany({ where: { personId: actor.id }, select: { id: true } })).map((c) => c.id));
    const row = await lockOwnClaim(tx, actor, id, version);
    if (!isEditable(row.status)) throw claimState("This claim has been sent already.");
    const claim = await loadClaimParts(tx, row, settings);
    if (claim.lines.length === 0) throw claimInvalid("Add at least one expense first.");
    const checks = await checksOf(tx, claim, settings, await claimViewerOf(actor, settings));
    const open = stopsSending(checks, claim.lines);
    if (open.length > 0) throw new AppError(422, "Some expenses need your attention before you can send this claim.", { code: "HR_EXPENSE_CHECKS", details: { checks: open } });
    const totals = totalsOf(row.currency, claim.lines, claim.rates);
    assertFits(totals);
    const now = new Date();
    await writeLines(tx, id, claim.lines, claim.rates, totals);
    await tx.hrExpenseClaim.update({
      where: { id },
      data: { ...MOVED, status: "PENDING", submittedAt: now, approvedAt: null, returnedAt: null, returnedById: null, returnNote: null, rates: asJson(claim.rates), total: totals.total, billableTotal: totals.billableTotal },
      select: { id: true }
    });
    const inBudget = isWithinRules(checks);
    const opened = await openHrApproval(tx, { kind: "EXPENSE", subjectId: id, ownerId: row.personId, inBudget }, actor, now);
    await auditClaim(tx, actor, "submitted", row, { inBudget, checks: [...new Set(checks.map((c) => c.code))] });
    return opened;
  });
  tellHrApproval(requestId, actor.id);
  return getHrExpense(actor, id);
}

/** Back to a draft. Works while the module is off. */
export async function withdrawHrExpense(actor: HrHiringActor, id: string, body: unknown): Promise<HrExpenseClaimView> {
  const { version } = hrExpenseVersionSchema.parse(body);
  await loadOwnClaim(actor, id);
  await hrOrgTransaction(async (tx) => {
    const row = await lockOwnClaim(tx, actor, id, version);
    if (row.status !== "PENDING" || !(await withdrawHrApproval(tx, "EXPENSE", id, actor))) throw claimState("Only a claim that waits for approval can be withdrawn.");
    await auditClaim(tx, actor, "withdrawn", row);
  });
  return getHrExpense(actor, id);
}

/** Finance sends an approved claim back, with what to correct. Works while the module is off. */
export async function returnHrExpense(actor: HrHiringActor, id: string, body: unknown): Promise<HrExpenseClaimView> {
  const { version, note } = hrExpenseReturnSchema.parse(body);
  const viewer = await claimViewerOf(actor);
  const before = await loadClaimFor(viewer, id);
  if (!viewer.pays) throw claimForbidden();
  if (before.personId === actor.id) throw ownClaim();
  await hrOrgTransaction(async (tx) => {
    const [row] = await lockHrExpenseClaims(tx, [id]);
    if (!row) throw claimNotFound();
    if (row.version !== version) throw claimChanged();
    if (row.status !== "APPROVED") throw claimState("Only an approved claim that is not paid yet can be sent back.");
    if (await liveBatchOf(tx, id)) throw claimBatched();
    await tx.hrExpenseClaim.update({ where: { id }, data: { ...MOVED, status: "REJECTED", returnedAt: new Date(), returnedById: actor.id, returnNote: note }, select: { id: true } });
    await auditClaim(tx, actor, "returned", row);
  });
  tellHrExpense(before.personId, { ...before, note }, "RETURNED");

  return getHrExpenseAfterReturn(actor, id);
}
