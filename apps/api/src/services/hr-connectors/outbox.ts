/**
 * Makes the queued calls (queue.ts): right after a change and every minute, once each across replicas.
 *
 * NEVER TWICE. A task is claimed by one runner. Every try carries the same key, so a service that recognises it does the work once. When
 * an answer got lost and the service does not recognise the key, nothing is sent again: the item says so and a person decides. A runner
 * that died in the middle counts as a lost answer.
 * LIMITS: five tries at most, 1, 5, 15 and 60 minutes apart (webhook-dispatch.service.ts), and only for a failure that waiting can help.
 *
 * TAKING BACK (CLOSE, CANCEL) IS NEVER SILENT. It goes on for about a week. When it ends without success, or when nobody knows whether the
 * service has the item (`maybeSent` and no id), whoever sets up HR is told and it stays on their list until a person has done it.
 */
import type { Prisma } from "@prisma/client";
import type { HrServiceKind } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { MAX_DELIVERY_ATTEMPTS, nextRetryAt } from "../webhook-dispatch.service.js";
import { openHrConnection, type OpenHrConnection } from "./connections.js";
import { addHrServiceEvent, dateOf, dayOf, endHrServiceTx, isOver, kindOf, lockHrService, type HrServiceRow } from "./core.js";
import { tellHrLeftBehind, tellHrService } from "./notices.js";
import { hrServicePayload, type HrReadyPayload } from "./payload.js";
import { hrServiceLink, HrServiceFailure, isHrExternalId, type HrServiceCall, type HrServiceReceipt, type HrServiceSendAction } from "./provider.js";
import { HR_SEND_ACTIONS, HR_TAKE_BACKS, queueHrTakeBackTx, type HrServiceTaskAction } from "./queue.js";
import { takeHrServiceState } from "./results.js";

type Task = Prisma.HrServiceTaskGetPayload<object>;
const LOG = "[hr-services]";
const LOCK_MS = 3 * 60_000;
const BATCH = 50;
/** Doing these twice changes nothing, whatever the service recognises. */
const HARMLESS_TWICE: readonly string[] = ["UPDATE", "CLOSE", "CANCEL", "FETCH"];
const MINUTE_MS = 60_000;
/** Between the tries to take something back, in minutes: about six and a half days in all. */
const TAKE_BACK_GAPS = [1, 5, 15, 60, 180, 480, 1440, 1440, 2880, 2880];
/** Somebody may put these right within that time, so they are worth another try. */
const CAN_BE_PUT_RIGHT: readonly string[] = ["KEY_REFUSED", "ADDRESS_BLOCKED"];
const isTakeBack = (task: { action: string }) => HR_TAKE_BACKS.includes(task.action);
const UNFINISHED = { in: ["WAITING", "RUNNING"] };

/** The first time, and again after a lost answer: the same key for the same letter, check or posting. */
const providerKeyOf = (task: Task) => (HR_SEND_ACTIONS.includes(task.action) ? `${task.requestId}:${task.action}` : task.onceKey);
const FIRST_SEND: Record<string, string> = { JOB_BOARD: "PUBLISH", BACKGROUND_CHECK: "REQUEST", E_SIGNATURE: "SEND" };
/** The key the item was sent under, by which a service may find what it never confirmed. */
export const hrSentKeyOf = (row: { id: string; kind: string }) => [row.id, FIRST_SEND[row.kind]].join(":");

/* ---------- One call ---------- */

interface Answer {
  receipt: HrServiceReceipt | null;
  sentHash: string | null;
  /** The service does the work under one key once, so this answer is also about an earlier try nobody heard back from. */
  settlesUnclear: boolean;
}
/** Of a take-back: what was taken back. */
interface TakenBack {
  id: string | null;
  /** Also what the service may hold without us knowing its id. */
  unclearToo: boolean;
}

async function savedTakeBack(task: Task, taken: TakenBack): Promise<void> {
  const now = new Date();
  await hrOrgTransaction(async (tx) => {
    const row = await lockHrService(tx, task.requestId);
    await tx.hrServiceTask.update({ where: { id: task.id }, data: { status: "DONE", errorCode: null, externalId: null, lockedUntil: null, doneAt: now }, select: { id: true } });
    if (!row) return;
    await addHrServiceEvent(tx, { kind: task.kind, requestId: task.requestId, direction: "OUT", action: task.action as HrServiceSendAction });
    await takenBackTx(tx, row, taken, now);
    // Found out while this call was on its way: there may be another one.
    if (row.maybeSent && !taken.unclearToo) await queueHrTakeBackTx(tx, { ...row, externalId: null }, "CANCEL", `unclear-${task.id}`, now);
  });
}

