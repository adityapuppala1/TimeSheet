/**
 * Performance reminders (programme phase 6 D19). Daily at 09:15 server time, for every org, once across replicas. Does nothing
 * while the module is off. The rules, the claims and the notices are in services/hr-performance/reminders.ts. Logs counts only.
 */
import cron from "node-cron";
import { runPerfReminders } from "../services/hr-performance/reminders.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

let started = false;
let running = false;

/** One org's run. Exported for tests and a manual run. */
export async function runHrPerformanceForOrg(): Promise<void> {
  const told = await runPerfReminders();
  if (told > 0) console.info(`[hr-performance] reminded ${told}.`);
}

/** 09:15 daily. */
export function startHrPerformanceWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("15 9 * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("hr-performance", "day", () => runForEveryOrg("hr-performance", () => runHrPerformanceForOrg()))
      .catch((error) => console.error(`[hr-performance] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[hr-performance] worker scheduled (09:15 daily).");
}
