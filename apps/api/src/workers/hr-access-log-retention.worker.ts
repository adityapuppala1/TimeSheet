/**
 * HRMS known-gap fixes A5 and A3: the nightly data access log keep period, and the shared HR rate-limit counters' expiry.
 * At 03:25 server time, for every org, once across replicas (runOncePerTick("hr-access-log-retention", "day") +
 * runForEveryOrg; one org's failure never stops another):
 *   1. pruneHrAccessLog (services/hr-access-report/access-log-retention.ts): deletes the access log's own rows past
 *      HrmsSettings.accessLogRetentionYears, and nothing else;
 *   2. deletes HrRateLimitCounter rows whose window has ended (the limiter also does this lazily, in small batches).
 * Logs the org slug and counts only.
 */
import cron from "node-cron";
import { requireTenantContext } from "../config/tenant-context.js";
import { pruneHrAccessLog } from "../services/hr-access-report/access-log-retention.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { hrRateLimitCounter } from "../services/hr-rate-limit-counter.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

/** Expired counter rows one run deletes per org. */
const COUNTER_SWEEP_LIMIT = 50_000;

let started = false;
let running = false;

/** One org's run. Exported for tests and a manual run. */
export async function runHrAccessLogRetentionForOrg(now: Date = new Date()): Promise<{ pruned: number; counters: number }> {
  const { rows } = await pruneHrAccessLog(now);
  const counters = await hrRateLimitCounter().sweepExpired(now, COUNTER_SWEEP_LIMIT);
  if (rows > 0 || counters > 0) {
    console.info(`[hr-access-log-retention] ${requireTenantContext().orgSlug}: removed ${rows} access log row(s) past the keep period, ${counters} expired limiter counter(s).`);
  }
  return { pruned: rows, counters };
}

/** 03:25 daily. */
export function startHrAccessLogRetentionWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("25 3 * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("hr-access-log-retention", "day", () =>
      runForEveryOrg("hr-access-log-retention", async () => {
        await runHrAccessLogRetentionForOrg();
      })
    )
      .catch((error) => console.error(`[hr-access-log-retention] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[hr-access-log-retention] worker scheduled (03:25 daily).");
}
