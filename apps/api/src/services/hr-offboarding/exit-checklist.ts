/**
 * HRMS phase 6: the exit checklist (spec 3.3, 3.8; plan 6 D9, D14). Filled by Task 2; the signatures (Task 1) are final. Called
 * AFTER an exit's commit (HR's accept and rescind here, the handlers' afterApproved in Task 3, the worker's reconcile in Task 4),
 * each in its own transaction, never inside an exit or engine transaction (4a D8, D11).
 *
 *   - ensureExitChecklist(exitId): for an ACCEPTED exit, start the subject's OFFBOARDING run anchored on the exit's last working
 *     day. The template is STANDARD_EXIT while active, else the newest active OFFBOARDING template; none means no run (the exit
 *     page offers "Start a checklist"). Idempotent: an OPEN run's open key collides (a P2002 is success), and it never restarts
 *     after HR cancelled a run: it is skipped when ANY OFFBOARDING run of the subject was created at or after the exit's
 *     acceptedAt. It goes through startHrChecklistRunTx without `recheck` (the 4a order: template S -> User S -> run), and the run
 *     is started as the person who accepted the exit (acceptedById: the HR acceptor, or the request's checker). The assigned
 *     notice follows its commit.
 *   - cancelExitChecklist(exitId): for a WITHDRAWN (rescinded) exit, cancel the subject's OPEN OFFBOARDING run: a SYSTEM cancel
 *     (cancelledById null, no reason text; audit hr.checklist_cancelled { runId } with actorType SYSTEM, label "hr-exit"). The run
 *     row FOR UPDATE first (D11), re-read under it. Skipped while the subject has another ACCEPTED exit (a newer exit owns the
 *     run). Implemented here rather than as a run.service.ts export (Task 2's file list), mirroring 4b's cancelHrPreJoinerRunsTx.
 *
 * Both never throw: a failure is logged by exit id and error code only, and the worker's daily reconcile catches up.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { auditTx } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { HR_TX_OPTIONS } from "../hr-change/hr-change.service.js";
import { noticeHrChecklistAssigned } from "../hr-checklists/checklist-notices.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { catchUpHrChecklist } from "../hr-checklists/checklist-catch-up.js";
import { HR_CHECKLIST_RUN_ENTITY, startHrChecklistRunTx } from "../hr-checklists/run.service.js";
import { exitDayKey } from "./exit-views.js";

const LOG = "[hr-exit-checklist]";
const KIND = "OFFBOARDING" as const;
/** D9: the seeded "Standard exit" template's code (migration 20261215160000_hrms_offboarding). */
export const HR_STANDARD_EXIT_CODE = "STANDARD_EXIT";

const isOpenRunCollision = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "P2002" || code === "HR_CHECKLIST_RUN_EXISTS";
};

/** D9: STANDARD_EXIT while active, else the newest active OFFBOARDING template; null when there is none. */
async function exitTemplateId(): Promise<string | null> {
  const standard = await prisma.hrChecklistTemplate.findFirst({ where: { code: HR_STANDARD_EXIT_CODE, kind: KIND, archivedAt: null }, select: { id: true } });
  if (standard) return standard.id;
  const newest = await prisma.hrChecklistTemplate.findFirst({ where: { kind: KIND, archivedAt: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
  return newest?.id ?? null;
}

/** D9, never throws. */
export async function ensureExitChecklist(exitId: string): Promise<void> {
  try {
    const exit = await prisma.hrExit.findUnique({ where: { id: exitId }, select: { id: true, userId: true, status: true, lastWorkingDate: true, acceptedAt: true, acceptedById: true } });
    if (!exit || exit.status !== "ACCEPTED" || exit.lastWorkingDate === null || exit.acceptedAt === null || exit.acceptedById === null) return;
    // D9: never restart after HR cancelled (or finished) a run for this exit, and never a second open one.
    const since = await prisma.hrChecklistRun.findFirst({
      where: { kind: KIND, subjectUserId: exit.userId, OR: [{ createdAt: { gte: exit.acceptedAt } }, { status: "OPEN" }] },
      select: { id: true }
    });
    if (since) return;
    const templateId = await exitTemplateId();
    if (templateId === null) {
      console.info(`${LOG} no active exit template for exit ${exit.id}`);
      return;
    }
    const anchorDate = exitDayKey(exit.lastWorkingDate);
    const started = await prisma.$transaction(
      (tx) => startHrChecklistRunTx(tx, { templateId, kind: KIND, subjectUserId: exit.userId, anchorDate, actorId: exit.acceptedById! }),
      HR_TX_OPTIONS
    );
    // Phase 5 D14: what was finished before this start. Not waited for: the clearance that follows must not.
    runInBackground(catchUpHrChecklist({ userId: exit.userId }), "hr-checklist-catch-up");
    await noticeHrChecklistAssigned(KIND, started.assigneeIds);
  } catch (error) {
    if (isOpenRunCollision(error)) return;
    console.error(`${LOG} ensure for exit ${exitId} failed: ${errorCodeOf(error)}`);
  }
}

/** D9, never throws. */
export async function cancelExitChecklist(exitId: string): Promise<void> {
  try {
    const exit = await prisma.hrExit.findUnique({ where: { id: exitId }, select: { id: true, userId: true, status: true } });
    if (!exit || exit.status !== "WITHDRAWN") return;
    const open = await prisma.hrChecklistRun.findFirst({ where: { kind: KIND, subjectUserId: exit.userId, status: "OPEN" }, select: { id: true } });
    if (!open) return;
    await prisma.$transaction(async (tx) => {
      // D11: the run row first, re-read under its lock.
      await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${open.id} FOR UPDATE`;
      const run = await tx.hrChecklistRun.findUnique({ where: { id: open.id }, select: { id: true, status: true, kind: true, subjectUserId: true } });
      if (!run || run.status !== "OPEN" || run.kind !== KIND || run.subjectUserId === null || !sameUserId(run.subjectUserId, exit.userId)) return;
      // A newer accepted exit owns the open run (accepted after this one was rescinded): leave it.
      const other = await tx.hrExit.findFirst({ where: { userId: exit.userId, status: "ACCEPTED", NOT: { id: exit.id } }, select: { id: true } });
      if (other) return;
      await tx.hrChecklistRun.update({
        where: { id: run.id },
        data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: null, cancelReason: null, openKey: null },
        select: { id: true }
      });
      await auditTx(tx, undefined, "hr.checklist_cancelled", HR_CHECKLIST_RUN_ENTITY, run.id, { runId: run.id }, { actorType: "SYSTEM", actorLabel: "hr-exit" });
    }, HR_TX_OPTIONS);
  } catch (error) {
    console.error(`${LOG} cancel for exit ${exitId} failed: ${errorCodeOf(error)}`);
  }
}
