/**
 * Interviews and offers (programme phase 4 D29). Hourly at minute 20, for every org, once across replicas: ends offers nobody answered in time
 * and files accepted letters that could not be filed at once, whether the hiring module is on or not; reminds interviewers of missing
 * feedback while it is on. The rules and the claims are in services/hr-offers/ and services/hr-interviews/. Logs counts only.
 */
import cron from "node-cron";
import { isHrmsModuleOn } from "../services/hrms-settings.service.js";
import { sendHrFeedbackReminders } from "../services/hr-interviews/reminders.js";
import { expireHrOffers } from "../services/hr-offers/expiry.js";
import { fileWaitingHrLetters } from "../services/hr-offers/filing.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

const NAME = "hr-interviews-offers";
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
export async function runHrInterviewsOffersForOrg(now: Date = new Date()): Promise<void> {
  await part("offers expired", expireHrOffers);
  await part("letters filed", () => fileWaitingHrLetters(now));
  await part("feedback reminders sent", async () => ((await isHrmsModuleOn("hiring")) ? (await sendHrFeedbackReminders(now)).reminded : 0));
}

/** At minute 20 of every hour. */
export function startHrInterviewsOffersWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("20 * * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick(NAME, "hour", () => runForEveryOrg(NAME, () => runHrInterviewsOffersForOrg()))
      .catch((error) => console.error(`[${NAME}] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info(`[${NAME}] worker scheduled (hourly).`);
}