async function savedReceipt(task: Task, { receipt, sentHash, settlesUnclear }: Answer): Promise<void> {
  const now = new Date();
  await hrOrgTransaction(async (tx) => {
    const row = await lockHrService(tx, task.requestId);
    await tx.hrServiceTask.update({ where: { id: task.id }, data: { status: "DONE", errorCode: null, externalId: null, lockedUntil: null, doneAt: now }, select: { id: true } });
    if (!row) return;
    await addHrServiceEvent(tx, { kind: task.kind, requestId: task.requestId, direction: "OUT", action: task.action as HrServiceSendAction });
    const externalId = receipt?.externalId ?? row.externalId;
    if (isOver(row)) {
      // Cancelled or erased while it was leaving: nothing is written down here, and the service is asked to take it back.
      await queueHrTakeBackTx(tx, { ...row, externalId }, "CANCEL", `late-${task.id}`, now);
      return;
    }
    const opened = row.status === "OPEN" ? {} : { status: "OPEN", openedOn: dateOf(dayOf(now)!) };
    const url = hrServiceLink(receipt?.url);
    await tx.hrServiceRequest.update({
      where: { id: row.id },
      data: { ...opened, externalId, ...(settlesUnclear ? { maybeSent: false } : {}), ...(url === null ? {} : { url }), sentHash: sentHash ?? row.sentHash, errorCode: null, version: { increment: 1 } },
      select: { id: true }
    });
  });
}

/** Settles earlier calls to take the same thing back as well. A posting that was still on is over now. */
export async function takenBackTx(tx: Prisma.TransactionClient, row: HrServiceRow, { id, unclearToo }: TakenBack, now: Date): Promise<void> {
  const same = { OR: [{ externalId: null }, ...(id === null ? [] : [{ externalId: id }])] };
  await tx.hrServiceTask.updateMany({ where: { requestId: row.id, action: { in: [...HR_TAKE_BACKS] }, status: { in: ["WAITING", "FAILED", "UNCLEAR"] }, ...same }, data: { status: "DONE", errorCode: null, externalId: null, doneAt: now } });
  await tx.hrServiceRequest.update({ where: { id: row.id }, data: { externalId: null, url: null, ...(unclearToo ? { maybeSent: false } : {}) }, select: { id: true } });
  if (!isOver(row)) await endHrServiceTx(tx, row, row.externalId === null ? "CANCELLED" : "DONE", {}, now);
}

/** What the service calls the item that is to be taken back. */
export const hrTakeBackIdOf = (task: { externalId: string | null }, row: { externalId: string | null } | null): string | null => task.externalId ?? row?.externalId ?? null;
/** Whether the service has the item, or may have it. */
export const mayBeAtService = (task: { externalId: string | null }, row: { externalId: string | null; maybeSent: boolean }): boolean => hrTakeBackIdOf(task, row) !== null || row.maybeSent;

/** The one with an id is gone, another one may still be there: from now on only that one is asked for. */
async function savedTakeBackById(task: Task, id: string): Promise<void> {
  const now = new Date();
  await hrOrgTransaction(async (tx) => {
    const row = await lockHrService(tx, task.requestId);
    await tx.hrServiceTask.updateMany({ where: { requestId: task.requestId, action: { in: [...HR_TAKE_BACKS] }, externalId: id }, data: { externalId: null } });
    if (!row) return;
    await addHrServiceEvent(tx, { kind: task.kind, requestId: task.requestId, direction: "OUT", action: task.action as HrServiceSendAction });
    await tx.hrServiceRequest.update({ where: { id: row.id }, data: { externalId: null, url: null }, select: { id: true } });
    if (!isOver(row)) await endHrServiceTx(tx, row, "DONE", {}, now);
  });
}

/**
 * By its id, by the key it was sent under, or both: "Try again" after a lost answer may have left two of them there (`maybeSent` stays).
 * Every send of an item has the same key, so the key covers whatever the service got.
 */
async function takeBack(task: Task, row: HrServiceRow, { provider, values }: OpenHrConnection): Promise<void> {
  const id = hrTakeBackIdOf(task, row);
  const call: Omit<HrServiceCall, "externalId"> = { action: task.action as HrServiceSendAction, onceKey: providerKeyOf(task), payload: null };
  if (id !== null) {
    await provider.send(values, { ...call, externalId: id });
    if (!row.maybeSent) return savedTakeBack(task, { id, unclearToo: false });
    await savedTakeBackById(task, id);
  }
  if (!provider.cancelsByKey) throw new HrServiceFailure("NOT_KNOWN", "MAYBE", false);
  // A key of its own: under the first one the service would only repeat its answer about the id.
  await provider.send(values, { ...call, onceKey: `${call.onceKey}:by-key`, externalId: null, sentKey: hrSentKeyOf(row) });
  await savedTakeBack(task, { id: null, unclearToo: true });
}

