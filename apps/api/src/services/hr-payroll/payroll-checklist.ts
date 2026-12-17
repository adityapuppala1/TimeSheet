/**
 * HRMS phase 7 (plan 7 D12): the monthly payroll checklist, a PAYROLL run whose subject is the month itself
 * (HrChecklistRun.payrollMonth, the open key "PAYROLL:month:<YYYY-MM>", anchored on the month's last day). Filled by Task 4;
 * the signatures (Task 1) are final.
 *
 *   - ensurePayrollChecklist(month, actor): starts the month's run from STANDARD_PAYROLL while it is active, else the newest
 *     active PAYROLL template; none means no run (the month page offers "Start a checklist"). Idempotent: a month that already
 *     has ANY PAYROLL run (open, done or cancelled) is left alone, so it never restarts one HR cancelled (the phase 6 D9 rule),
 *     and a lost race on the open key (a P2002, or 409 HR_CHECKLIST_RUN_EXISTS) is success. No permission or module checks:
 *     the worker checks the module, and HR's own start is POST /checklists. It goes through startHrChecklistRunTx in its own
 *     READ COMMITTED transaction (the 4a order: template S -> the actor's User S -> run). "system" is a SYSTEM start
 *     (startedById HR_CHECKLIST_SYSTEM_STARTER, audit actorType SYSTEM, label "hr-payroll"); { id } starts as that person.
 *     The assigned notice (named owners only) follows the commit through runInBackground (never awaited). Never throws: a failure is logged by month and error code.
 *   - payrollChecklistOf(month): the month's newest OPEN or DONE run with its done (DONE or SKIPPED) and total task counts,
 *     for the month page; null when there is none (a cancelled run counts as none).
 *   - runHrPayrollChecklistStart(now): the worker body for one org. With payroll switched on (isHrmsModuleOn, never inside a
 *     transaction), ensure the current month's run (the server zone's month, plan 5 D15). Returns how many runs it started.
 *
 * Auto-ticking tasks from the lock flow is not built (an open question, plan 7 D12): tasks are ticked by hand.
 */
import { isHrPayrollMonth } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { HR_TX_OPTIONS } from "../hr-change/hr-change.service.js";
import { hrChecklistMonthAnchor } from "../hr-checklists/checklist-kinds.js";
import { noticeHrChecklistAssigned } from "../hr-checklists/checklist-notices.js";
import { HR_CHECKLIST_SYSTEM_STARTER, startHrChecklistRunTx } from "../hr-checklists/run.service.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";

const LOG = "[hr-payroll-checklist]";
const KIND = "PAYROLL" as const;
/** D12: the seeded "Monthly payroll inputs" template's code (migration 20261215180000_hrms_payroll). */
export const HR_STANDARD_PAYROLL_CODE = "STANDARD_PAYROLL";
/** The audit label of a system start. */
const SYSTEM_LABEL = "hr-payroll";

const isOpenRunCollision = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "P2002" || code === "HR_CHECKLIST_RUN_EXISTS";
};

/** D12: STANDARD_PAYROLL while active, else the newest active PAYROLL template; null when there is none. */
async function payrollTemplateId(): Promise<string | null> {
  const standard = await prisma.hrChecklistTemplate.findFirst({ where: { code: HR_STANDARD_PAYROLL_CODE, kind: KIND, archivedAt: null }, select: { id: true } });
  if (standard) return standard.id;
  const newest = await prisma.hrChecklistTemplate.findFirst({ where: { kind: KIND, archivedAt: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
  return newest?.id ?? null;
}

/** The month's OPEN run, if any. */
async function openRunId(month: string): Promise<string | null> {
  const open = await prisma.hrChecklistRun.findFirst({ where: { kind: KIND, payrollMonth: month, status: "OPEN" }, select: { id: true } });
  return open?.id ?? null;
}

/** Ensures the month's payroll checklist run (D12). Never throws. */
export async function ensurePayrollChecklist(month: string, actor: { id: string } | "system"): Promise<{ runId: string | null; created: boolean }> {
  const none = { runId: null, created: false };
  const anchorDate = hrChecklistMonthAnchor(month);
  if (!isHrPayrollMonth(month) || anchorDate === null) return none;
  try {
    // D12 (the phase 6 D9 rule): any run of this month, open, done or cancelled, means it was started once: never again.
    const existing = await prisma.hrChecklistRun.findFirst({
      where: { kind: KIND, payrollMonth: month },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, status: true }
    });
    if (existing) return { runId: existing.status === "OPEN" ? existing.id : null, created: false };
    const templateId = await payrollTemplateId();
    if (templateId === null) {
      console.info(`${LOG} no active payroll template for ${month}`);
      return none;
    }
    const system = actor === "system";
    const started = await prisma.$transaction(
      (tx) =>
        startHrChecklistRunTx(tx, {
          templateId,
          kind: KIND,
          subject: { kind: "month", id: month },
          anchorDate,
          actorId: system ? HR_CHECKLIST_SYSTEM_STARTER : actor.id,
          ...(system ? { system: { label: SYSTEM_LABEL } } : {})
        }),
      HR_TX_OPTIONS
    );
    // After the commit, never awaited: a lost notice never makes a created run read as not created.
    runInBackground(noticeHrChecklistAssigned(KIND, started.assigneeIds), "hr-payroll-checklist-notice");
    return { runId: started.runId, created: true };
  } catch (error) {
    if (isOpenRunCollision(error)) return { runId: await openRunId(month).catch(() => null), created: false };
    console.error(`${LOG} ensure for ${month} failed: ${errorCodeOf(error)}`);
    return none;
  }
}

/** The month's payroll checklist (its newest open or finished run) with its progress, or null. */
export async function payrollChecklistOf(month: string): Promise<{ runId: string; done: number; total: number } | null> {
  if (!isHrPayrollMonth(month)) return null;
  const run = await prisma.hrChecklistRun.findFirst({
    where: { kind: KIND, payrollMonth: month, status: { in: ["OPEN", "DONE"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true }
  });
  if (!run) return null;
  const tasks = await prisma.hrChecklistTask.findMany({ where: { runId: run.id }, select: { status: true } });
  return { runId: run.id, done: tasks.filter((t) => t.status === "DONE" || t.status === "SKIPPED").length, total: tasks.length };
}

/** The worker body, per org: starts this month's run when payroll is on. Returns the runs started. */
export async function runHrPayrollChecklistStart(now: Date = new Date()): Promise<number> {
  if (!(await isHrmsModuleOn("payroll"))) return 0;
  const month = hrChecklistToday(now).slice(0, 7);
  const { created } = await ensurePayrollChecklist(month, "system");
  return created ? 1 : 0;
}
