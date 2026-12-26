/**
 * Erases candidates whose keeping period is over (programme phase 3 D13). Daily at 02:45 server time, for every org, once across
 * replicas. Then removes bulk résumé uploads nobody finished (services/hr-hiring/bulk/store.ts), and the email log's rows to addresses that are no candidate's any more. Runs whether the hiring module is on or not: a promise to erase does not end with a switch. The rule and the erasing
 * are in services/hr-hiring/candidates.service.ts and erase-rules.ts. Logs counts only.
 */
import cron from "node-cron";
import { runHrCandidateRetention } from "../services/hr-hiring/candidates.service.js";
import { removeExpiredHrResumeBatches } from "../services/hr-hiring/bulk/store.js";
import { sweepHrCandidateEmails } from "../services/hr-hiring/notices.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

let started = false;
let running = false;

/** One org's run. Exported for tests and a manual run. */
export async function runHrHiringRetentionForOrg(now: Date = new Date()): Promise<void> {
  const { erased, failed } = await runHrCandidateRetention(now);
  if (erased + failed > 0) console.info(`[hr-hiring-retention] erased ${erased}, failed ${failed}.`);
  const uploads = await removeExpiredHrResumeBatches(now);
  if (uploads > 0) console.info(`[hr-hiring-retention] removed ${uploads} bulk resume uploads past their last day.`);
  const emails = await sweepHrCandidateEmails();
  if (emails > 0) console.info(`[hr-hiring-retention] removed ${emails} emails to former candidates from the log.`);
}

/** 02:45 daily. */
export function startHrHiringRetentionWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("45 2 * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("hr-hiring-retention", "day", () => runForEveryOrg("hr-hiring-retention", () => runHrHiringRetentionForOrg()))
      .catch((error) => console.error(`[hr-hiring-retention] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[hr-hiring-retention] worker scheduled (02:45 daily).");
}
