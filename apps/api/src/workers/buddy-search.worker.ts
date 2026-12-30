/**
 * Fills Buddy Chat's search tables in the background, every minute (services/buddy/search/run.ts). It asks nothing of any database while no workspace is known to
 * have Buddy Chat switched on. It runs on every server: who works on a chat is decided in the chat's own row (services/buddy/search/lease.ts), and a server
 * knows only the workspaces it was asked about.
 */
import cron from "node-cron";
import { fillAll } from "../services/buddy/search/run.js";
import { switchedOn } from "../services/buddy/switched-on.js";
import { buddyKeysConfigured } from "../utils/buddy-crypto.js";
import { errorCodeOf } from "../utils/error-code.js";

let started = false;
let running = false;

export async function buddySearchTick(): Promise<void> {
  if (running || !buddyKeysConfigured() || switchedOn().length === 0) return;
  running = true;
  try {
    await fillAll();
  } catch (error) {
    console.error(`[buddy-search] run failed: ${errorCodeOf(error)}`);
  } finally {
    running = false;
  }
}

export function startBuddySearchWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("* * * * *", () => buddySearchTick());
  console.info("[buddy-search] worker scheduled (every minute, where Buddy Chat is on).");
}
