/**
 * Ends the roster swaps nobody answered in time, and the coming days of people nobody plans any more (programme phase 9 D23, D28). Hourly at :25, for every org, once across replicas. The rule is
 * in services/attendance-roster/swap-ends.ts. Logs counts only.
 */
import cron from "node-cron";
import { clearDaysWithoutTeam, expireRosterSwaps } from "../services/attendance-roster/swap-ends.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

let started = false;
let running = false;

export async function runRosterSwapsForOrg(): Promise<void> {
  const ended = await expireRosterSwaps();
  if (ended > 0) console.info(`[roster-swap] ended ${ended}.`);
  const cleared = await clearDaysWithoutTeam();
  if (cleared > 0) console.info(`[roster-swap] cleared the coming days of ${cleared} without a manager.`);
}

export function startRosterSwapWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("25 * * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("roster-swap", "hour", () => runForEveryOrg("roster-swap", () => runRosterSwapsForOrg()))
      .catch((error) => console.error(`[roster-swap] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[roster-swap] worker scheduled (hourly at :25).");
}
