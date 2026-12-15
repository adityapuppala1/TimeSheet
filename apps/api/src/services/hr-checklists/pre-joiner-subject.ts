/**
 * HRMS phase 4b: the checklist engine's second subject, the pre-joiner (plan 4b D10, D11, D13): the run's
 * subject helper, the cancel on withdraw, the move at conversion, and the pre-joiner sync hooks.
 *
 * A run belongs to a user (subjectUserId) OR a pre-joiner (preJoinerId), never both. hrChecklistSubjectOf
 * (checklist-keys.ts, re-exported here) is the one reading of that rule and throws on neither or both, so a
 * half-converted row fails loudly.
 *
 *   - cancelHrPreJoinerRunsTx (D3, D10): the withdraw calls it INSIDE its own transaction, holding the
 *     pre-joiner row FOR UPDATE (D13: the pre-joiner first). Each OPEN run of the pre-joiner is then locked FOR
 *     UPDATE, re-read and CANCELLED (cancelledAt, cancelledById, cancelReason null, openKey null), with 4a's
 *     audit row hr.checklist_cancelled { runId } (ids only, never a reason). Its tasks then leave My tasks,
 *     the HR queue and the digest (they read OPEN runs only).
 *   - moveHrChecklistRunToUserTx (D10): conversion (Task 6) calls it INSIDE its transaction, holding the
 *     pre-joiner FOR UPDATE; it takes the run FOR UPDATE itself. An OPEN run becomes the new user's: subjectUserId set,
 *     preJoinerId null, the open key re-keyed to the user form, the anchor the actual join date with every
 *     TODO and BLOCKED task re-dated (redatedHrChecklistTasks; DONE and SKIPPED keep theirs), and the
 *     unassigned open EMPLOYEE tasks (HR's queue while the person had no account) given to the user, AUTO.
 *     A re-dated or newly owned task restarts the digest's weekly clock (lastRemindedOn null). Audit
 *     hr.checklist_moved { runId } (entity HrChecklistRun, ids only). A DONE run is only re-owned (no key,
 *     no re-dating, no task change), so a finished joining checklist follows the person and conversion never
 *     starts a second one; a CANCELLED run is never moved. It returns the new assignee ids; the caller sends
 *     the in-app notice after its commit.
 *   - syncHrPreJoinerChecklist / syncHrPreJoinerChecklistSafely (D11) live in checklist-sync.ts beside the
 *     user form they share every rule with, and are re-exported here: the pre-joiner edit calls the safe form
 *     AFTER its commit.
 *
 * Imports: the pre-joiner lock and refusals come from the LEAF hr-pre-joiners/pre-joiner-lock.ts, never from
 * pre-joiner.service.ts (which imports this module: that would close a cycle). Nothing here sends a notice
 * inside a transaction, and nothing reads or writes a pre-joiner's personal email or phone (D2).
 */
import type { Prisma } from "@prisma/client";
import type { HrChecklistKind as SharedHrChecklistKind, HrChecklistTaskStatus as SharedHrChecklistTaskStatus } from "@timesheet/shared";
import { forEachInOrder } from "../../utils/in-order.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrChecklistOpenKey, hrChecklistSubjectOf } from "./checklist-keys.js";
import { redatedHrChecklistTasks } from "./checklist-rules.js";
import { HR_CHECKLIST_RUN_ENTITY, hrChecklistRunClosed } from "./run.service.js";
import { hrChecklistRunNotFound } from "./run-views.js";

export { hrChecklistSubjectOf, type HrChecklistSubject } from "./checklist-keys.js";
export { syncHrPreJoinerChecklist, syncHrPreJoinerChecklistSafely } from "./checklist-sync.js";

const OPEN_TASK_STATUSES = ["TODO", "BLOCKED"] as const;
const ipOf = (ip: string | undefined): AuditProvenance | undefined => (ip ? { ipAddress: ip } : undefined);
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const dayDate = (key: string) => new Date(`${key}T00:00:00Z`);

/** D10 withdraw: every OPEN run of the pre-joiner -> CANCELLED (cancelledAt, cancelledById, cancelReason null, openKey null),
 *  auditTx hr.checklist_cancelled { runId } each. The caller holds the pre-joiner FOR UPDATE; each run is locked FOR UPDATE here,
 *  in id order, and re-read under its lock (a run closed or moved meanwhile is left alone). */
