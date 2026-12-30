/**
 * Pay records (programme phase 8 D16): one live record a person and first day, sealed, never edited. A later one of the same day replaces
 * it; both stay in the history. Every writer locks the person's User row, then HrPayPerson, and raises its version.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { hrPaySchema, hrPayTotal, type HrPay, type HrPayReason, type HrPayRecordState, type HrPaySource } from "@timesheet/shared";
import { dateKeyToUtc } from "../../utils/recipient-time.js";
import { auditTx } from "../audit.service.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";

type Tx = Prisma.TransactionClient;
export const dayKey = (d: Date) => d.toISOString().slice(0, 10);

const KEY_MAX = 191;
/** Pure: the unique key of a record that counts. */
export function payLiveKey(userId: string, day: string): string {
  const key = `${userId}:${day}`;
  return key.length <= KEY_MAX ? key : createHash("sha256").update(key).digest("hex");
}

export type PaySealEntity = "HrPayRecord" | "HrPayRoundLine";
export const sealPay = (entity: PaySealEntity, id: string, pay: HrPay) => sealHrText(entity, id, "pay", JSON.stringify(pay));
export function openPay(entity: PaySealEntity, id: string, sealed: string | null): HrPay | null {
  const text = openHrText(entity, id, "pay", sealed);
  return text === null ? null : hrPaySchema.parse(JSON.parse(text));
}
/** "" is stored as null: there is nothing to keep secret. */
export const sealNote = (entity: PaySealEntity, id: string, note: string) => (note === "" ? null : sealHrText(entity, id, "note", note));
export const openNote = (entity: PaySealEntity, id: string, sealed: string | null) => openHrText(entity, id, "note", sealed) ?? "";

const RECORD = {
  id: true,
  userId: true,
  effectiveFrom: true,
  liveKey: true,
  payEnc: true,
  reason: true,
  source: true,
  roundId: true,
  preparedById: true,
  approvedById: true,
  approvedAt: true,
  endedAs: true
} as const satisfies Prisma.HrPayRecordSelect;

export interface PayRecord extends Omit<Prisma.HrPayRecordGetPayload<{ select: typeof RECORD }>, "payEnc" | "effectiveFrom" | "liveKey" | "reason" | "source"> {
  effectiveFrom: string;
  live: boolean;
  pay: HrPay;
  total: number;
  reason: HrPayReason;
  source: HrPaySource;
}

/** Newest first day first, then the latest approved. Erased ones have no figures and are left out. */
export async function loadPayRecords(db: Tx, userIds: readonly string[], where: Prisma.HrPayRecordWhereInput = {}): Promise<PayRecord[]> {
  if (userIds.length === 0) return [];
  const rows = await db.hrPayRecord.findMany({ where: { AND: [{ userId: { in: [...new Set(userIds)] }, erasedAt: null }, where] }, select: RECORD, orderBy: [{ effectiveFrom: "desc" }, { approvedAt: "desc" }, { id: "asc" }] });
  return rows.flatMap(({ payEnc, effectiveFrom, liveKey, reason, source, ...row }) => {
    const pay = openPay("HrPayRecord", row.id, payEnc);
    return pay === null ? [] : [{ ...row, effectiveFrom: dayKey(effectiveFrom), live: liveKey !== null, pay, total: hrPayTotal(pay), reason: reason as HrPayReason, source: source as HrPaySource }];
  });
}

/** Has a record that holds on or before this day been approved after that time? For the months of a salary that is paid already. */
export const payApprovedLate = async (db: Tx, after: Date, day: string): Promise<boolean> => (await db.hrPayRecord.count({ where: { approvedAt: { gt: after }, effectiveFrom: { lte: dateKeyToUtc(day) }, liveKey: { not: null } } })) > 0;

/** Pure: the record that counts on a day: the latest live one that has started. `records`: newest first, of one person. */
export const payInForce = <T extends { effectiveFrom: string; live: boolean }>(records: readonly T[], day: string): T | null => records.find((r) => r.live && r.effectiveFrom <= day) ?? null;

