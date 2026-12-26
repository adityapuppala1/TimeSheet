/**
 * What a service still holds and has to delete or take down: the calls that are still being tried, and those a person has to do by hand
 * at the service (outbox.ts gives up after about a week). It names nobody: the kind, the service, its id and since when.
 */
import type { HrServiceErrorCode, HrServiceKind, HrServiceLeftover } from "@timesheet/shared";
import { HR_SERVICE_ERRORS } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { addHrServiceEvent, auditHrService, HR_BY_HAND, hrFormerProvider, hrProviderIdOf, hrServiceNotFound, hrServiceState, isHrFormerProvider, kindOf, lockHrService, type HrServiceActor, type Tx } from "./core.js";
import { hrSentKeyOf, hrTakeBackIdOf, mayBeAtService, takenBackTx } from "./outbox.js";
import { HR_TAKE_BACKS } from "./queue.js";
import { hrServiceProvider } from "./registry.js";

const SHOWN = 200;
const LEFT: readonly string[] = ["FAILED", "UNCLEAR"];
const TAKE_BACK = { in: [...HR_TAKE_BACKS] };

type TakeBack = Awaited<ReturnType<typeof takeBacksOf>>[number];
/** Calls to take something back that are not done, with their item, oldest first. One for each item. */
async function takeBacksOf(db: Tx, kind?: HrServiceKind) {
  const tasks = await db.hrServiceTask.findMany({ where: { ...(kind ? { kind } : {}), action: TAKE_BACK, status: { not: "DONE" } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const rows = await db.hrServiceRequest.findMany({ where: { id: { in: tasks.map((t) => t.requestId) }, provider: { not: HR_BY_HAND } }, select: { id: true, kind: true, provider: true, externalId: true, maybeSent: true } });
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  // The last call about an item tells how it stands.
  const byItem = new Map(tasks.flatMap((task) => { const row = rowOf.get(task.requestId); return row && mayBeAtService(task, row) ? [[row.id, { task, row }] as const] : []; }));
  return [...byItem.values()];
}

function serviceNameOf(kind: HrServiceKind, provider: string): string {
  const name = hrServiceProvider(kind, hrProviderIdOf(provider))?.name ?? "A service this server no longer offers";
  return isHrFormerProvider(provider) ? `${name}, the account used before` : name;
}

const viewOf = ({ task, row }: TakeBack): HrServiceLeftover => ({
  id: task.id,
  kind: kindOf(row),
  provider: row.provider,
  service: serviceNameOf(kindOf(row), row.provider),
  reference: hrTakeBackIdOf(task, row),
  ourReference: hrSentKeyOf(row),
  maybeAnother: row.maybeSent && hrTakeBackIdOf(task, row) !== null,
  since: task.createdAt.toISOString(),
  state: LEFT.includes(task.status) ? "LEFT" : "TRYING",
  tries: task.attempts,
  code: task.errorCode !== null && Object.hasOwn(HR_SERVICE_ERRORS, task.errorCode) ? (task.errorCode as HrServiceErrorCode) : null
});
export const hrServiceLeftovers = async (): Promise<HrServiceLeftover[]> => (await takeBacksOf(prisma)).slice(0, SHOWN).map(viewOf);

/** Before the keys of a service go: what it still has to delete becomes a person's job, and only when they said so. */
export async function leaveBehindTx(tx: Tx, kind: HrServiceKind, provider: string, agreed: boolean): Promise<number> {
  const waiting = (await takeBacksOf(tx, kind)).filter(({ task, row }) => row.provider === provider && !LEFT.includes(task.status));
  if (waiting.length === 0) return 0;
  if (!agreed) {
    const what = waiting.length === 1 ? "1 item" : `${waiting.length} items`;
    throw new AppError(409, `${what} still have to be deleted at this service. Wait until that is done, or confirm that you delete them there by hand.`, { code: "HR_SERVICE_STILL_TO_DELETE" });
  }
  await tx.hrServiceTask.updateMany({ where: { id: { in: waiting.map(({ task }) => task.id) }, status: "WAITING" }, data: { status: "FAILED", errorCode: "DISCONNECTED", doneAt: new Date() } });
  return waiting.length;
}

/** The service is connected again: it is asked once more for everything a person was to delete there. */
export async function askAgainTx(tx: Tx, kind: HrServiceKind, provider: string, now: Date): Promise<void> {
  const left = (await takeBacksOf(tx, kind)).filter(({ task, row }) => row.provider === provider && LEFT.includes(task.status) && task.errorCode !== "NOT_KNOWN");
  await tx.hrServiceTask.updateMany({ where: { id: { in: left.map(({ task }) => task.id) } }, data: { status: "WAITING", attempts: 0, runAfter: now, errorCode: null, doneAt: null } });
}

/**
 * New keys, or connected again: is it still the same account? Only a person knows. What is there under another account can't be asked for
 * with these keys, and "nothing there" would count as deleted: it is followed by hand from now on.
 */
export async function settleAccountTx(tx: Tx, kind: HrServiceKind, provider: string, sameAccount: boolean | undefined): Promise<void> {
  const tasks = await tx.hrServiceTask.findMany({ where: { kind, action: TAKE_BACK, status: { not: "DONE" } }, select: { requestId: true } });
  const there = await tx.hrServiceRequest.findMany({ where: { kind, provider, OR: [{ externalId: { not: null } }, { maybeSent: true }, { id: { in: tasks.map((t) => t.requestId) } }] }, select: { id: true } });
  if (there.length === 0 || sameAccount === true) return;
  if (sameAccount === undefined) throw new AppError(409, "This service has items from before. Is this the same account?", { code: "HR_SERVICE_SAME_ACCOUNT" });
  const ids = { in: there.map((r) => r.id) };
  await tx.hrServiceTask.updateMany({ where: { requestId: ids, status: "WAITING" }, data: { status: "FAILED", errorCode: "DISCONNECTED", doneAt: new Date() } });
  await tx.hrServiceRequest.updateMany({ where: { id: ids, status: "WAITING" }, data: { status: "FAILED", errorCode: "DISCONNECTED", openKey: null } });
  await tx.hrServiceRequest.updateMany({ where: { id: ids }, data: { provider: hrFormerProvider(provider), version: { increment: 1 } } });
}

/** A person deleted it at the service. On record. */
export async function markHrLeftoverDone(actor: HrServiceActor, taskId: string): Promise<void> {
  await hrOrgTransaction(async (tx) => {
    const task = await tx.hrServiceTask.findUnique({ where: { id: taskId } });
    if (!task || !HR_TAKE_BACKS.includes(task.action)) throw hrServiceNotFound();
    const row = await lockHrService(tx, task.requestId);
    const now = await tx.hrServiceTask.findUnique({ where: { id: taskId }, select: { status: true } });
    if (!row || !now) throw hrServiceNotFound();
    if (now.status === "DONE") throw hrServiceState("This is done already. Reload the page.");
    if (now.status === "RUNNING") throw hrServiceState("The service is being asked right now. Reload the page in a moment.");
    await takenBackTx(tx, row, { id: hrTakeBackIdOf(task, row), unclearToo: true }, new Date());
    await addHrServiceEvent(tx, { kind: row.kind, requestId: row.id, direction: "HERE", action: "REMOVED", byId: actor.id });
    await auditHrService(tx, actor, "removed_by_hand", row, { provider: row.provider });
  });
}
