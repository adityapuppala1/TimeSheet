/**
 * The calls still to make. Queued in the transaction of the change that asks for them, so nothing is sent for a change that was not
 * saved. `once` makes a second queueing of the same call do nothing. A leaf: other HR modules import it.
 */
import type { Prisma } from "@prisma/client";
import type { HrServiceSendAction } from "./provider.js";

type Tx = Prisma.TransactionClient;
export type HrServiceTaskAction = HrServiceSendAction | "FETCH";
export const HR_SEND_ACTIONS: readonly string[] = ["PUBLISH", "REQUEST", "SEND"];
/** They take back what a service has: given up late, and never silently (outbox.ts, leftovers.ts). */
export const HR_TAKE_BACKS: readonly string[] = ["CLOSE", "CANCEL"];

export async function queueHrServiceTx(tx: Tx, row: { id: string; kind: string }, action: HrServiceTaskAction, once: string, now: Date = new Date()): Promise<void> {
  await tx.hrServiceTask.createMany({ data: [{ requestId: row.id, kind: row.kind, action, onceKey: `${row.id}:${action}:${once}`, runAfter: now }], skipDuplicates: true });
}

/**
 * Asks the service to take something back. The call carries the service's own id, so the item keeps none after a CANCEL. One that is
 * waiting for its next try goes at once, with all its tries again. The caller holds the row's lock.
 *
 * An item that was cancelled before has no id of its own any more: the call that did not work out still has it, so this one asks for the
 * same thing. Without it, nothing would be asked and the item would count as gone.
 */
export async function queueHrTakeBackTx(tx: Tx, row: { id: string; kind: string; externalId: string | null }, action: "CLOSE" | "CANCEL", once: string, now: Date = new Date()): Promise<void> {
  const id = row.externalId ?? (await tx.hrServiceTask.findFirst({ where: { requestId: row.id, action: { in: [...HR_TAKE_BACKS] }, status: { not: "DONE" }, externalId: { not: null } }, orderBy: { createdAt: "desc" }, select: { externalId: true } }))?.externalId ?? null;
  const externalId = id === null ? {} : { externalId: id };
  const { count } = await tx.hrServiceTask.updateMany({ where: { requestId: row.id, action, status: "WAITING" }, data: { ...externalId, runAfter: now, attempts: 0 } });
  if (count === 0) await tx.hrServiceTask.createMany({ data: [{ requestId: row.id, kind: row.kind, action, onceKey: [row.id, action, once].join(":"), runAfter: now, ...externalId }], skipDuplicates: true });
  if (action === "CANCEL") await tx.hrServiceRequest.update({ where: { id: row.id }, data: { externalId: null, url: null }, select: { id: true } });
}

/** What has not left yet is not sent any more. One that is leaving right now stays, and is followed by the call that takes it back. */
export async function dropWaitingHrServiceTx(tx: Tx, requestIds: readonly string[]): Promise<void> {
  await tx.hrServiceTask.deleteMany({ where: { requestId: { in: [...requestIds] }, status: "WAITING", action: { notIn: [...HR_TAKE_BACKS] } } });
}