/** Pure. */
export function payRecordState(record: { id: string; effectiveFrom: string; live: boolean; endedAs: string | null }, currentId: string | null, today: string): HrPayRecordState {
  if (!record.live) return record.endedAs === "REMOVED" ? "REMOVED" : "REPLACED";
  if (record.effectiveFrom > today) return "UPCOMING";
  return record.id === currentId ? "CURRENT" : "PAST";
}

/** Under the person's User row lock: their HrPayPerson row, made when missing, locked, with the version it has. */
export async function lockPayPerson(tx: Tx, userId: string): Promise<number> {
  await assertHrUserNotErased(tx, userId);
  await tx.$executeRaw`INSERT IGNORE INTO \`HrPayPerson\` (id, version, createdAt, updatedAt) VALUES (${userId}, 0, NOW(3), NOW(3))`;
  const [row] = await tx.$queryRaw<Array<{ version: number }>>`SELECT version FROM \`HrPayPerson\` WHERE id = ${userId} FOR UPDATE`;
  return row.version;
}
export const payVersionOf = async (db: Tx, userId: string) => (await db.hrPayPerson.findUnique({ where: { id: userId }, select: { version: true } }))?.version ?? 0;

export interface NewPayRecord {
  userId: string;
  effectiveFrom: string;
  pay: HrPay;
  note: string;
  reason: HrPayReason;
  source: HrPaySource;
  offerId?: string | null;
  roundId?: string | null;
  requestId: string;
  preparedById: string;
  approvedById: string;
}

/** Call under lockPayPerson. A live record of the same day is replaced. */
export async function addPayRecord(tx: Tx, input: NewPayRecord): Promise<string> {
  const { userId, effectiveFrom, pay, note, ...rest } = input;
  const id = randomUUID();
  const now = new Date();
  const liveKey = payLiveKey(userId, effectiveFrom);
  const replaced = await tx.hrPayRecord.updateMany({ where: { liveKey }, data: { liveKey: null, endedAs: "REPLACED", endedAt: now, endRequestId: input.requestId } });
  await tx.hrPayRecord.create({
    // Loading today's pay on first use tells nobody: nothing changed for them.
    data: { id, userId, ...rest, effectiveFrom: dateKeyToUtc(effectiveFrom), liveKey, payEnc: sealPay("HrPayRecord", id, pay), noteEnc: sealNote("HrPayRecord", id, note), approvedAt: now, toldOn: input.source === "LOAD" ? hrToday() : null },
    select: { id: true }
  });
  await tx.hrPayPerson.update({ where: { id: userId }, data: { version: { increment: 1 } }, select: { id: true } });
  await auditTx(tx, input.approvedById, "hr.pay_record_added", "HrPayRecord", id, { subjectUserId: userId, effectiveFrom, reason: input.reason, source: input.source, roundId: input.roundId ?? null, requestId: input.requestId, preparedById: input.preparedById, replaced: replaced.count > 0 });
  return id;
}

/** Call under lockPayPerson. False: it no longer counts. */
export async function removePayRecord(tx: Tx, r: { userId: string; recordId: string; requestId: string; checkerId: string; makerId: string }): Promise<boolean> {
  const { count } = await tx.hrPayRecord.updateMany({ where: { id: r.recordId, userId: r.userId, liveKey: { not: null } }, data: { liveKey: null, endedAs: "REMOVED", endedAt: new Date(), endRequestId: r.requestId } });
  if (count === 0) return false;
  await tx.hrPayPerson.update({ where: { id: r.userId }, data: { version: { increment: 1 } }, select: { id: true } });
  await auditTx(tx, r.checkerId, "hr.pay_record_removed", "HrPayRecord", r.recordId, { subjectUserId: r.userId, requestId: r.requestId, preparedById: r.makerId });
  return true;
}
