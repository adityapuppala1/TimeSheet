/**
 * HRMS phase 6 (plan 6 D8, D9; spec C11): the exit worker. Every hour at :30, for every org, once across replicas
 * (runOncePerTick("hr-exit", "hour") + runForEveryOrg; one org's failure never stops another): it completes ACCEPTED exits
 * whose last working day is over in the person's own zone (gap fix C1: deactivation, then access revocation after the
 * commit), and on the first tick of the server's day that runs (normally 00:30; a missed one is made up by the next tick,
 * claimed per server day in PlatformJobClaim "hr-exit:reconcile") reconciles the exit checklists. The run itself is
 * services/hr-offboarding/exit-deactivation.ts#runHrExitDeactivation.
 *
 * C11, three rules this worker exists to keep:
 *   - It reads HrExit only, never a bare User.lastWorkingDate: a last day typed into Users > Edit or a CSV deactivates
 *     nobody. Only an exit that was ACCEPTED (by HR, or through an approved request) ends someone's access.
 *   - It has its OWN daily start, OUTSIDE the SLA_ENABLED gate: that flag switches the ticket SLA sweeps, and a workspace
 *     that turned SLAs off must still see its leavers lose access on their last day.
 *   - It IGNORES the People (HR) switches (D1): an accepted exit is completed even after offboarding was switched off or
 *     the plan downgraded. The decision was made; a switch must never keep a leaver's access.
 *
 * The same tick moves approval requests on (programme phase 2 D6): steps past their time limit, or waiting for someone who left.
 * That sweep honours the module switches, and its failure never stops the exits. Then the support modules (programme phase 7:
 * services/hr-support/ticks.ts): HR cases past their time, the committee's dates, and the text of new policies. Then leavers (phase 8: services/hr-exit-work/ticks.ts):
 * settlement dates, clearance and their alerts. Neither throws.
 *
 * "The end of the last working day" is midnight in the person's zone, else the workspace zone (gap fix C1, replacing plan 6
 * D17's server midnight): zones end a day at different hours, hence the hourly tick. This file logs the org slug and counts
 * only.
 */
import cron from "node-cron";
import { requireTenantContext } from "../config/tenant-context.js";
import { escalateHrApprovals } from "../services/hr-approval-requests/approval-requests.service.js";
import { runHrExitDeactivation } from "../services/hr-offboarding/exit-deactivation.js";
import { runHrExitWorkHourly } from "../services/hr-exit-work/ticks.js";
import { runHrPayHourly } from "../services/hr-pay/ticks.js";
import { runHrSupportHourly } from "../services/hr-support/ticks.js";
import { serverTimezone } from "../config/env.js";
import { todayKeyFor } from "../services/attendance-day-status.js";
import { claimJobPeriod, runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

let started = false;
let running = false;

/** Is this tick the first of the server's day to reconcile? Claimed once per server day across replicas, so a missed 00:30
 *  tick is made up by the next one. A claim table that cannot be reached: not this tick (the next tries again). */
export async function hrExitReconcileDue(now: Date = new Date()): Promise<boolean> {
  try {
    return await claimJobPeriod("hr-exit:reconcile", todayKeyFor(now, null, serverTimezone));
  } catch (error) {
    console.warn(`[hr-exit] could not claim today's checklist reconcile: ${errorCodeOf(error)}`);
    return false;
  }
}

/** One org's run (deactivation; the checklist reconcile when the tick claimed it), logged by slug and counts. Exported for
 *  tests and a manual run (which reconciles by default). */
export async function runHrExitForOrg(now: Date = new Date(), options: { reconcile: boolean } = { reconcile: true }): Promise<void> {
  const counts = await runHrExitDeactivation(now, { reconcile: options.reconcile });
  if (counts.completed + counts.blocked + counts.checklistsStarted + counts.checklistsCancelled === 0) return;
  console.info(
    `[hr-exit] ${requireTenantContext().orgSlug}: ${counts.completed} completed, ${counts.blocked} blocked, ` +
      `${counts.checklistsStarted} checklist(s) checked to start, ${counts.checklistsCancelled} cancelled.`
  );
}

/** One org's approval sweep, logged by slug and count. Never throws: the exits above come first. */
export async function runHrApprovalSweepForOrg(now: Date = new Date()): Promise<void> {
  try {
    const { moved } = await escalateHrApprovals(now);
    if (moved > 0) console.info(`[hr-approvals] ${requireTenantContext().orgSlug}: ${moved} approval step(s) moved on.`);
  } catch (error) {
    console.error(`[hr-approvals] ${requireTenantContext().orgSlug}: the sweep failed: ${errorCodeOf(error)}`);
  }
}

/** Exits first, so a step waiting for someone who leaves now moves on in the same tick. Neither stops the other. */
async function runHrTickForOrg(now: Date, reconcile: boolean): Promise<void> {
  try {
    await runHrExitForOrg(now, { reconcile });
  } finally {
    await runHrApprovalSweepForOrg(now);
    await runHrSupportHourly(now);
    await runHrExitWorkHourly();
    await runHrPayHourly();
  }
}

/** Hourly at :30 (C1). */
export function startHrExitWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("30 * * * *", () => {
    if (running) return;
    running = true;
    const now = new Date();
    runOncePerTick("hr-exit", "hour", async () => {
      const reconcile = await hrExitReconcileDue(now);
      await runForEveryOrg("hr-exit", async () => {
        await runHrTickForOrg(now, reconcile);
      });
    })
      .catch((error) => console.error(`[hr-exit] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[hr-exit] worker scheduled (hourly at :30).");
}
