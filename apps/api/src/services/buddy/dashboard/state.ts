/** The one row behind the dashboard: which server does the checks and the counting, the last night, and the storage estimate. */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { platformDayKey } from "../../../utils/platform-time.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import type { BuddyNightlyResult } from "../live/health.js";

const ID = "global";
const where = { id: ID } as const;

export const readState = () => prisma.buddyDashboardState.findUnique({ where });
export type BuddyState = NonNullable<Awaited<ReturnType<typeof readState>>>;

/** The row, made when it is missing. Of two servers that make it together, one does. */
export async function ensureState(): Promise<BuddyState> {
  const known = await readState();
  if (known) return known;
  await prisma.buddyDashboardState.createMany({ data: [where], skipDuplicates: true });
  return prisma.buddyDashboardState.findUniqueOrThrow({ where });
}

/** True for one server only: the first whose UPDATE finds that the last turn was `lastBy` or earlier. The row is the workspace's own, so that a server that
 *  does not know this workspace can't take the turn from one that does. */
export async function takeTurn(what: "checkedAt" | "countingAt", now: Date, lastBy: Date): Promise<boolean> {
  const { count } = await prisma.buddyDashboardState.updateMany({ where: { ...where, OR: [{ [what]: null }, { [what]: { lte: lastBy } }] }, data: { [what]: now } });
  return count === 1;
}

/** While somebody counts, `countingAt` is never older than this and the time of one small UPDATE. */
export const COUNTING_SIGN_MS = 30_000;
/** Keeps the turn that was taken at `taken` for as long as `work` takes, by writing the time again and again. A server that stops leaves the last one. */
export async function keepCounting<T>(taken: Date, work: () => Promise<T>, everyMs = COUNTING_SIGN_MS): Promise<T> {
  const began = Date.now();
  let last = taken;
  const sign = async () => {
    const next = new Date(taken.getTime() + Date.now() - began);
    const { count } = await prisma.buddyDashboardState.updateMany({ where: { ...where, countingAt: last }, data: { countingAt: next } });
    if (count === 1) last = next;
  };
  const timer = setInterval(() => runInBackground(sign(), "buddy-watch"), everyMs);
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}
export const updateState = (data: Prisma.BuddyDashboardStateUpdateManyMutationInput): Promise<unknown> => prisma.buddyDashboardState.updateMany({ where, data });

/** After a night. The number of nights that failed in a row goes up once a day, however often the job is repeated. */
export async function saveNight(night: BuddyNightlyResult, now: Date): Promise<void> {
  const before = await ensureState();
  const nightDay = platformDayKey(now);
  const failedBefore = before.nightDay === nightDay && before.nightOk === false ? Math.max(0, before.nightsFailed - 1) : before.nightsFailed;
  const nightsFailed = night.ok ? 0 : failedBefore + 1;
  await updateState({ nightDay, nightAt: new Date(night.finishedAt), nightOk: night.ok, nightUnfinished: night.unfinished, nightsFailed });
}

/** Buddy Chat is switched off or on, or left the plan: what was open is neither open nor solved from now on. When the problem is still there later, it is
 *  a new one, but nobody is told twice within a day. The same for nights that failed: they are counted anew. */
export async function pauseAlerts(db: Prisma.TransactionClient): Promise<void> {
  await db.buddyAlert.updateMany({ where: { state: "OPEN" }, data: { state: "PAUSED", goodSince: null } });
  await db.buddyDashboardState.updateMany({ where: { ...where, OR: [{ onSince: { not: null } }, { nightsFailed: { gt: 0 } }] }, data: { onSince: null, nightsFailed: 0 } });
}
