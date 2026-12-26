/** What the anonymiser and Download my data do with somebody's pay records (programme phase 8 D27, D28). */
import type { Prisma } from "@prisma/client";
import { HR_PAY_REASON_LABELS, HR_PAY_RECORD_STATE_LABELS } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { seesPay, type HrPayActor } from "./access.js";
import { dayKey, loadPayRecords, openNote, payInForce, payRecordState } from "./records.js";
import { getHrPaySettings } from "./settings.js";

type Tx = Prisma.TransactionClient;

export async function payEraseItems(db: Tx, userId: string): Promise<string[]> {
  const where = { userId, erasedAt: null };
  const [person, records, lines] = await Promise.all([
    db.hrPayPerson.findFirst({ where: { id: userId, erasedAt: null }, select: { id: true } }),
    db.hrPayRecord.findMany({ where, select: { id: true } }),
    db.hrPayRoundLine.findMany({ where, select: { id: true } })
  ]);
  return [...(person ? [`person:${person.id}`] : []), ...records.map((r) => `record:${r.id}`), ...lines.map((l) => `line:${l.id}`)];
}

/** A review that is not finished still holds a line about them: applying it would write a record of somebody erased. */
export async function inOpenPayReview(db: Tx, userId: string): Promise<boolean> {
  const lines = await db.hrPayRoundLine.findMany({ where: { userId }, select: { roundId: true } });
  if (lines.length === 0) return false;
  return (await db.hrPayRound.count({ where: { id: { in: lines.map((l) => l.roundId) }, status: { in: ["DRAFT", "APPLYING"] } } })) > 0;
}

/** Figures and notes go, ids and days stay. So does the note about the budget of their reviews: it can name them, and those are finished. HrPayPerson first: the lock order of every pay write. */
export async function erasePayTx(tx: Tx, rowIds: readonly string[], now: Date): Promise<void> {
  const idsOf = (kind: string) => ({ id: { in: rowIds.filter((r) => r.startsWith(`${kind}:`)).map((r) => r.slice(kind.length + 1)) } });
  const emptied = { payEnc: null, noteEnc: null, erasedAt: now };
  await tx.hrPayPerson.updateMany({ where: idsOf("person"), data: { erasedAt: now, version: { increment: 1 } } });
  await tx.hrPayRecord.updateMany({ where: idsOf("record"), data: emptied });
  const lines = await tx.hrPayRoundLine.findMany({ where: idsOf("line"), select: { roundId: true } });
  await tx.hrPayRound.updateMany({ where: { id: { in: lines.map((l) => l.roundId) }, status: { in: ["DONE", "CANCELLED"] } }, data: { overBudgetNoteEnc: null } });
  // The note of the decision on a pay review may name anybody in it, as the note about its budget may. The person's own requests are emptied by the anonymiser.
  await tx.hrChangeRequest.updateMany({ where: { kind: "PAY_ROUND", field: { in: lines.map((l) => l.roundId) }, status: { not: "PENDING" } }, data: { decisionNote: null, decisionNoteEnc: null } });
  await tx.hrPayRoundLine.updateMany({ where: idsOf("line"), data: { ...emptied, version: { increment: 1 } } });
}

const SELF_KEYS = ["effectiveFrom", "state", "total", "currency", "parts", "reason"] as const;
export const PAY_EXPORT_KEYS = { self: SELF_KEYS, hr: [...SELF_KEYS, "note"] } as const;
/** The same words in every file, so they say nothing about this person. */
export const PAY_EXPORT_NOTE = "Pay changes that were proposed and not approved are not part of this file.";
const NOT_SHOWN = `Your company does not show pay records here. Ask HR for them. ${PAY_EXPORT_NOTE}`;
const NO_ACCESS = `Pay records are not listed: that needs access to pay records. ${PAY_EXPORT_NOTE}`;

export interface PayExport {
  rows: Array<Record<string, string | number | null>>;
  note: string;
}

/** Self: what "My pay" shows. HR: every approved record with its note, only for somebody who may open it in the app. */
export async function payForExport(edition: "self" | "hr", viewer: HrPayActor, userId: string): Promise<PayExport> {
  const settings = await getHrPaySettings();
  if (edition === "self" && !settings.employeesSeePay) return { rows: [], note: NOT_SHOWN };
  if (edition === "hr" && !seesPay(viewer, settings)) return { rows: [], note: NO_ACCESS };
  if (!hrKeyRingConfigured()) return { rows: [], note: PAY_EXPORT_NOTE };
  const self = edition === "self";
  const records = await loadPayRecords(prisma, [userId], self ? { liveKey: { not: null }, effectiveFrom: { lte: hrToday() } } : {});
  const notes = self ? [] : await prisma.hrPayRecord.findMany({ where: { id: { in: records.map((r) => r.id) } }, select: { id: true, noteEnc: true } });
  const noteOf = new Map(notes.map((n) => [n.id, openNote("HrPayRecord", n.id, n.noteEnc)]));
  const today = dayKey(hrToday());
  const currentId = payInForce(records, today)?.id ?? null;
  return {
    note: PAY_EXPORT_NOTE,
    rows: records.map((r) => ({
      effectiveFrom: r.effectiveFrom,
      state: HR_PAY_RECORD_STATE_LABELS[payRecordState(r, currentId, today)],
      total: r.total,
      currency: r.pay.currency,
      parts: r.pay.lines.map((l) => `${l.label} ${l.amount}`).join("; "),
      reason: HR_PAY_REASON_LABELS[r.reason],
      note: noteOf.get(r.id) || null
    }))
  };
}
