/** A stored correction opened, and what somebody has given up on behalf of the company since the last approved run. */
import type { HrSalaryClosedHow, HrSalaryClosedKind, HrSalaryUndecided } from "@timesheet/shared";
import { openHrText } from "../hr-support/seal.js";
import type { Correction, Paise } from "../salary-tax/engine/index.js";
import { uniqueIds, unpack, type Tx } from "./core.js";
import { owedBy } from "./give-ups.js";
import { loadItems } from "./items.js";
import { labelInWords } from "./words.js";

export interface CorrectionDetails {
  diff: Correction;
  /** The month as it is right, without the explanation, and what was contributed for it: the next correction is measured against it. */
  again: Record<string, unknown>;
  /** The state whose professional tax was in the figures this one is measured against (null: not kept), and in the month worked out again. Older ones have neither. */
  states?: [before: string | null, now: string];
  /** What an authority gave back after this one was paid. `again` has it taken off what was contributed. */
  returned?: Array<{ lines: Array<{ code: string; label: string; amount: Paise }>; note: string; byId: string; at: string }>;
  /** Who recorded such a return on the version this one is measured against: a hand in the run that uses it. */
  hands?: string[];
}
export const openCorrection = (row: { id: string; detailsEnc: string | null }): CorrectionDetails | null => {
  const text = openHrText("HrSalaryCorrection", row.id, "details", row.detailsEnc);
  return text === null ? null : unpack<CorrectionDetails>(text);
};

/** What it does to the person's pay. Contributions that were too high are only listed, so they are not in it. */
export const netForPerson = ({ earnings, deductions }: Correction): Paise => earnings - deductions.reduce((t, l) => t + (l.amount > 0n ? l.amount : 0n), 0n);

/** Money nobody will ask for any more, or not now, and an approved bonus nobody will pay, or not now. `id`: of its line in HrSalaryGiveUp. */
export interface Closing {
  id: string;
  /** BONUS: a statutory bonus two people have approved. The money is the person's then, and not the company's. */
  kind: HrSalaryClosedKind | "BONUS";
  how: HrSalaryClosedHow;
  userId: string;
  label: string;
  /** Why it was closed, as far as it was asked. */
  reason: string;
  byId: string;
  at: Date;
}
async function find(db: Tx, inRunId: string | null): Promise<Closing[]> {
  const rows = await db.hrSalaryGiveUp.findMany({ where: { inRunId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const idsOf = (key: "itemId" | "correctionId") => ({ in: uniqueIds(rows.flatMap((r) => r[key] ?? [])) });
  const [items, corrections] = await Promise.all([loadItems(db, { id: idsOf("itemId"), erasedAt: null }), db.hrSalaryCorrection.findMany({ where: { id: idsOf("correctionId") }, omit: { detailsEnc: false } })]);
  return rows.flatMap((r): Closing[] => {
    const same = { id: r.id, how: r.how as HrSalaryClosedHow, byId: r.byId, at: r.createdAt };
    const item = items.find((i) => i.id === r.itemId);
    if (item) return [{ ...same, kind: item.details.bonus ? "BONUS" : (item.kind as "LOAN" | "RECOVERY"), userId: item.userId, label: labelInWords(item.details.label), reason: (r.how === "CLOSED" && item.details.closedReason) || "" }];
    const correction = corrections.find((c) => c.id === r.correctionId);
    const details = correction && openCorrection(correction);
    const kind = details ? owedBy(details.diff) : null;
    return correction && kind ? [{ ...same, kind, userId: correction.userId, label: correction.forMonth, reason: "" }] : [];
  });
}
/** Those no approved run has listed yet: they belong to the run being made. Whatever month the item was moved to. */
export const openClosings = (db: Tx) => find(db, null);
/** Those an approved run has listed. */
export const closingsOfRun = (db: Tx, runId: string) => find(db, runId);
/** Written by the approval: each is listed on one approved run. */
export async function stampClosings(tx: Tx, runId: string, closings: readonly Closing[]): Promise<void> {
  await tx.hrSalaryGiveUp.updateMany({ where: { id: { in: closings.map((c) => c.id) }, inRunId: null }, data: { inRunId: runId } });
}

/** Corrections nobody has decided that would take something back or make missed contributions. Also one that was opened again. */
export async function undecidedCorrections(db: Tx, month: string, userId?: string): Promise<Array<Omit<HrSalaryUndecided, "name">>> {
  const rows = await db.hrSalaryCorrection.findMany({ where: { state: "PROPOSED", forMonth: { lt: month }, ...(userId ? { userId } : {}) }, omit: { detailsEnc: false }, orderBy: [{ forMonth: "asc" }, { id: "asc" }] });
  return rows.flatMap((r) => {
    const details = openCorrection(r);
    const kind = details && owedBy(details.diff);
    return kind ? [{ userId: r.userId, kind, forMonth: r.forMonth }] : [];
  });
}
