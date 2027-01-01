/**
 * Announcements, surveys, training and learning courses. Hourly at minute 20, for every org, once across replicas, each part only while its module is on.
 * What was promised does not wait for a switch: closed anonymous surveys are settled, and replaced or erased certificates and unused course
 * files removed, always.
 * The rules and the claims are in the services. Logs counts only.
 */
import cron from "node-cron";
import type { HrmsModule } from "@timesheet/shared";
import { runHrAnnouncements } from "../services/hr-announcements/sending.js";
import { runHrSurveys } from "../services/hr-surveys/sending.js";
import { settleClosedHrSurveys } from "../services/hr-surveys/settle.js";
import { sweepLearningFiles } from "../services/hr-learning/learning-files.js";
import { fillTextTags } from "../services/hr-media/text.js";
import { runHrLearning } from "../services/hr-learning/sending.js";
import { runHrTraining, sweepShreddedCertificates } from "../services/hr-training/sending.js";
import { runHrBenefits, sweepShreddedBenefitFiles } from "../services/hr-benefits/sending.js";
import { sweepShreddedSalaryProofs } from "../services/hr-salary/tax-files.js";
import { isHrmsModuleOn } from "../services/hrms-settings.service.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

const NAME = "hr-news";
let started = false;
let running = false;

/** One module that fails does not keep the others from running. */
async function part(module: HrmsModule, work: () => Promise<number>): Promise<void> {
  try {
    if (!(await isHrmsModuleOn(module))) return;
    const count = await work();
    if (count > 0) console.info(`[${NAME}] ${module}: ${count} told.`);
  } catch (error) {
    console.error(`[${NAME}] ${module} failed: ${errorCodeOf(error)}`);
  }
}

async function always(name: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error(`[${NAME}] ${name} failed: ${errorCodeOf(error)}`);
  }
}

/** One org's run. Exported for tests and a manual run. */
export async function runHrNewsForOrg(now: Date = new Date()): Promise<void> {
  await always("settling surveys", () => settleClosedHrSurveys(now));
  await always("removing certificates", () => sweepShreddedCertificates());
  await always("removing benefit files", () => sweepShreddedBenefitFiles());
  await always("removing tax proofs", () => sweepShreddedSalaryProofs());
  await always("removing course files", () => sweepLearningFiles(now));
  await always("finding hashtags", () => fillTextTags());
  await part("announcements", () => runHrAnnouncements(now));
  await part("surveys", () => runHrSurveys(now));
  // Before training: what a path gives now is told in the same round.
  await part("learning", () => runHrLearning(now));
  await part("training", () => runHrTraining(now));
  await part("benefits", () => runHrBenefits(now));
}

/** At minute 20 of every hour. */
export function startHrNewsWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("20 * * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick(NAME, "hour", () => runForEveryOrg(NAME, () => runHrNewsForOrg()))
      .catch((error) => console.error(`[${NAME}] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info(`[${NAME}] worker scheduled (hourly).`);
}
