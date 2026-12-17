/**
 * HRMS phase 6 (plan 6 D10): the daily retention worker. At 02:15 server time, for every org, once across replicas
 * (runOncePerTick("hr-retention", "day") + runForEveryOrg; one org's failure never stops another), outside the
 * SLA_ENABLED gate: it opens a retention case 30 days before a former employee's or a withdrawn candidate's first item
 * falls due, recomputes nextDueOn and releases expired holds (bounded: 1000 per org per run), and sends HR a weekly
 * digest (hr.retention_due). It never erases: erasure is a checked request (RETENTION_ERASE) or the candidate erase.
 * This file logs the org slug and counts only.
 *
 * The per-org run is runHrRetentionSweep (services/hr-retention/retention-cases.ts, Task 5), which does nothing while
 * core is off (D1).
 */
import cron from "node-cron";
import { runHrRetentionSweep } from "../services/hr-retention/retention-cases.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

let started = false;
let running = false;

/** One org's run: the case sweep and the weekly digest. Exported for tests and a manual run. Logs counts only. */
export async function runHrRetentionForOrg(now: Date = new Date()): Promise<void> {
  const r = await runHrRetentionSweep(now);
  if (r.opened + r.updated + r.closed > 0 || r.digestSent) {
    console.info(`[hr-retention] opened ${r.opened}, updated ${r.updated}, closed ${r.closed}, digest ${r.digestSent ? "sent" : "not sent"}.`);
  }
}

/** 02:15 daily. */
export function startHrRetentionWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("15 2 * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("hr-retention", "day", () =>
      runForEveryOrg("hr-retention", async () => {
        await runHrRetentionForOrg();
      })
    )
      .catch((error) => console.error(`[hr-retention] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[hr-retention] worker scheduled (02:15 daily).");
}
