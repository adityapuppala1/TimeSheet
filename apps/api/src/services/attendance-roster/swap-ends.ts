/** What ends by itself (programme phase 9 D23, D28): swaps whose roster changed or whose first day has come, and days without a planner. */
import { prisma } from "../../config/prisma.js";
import { auditTx } from "../audit.service.js";
import { tellRoster } from "./notices.js";
import { dateOf, keyOf, lockRosterTeam, lockedUntil, rosterToday, rosterTransaction, type Tx } from "./shared.js";

const WAITING = { in: ["ASKED", "AGREED"] };

/** Inside a publishing: ends the waiting swaps that touch one of these "person|day". Returns whom to tell. */
export async function endWaitingSwaps(tx: Tx, changed: readonly string[]): Promise<string[]> {
  if (changed.length === 0) return [];
  const days = new Set(changed);
  const people = [...new Set(changed.map((key) => key.split("|")[0]))];
  const rows = await tx.attendanceRosterSwap.findMany({ where: { status: WAITING, OR: [{ askerId: { in: people } }, { colleagueId: { in: people } }] } });
  const touched = rows.filter((r) => [r.date, r.otherDate].some((d) => d !== null && (days.has(`${r.askerId}|${keyOf(d)}`) || days.has(`${r.colleagueId}|${keyOf(d)}`))));
  if (touched.length === 0) return [];
  await tx.attendanceRosterSwap.updateMany({ where: { id: { in: touched.map((r) => r.id) }, status: WAITING }, data: { status: "EXPIRED", version: { increment: 1 } } });
  return touched.flatMap((r) => [r.askerId, r.colleagueId]);
}

/** The people of `ids` who report to nobody (or to themselves): no team, so nobody plans their days (D23). */
async function withoutTeam(db: Tx, ids: readonly string[]): Promise<string[]> {
  const rows = await db.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, managerId: true } });
  return rows.filter((p) => p.managerId === null || p.managerId === p.id).map((p) => p.id);
}

/**
 * Hourly: somebody who lost their manager keeps their usual shift (D23), so the published days to come, which nobody could change any
 * more, go, with the swaps that wait on them. The account that did it is nobody: the audit has no actor. Returns how many people.
 */
export async function clearDaysWithoutTeam(now: Date = new Date()): Promise<number> {
  const coming = { date: { gt: dateOf(rosterToday(now)) } };
  const planned = await prisma.attendanceRosterDay.findMany({ where: coming, distinct: ["userId"], select: { userId: true, managerId: true } });
  const alone = new Set(planned.length === 0 ? [] : await withoutTeam(prisma, planned.map((r) => r.userId)));
  let cleared = 0;
  for (const { userId, managerId } of planned.filter((r) => alone.has(r.userId))) {
    const { days, swaps } = await rosterTransaction(async (tx) => {
      await lockRosterTeam(tx, managerId, false);
      // Held, so that nobody gives them a manager, who then publishes, while their days go.
      const [person] = await tx.$queryRaw<Array<{ managerId: string | null; timezone: string | null }>>`SELECT managerId, timezone FROM \`User\` WHERE id = ${userId} LOCK IN SHARE MODE`;
      if (person === undefined || (person.managerId !== null && person.managerId !== userId)) return { days: 0, swaps: [] };
      const rows = await tx.attendanceRosterDay.findMany({ where: { userId, date: { gt: dateOf(lockedUntil(person.timezone, now)) } }, select: { id: true, date: true } });
      if (rows.length === 0) return { days: 0, swaps: [] };
      const ended = await endWaitingSwaps(tx, rows.map((r) => `${userId}|${keyOf(r.date)}`));
      await tx.attendanceRosterDay.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
      await auditTx(tx, undefined, "attendance.roster_days_ended", "User", userId, { teamId: managerId, days: rows.length });
      return { days: rows.length, swaps: ended };
    });
    if (days === 0) continue;
    cleared += 1;
    tellRoster([userId], "CLEARED");
    tellRoster(swaps, "SWAP_ENDED");
  }
  return cleared;
}

/** Hourly: ends the swaps whose first day has started for one of the two. Returns how many. */
export async function expireRosterSwaps(now: Date = new Date()): Promise<number> {
  // One day further than today, for people whose own day is ahead of the workspace's.
  const near = dateOf(rosterToday(new Date(now.getTime() + 86_400_000)));
  const rows = await prisma.attendanceRosterSwap.findMany({ where: { status: WAITING, firstDate: { lte: near } }, select: { id: true, managerId: true, askerId: true, colleagueId: true, firstDate: true }, take: 500 });
  if (rows.length === 0) return 0;
  const people = await prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => [r.askerId, r.colleagueId]) } }, select: { id: true, timezone: true } });
  const zone = new Map(people.map((p) => [p.id, p.timezone]));
  const over = rows.filter((r) => [r.askerId, r.colleagueId].some((id) => keyOf(r.firstDate) <= lockedUntil(zone.get(id) ?? null, now)));
  let ended = 0;
  for (const row of over) {
    const count = await rosterTransaction(async (tx) => {
      await lockRosterTeam(tx, row.managerId, false);
      return (await tx.attendanceRosterSwap.updateMany({ where: { id: row.id, status: WAITING }, data: { status: "EXPIRED", version: { increment: 1 } } })).count;
    });
    if (count > 0) tellRoster([row.askerId, row.colleagueId], "SWAP_ENDED");
    ended += count;
  }
  return ended;
}
