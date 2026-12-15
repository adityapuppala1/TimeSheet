/**
 * HRMS 4a (Task 6, D8, D10): the daily overdue checklist digest. It tells each assignee, and HR for tasks
 * nobody owns, that some checklist tasks are overdue. 08:30 server time, for every org, once across replicas
 * (`runOncePerTick`, one claim per day), and one org's failure never stops another (`runForEveryOrg` logs and
 * goes on). The digest itself is services/hr-checklists/checklist-digest.ts#runHrChecklistDigest.
 *
 * "Today" is the SERVER zone's day (todayKeyFor(now, null, serverTimezone)), the zone this cron fires in and
 * the day the read views (My tasks, the run page) count "overdue" from.
 *
 * Its OWN tick, 15 minutes after the 08:15 hr-document-expiry sweep, so the two morning mails never race each
 * other, and a failure in one never delays or stops the other.
 *
 * RECONCILE FIRST (D8): per org, it first repairs every OPEN run whose anchor (the join date) or AUTO manager
 * tasks drifted from what the records say now: a user save whose post-commit sync failed, or a writer nobody
 * wired. So a task that moved into the future is never reminded, and a manager task goes to the current manager.
 *
 * WEEKLY, NEVER DAILY (D10): each task is claimed with a conditional update on lastRemindedOn before any
 * notice. The first reminder goes the day after the due date and repeats every 7 days while the task stays
 * open; a re-run or a racing replica reminds nothing twice. Notices are fixed copy (never a person, a task or
 * a count), and a failed one is logged by error code and never stops the digest. This file logs the org slug
 * and counts only.
 *
 * Per org it does nothing unless a live checklist kind's module (onboarding in 4a) is enabled. Outside any
 * SLA_ENABLED gate on purpose: this is not an SLA feature. Mail goes through the normal mail service, so a dev
 * box sends real mail only when a task is actually overdue.
 */
import cron from "node-cron";
import { requireTenantContext } from "../config/tenant-context.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { runHrChecklistDigest, type HrChecklistDigestCounts } from "../services/hr-checklists/checklist-digest.js";
import { runForEveryOrg } from "./run-for-every-org.js";
import { errorCodeOf } from "../utils/error-code.js";

let started = false;
let running = false;

/** One org's digest, logged by slug and counts. Exported for tests and a manual run. */
export async function runHrChecklistDigestForOrg(now: Date = new Date()): Promise<HrChecklistDigestCounts> {
  const counts = await runHrChecklistDigest(now);
  if (counts.redated > 0 || counts.claimed > 0) {
    console.info(
      `[hr-checklist-digest] ${requireTenantContext().orgSlug}: ${counts.redated} task(s) re-dated, ${counts.claimed} reminder(s) due, ${counts.assigneeNotices} assignee notice(s), ${counts.hrNotices} HR notice(s).`
    );
  }
  return counts;
}

export function startHrChecklistDigestWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("30 8 * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("hr-checklist-digest", "day", () =>
      runForEveryOrg("hr-checklist-digest", async () => {
        await runHrChecklistDigestForOrg();
      })
    )
      .catch((error) => console.error(`[hr-checklist-digest] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[hr-checklist-digest] worker scheduled (08:30 daily).");
}
