/** What an approval checks and writes besides the state of the run. Called under the lock of the run. */
import { randomUUID } from "node:crypto";
import { Prisma, type HrSalaryRun } from "@prisma/client";
import { lockHrExpenseClaims } from "../hr-expenses/access.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import type { MonthInput, MonthResult, Recovery } from "../salary-tax/engine/index.js";
import { fingerprintOf } from "./calculate.js";
import { amountText, uniqueIds, type Tx } from "./core.js";
import { stampClosings } from "./corrections-shared.js";
import { eachResult, openExpenseBatches, type MonthFacts, type PersonFacts } from "./gather.js";
import { recoveryItemOf, sealItem, sealMovement, type Movement } from "./items.js";
import { openChecked } from "./result.js";
import { labelInWords } from "./words.js";

const idsOf = (uses: readonly string[]) => uses.map((u) => u.slice(0, u.lastIndexOf(":")));

/** What the approved results do to the records they were worked out from. */
export interface Effects {
  /** By item. */
  moves: Map<string, Movement>;
  /** Items that may not have been touched by anybody since: locked before the facts are read again. */
  items: string[];
  corrections: string[];
  batches: string[];
  /** Tax declarations. */
  tax: string[];
  /** What didn't fit and has no item of its own yet. */
  carried: Array<{ userId: string; recovery: Recovery; owed?: true }>;
}

function effectsOfPerson(out: Effects, userId: string, uses: PersonFacts["uses"], r: MonthResult, input: Pick<MonthInput, "oneOffs">): void {
  out.items.push(...idsOf(uses.items));
  out.corrections.push(...idsOf(uses.corrections));
  out.batches.push(...uses.batches);
  out.tax.push(...idsOf(uses.tax ?? []));
  for (const o of input.oneOffs) if (o.code.startsWith("ONCE:")) out.moves.set(o.code.slice("ONCE:".length), { taken: o.amount, interest: 0n, open: 0n });
  for (const l of r.returned) out.moves.set(l.code.slice("RETURN:".length), { taken: l.amount, interest: 0n, open: 0n });
  for (const l of r.loans) out.moves.set(l.code.slice("LOAN:".length), { taken: l.paid, interest: l.interest, open: l.outstanding });
  const rest = new Map(r.carriedForward.map((c) => [c.code, c]));
  for (const d of r.deductions) {
    const item = recoveryItemOf(d.code);
    if (item !== null) out.moves.set(item, { taken: d.amount, interest: 0n, open: rest.get(d.code)?.amount ?? 0n });
  }
  for (const c of r.carriedForward) {
    // Nothing of it was taken this month: its balance stays as it is.
    if (recoveryItemOf(c.code) === null) out.carried.push({ userId, recovery: c });
  }
  // Contributions were made for the person that their pay didn't cover: the next run asks for them.
  if (r.owed > 0n) out.carried.push({ userId, recovery: { code: `OWED_${r.month}`, label: `Owed from the salary of ${payrollMonthLabel(r.month)}`, ground: "ADVANCE", amount: r.owed }, owed: true });
}

/** Opens every result, checks it against its mark and the marks against the fingerprint. null: something is not what was worked out. */
export async function checkStoredResults(tx: Tx, run: HrSalaryRun, salt: string): Promise<Effects | null> {
  const out: Effects = { moves: new Map(), items: [], corrections: [], batches: [], tax: [], carried: [] };
  const marks: Array<{ userId: string; mac: string }> = [];
  let good = true;
  await eachResult(
    tx,
    run.calcId ?? "",
    { inputEnc: false, resultEnc: false, sumsEnc: false, refusalEnc: false },
    (rows) => {
      for (const row of rows) {
        const open = openChecked(row, salt);
        marks.push({ userId: row.userId, mac: row.mac });
        if (open === null) good = false;
        else if (row.state === "OK" && open.result && open.input) effectsOfPerson(out, row.userId, open.uses, open.result, open.input);
      }
    },
    100
  );
  return good && run.fingerprint === fingerprintOf(salt, { month: run.month, factsMac: run.factsMac ?? "" }, marks) ? out : null;
}