export async function cancelHrPreJoinerRunsTx(tx: Prisma.TransactionClient, preJoinerId: string, actorId: string, ip?: string): Promise<{ runIds: string[] }> {
  const open = await tx.hrChecklistRun.findMany({ where: { preJoinerId, status: "OPEN" }, select: { id: true }, orderBy: { id: "asc" } });
  const runIds: string[] = [];
  await forEachInOrder(open, async ({ id }) => {
    // D13: the pre-joiner (held by the caller), then the run.
    await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${id} FOR UPDATE`;
    const run = await tx.hrChecklistRun.findUnique({ where: { id }, select: { id: true, status: true, subjectUserId: true, preJoinerId: true } });
    if (!run || run.status !== "OPEN" || run.subjectUserId !== null || run.preJoinerId === null || !sameUserId(run.preJoinerId, preJoinerId)) return;
    await tx.hrChecklistRun.update({
      where: { id: run.id },
      data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: actorId, cancelReason: null, openKey: null },
      select: { id: true }
    });
    await auditTx(tx, actorId, "hr.checklist_cancelled", HR_CHECKLIST_RUN_ENTITY, run.id, { runId: run.id }, ipOf(ip));
    runIds.push(run.id);
  });
  return { runIds };
}

/** The run re-owned by the user: subject set, pre-joiner cleared. An OPEN run also takes the user's open key and the join date. */
function reownedRun(kind: SharedHrChecklistKind, open: boolean, userId: string, joinDate: string): Prisma.HrChecklistRunUncheckedUpdateInput {
  const owner = { subjectUserId: userId, preJoinerId: null };
  return open ? { ...owner, openKey: hrChecklistOpenKey(kind, userId), anchorDate: dayDate(joinDate) } : owner;
}

/** An OPEN run's tasks at conversion: TODO and BLOCKED re-dated to the join date, the unassigned EMPLOYEE ones given to the user (AUTO);
 *  a re-dated or newly owned task restarts the digest's weekly clock. Returns how many tasks became the user's. */
async function handOverOpenTasks(tx: Prisma.TransactionClient, runId: string, userId: string, joinDate: string): Promise<number> {
  const tasks = await tx.hrChecklistTask.findMany({
    where: { runId, status: { in: [...OPEN_TASK_STATUSES] } },
    select: { id: true, status: true, ownerRole: true, assigneeId: true, offsetDays: true, dueDate: true },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
  });
  const redated = new Map(
    redatedHrChecklistTasks(
      tasks.map((t) => ({ id: t.id, status: t.status as SharedHrChecklistTaskStatus, offsetDays: t.offsetDays, dueDate: dayKey(t.dueDate) })),
      joinDate
    ).map((m) => [m.id, m.dueDate])
  );
  let assigned = 0;
  await forEachInOrder(tasks, async (t) => {
    const dueDate = redated.get(t.id);
    // D10: the EMPLOYEE tasks HR has not done (HR's queue while there was no account) become the person's own.
    const takes = t.ownerRole === "EMPLOYEE" && t.assigneeId === null;
    if (dueDate === undefined && !takes) return;
    if (takes) assigned += 1;
    await tx.hrChecklistTask.update({
      where: { id: t.id },
      data: {
        ...(dueDate === undefined ? {} : { dueDate: dayDate(dueDate) }),
        ...(takes ? { assigneeId: userId, assigneeSource: "AUTO" as const } : {}),
        // A new due date or a new owner restarts the digest's weekly clock (4a D10).
        lastRemindedOn: null
      },
      select: { id: true }
    });
  });
  return assigned;
}

/**
 * D10 conversion: the pre-joiner's run becomes the user's. The caller holds the pre-joiner FOR UPDATE (D13: pre-joiner first); the run
 * row is locked FOR UPDATE here, then re-read.
 *   - OPEN: subject to the user, open key re-keyed to the user form, anchor = joinDate and the open tasks re-dated (lastRemindedOn reset),
 *     the unassigned open EMPLOYEE tasks -> userId (AUTO). Returns [userId] when any task became theirs.
 *   - DONE: re-owned only (subjectUserId set, preJoinerId null); the open key stays null, nothing is re-dated, no task changes. A finished
 *     joining checklist follows the person, so conversion never starts a second one.
 *   - CANCELLED: never moved (409 HR_CHECKLIST_RUN_CLOSED).
 * Audit hr.checklist_moved { runId } (entity HrChecklistRun, ids only). An unknown run is 404 HR_CHECKLIST_RUN_NOT_FOUND; a run that is not
 * THIS pre-joiner's throws Error("HR_CHECKLIST_SUBJECT_INVALID"). A P2002 on the user's open key leaves to the caller's transaction mapping.
 */
export async function moveHrChecklistRunToUserTx(
  tx: Prisma.TransactionClient,
  runId: string,
  preJoinerId: string,
  userId: string,
  joinDate: string,
  actorId: string
): Promise<{ assigneeIds: string[] }> {
  await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${runId} FOR UPDATE`;
  const run = await tx.hrChecklistRun.findUnique({ where: { id: runId }, select: { id: true, kind: true, status: true, subjectUserId: true, preJoinerId: true } });
  if (!run) throw hrChecklistRunNotFound();
  const subject = hrChecklistSubjectOf(run);
  if (subject.kind !== "preJoiner" || !sameUserId(subject.id, preJoinerId)) throw new Error("HR_CHECKLIST_SUBJECT_INVALID");
  if (run.status !== "OPEN" && run.status !== "DONE") throw hrChecklistRunClosed();
  const open = run.status === "OPEN";
  await tx.hrChecklistRun.update({ where: { id: run.id }, data: reownedRun(run.kind as SharedHrChecklistKind, open, userId, joinDate), select: { id: true } });
  const assigned = open ? await handOverOpenTasks(tx, run.id, userId, joinDate) : 0;
  await auditTx(tx, actorId, "hr.checklist_moved", HR_CHECKLIST_RUN_ENTITY, run.id, { runId: run.id });
  return { assigneeIds: assigned > 0 ? [userId] : [] };
}
