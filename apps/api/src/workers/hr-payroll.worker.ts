/**
 * HRMS phase 7 (plan 7 D12): the daily payroll worker. At 01:10 server time, for every org, once across replicas
 * (runOncePerTick("hr-payroll", "day") + runForEveryOrg; one org's failure never stops another), it makes sure the
 * current month's payroll checklist exists (services/hr-payroll/payroll-checklist.ts#runHrPayrollChecklistStart: with payroll
 * on, the server zone's current month from STANDARD_PAYROLL, idempotent on the month, never restarted after HR cancelled it).
 *
 * Its own daily start, outside the SLA_ENABLED gate (that flag switches the ticket SLA sweeps). The run reads the payroll
 * switch per org itself (isHrmsModuleOn, never inside a transaction). This file logs the org slug and counts only.
 */
import cron from "node-cron";
import { requireTenantContext } from "../config/tenant-context.js";
import { payrollModeOf } from "../services/hr-payroll/payroll-access.js";
import { runHrPayrollChecklistStart } from "../services/hr-payroll/payroll-checklist.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

let started = false;
let running = false;

/** One org's run, logged by slug and count. Exported for tests and a manual run. */
export async function runHrPayrollForOrg(now: Date = new Date()): Promise<void> {
  // Plan 7 D2 self-heal: with the module on, the stored lock flag is turned on (payrollModeOf; never fails the run).
  await payrollModeOf().catch((error: unknown) => console.error(`[hr-payroll] payroll mode read failed: ${errorCodeOf(error)}`));
  const startedRuns = await runHrPayrollChecklistStart(now);
  if (startedRuns === 0) return;
  console.info(`[hr-payroll] ${requireTenantContext().orgSlug}: ${startedRuns} payroll checklist(s) started.`);
}

/** 01:10 daily. */
export function startHrPayrollWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("10 1 * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("hr-payroll", "day", () =>
      runForEveryOrg("hr-payroll", async () => {
        await runHrPayrollForOrg();
      })
    )
      .catch((error) => console.error(`[hr-payroll] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[hr-payroll] worker scheduled (01:10 daily).");
}
