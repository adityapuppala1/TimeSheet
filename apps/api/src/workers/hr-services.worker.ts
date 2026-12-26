/**
 * Outside services for hiring, for every org while the module is on. Every minute: the calls that are due (hr-connectors/outbox.ts, which
 * claims each one); what takes something back also while the module is off. Every hour: how the open items stand, in case a message of the
 * service got lost, postings whose last day has passed, the privacy notice to people from a board, and signed letters are filed. Every
 * night: old log rows and shredded files. Logs counts only.
 */
import cron from "node-cron";
import { prisma } from "../config/prisma.js";
import { HR_BY_HAND } from "../services/hr-connectors/core.js";
import { sendHrFirstContacts } from "../services/hr-connectors/first-contact.js";
import { closeEndedHrPostings } from "../services/hr-connectors/ended-postings.js";
import { fileSignedHrLetters, sweepHrServiceFiles } from "../services/hr-connectors/files.js";
import { runHrServiceTasks } from "../services/hr-connectors/outbox.js";
import { HR_TAKE_BACKS, queueHrServiceTx } from "../services/hr-connectors/queue.js";
import { isHrmsModuleOn } from "../services/hrms-settings.service.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runForEveryOrg } from "./run-for-every-org.js";

const NAME = "hr-services";
const HOUR_MS = 3_600_000;
export const HR_SERVICE_LOG_DAYS = 90;

/** How long one workspace may start calls in a run, so that a slow service of one does not hold up the others. */
export const HR_SERVICE_RUN_MS = 20_000;

export async function runHrServicesMinute(now: Date = new Date()): Promise<void> {
  await runHrServiceTasks({ onlyTakeBacks: !(await isHrmsModuleOn("connectors")), until: new Date(now.getTime() + HR_SERVICE_RUN_MS) });
}

export async function runHrServicesHour(now: Date = new Date()): Promise<void> {
  if (!(await isHrmsModuleOn("connectors"))) return;
  const open = await prisma.hrServiceRequest.findMany({ where: { status: "OPEN", provider: { not: HR_BY_HAND }, externalId: { not: null } }, orderBy: { id: "asc" }, select: { id: true, kind: true, provider: true } });
  const connected = new Map((await prisma.hrServiceConnection.findMany({ select: { id: true, provider: true } })).map((c) => [c.id, c.provider]));
  const hour = Math.floor(now.getTime() / HOUR_MS);
  await closeEndedHrPostings(now);
  // An item with a call that waits is not asked about on top of it.
  const busy = new Set((await prisma.hrServiceTask.findMany({ where: { status: { in: ["WAITING", "RUNNING"] } }, select: { requestId: true } })).map((t) => t.requestId));
  for (const row of open.filter((r) => connected.get(r.kind) === r.provider && !busy.has(r.id))) await queueHrServiceTx(prisma, row, "FETCH", `hour-${hour}`, now);
  await sendHrFirstContacts();
  const filed = await fileSignedHrLetters();
  if (filed > 0) console.info(`[${NAME}] ${filed} signed letters filed.`);
}

/** Also while the module is off: what was erased goes, and the log does not grow old. An item's own history stays with the item. */
export async function runHrServicesNight(now: Date = new Date()): Promise<void> {
  const before = { lt: new Date(now.getTime() - HR_SERVICE_LOG_DAYS * 24 * HOUR_MS) };
  await prisma.hrServiceEvent.deleteMany({ where: { requestId: null, at: before } });
  // What a person still has to delete at a service stays on the list, however old it is.
  await prisma.hrServiceTask.deleteMany({ where: { doneAt: before, OR: [{ status: "DONE" }, { status: { in: ["FAILED", "UNCLEAR"] }, action: { notIn: [...HR_TAKE_BACKS] } }] } });
  await sweepHrServiceFiles();
}

const running = new Set<string>();
function schedule(expression: string, tick: "minute" | "hour" | "day", work: () => Promise<void>): void {
  const name = `${NAME}-${tick}`;
  cron.schedule(expression, () => {
    if (running.has(tick)) return;
    running.add(tick);
    runOncePerTick(name, tick, () => runForEveryOrg(name, work))
      .catch((error) => console.error(`[${name}] run failed: ${errorCodeOf(error)}`))
      .finally(() => running.delete(tick));
  });
}

let started = false;
export function startHrServicesWorker(): void {
  if (started) return;
  started = true;
  schedule("* * * * *", "minute", () => runHrServicesMinute());
  schedule("35 * * * *", "hour", () => runHrServicesHour());
  schedule("50 2 * * *", "day", () => runHrServicesNight());
  console.info(`[${NAME}] worker scheduled (every minute).`);
}
