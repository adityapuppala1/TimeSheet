/**
 * The two payments of a final settlement: wages with everything but gratuity, and gratuity. Each has its own last day by law and its own day of
 * payment. The amounts are those of the approved result; nothing is worked out here.
 */
import type { HrSalaryRun, HrSalarySettlement } from "@prisma/client";
import type { HrSalaryOwnSettlement, HrSalarySettlementPart } from "@timesheet/shared";
import { amountText, dayInWords, type Tx } from "./core.js";
import { openSums, type ResultSums } from "./gather.js";

export type Amounts = NonNullable<ResultSums["parts"]>;
type Row = Pick<HrSalarySettlement, "wagesDueOn" | "gratuityDueOn" | "wagesPaidOn" | "gratuityPaidOn" | "wagesRef" | "gratuityRef">;
export interface Payment {
  part: HrSalarySettlementPart;
  /** null: not worked out, or destroyed after the time to keep it. */
  amount: bigint | null;
  dueOn: string | null;
  paidOn: string | null;
  reference: string;
}
export async function amountsOf(db: Tx, run: Pick<HrSalaryRun, "calcId">): Promise<Amounts | null> {
  const row = run.calcId === null ? null : await db.hrSalaryResult.findFirst({ where: { calcId: run.calcId, state: "OK" }, omit: { sumsEnc: false } });
  return (row && openSums(row)?.parts) ?? null;
}
export const paymentsOf = (row: Row, amounts: Amounts | null): Payment[] => [
  { part: "WAGES", amount: amounts?.wages ?? null, dueOn: row.wagesDueOn, paidOn: row.wagesPaidOn, reference: row.wagesRef },
  { part: "GRATUITY", amount: amounts?.gratuity ?? null, dueOn: row.gratuityDueOn, paidOn: row.gratuityPaidOn, reference: row.gratuityRef }
];
/** For the person themselves, of a run that is approved: the caller has checked that and whose it is. null: a usual month. */
export async function ownSettlement(db: Tx, run: Pick<HrSalaryRun, "id" | "kind">, amounts: Amounts | null): Promise<HrSalaryOwnSettlement | null> {
  const row = run.kind === "SETTLEMENT" ? await db.hrSalarySettlement.findUnique({ where: { id: run.id } }) : null;
  return row && { lastDay: row.lastDay, payments: paymentsOf(row, amounts).flatMap(({ part, amount, dueOn, paidOn }) => (amount === null ? [] : [{ part, amount: amountText(amount), dueOn, paidOn }])) };
}
/** Something to pay, and nobody has recorded that it was. */
export const isOpenPayment = (p: Payment): boolean => p.amount !== null && p.amount > 0n && p.paidOn === null;
export const paidAlready = (p: Pick<Payment, "paidOn">): string | null => (p.paidOn === null ? null : `This payment is recorded as made on ${dayInWords(p.paidOn)}. Whoever uploads a bank list of it now may pay it twice.`);
