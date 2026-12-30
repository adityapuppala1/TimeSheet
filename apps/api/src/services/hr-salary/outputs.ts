/**
 * What comes out of an approved month starts here. A result is used only if it is the very one that was approved: every one is opened against
 * its own mark, and the marks together against the fingerprint the approver confirmed. An approved run never changes, so nothing is locked.
 */
import { isDeepStrictEqual } from "node:util";
import type { HrSalaryRun } from "@prisma/client";
import type { HrSalaryTotals } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { openHrText } from "../hr-support/seal.js";
import type { MonthInput, MonthResult } from "../salary-tax/engine/index.js";
import { fingerprintOf, openSalt } from "./calculate.js";
import { salaryNotFound, salaryState, type Tx } from "./core.js";
import { eachResult } from "./gather.js";
import { openChecked, Totals } from "./result.js";

export const APPROVED = { in: ["APPROVED", "PAID"] };
/** With its key and its sums, for this program only. */
export type ApprovedRun = HrSalaryRun & { saltEnc: string | null; totalsEnc: string | null };
const WITH_KEY = { omit: { saltEnc: false, totalsEnc: false, sentBackReasonEnc: false } } as const;

export const NOT_WHAT_WAS_APPROVED = "What is stored is not what was approved, so nothing can be made from it. Tell whoever looks after the server.";
export const AMOUNTS_DESTROYED = "The amounts of somebody in this month were destroyed after the time to keep them. No file can be made of it any more.";

export async function loadApprovedRun(id: string): Promise<ApprovedRun> {
  const run = await prisma.hrSalaryRun.findUnique({ where: { id }, ...WITH_KEY });
  if (run?.id !== id) throw salaryNotFound();
  if (run.state !== "APPROVED" && run.state !== "PAID") throw salaryState("Only an approved month has payslips and files.");
  return run;
}
/** The approved runs of these months, with the settlements in them, from the oldest. */
export const approvedRunsOf = (db: Tx, months: readonly string[]): Promise<ApprovedRun[]> => db.hrSalaryRun.findMany({ where: { month: { in: [...months] }, state: APPROVED }, orderBy: [{ month: "asc" }, { kind: "asc" }, { id: "asc" }], ...WITH_KEY });
/** The approved run that paid this person in a month: the month's own, or their final settlement. Never both. */
export async function approvedRunWith(month: string, userId: string): Promise<ApprovedRun | null> {
  const mine = await prisma.hrSalaryResult.findMany({ where: { userId, state: "OK", erasedAt: null }, select: { calcId: true } });
  return prisma.hrSalaryRun.findFirst({ where: { month, state: APPROVED, calcId: { in: mine.map((r) => r.calcId) } }, ...WITH_KEY });
}

export interface PaidPerson {
  userId: string;
  input: MonthInput;
  result: MonthResult;
  /** Of the account the approver saw: its keyed mark and its IFSC. `ifsc` undefined: a result from before it was kept. */
  paidTo: { bank: string | null; ifsc?: string | null };
}
/** The lines stand in the order the people came in, and the database keeps no order. */
const inOrder = (t: HrSalaryTotals) => ({ ...t, byCode: new Map(t.byCode.map((l) => [l.code, l.amount])) });
/** Everybody the run pays, with the run's own totals. Refuses when anything is not what was approved, or doesn't come to the same sums. */
export async function openApprovedRun(run: ApprovedRun): Promise<{ people: PaidPerson[]; totals: HrSalaryTotals }> {
  const salt = openSalt(run);
  const people: PaidPerson[] = [];
  const marks: Array<{ userId: string; mac: string }> = [];
  const again = new Totals();
  let destroyed = false;
  let good = true;
  await eachResult(
    prisma,
    run.calcId ?? "",
    { inputEnc: false, resultEnc: false, sumsEnc: false, refusalEnc: false },
    (rows) => {
      for (const row of rows) {
        marks.push({ userId: row.userId, mac: row.mac });
        if (row.inputEnc === null) {
          destroyed ||= row.state === "OK";
          continue;
        }
        const open = openChecked(row, salt);
        if (open === null) good = false;
        else if (row.state === "OK" && open.input && open.result) {
          again.add(open.result);
          people.push({ userId: row.userId, input: open.input, result: open.result, paidTo: { bank: open.sums?.bank ?? null, ifsc: open.sums?.ifsc } });
        }
      }
    },
    100
  );
  if (destroyed) throw salaryState(AMOUNTS_DESTROYED);
  const text = openHrText("HrSalaryRun", run.id, "totals", run.totalsEnc);
  const totals = text === null ? null : (JSON.parse(text) as HrSalaryTotals);
  const same = totals !== null && isDeepStrictEqual(inOrder(totals), inOrder(again.view()));
  if (!good || !same || run.fingerprint !== fingerprintOf(salt, { month: run.month, factsMac: run.factsMac ?? "" }, marks)) throw salaryState(NOT_WHAT_WAS_APPROVED);
  return { people, totals };
}
