/**
 * Buddy Chat's checks, every minute (services/buddy/dashboard/watch.ts says what they do). Where no workspace is known to have Buddy Chat switched on, or reported
 * messages that wait, this asks nothing of any database. Which ones have it on is learned once after the start (services/buddy/dashboard/learn.ts). A server without BUDDY_DATA_KEYS runs it too: that the chats can't be opened there is what it has to tell.
 */
import cron from "node-cron";
import { learnSwitchedOn } from "../services/buddy/dashboard/learn.js";
import { somethingToWatch, watchAll } from "../services/buddy/dashboard/watch.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runInBackground } from "../utils/run-in-background.js";

let started = false;
let running = false;

export async function buddyWatchTick(): Promise<void> {
  if (running || !somethingToWatch()) return;
  running = true;
  try {
    await watchAll();
  } catch (error) {
    console.error(`[buddy-watch] run failed: ${errorCodeOf(error)}`);
  } finally {
    running = false;
  }
}

export function startBuddyWatchWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("* * * * *", () => buddyWatchTick());
  runInBackground(learnSwitchedOn(), "buddy-watch");
  console.info("[buddy-watch] worker scheduled (every minute, where Buddy Chat is on).");
}
