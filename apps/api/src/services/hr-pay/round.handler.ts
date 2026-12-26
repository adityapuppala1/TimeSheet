/**
 * PAY_ROUND (programme phase 8 D18, D20): one approval for a whole pay review. Workspace scope; the field is the id of the review, so one
 * request waits for each. `viewPermission: hr:pay`, so an approver holds hr:approve AND hr:pay in one role.
 *
 * The payload names the version, a SHA-256 of every line and the people who may approve. Approving reads everything again under the
 * review's lock: another version, another line, or an approver who is in the review or worked on it is refused, and nothing is applied.
 * Approving only sets APPLYING; apply-round.ts writes the records after the commit.
 */
import { z } from "zod";
import { permissions } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { registerHrChangeHandler, type HrChangeHandler } from "../hr-change/registry.js";
import type { Prisma } from "@prisma/client";
import { applyPayRound } from "./apply-round.js";
import { PAY_OWN_LINE, payChanged, payNotFound, payState } from "./errors.js";
import { PAY_MASK } from "./record-change.handler.js";
import { excludedFromRound, hashOf, isAmong, loadPayLines, loadPayRound, type PayRound } from "./round-data.js";
import { lockPayRound } from "./round-write.js";

export interface PayRoundPayload {
  roundId: string;
  version: number;
  hash: string;
  approverIds: string[];
}
const id = z.string().min(1).max(191);
const payloadSchema: z.ZodType<PayRoundPayload> = z.strictObject({ roundId: id, version: z.number().int().min(1), hash: z.string().regex(/^[0-9a-f]{64}$/), approverIds: z.array(id).max(5000) });

/** Locked, still a draft, and the version that was sent. */
async function lockedRound(tx: Prisma.TransactionClient, payload: PayRoundPayload): Promise<PayRound> {
  await lockPayRound(tx, payload.roundId);
  const round = await loadPayRound(tx, payload.roundId);
  if (!round) throw payNotFound();
  if (round.stored !== "DRAFT") throw payState("This pay review is not waiting for approval any more.");
  if (round.version !== payload.version) throw payChanged();
  return round;
}

export const PAY_ROUND_HANDLER: HrChangeHandler<PayRoundPayload> = {
  kind: "PAY_ROUND",
  module: "pay",
  scope: "workspace",
  sensitive: false,
  viewPermission: permissions.HR_PAY,
  payloadSchema,
  field: (payload) => payload.roundId,
  fieldLabel: () => "Pay review",
  // Who may prepare one is decided in rounds.ts, before this: the people named in the settings hold hr:view, not hr:pay.
  mayMake: (actor) => actor.permissions.includes(permissions.HR_PAY) || actor.permissions.includes(permissions.HR_VIEW),
  readBefore: async (tx, _subject, payload) => {
    const round = await lockedRound(tx, payload);
    return `Being prepared, version ${round.version}`;
  },
  after: () => "Every line of the pay review as it was sent. Open the review to read the figures.",
  mask: () => PAY_MASK,
  refuseChecker: (checkerId, payload) => (payload.approverIds.some((a) => sameUserId(a, checkerId)) ? null : PAY_OWN_LINE),
  apply: async ({ tx, requestId, makerId, checkerId, payload }) => {
    const round = await lockedRound(tx, payload);
    const lines = await loadPayLines(tx, round);
    if (hashOf(round, lines) !== payload.hash) throw payChanged();
    if (isAmong(await excludedFromRound(tx, round, lines), checkerId)) throw new AppError(403, PAY_OWN_LINE.message, { code: PAY_OWN_LINE.code });
    await tx.hrPayRound.update({ where: { id: round.id }, data: { status: "APPLYING", version: { increment: 1 }, requestId, submittedById: makerId, approvedById: checkerId, approvedAt: new Date() }, select: { id: true } });
  },
  afterApproved: async ({ payload }) => {
    await applyPayRound(payload.roundId);
  }
};

registerHrChangeHandler(PAY_ROUND_HANDLER);
