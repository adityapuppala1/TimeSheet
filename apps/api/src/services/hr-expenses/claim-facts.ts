/** A claim with its lines, receipts, rates and what the checks need to know about other claims (programme phase 7 D23, D24, D29). */
import type { Prisma } from "@prisma/client";
import { hrSumMoney, type HrExpenseCheck, type HrExpenseSettingsInput } from "@timesheet/shared";
import { computeProjectBudgets } from "../budget.service.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { HR_EXPENSE_LIVE, isAccepted, isEditable, visibleClaims, type ClaimViewer, type HrExpenseClaimRecord } from "./access.js";
import { convertedOf, dayKeyOf, hrExpenseChecks, withoutBlocks, type CheckedLine, type OtherClaim, type SameElsewhere } from "./expense-checks.js";
import { decimalText, moneyText } from "./money.js";

type Tx = Prisma.TransactionClient;

export interface ClaimRate {
  currency: string;
  rate: string;
  fixed: boolean;
}
export interface ClaimLine extends CheckedLine {
  note: string;
  billable: boolean;
}
export interface ClaimReceipt {
  id: string;
  lineId: string;
  sourceSha256: string | null;
}
export interface LoadedClaim {
  row: HrExpenseClaimRecord;
  lines: ClaimLine[];
  receipts: ClaimReceipt[];
  /** In force: the company's and the typed ones while it can be edited, the copied ones once sent. */
  rates: ClaimRate[];
}

const dayText = (d: Date) => d.toISOString().slice(0, 10);

/** The rates in force for these currencies. A company rate wins over a typed one, while the claim is in the company's currency. */
export function ratesInForce(currency: string, foreign: Iterable<string>, typed: readonly { currency: string; rate: string }[], settings: Pick<HrExpenseSettingsInput, "currency" | "fixedRates">): ClaimRate[] {
  const fixed = settings.currency === currency ? settings.fixedRates : [];
  return [...new Set(foreign)]
    .filter((c) => c !== currency)
    .flatMap((c): ClaimRate[] => {
      const company = fixed.find((r) => r.currency === c);
      const own = typed.find((r) => r.currency === c);
      if (company) return [{ currency: c, rate: company.rate, fixed: true }];
      return own ? [{ currency: c, rate: own.rate, fixed: false }] : [];
    });
}

export async function loadClaimParts(db: Tx, row: HrExpenseClaimRecord, settings: HrExpenseSettingsInput): Promise<LoadedClaim> {
  const [stored, receipts] = [
    await db.hrExpenseLine.findMany({ where: { claimId: row.id }, orderBy: [{ seq: "asc" }, { id: "asc" }] }),
    await db.hrExpenseReceipt.findMany({ where: { claimId: row.id, shreddedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, lineId: true, sourceSha256: true } })
  ];
  const lines = stored.map((l): ClaimLine => ({
    id: l.lineId,
    date: dayText(l.date),
    categoryId: l.categoryId,
    amount: moneyText(l.amount, l.currency),
    currency: l.currency,
    units: l.units === null ? null : decimalText(l.units, 1),
    note: l.note,
    reason: l.reason,
    billable: l.billable,
    receipts: receipts.filter((r) => r.lineId === l.lineId).length
  }));
  const kept = row.rates as unknown as ClaimRate[];
  const rates = isEditable(row.status) ? ratesInForce(row.currency, lines.map((l) => l.currency), kept.filter((r) => !r.fixed), settings) : kept;
  return { row, lines, receipts, rates };
}

export const rateMap = (rates: readonly ClaimRate[]) => new Map(rates.map((r) => [r.currency, r.rate]));

export interface Totals {
  /** By line id. */
  converted: Map<string, string | null>;
  /** null while a rate is missing. */
  total: string | null;
  billableTotal: string | null;
}
/** Lines are rounded first, then added. */
export function totalsOf(currency: string, lines: readonly ClaimLine[], rates: readonly ClaimRate[]): Totals {
  const map = rateMap(rates);
  const converted = new Map(lines.map((l) => [l.id, convertedOf(l, currency, map)]));
  const sum = (of: readonly ClaimLine[]): string | null => {
    const amounts = of.map((l) => converted.get(l.id) ?? null);
    return amounts.includes(null) ? null : hrSumMoney(amounts as string[], currency);
  };
  const total = sum(lines);
  return { converted, total, billableTotal: total === null ? null : sum(lines.filter((l) => l.billable)) };
}

/** What the person's other live claims hold, per day and category, in this claim's currency. */
async function otherDaysOf(db: Tx, claim: LoadedClaim, others: readonly HrExpenseClaimRecord[]): Promise<Map<string, string>> {
  const same = others.filter((o) => o.currency === claim.row.currency).map((o) => o.id);
  const out = new Map<string, string>();
  if (same.length === 0 || claim.lines.length === 0) return out;
  const lines = await db.hrExpenseLine.findMany({ where: { claimId: { in: same }, date: { in: claim.lines.map((l) => new Date(`${l.date}T00:00:00.000Z`)) } }, select: { date: true, categoryId: true, converted: true } });
  for (const l of lines) {
    if (l.converted === null) continue;
    const key = dayKeyOf({ date: dayText(l.date), categoryId: l.categoryId });
    out.set(key, hrSumMoney([out.get(key) ?? "0", moneyText(l.converted, claim.row.currency)], claim.row.currency));
  }
  return out;
}

