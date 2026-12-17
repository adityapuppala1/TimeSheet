/**
 * HRMS 3b (Task 3, D9, D10): the daily sweep that reminds a person, and HR, that some HR documents expire
 * soon (30 and 7 days before expiresOn, spec 3.5). 08:15 server time, for every org, once across replicas
 * (`runOncePerTick`, one claim per day), and one org's failure never stops another (`runForEveryOrg` logs and
 * goes on). The sweep itself is services/hr-documents/document-expiry.ts#runHrDocumentExpiryReminders.
 *
 * "Today" is the SERVER zone's day (todayKeyFor(now, null, serverTimezone)), the zone this cron fires in and
 * the day the 3a upload stamps into a file name. Anything that shows "expires in N days" (the web badges of
 * the Documents tab, the Expiring view) must count from that same day.
 *
 * Its OWN tick, not a step of the 02:40 hr-change-expiry sweep: reminders are mail a person reads, so they go
 * out in the morning, and a failure in one sweep never delays or stops the other.
 *
 * Per org it runs only while documents is enabled (the sweep checks and reads nothing else when it is off).
 * Idempotent by construction: each document's stage is claimed with a conditional update before any notice,
 * so a re-run or a racing replica reminds nothing twice. Notices are fixed copy (never a type, a date or a
 * count) and a failed one is logged by error code and never stops the sweep. This file logs the org slug and
 * counts only.
 *
 * Outside any SLA_ENABLED gate on purpose: this is not an SLA feature. Mail goes through the normal mail
 * service, so a dev box sends real mail only when a document actually reaches a reminder stage.
 */
import cron from "node-cron";
import { requireTenantContext } from "../config/tenant-context.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { runHrDocumentExpiryReminders } from "../services/hr-documents/document-expiry.js";
import { runForEveryOrg } from "./run-for-every-org.js";
import { errorCodeOf } from "../utils/error-code.js";

let started = false;
let running = false;

/** One org's sweep, logged by slug and counts. Exported for tests and a manual run. */
export async function runHrDocumentExpiry(now: Date = new Date()): Promise<number> {
  const { claimed, personNotices, hrNotices } = await runHrDocumentExpiryReminders(now);
  if (claimed > 0) {
    console.info(`[hr-document-expiry] ${requireTenantContext().orgSlug}: ${claimed} reminder(s) due, ${personNotices} person notice(s), ${hrNotices} HR notice(s).`);
  }
  return claimed;
}

export function startHrDocumentExpiryWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("15 8 * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("hr-document-expiry", "day", () =>
      runForEveryOrg("hr-document-expiry", async () => {
        await runHrDocumentExpiry();
      })
    )
      .catch((error) => console.error(`[hr-document-expiry] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[hr-document-expiry] worker scheduled (08:15 daily).");
}
