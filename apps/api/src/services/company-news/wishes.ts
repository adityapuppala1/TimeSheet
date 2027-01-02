/** The push about wishes on somebody's day. The notice in the app counts them all; a device hears of them at most once an hour, however many come. */
import { randomUUID } from "node:crypto";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { keepReachable } from "../module-access.service.js";
import { tellPush } from "../push/hook.js";
import { companyNewsSwitches } from "../push/settings.js";

const KIND = "WISHES";
const CATEGORY = "celebration.wishes";
const HOUR_MS = 3_600_000;

/** One row for each person, with the time of the last push. True for the one caller, on any server, who may send the next. */
async function mayPush(userId: string, now: Date): Promise<boolean> {
  const row = { kind: KIND, about: "last", userId };
  const { count } = await prisma.companyNewsSent.createMany({ data: [{ ...row, runId: randomUUID(), sentAt: now }], skipDuplicates: true });
  if (count === 1) return true;
  return (await prisma.companyNewsSent.updateMany({ where: { ...row, sentAt: { lte: new Date(now.getTime() - HOUR_MS) } }, data: { sentAt: now } })).count === 1;
}

/** Never throws: the wish is stored, and the bell has it. */
export async function pushWishes(userId: string, notificationId: string, link: string, now = new Date()): Promise<void> {
  try {
    if (!(await companyNewsSwitches()).newsWishes) return;
    // Also for a later wish, which only changes the count: they can have lost Celebrations since the first.
    if ((await keepReachable([userId], { templateKey: CATEGORY, link })).length === 0 || !(await mayPush(userId, now))) return;
    tellPush({ kind: "notices", category: CATEGORY, notices: [{ id: notificationId, userId }] });
  } catch (error) {
    console.error(`[company-news] wishes: no push: ${errorCodeOf(error)}`);
  }
}