/** A letter that was stopped, a job that closed or an offer that changed is not sent. */
async function readyPayload(row: HrServiceRow): Promise<HrReadyPayload> {
  const ready = isOver(row) ? null : await hrServicePayload(row);
  if (!ready) throw new HrServiceFailure("NOT_POSSIBLE", "NO", false);
  return ready;
}

async function carryOut(task: Task, row: HrServiceRow, connection: OpenHrConnection): Promise<void> {
  const { provider, values } = connection;
  if (task.action === "FETCH") {
    if (row.externalId !== null && !isOver(row)) await takeHrServiceState(row, provider, await provider.state(values, row.externalId));
    await savedFetch(task);
    return;
  }
  if (isTakeBack(task)) return takeBack(task, row, connection);
  const ready = await readyPayload(row);
  const receipt = await provider.send(values, { action: task.action as HrServiceSendAction, onceKey: providerKeyOf(task), externalId: row.externalId, payload: ready.payload });
  // It arrived, but what came back can't be used to ask about it later.
  if (!isHrExternalId(receipt.externalId)) throw new HrServiceFailure("BAD_ANSWER", "MAYBE", false);
  await savedReceipt(task, { receipt, sentHash: ready.hash, settlesUnclear: provider.repeatSafe });
}

async function savedFetch(task: Task): Promise<void> {
  await prisma.hrServiceTask.update({ where: { id: task.id }, data: { status: "DONE", errorCode: null, lockedUntil: null, doneAt: new Date() }, select: { id: true } });
  await prisma.hrServiceRequest.updateMany({ where: { id: task.requestId, status: "OPEN", errorCode: { in: ["NO_ANSWER", "BUSY", "KEY_REFUSED", "BAD_ANSWER", "FILE_LATER", "FAULT"] } }, data: { errorCode: null } });
}

/* ---------- When it does not work ---------- */

type Verdict = "AGAIN" | "UNCLEAR" | "OVER";

export function verdictOf(task: { action: string; attempts: number }, failure: Pick<HrServiceFailure, "sent" | "again"> & { code?: string }, repeatSafe: boolean): Verdict {
  if (isTakeBack(task)) return (failure.again || CAN_BE_PUT_RIGHT.includes(failure.code ?? "")) && task.attempts <= TAKE_BACK_GAPS.length ? "AGAIN" : "OVER";
  if (failure.sent === "MAYBE" && !repeatSafe && !HARMLESS_TWICE.includes(task.action)) return "UNCLEAR";
  return failure.again && task.attempts < MAX_DELIVERY_ATTEMPTS ? "AGAIN" : "OVER";
}

const nextTryAt = (task: { action: string; attempts: number }): Date =>
  isTakeBack(task) ? new Date(Date.now() + TAKE_BACK_GAPS[task.attempts - 1] * MINUTE_MS) : (nextRetryAt(task.attempts) ?? new Date());

/** `task.attempts`: this try included. */
async function savedFailure(task: Task, failure: HrServiceFailure, repeatSafe: boolean): Promise<void> {
  const verdict = verdictOf(task, failure, repeatSafe);
  const code = verdict === "UNCLEAR" ? "UNCLEAR" : failure.code;
  const status = { AGAIN: "WAITING", UNCLEAR: "UNCLEAR", OVER: "FAILED" }[verdict];
  const tell = await hrOrgTransaction(async (tx) => {
    const row = await lockHrService(tx, task.requestId);
    const lateSend = row !== null && isOver(row) && HR_SEND_ACTIONS.includes(task.action);
    await tx.hrServiceTask.update({ where: { id: task.id }, data: { status: lateSend ? "FAILED" : status, errorCode: code, lockedUntil: null, ...(verdict === "AGAIN" && !lateSend ? { runAfter: nextTryAt(task) } : { doneAt: new Date() }) }, select: { id: true } });
    await addHrServiceEvent(tx, { kind: task.kind, requestId: task.requestId, direction: "OUT", action: task.action as HrServiceTaskAction, outcome: "FAILED", code });
    if (row && failure.sent === "MAYBE" && HR_SEND_ACTIONS.includes(task.action)) {
      await tx.hrServiceRequest.update({ where: { id: row.id }, data: { maybeSent: true }, select: { id: true } });
      // Cancelled or erased while it was leaving, and it may have arrived: the service is asked to take it back.
      if (lateSend) await queueHrTakeBackTx(tx, row, "CANCEL", `late-${task.id}`);
    }
    if (!row || verdict === "AGAIN" || isOver(row)) return null;
    // One that never left has failed; one that is with the service stays there and shows what went wrong.
    const failed = row.status === "WAITING" ? { status: "FAILED", openKey: null } : {};
    await tx.hrServiceRequest.update({ where: { id: row.id }, data: { ...failed, errorCode: code, version: { increment: 1 } }, select: { id: true } });
    return task.action === "FETCH" || isTakeBack(task) ? null : row;
  });
  if (tell) await tellHrService(tell, "FAILED");
  if (isTakeBack(task) && verdict !== "AGAIN") await tellHrLeftBehind(task.kind as HrServiceKind);
}

