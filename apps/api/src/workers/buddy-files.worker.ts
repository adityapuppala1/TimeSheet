/**
 * Buddy Chat's files, every minute: checks what waits, tests the virus scanner, checks older files again and deletes what nothing names (services/buddy/files/run.ts). It asks
 * nothing of any database while no workspace is known to have Buddy Chat switched on. It runs on every server: who works on a file is decided in the file's own row.
 */
import cron from "node-cron";
import { mindAll } from "../services/buddy/files/run.js";
import { switchedOn } from "../services/buddy/switched-on.js";
import { buddyKeysConfigured } from "../utils/buddy-crypto.js";
import { errorCodeOf } from "../utils/error-code.js";

let started = false;
let running = false;

export async function buddyFilesTick(): Promise<void> {
  if (running || !buddyKeysConfigured() || switchedOn().length === 0) return;
  running = true;
  try {
    await mindAll();
  } catch (error) {
    console.error(`[buddy-files] run failed: ${errorCodeOf(error)}`);
  } finally {
    running = false;
  }
}

export function startBuddyFilesWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("* * * * *", () => buddyFilesTick());
  console.info("[buddy-files] worker scheduled (every minute, where Buddy Chat is on).");
}
