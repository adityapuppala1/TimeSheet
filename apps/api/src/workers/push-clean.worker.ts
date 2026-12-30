/**
 * Push notifications: at 03:10 server time, for every workspace, once across all servers, deletes devices that can't be reached or whose sign-in is over
 * (services/push/clean.ts). It runs without a key as well: what was stored while there was one must still go.
 */
import cron from "node-cron";
import { runOncePerTick } from "../services/job-claim.service.js";
import { cleanDevices } from "../services/push/clean.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

let started = false;
let running = false;

async function runForWorkspace(): Promise<void> {
  const deleted = await cleanDevices();
  if (deleted > 0) console.info(`[push-clean] deleted ${deleted} devices.`);
}

/** 03:10 daily. */
export function startPushCleanWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("10 3 * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("push-clean", "day", () => runForEveryOrg("push-clean", runForWorkspace))
      .catch((error: unknown) => console.error(`[push-clean] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[push-clean] worker scheduled (03:10 daily).");
}
