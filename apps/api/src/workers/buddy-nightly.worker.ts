/**
 * Buddy Chat's nightly job: at 02:45 server time, for every workspace, once across all servers (services/buddy/retention.ts says what it
 * does). A server without BUDDY_DATA_KEYS has no chats, so there it asks nothing of any database. This file logs counts only.
 */
import cron from "node-cron";
import { requireTenantContext } from "../config/tenant-context.js";
import { runPrivateNight } from "../services/buddy/private/upkeep.js";
import { runBuddyNight } from "../services/buddy/retention.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { buddyKeysConfigured } from "../utils/buddy-crypto.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

let started = false;
let running = false;

async function runForWorkspace(): Promise<void> {
  // First, and by itself: neither can keep the other from running.
  await runPrivateNight();
  const night = await runBuddyNight(requireTenantContext().orgId);
  if (night && (night.messagesDeleted > 0 || night.ownersChosen > 0 || night.unfinished)) {
    console.info(`[buddy-nightly] deleted ${night.messagesDeleted} old messages, held ${night.chatsHeld} chats, chose ${night.ownersChosen} owners${night.unfinished ? ", goes on tomorrow" : ""}.`);
  }
}

/** 02:45 daily. */
export function startBuddyNightlyWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("45 2 * * *", () => {
    if (running || !buddyKeysConfigured()) return;
    running = true;
    runOncePerTick("buddy-nightly", "day", () => runForEveryOrg("buddy-nightly", runForWorkspace))
      .catch((error: unknown) => console.error(`[buddy-nightly] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[buddy-nightly] worker scheduled (02:45 daily).");
}
