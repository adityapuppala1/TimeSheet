/**
 * HRMS programme phase 5 D14: a checklist task may have an `action`, the part of joining or leaving it opens. The system ticks it when
 * that part is done, after the commit of whatever finished it; anyone who may complete the task can still tick it by hand.
 *
 * Locks as checklist-sync.ts: a pre-joiner's row shared first, then the run FOR UPDATE, then a fresh read. A run closed or moved to a user
 * in the meantime is left alone. The audit row is the system's, with ids only.
 */
import type { Prisma } from "@prisma/client";
import type { HrChecklistAction, HrmsModule } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { getHrmsStatus } from "../hrms-settings.service.js";
import { hrChecklistRunComplete } from "./checklist-rules.js";

/** Who a tick is about: a joiner, or a person with an account. */
export type HrChecklistActionSubject = { userId: string } | { preJoinerId: string };

const ACTOR: AuditProvenance = { actorType: "SYSTEM", actorLabel: "hr-checklist-action" };
const OPEN = ["TODO", "BLOCKED"];
const MODULE_OF: Partial<Record<HrChecklistAction, HrmsModule>> = { ASSETS: "assets", ASSETS_BACK: "assets", POLICIES: "documents" };

/** The tasks of a checklist that starts now: one whose module is switched off is left out. */
export async function withHrChecklistModulesOn<T extends { action: string | null }>(tasks: readonly T[]): Promise<T[]> {
  const needs = (task: T) => MODULE_OF[task.action as HrChecklistAction];
  if (!tasks.some((t) => needs(t) !== undefined)) return [...tasks];
  const { enabled } = await getHrmsStatus();
  return tasks.filter((t) => {
    const module = needs(t);
    return module === undefined || enabled[module];
  });
}

async function tickRun(runId: string, preJoinerId: string | null, actions: readonly HrChecklistAction[], keepReopened: boolean): Promise<number> {
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    if (preJoinerId !== null) await tx.$queryRaw`SELECT id FROM \`HrPreJoiner\` WHERE id = ${preJoinerId} LOCK IN SHARE MODE`;
    await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${runId} FOR UPDATE`;
    const run = await tx.hrChecklistRun.findUnique({ where: { id: runId }, select: { id: true, status: true } });
    if (run?.status !== "OPEN") return 0;
    const tasks = await tx.hrChecklistTask.findMany({ where: { runId }, select: { id: true, status: true, action: true, requiresDocumentTypeId: true } });
    // A task that also needs a document keeps its own rule (it is done only once the document is verified).
    const open = tasks.filter((t) => OPEN.includes(t.status) && t.requiresDocumentTypeId === null && actions.includes(t.action as HrChecklistAction));
    // Catching up never undoes a reopen made by hand: it is told by its audit row, under the same run lock as the reopen.
    const reopened = keepReopened && open.length > 0 ? await tx.auditLog.findMany({ where: { action: "hr.checklist_task_reopened", entity: "HrChecklistTask", entityId: { in: open.map((t) => t.id) } }, select: { entityId: true } }) : [];
    const due = open.filter((t) => !reopened.some((r) => r.entityId === t.id));
    if (due.length === 0) return 0;
    await tx.hrChecklistTask.updateMany({ where: { id: { in: due.map((t) => t.id) }, status: { in: ["TODO", "BLOCKED"] } }, data: { status: "DONE", doneAt: new Date(), doneById: null } });
    for (const task of due) await auditTx(tx, undefined, "hr.checklist_task_done", "HrChecklistTask", task.id, { runId, taskId: task.id }, ACTOR);
    const ticked = new Set(due.map((t) => t.id));
    if (!hrChecklistRunComplete(tasks.map((t) => (ticked.has(t.id) ? "DONE" : t.status)))) return due.length;
    await tx.hrChecklistRun.update({ where: { id: runId }, data: { status: "DONE", completedAt: new Date(), openKey: null }, select: { id: true } });
    await auditTx(tx, undefined, "hr.checklist_completed", "HrChecklistRun", runId, { runId }, ACTOR);
    return due.length;
  }, HR_TX_OPTIONS);
}

/** Ticks the open tasks with one of `actions` on the subject's open checklists, and says how many. Never throws: a tick that is lost can be
 *  made by hand. `keepReopened` (checklist-catch-up.ts) leaves a task that was reopened by hand. */
export async function tickHrChecklistActions(subject: HrChecklistActionSubject, actions: readonly HrChecklistAction[], { keepReopened = false } = {}): Promise<number> {
  if (actions.length === 0) return 0;
  let ticked = 0;
  const preJoinerId = "preJoinerId" in subject ? subject.preJoinerId : null;
  try {
    const where: Prisma.HrChecklistRunWhereInput = "preJoinerId" in subject ? { preJoinerId: subject.preJoinerId } : { subjectUserId: subject.userId };
    const runs = await prisma.hrChecklistRun.findMany({ where: { ...where, status: "OPEN" }, select: { id: true }, orderBy: { id: "asc" } });
    if (runs.length === 0) return 0;
    const wanted = await prisma.hrChecklistTask.findMany({ where: { runId: { in: runs.map((r) => r.id) }, status: { in: ["TODO", "BLOCKED"] }, action: { in: [...actions] } }, select: { runId: true } });
    for (const runId of new Set(wanted.map((t) => t.runId))) {
      ticked += await tickRun(runId, preJoinerId, actions, keepReopened).catch((error: unknown) => {
        if (!isHrLockContention(error)) throw error;
        return tickRun(runId, preJoinerId, actions, keepReopened);
      });
    }
  } catch (error) {
    console.error(`[hr-checklist-action] a finished step was not ticked: ${errorCodeOf(error)}`);
  }
  return ticked;
}
