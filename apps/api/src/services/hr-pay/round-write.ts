/**
 * The one way a pay review is written (programme phase 8, race 6): the actor's User row, the review's row FOR UPDATE, then everything read
 * again under that lock. An approval takes the same row, so an edit either raises the version before it, or finds the review waiting.
 */
import type { Prisma } from "@prisma/client";
import { hrOrgBusy } from "../hr-organisation/org-shared.js";
import { hrSubjectTransaction, lockProfileSubject } from "../hr-profile/profile.service.js";
import type { HrPayActor } from "./access.js";
import { payChanged, payState } from "./errors.js";
import { payRoundSight, type PayRoundSight } from "./round-access.js";
import type { PayRound } from "./round-data.js";

type Tx = Prisma.TransactionClient;

const BLOCKED: Record<Exclude<PayRound["status"], "DRAFT">, string> = {
  WAITING: "This pay review is waiting for approval. Withdraw it first.",
  APPLYING: "This pay review was approved. It cannot be changed any more.",
  DONE: "This pay review is done. It cannot be changed any more.",
  CANCELLED: "This pay review was cancelled."
};
export function assertDraft(round: PayRound): void {
  if (round.status !== "DRAFT") throw payState(BLOCKED[round.status]);
}
export const lockPayRound = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM \`HrPayRound\` WHERE id = ${id} FOR UPDATE`;

/** `seen`: the version of the review; null where a line's own version is compared. */
export async function writePayRound<T>(actor: HrPayActor, id: string, seen: number | null, work: (tx: Tx, sight: PayRoundSight) => Promise<T>, timeout?: number): Promise<T> {
  // Found and allowed before anything is locked.
  await payRoundSight(actor, id);
  return hrSubjectTransaction(async (tx) => {
    await lockProfileSubject(tx, actor.id);
    await lockPayRound(tx, id);
    const sight = await payRoundSight(actor, id, tx);
    if (seen !== null && sight.round.version !== seen) throw payChanged();
    assertDraft(sight.round);
    return work(tx, sight);
  }, hrOrgBusy, timeout);
}
export const raiseVersion = (tx: Tx, id: string, data: Prisma.HrPayRoundUpdateInput = {}) => tx.hrPayRound.update({ where: { id }, data: { ...data, version: { increment: 1 } }, select: { id: true } });
