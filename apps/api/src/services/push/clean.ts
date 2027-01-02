/** Every night: deletes secrets of notifications that are over, devices that can't get a push any more, and the choices of people whose access ended, so that nothing is kept without a reason. Counts only in the log. */
import { PUSH_LIMITS } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { ACTIVE_PERSON_WHERE } from "../people-visibility.service.js";
import { endsWithBrowser } from "./who.js";

const DAY_MS = 24 * 3_600_000;
const AT_ONCE = 500;
/** Who comes back within this time after their sign-in ran out keeps the device (devices.ts, checkDevice). */
const OVER_FOR_DAYS = 30;

/** One who comes back chooses again. */
async function cleanChoices(): Promise<void> {
  const rows = await prisma.pushPersonChoice.findMany({ select: { userId: true } });
  if (rows.length === 0) return;
  const active = new Set((await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) }, ...ACTIVE_PERSON_WHERE }, select: { id: true } })).map((p) => p.id));
  const over = rows.filter((r) => !active.has(r.userId)).map((r) => r.userId);
  if (over.length > 0) await prisma.pushPersonChoice.deleteMany({ where: { userId: { in: over } } });
}

export async function cleanDevices(now = new Date()): Promise<number> {
  await cleanChoices();
  // Used ones are gone already. These were never pressed.
  await prisma.pushApproval.deleteMany({ where: { expiresAt: { lte: now } } });
  const daysAgo = (days: number): Date => new Date(now.getTime() - days * DAY_MS);
  // BOTH: nothing arrived for long, and it failed again just now. One fault followed by quiet weeks says nothing about the device.
  let deleted = (await prisma.pushDevice.deleteMany({ where: { failingSince: { lt: daysAgo(PUSH_LIMITS.failingDays) }, lastFailedAt: { gt: daysAgo(PUSH_LIMITS.failedAgainDays) } } })).count;
  const tooLong = daysAgo(OVER_FOR_DAYS);
  for (let after = ""; ; ) {
    const rows = await prisma.pushDevice.findMany({ where: { id: { gt: after } }, orderBy: { id: "asc" }, take: AT_ONCE, select: { id: true, userId: true, sessionId: true } });
    if (rows.length === 0) return deleted;
    const [sessions, people] = await Promise.all([
      prisma.session.findMany({ where: { id: { in: rows.map((r) => r.sessionId) }, revokedAt: null, expiresAt: { gt: tooLong } }, select: { id: true, rememberMe: true } }),
      prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) }, ...ACTIVE_PERSON_WHERE }, select: { id: true } })
    ]);
    const [alive, active] = [new Set(sessions.filter((s) => !endsWithBrowser(s)).map((s) => s.id)), new Set(people.map((p) => p.id))];
    const over = rows.filter((r) => !alive.has(r.sessionId) || !active.has(r.userId)).map((r) => r.id);
    if (over.length > 0) deleted += (await prisma.pushDevice.deleteMany({ where: { id: { in: over } } })).count;
    after = rows.at(-1)!.id;
  }
}
