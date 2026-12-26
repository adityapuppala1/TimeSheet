/**
 * Joining, letters and equipment (programme phase 5 D32). Hourly at minute 40, for every org, once across replicas. Whether the modules
 * are on or not: files issued letters that could not be filed at once, and raises, or closes, the one request for a new employee's sealed
 * details. While Onboarding is on: the emails to joiners that did not leave, and the one reminder. While Assets is on: the one reminder to
 * confirm equipment. The rules and the claims are in the services. Logs counts only.
 */
import cron from "node-cron";
import { remindHrAssetConfirmations } from "../services/hr-assets/reminders.js";
import { settleHrJoiningDetails } from "../services/hr-joining/conversion.js";
import { queueHrJoinerReminders, sendWaitingHrJoinerMails } from "../services/hr-joining/reminders.js";
import { fileWaitingHrStaffLetters } from "../services/hr-letters/filing.js";
import { isHrmsModuleOn } from "../services/hrms-settings.service.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

const NAME = "hr-joining";
let started = false;
let running = false;

/** One part that fails does not keep the others from running. */
async function part(what: string, work: () => Promise<number>): Promise<void> {
  try {
    const count = await work();
    if (count > 0) console.info(`[${NAME}] ${what}: ${count}.`);
  } catch (error) {
    console.error(`[${NAME}] ${what} failed: ${errorCodeOf(error)}`);
  }
}

/** One org's run. Exported for tests and a manual run. */
export async function runHrJoiningForOrg(now: Date = new Date()): Promise<void> {
  await part("letters filed", () => fileWaitingHrStaffLetters());
  await part("details asked for", () => settleHrJoiningDetails());
  if (await isHrmsModuleOn("onboarding")) {
    await part("reminders due", () => queueHrJoinerReminders(now));
    await part("emails sent", () => sendWaitingHrJoinerMails(now));
  }
  if (await isHrmsModuleOn("assets")) await part("confirmations asked for", () => remindHrAssetConfirmations(now));
}

/** At minute 40 of every hour. */
export function startHrJoiningWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("40 * * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick(NAME, "hour", () => runForEveryOrg(NAME, () => runHrJoiningForOrg()))
      .catch((error) => console.error(`[${NAME}] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info(`[${NAME}] worker scheduled (hourly).`);
}