const failureOf = (error: unknown): HrServiceFailure => (error instanceof HrServiceFailure ? error : new HrServiceFailure("FAULT", "MAYBE", true));

async function run(task: Task): Promise<void> {
  const row = await prisma.hrServiceRequest.findUnique({ where: { id: task.requestId } });
  if (!row) {
    await prisma.hrServiceTask.delete({ where: { id: task.id } });
    return;
  }
  if (isTakeBack(task) && !mayBeAtService(task, row)) return savedTakeBack(task, { id: null, unclearToo: false });
  let repeatSafe = false;
  try {
    const connection = await openHrConnection(kindOf(row));
    if (connection?.provider.id !== row.provider) throw new HrServiceFailure("DISCONNECTED", "NO", false);
    repeatSafe = connection.provider.repeatSafe;
    await carryOut(task, row, connection);
  } catch (error) {
    if (!(error instanceof HrServiceFailure)) console.error(`${LOG} the call ${task.action} of ${task.requestId} failed: ${errorCodeOf(error)}`);
    await savedFailure(task, failureOf(error), repeatSafe);
  }
}

/* ---------- Taking turns ---------- */

/** A runner died while it was at it: whether its call arrived, nobody knows. */
async function recoverLost(now: Date, only: Prisma.HrServiceTaskWhereInput): Promise<void> {
  const lost = await prisma.hrServiceTask.findMany({ where: { ...only, status: "RUNNING", lockedUntil: { lt: now } }, take: BATCH });
  for (const task of lost) {
    const { count } = await prisma.hrServiceTask.updateMany({ where: { id: task.id, status: "RUNNING", lockedUntil: task.lockedUntil }, data: { lockedUntil: new Date(now.getTime() + LOCK_MS) } });
    if (count === 0) continue;
    const row = await prisma.hrServiceRequest.findUnique({ where: { id: task.requestId }, select: { kind: true } });
    const connection = row && (await openHrConnection(kindOf(row)));
    await savedFailure(task, new HrServiceFailure("NO_ANSWER", "MAYBE", true), connection?.provider.repeatSafe ?? false);
  }
}

async function claim(task: Task, now: Date): Promise<Task | null> {
  // The calls of one item go one after the other, in the order they were asked for. Something to take back waits only for a call that is
  // on its way and for an earlier one of its kind: what has not left yet would never leave while the module is off.
  const before: Prisma.HrServiceTaskWhereInput = isTakeBack(task) ? { AND: [{ OR: [{ status: "RUNNING" }, { status: "WAITING", action: { in: [...HR_TAKE_BACKS] } }] }] } : { status: UNFINISHED };
  const earlier = await prisma.hrServiceTask.count({ where: { requestId: task.requestId, ...before, OR: [{ createdAt: { lt: task.createdAt } }, { createdAt: task.createdAt, id: { lt: task.id } }] } });
  if (earlier > 0) return null;
  const { count } = await prisma.hrServiceTask.updateMany({ where: { id: task.id, status: "WAITING", attempts: task.attempts }, data: { status: "RUNNING", attempts: { increment: 1 }, lockedUntil: new Date(now.getTime() + LOCK_MS) } });
  return count === 1 ? { ...task, attempts: task.attempts + 1 } : null;
}

export interface HrServiceRun {
  /** Only what is due for this item. */
  requestId?: string;
  /** Only what takes something back: this goes on while the module is off. */
  onlyTakeBacks?: boolean;
  /** No call is started after this; the rest waits for the next run. */
  until?: Date;
}
/** Everything that is due. The number of calls made. */
export async function runHrServiceTasks({ requestId, onlyTakeBacks = false, until }: HrServiceRun = {}): Promise<number> {
  const item = requestId === undefined ? {} : { requestId };
  const only: Prisma.HrServiceTaskWhereInput = { ...item, ...(onlyTakeBacks ? { action: { in: [...HR_TAKE_BACKS] } } : {}) };
  const late = () => until !== undefined && new Date() >= until;
  // Every lost call, whatever is made now: one that stays "on its way" would hold up what takes the item back.
  await recoverLost(new Date(), item);
  let made = 0;
  for (let round = 0; round < BATCH; round += 1) {
    const due = await prisma.hrServiceTask.findMany({ where: { ...only, status: "WAITING", runAfter: { lte: new Date() } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: BATCH });
    let claimed = 0;
    for (const task of due) {
      if (late()) return made + claimed;
      const mine = await claim(task, new Date());
      if (!mine) continue;
      claimed += 1;
      await run(mine);
    }
    made += claimed;
    if (claimed === 0) return made;
  }
  return made;
}
