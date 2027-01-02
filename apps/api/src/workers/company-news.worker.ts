/**
 * Birthdays, work anniversaries, new colleagues, a holiday tomorrow, and what closes soon (services/company-news/). Every 15 minutes, for every workspace, once
 * across all servers: often, because it is morning somewhere at every quarter of an hour. Who has heard what is stored with the notice, so a round that comes
 * late, twice or after a restart tells nobody twice.
 */
import cron from "node-cron";
import { runCompanyNews } from "../services/company-news/round.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

const NAME = "company-news";
let started = false;
let running = false;

async function runForWorkspace(): Promise<void> {
  const sent = await runCompanyNews();
  if (sent > 0) console.info(`[${NAME}] ${sent} told.`);
}

/** At minute 3, 18, 33 and 48: away from the full hour, when most other jobs run. */
export function startCompanyNewsWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("3,18,33,48 * * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick(NAME, "minute", () => runForEveryOrg(NAME, runForWorkspace))
      .catch((error: unknown) => console.error(`[${NAME}] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info(`[${NAME}] worker scheduled (every 15 minutes).`);
}