async function sameReceipts(db: Tx, claim: LoadedClaim, viewer: ClaimViewer): Promise<Map<string, SameElsewhere>> {
  const hashes = claim.receipts.flatMap((r) => r.sourceSha256 ?? []);
  const out = new Map<string, SameElsewhere>();
  if (hashes.length === 0) return out;
  const found = await db.hrExpenseReceipt.findMany({ where: { sourceSha256: { in: hashes }, shreddedAt: null, claimId: { not: claim.row.id } }, select: { claimId: true, sourceSha256: true } });
  const live = await db.hrExpenseClaim.findMany({ where: { id: { in: found.map((f) => f.claimId) }, status: { in: [...HR_EXPENSE_LIVE] } }, select: { id: true, code: true, personId: true, status: true } });
  const visible = new Set((await visibleClaims(db, viewer, live)).map((c) => c.id));
  for (const receipt of claim.receipts) {
    const twice = claim.receipts.some((r) => r.id !== receipt.id && r.sourceSha256 === receipt.sourceSha256);
    const other = live.find((c) => found.some((f) => f.claimId === c.id && f.sourceSha256 === receipt.sourceSha256));
    if (other) out.set(receipt.lineId, { here: false, claim: visible.has(other.id) ? { id: other.id, code: other.code } : null });
    else if (twice && !out.has(receipt.lineId)) out.set(receipt.lineId, { here: true, claim: null });
  }
  return out;
}

const expenseKey = (l: Pick<CheckedLine, "date" | "categoryId" | "amount" | "currency">) => `${dayKeyOf(l)}:${l.currency}:${l.amount}`;

async function sameExpenses(db: Tx, claim: LoadedClaim, others: readonly HrExpenseClaimRecord[], viewer: ClaimViewer): Promise<Map<string, SameElsewhere>> {
  const out = new Map<string, SameElsewhere>();
  if (claim.lines.length === 0) return out;
  const lines = await db.hrExpenseLine.findMany({ where: { claimId: { in: others.map((o) => o.id) }, date: { in: claim.lines.map((l) => new Date(`${l.date}T00:00:00.000Z`)) } }, select: { claimId: true, date: true, categoryId: true, amount: true, currency: true } });
  const visible = new Map((await visibleClaims(db, viewer, others)).map((c): [string, OtherClaim] => [c.id, { id: c.id, code: c.code }]));
  const byKey = new Map(lines.map((l) => [expenseKey({ date: dayText(l.date), categoryId: l.categoryId, amount: moneyText(l.amount, l.currency), currency: l.currency }), l.claimId]));
  for (const line of claim.lines) {
    const other = byKey.get(expenseKey(line));
    const twice = claim.lines.some((l) => l.id !== line.id && expenseKey(l) === expenseKey(line));
    if (other) out.set(line.id, { here: false, claim: visible.get(other) ?? null });
    else if (twice) out.set(line.id, { here: true, claim: null });
  }
  return out;
}

/** "12.5" -> 12500n: every currency fits, so the page's figures and the claim's compare exactly. */
function thousandths(amount: string): bigint {
  const [whole, part = ""] = amount.split(".");
  return BigInt(whole + part.padEnd(3, "0"));
}

/** Whether the project's budget is passed with this claim's billable part. A claim in another currency is not counted there (D29). */
async function isProjectOver(claim: LoadedClaim, billableTotal: string | null): Promise<boolean> {
  const { projectId, currency, status } = claim.row;
  if (projectId === null) return false;
  const budget = (await computeProjectBudgets([projectId], new Map())).get(projectId);
  if (!budget?.budget) return false;
  const isCounted = isAccepted(status) || budget.currency !== currency || billableTotal === null;
  const page = (figure: number) => thousandths(figure.toFixed(2));
  return page(budget.burn) + page(budget.expenses) + (isCounted ? BigInt(0) : thousandths(billableTotal)) > page(budget.budget);
}

/**
 * The checks of a claim for one reader. `db`: inside a transaction, the claims of the person are locked by the caller, so a limit for a
 * day cannot be passed by two claims sent at once.
 */
export async function checksOf(db: Tx, claim: LoadedClaim, settings: HrExpenseSettingsInput, viewer: ClaimViewer): Promise<HrExpenseCheck[]> {
  const { row, lines, rates } = claim;
  const others = await db.hrExpenseClaim.findMany({ where: { personId: row.personId, id: { not: row.id }, status: { in: [...HR_EXPENSE_LIVE] } } });
  const checks = hrExpenseChecks({
    currency: row.currency,
    lines,
    rates: rateMap(rates),
    settings,
    asOf: hrChecklistToday(isEditable(row.status) ? new Date() : (row.submittedAt ?? new Date())),
    otherDays: await otherDaysOf(db, claim, others),
    sameReceipt: await sameReceipts(db, claim, viewer),
    sameExpense: await sameExpenses(db, claim, others, viewer),
    projectOverBudget: await isProjectOver(claim, totalsOf(row.currency, lines, rates).billableTotal)
  });
  return isEditable(row.status) ? checks : withoutBlocks(checks);
}
