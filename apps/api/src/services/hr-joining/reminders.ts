/** The hourly part of the joiner's page (programme phase 5 D32): the one reminder, and the emails that did not leave. */
import type { HrPortalStep } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { lockHrPreJoiner } from "../hr-pre-joiners/pre-joiner-lock.js";
import { queueHrJoinerMailTx, sendDueHrJoinerMails } from "./links.js";
import { getHrJoiningSettings, type HrJoiningSettings } from "./settings.js";
import { loadHrJoinerState } from "./state.js";

const DAY_MS = 86_400_000;

/** What waits for the joiner. A document that HR still has to read is not theirs to do. */
const missing = (step: HrPortalStep) => step.required && (step.state === "TODO" || step.state === "AGAIN");

/** Asked again under the lock, so a joiner who has just finished gets no reminder, and two replicas queue one. */
async function remindOne(preJoinerId: string, settings: HrJoiningSettings, now: Date): Promise<boolean> {
  return hrOrgTransaction(async (tx) => {
    const joiner = await lockHrPreJoiner(tx, preJoinerId, "update");
    if (joiner.status !== "ACCEPTED" || joiner.erasedAt !== null) return false;
    const { steps } = await loadHrJoinerState(tx, joiner, settings);
    if (!steps.some(missing)) return false;
    const { count } = await tx.hrJoinerPortal.updateMany({ where: { preJoinerId, remindedAt: null, cannotJoinAt: null, accessEndedAt: null }, data: { remindedAt: now } });
    if (count === 0) return false;
    await queueHrJoinerMailTx(tx, preJoinerId, "REMINDER");
    return true;
  });
}

/** Queues the reminder for each joiner who starts within `remindDaysBefore` days and still has something required to do. 0 days: never. */
export async function queueHrJoinerReminders(now: Date): Promise<number> {
  const settings = await getHrJoiningSettings();
  if (!settings.portalEnabled || settings.remindDaysBefore === 0 || !hrKeyRingConfigured()) return 0;
  const today = hrToday();
  const open = await prisma.hrJoinerPortal.findMany({ where: { remindedAt: null, cannotJoinAt: null, accessEndedAt: null }, select: { preJoinerId: true } });
  const joiners = await prisma.hrPreJoiner.findMany({
    where: {
      id: { in: open.map((p) => p.preJoinerId) },
      status: "ACCEPTED",
      erasedAt: null,
      personalEmail: { not: null },
      plannedJoinDate: { gte: today, lte: new Date(today.getTime() + settings.remindDaysBefore * DAY_MS) }
    },
    select: { id: true }
  });
  let queued = 0;
  for (const { id } of joiners) {
    try {
      if (await remindOne(id, settings, now)) queued += 1;
    } catch (error) {
      console.error(`[hr-joining] the reminder of joiner ${id} failed: ${errorCodeOf(error)}`);
    }
  }
  return queued;
}

/** Tries again what is due. Each joiner's mails are claimed inside. */
export async function sendWaitingHrJoinerMails(now: Date): Promise<number> {
  const due = await prisma.hrJoinerPortal.findMany({ where: { mailDueAt: { lte: now } }, orderBy: { mailDueAt: "asc" }, select: { preJoinerId: true } });
  let sent = 0;
  for (const { preJoinerId } of due) sent += await sendDueHrJoinerMails(preJoinerId);
  return sent;
}
