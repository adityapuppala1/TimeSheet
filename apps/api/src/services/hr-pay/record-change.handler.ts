/**
 * PAY_RECORD (programme phase 8 D18): one person's pay, asked for by one and approved by another. Not "sensitive" in the engine's sense: the
 * person is not told before the pay counts, and HR_SUBJECT_HIDDEN_KINDS keeps the request from them. `viewPermission: hr:pay`, so an
 * approver holds hr:approve AND hr:pay in one role; whoever made a request always sees it.
 *
 * The masks say "Hidden", whatever the values are. The values themselves are read by "Show values" (hr.pay_viewed). A record that was
 * added or taken out meanwhile raises HrPayPerson.version, and the approval is refused as stale.
 */
import { z } from "zod";
import { formatHrPay, HR_PAY_REASON_LABELS, hrPayReasons, hrPaySchema, hrPaySources, hrPayTotal, permissions, type HrPay, type HrPayReason, type HrPaySource } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { registerHrChangeHandler, type HrChangeHandler } from "../hr-change/registry.js";
import { addPayRecord, loadPayRecords, lockPayPerson, payInForce, removePayRecord } from "./records.js";
import { tellStartedPay } from "./started.js";

export interface PayRecordPayload {
  op: "ADD" | "REMOVE";
  /** HrPayPerson.version as the maker saw it. */
  version: number;
  effectiveFrom: string;
  recordId: string | null;
  pay: HrPay | null;
  reason: HrPayReason;
  note: string;
  source: HrPaySource;
  offerId: string | null;
}

const payloadSchema: z.ZodType<PayRecordPayload> = z.strictObject({
  op: z.enum(["ADD", "REMOVE"]),
  version: z.number().int().min(0),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  recordId: z.string().min(1).max(191).nullable(),
  pay: hrPaySchema.nullable(),
  reason: z.enum(hrPayReasons),
  note: z.string().max(500),
  source: z.enum(hrPaySources),
  offerId: z.string().min(1).max(191).nullable()
});

/** One at a time for each person: the field is fixed, so the engine's pending key allows one. */
export const PAY_RECORD_FIELD = "pay";
export const PAY_MASK = "Hidden";

/** "INR 12,00,000 a year from 2027-04-01 (Basic pay 6,00,000, ...)": shown by "Show values" only. */
export function payText(pay: HrPay, from: string): string {
  const parts = pay.lines.map((l) => `${l.label} ${formatHrPay(l.amount, pay.currency)}`).join(", ");
  return `${formatHrPay(hrPayTotal(pay), pay.currency)} a year from ${from} (${parts})`;
}

function afterText(p: PayRecordPayload): string {
  const note = p.note === "" ? "" : `. Note: ${p.note}`;
  if (p.op === "REMOVE" || p.pay === null) return `The record from ${p.effectiveFrom} is taken out${note}`;
  return `${payText(p.pay, p.effectiveFrom)}. Reason: ${HR_PAY_REASON_LABELS[p.reason]}${note}`;
}

const stale = () => new AppError(409, "This pay changed after the request was made. Reject it and ask again.", { code: "HR_BEFORE_CHANGED" });

export const PAY_RECORD_HANDLER: HrChangeHandler<PayRecordPayload> = {
  kind: "PAY_RECORD",
  module: "pay",
  sensitive: false,
  viewPermission: permissions.HR_PAY,
  // A last correction may come after the last day.
  allowInactiveSubject: true,
  payloadSchema,
  field: () => PAY_RECORD_FIELD,
  fieldLabel: () => "Yearly pay",
  // Who may prepare pay is decided in person.ts, before this: the people named in the settings hold hr:view, not hr:pay.
  mayMake: (actor, subjectUserId) => actor.id !== subjectUserId && (actor.permissions.includes(permissions.HR_PAY) || actor.permissions.includes(permissions.HR_VIEW)),
  readBefore: async (tx, userId, payload) => {
    await assertHrUserNotErased(tx, userId);
    const records = await loadPayRecords(tx, [userId], { liveKey: { not: null } });
    const before = payload.op === "REMOVE" ? records.find((r) => r.id === payload.recordId) : payInForce(records, payload.effectiveFrom);
    return before ? payText(before.pay, before.effectiveFrom) : null;
  },
  after: afterText,
  mask: () => PAY_MASK,
  apply: async ({ tx, requestId, subjectUserId, makerId, checkerId, payload }) => {
    if ((await lockPayPerson(tx, subjectUserId)) !== payload.version) throw stale();
    if (payload.op === "REMOVE") {
      if (payload.recordId === null || !(await removePayRecord(tx, { userId: subjectUserId, recordId: payload.recordId, requestId, checkerId, makerId }))) throw stale();
      return;
    }
    if (payload.pay === null) throw stale();
    const { effectiveFrom, pay, note, reason, source, offerId } = payload;
    await addPayRecord(tx, { userId: subjectUserId, effectiveFrom, pay, note, reason, source, offerId, requestId, preparedById: makerId, approvedById: checkerId });
  },
  afterApproved: async () => {
    await tellStartedPay();
  }
};

registerHrChangeHandler(PAY_RECORD_HANDLER);