async function claimIdsOf(tx: Tx, batchIds: readonly string[]): Promise<string[]> {
  if (batchIds.length === 0) return [];
  return uniqueIds((await tx.hrExpenseBatchClaim.findMany({ where: { batchId: { in: [...batchIds] } }, select: { claimId: true } })).map((c) => c.claimId));
}
/** The claims, then the batches, locked in the order the expenses module uses. */
export async function claimsOfBatches(tx: Tx, batchIds: readonly string[]) {
  const claims = await lockHrExpenseClaims(tx, await claimIdsOf(tx, batchIds));
  for (const id of uniqueIds(batchIds)) await tx.$queryRaw`SELECT id FROM \`HrExpenseBatch\` WHERE id = ${id} FOR UPDATE`;
  return claims;
}

/** Locks what the run uses, asks whether it is all still true, then writes balances, corrections, carried amounts and who pays which batch. The moment before the facts were read again, or null. */
export async function applyApproval(tx: Tx, run: HrSalaryRun, effects: Effects, stillTrue: () => Promise<MonthFacts | null>): Promise<Date | null> {
  const itemIds = uniqueIds(effects.items);
  for (const id of itemIds) await tx.$queryRaw`SELECT id FROM \`HrSalaryItem\` WHERE id = ${id} FOR UPDATE`;
  const correctionIds = uniqueIds(effects.corrections);
  for (const id of correctionIds) await tx.$queryRaw`SELECT id FROM \`HrSalaryCorrection\` WHERE id = ${id} FOR UPDATE`;
  // A person who changes their declaration now waits, and their change counts from the next run.
  const declarations = uniqueIds(effects.tax);
  if (declarations.length > 0) await tx.$queryRaw`SELECT id FROM \`HrSalaryDeclaration\` WHERE id IN (${Prisma.join(declarations)}) ORDER BY id FOR UPDATE`;
  // The batches of a month are paid by its run. A settlement leaves them alone.
  const ofMonth = run.kind === "MONTH" ? await openExpenseBatches(tx, run.month) : [];
  const batches = uniqueIds([...effects.batches, ...ofMonth.map((b) => b.id)]);
  await claimsOfBatches(tx, batches);
  const readAt = new Date();
  const facts = await stillTrue();
  if (facts === null) return null;

  const moved = [...effects.moves];
  await tx.hrSalaryMovement.createMany({
    data: moved.map(([itemId, move]) => {
      const id = randomUUID();
      return { id, itemId, runId: run.id, month: run.month, amountsEnc: sealMovement(id, move) };
    })
  });
  const settled = moved.filter(([, m]) => m.open === 0n).map(([itemId]) => itemId);
  await tx.hrSalaryItem.updateMany({ where: { id: { in: settled } }, data: { state: "DONE", version: { increment: 1 } } });
  const next = effects.carried.map(({ userId, recovery, owed }) => {
    const id = randomUUID();
    const details = { label: labelInWords(recovery.label), amount: amountText(recovery.amount), agreement: `Carried forward from the salary of ${payrollMonthLabel(run.month)}.`, instalment: null, yearlyInterestPercent: null, ground: recovery.ground, ...(owed ? { owed } : {}) };
    // Nobody wrote it: it comes from figures two people have approved.
    return { id, kind: "RECOVERY", userId, month: run.month, state: "ACTIVE", detailsEnc: sealItem(id, details), fromRunId: run.id, writerIds: [], createdById: run.startedById, updatedById: run.startedById };
  });
  await tx.hrSalaryItem.createMany({ data: next });
  await tx.hrSalaryCorrection.updateMany({ where: { id: { in: correctionIds }, state: "ACCEPTED" }, data: { state: "PAID", openKey: null, inRunId: run.id, version: { increment: 1 } } });
  // A batch without anybody of this run stays open: runBlockers refuses one with a claim of somebody who isn't paid here.
  await tx.hrExpenseBatch.updateMany({ where: { id: { in: batches }, status: "OPEN", salaryRunId: null }, data: { salaryRunId: run.id } });
  await stampClosings(tx, run.id, facts.closings);
  return readAt;
}
