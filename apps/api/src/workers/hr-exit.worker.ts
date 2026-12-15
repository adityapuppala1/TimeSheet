/**
 * HRMS phase 6 (plan 6 D8, D9; spec C11): the daily exit worker. At 00:30 server time, for every org, once across replicas
 * (runOncePerTick("hr-exit", "day") + runForEveryOrg; one org's failure never stops another): it completes ACCEPTED exits
 * whose last working day has passed (deactivation, then access revocation after the commit) and reconciles the exit
 * checklists. The run itself is services/hr-offboarding/exit-deactivation.ts#runHrExitDeactivation.
 *
 * C11, three rules this worker exists to keep:
 *   - It reads HrExit only, never a bare User.lastWorkingDate: a last day typed into Users > Edit or a CSV deactivates
 *     nobody. Only an exit that was ACCEPTED (by HR, or through an approved request) ends someone's access.
 *   - It has its OWN daily start, OUTSIDE the SLA_ENABLED gate: that flag switches the ticket SLA sweeps, and a workspace
 *     that turned SLAs off must still see its leavers lose access on their last day.
 *   - It IGNORES the People (HR) switches (D1): an accepted exit is completed even after offboarding was switched off or
 *     the plan downgraded. The decision was made; a switch must never keep a leaver's access.
 *
 * "The end of the last working day" is the server zone's midnight (plan 5 D15): this cron fires in that zone, and an exit
 * is due once its day is before the server's today. This file logs the org slug and counts only.
 */
import cron from "node-cron";
import { requireTenantContext } from "../config/tenant-context.js";
import { runHrExitDeactivation } from "../services/hr-offboarding/exit-deactivation.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

let started = false;
let running = false;

/** One org's run (deactivation and the checklist reconcile), logged by slug and counts. Exported for tests and a manual run. */
export async function runHrExitForOrg(now: Date = new Date()): Promise<void> {
  const counts = await runHrExitDeactivation(now);
  if (counts.completed + counts.blocked + counts.checklistsStarted + counts.checklistsCancelled === 0) return;
  console.info(
    `[hr-exit] ${requireTenantContext().orgSlug}: ${counts.completed} completed, ${counts.blocked} blocked, ` +
      `${counts.checklistsStarted} checklist(s) checked to start, ${counts.checklistsCancelled} cancelled.`
  );
}

/** 00:30 daily. */
export function startHrExitWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("30 0 * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("hr-exit", "day", () =>
      runForEveryOrg("hr-exit", async () => {
        await runHrExitForOrg();
      })
    )
      .catch((error) => console.error(`[hr-exit] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[hr-exit] worker scheduled (00:30 daily).");
}
