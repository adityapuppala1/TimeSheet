/**
 * WHAT: the clock behind the storage meter (storage phase B). Every six hours, every active workspace's
 * files are walked once and its meter replaced (services/storage-quota.service.ts#recountWorkspaceStorage),
 * which is also what frees the space deletes made and re-arms a lowered warning. Requests never walk the
 * disk for this: they read the meter, and only start a background walk when it is older than six hours.
 *
 * ON THE MINUTE 50 OFFSET: :00 is the trial lifecycle, :05 backups, :25 database samples, :30 retention.
 * A walk is disk reads rather than tenant queries, but it still opens each workspace's database once to
 * read the rows that name legacy files, avatars and the logo. In the platform's zone (`TZ`).
 */
import cron from "node-cron";
import { env } from "../config/env.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { recountWorkspaceStorage } from "../services/storage-quota.service.js";
import { runForEveryOrg } from "./run-for-every-org.js";

let started = false;
let running = false;

export function startStorageUsageWorker(): void {
  if (started) return;
  started = true;

  cron.schedule(
    "50 */6 * * *",
    async () => {
      // A sweep that outlasts six hours is skipped rather than doubled: two walks of one disk at once halve both.
      if (running) return;
      running = true;
      try {
        await runOncePerTick("storage-usage", "hour", () => runForEveryOrg("storage-usage", async () => {
          await recountWorkspaceStorage();
        }));
      } catch (error) {
        console.warn(`[storage-usage] pass failed: ${(error as Error).message}`);
      } finally {
        running = false;
      }
    },
    { timezone: env.TZ }
  );
}
