/**
 * HRMS phase 5 (plan 5 D12): the daily probation review reminders. It tells a manager (or HR, for a person with no
 * active manager) that a probation review has fallen due. 08:45 server time, for every org, once across replicas
 * (`runOncePerTick`, one claim per day), and one org's failure never stops another (`runForEveryOrg` logs and goes
 * on): the C11 worker pattern, the shape of the 4a overdue checklist digest. The run itself is
 * services/hr-probation/review-reminders.ts#runHrProbationReviewReminders.
 *
 * "Today" is the SERVER zone's day, the zone this cron fires in and the day the review views count from (D15).
 *
 * Its OWN tick, 15 minutes after the 08:30 checklist digest (itself after the 08:15 document-expiry sweep), so the
 * morning mails never race each other, and a failure in one never delays or stops another.
 *
 * ONCE PER REVIEW, EVER: each due review is claimed by inserting its PENDING row before any notice; a re-run or a
 * racing replica meets the unique key and sends nothing. Per org it does nothing unless People (HR) core AND
 * probation are on. Outside any SLA_ENABLED gate on purpose: this is HR, not an SLA feature. This file logs the org
 * slug and counts only.
 */
import cron from "node-cron";
import { requireTenantContext } from "../config/tenant-context.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { runHrProbationReviewReminders, type HrProbationReminderCounts } from "../services/hr-probation/review-reminders.js";
import { runForEveryOrg } from "./run-for-every-org.js";
import { errorCodeOf } from "../utils/error-code.js";

let started = false;
let running = false;

/** One org's run, logged by slug and counts. Exported for tests and a manual run. */
export async function runHrProbationReviewRemindersForOrg(now: Date = new Date()): Promise<HrProbationReminderCounts> {
  const counts = await runHrProbationReviewReminders(now);
  if (counts.claimed > 0) {
    console.info(`[hr-probation-review] ${requireTenantContext().orgSlug}: ${counts.claimed} review(s) due, ${counts.notices} notice(s).`);
  }
  return counts;
}

export function startHrProbationReviewWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("45 8 * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("hr-probation-review", "day", () =>
      runForEveryOrg("hr-probation-review", async () => {
        await runHrProbationReviewRemindersForOrg();
      })
    )
      .catch((error) => console.error(`[hr-probation-review] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[hr-probation-review] worker scheduled (08:45 daily).");
}
