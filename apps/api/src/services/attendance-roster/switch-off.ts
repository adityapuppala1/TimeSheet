/**
 * What the attendance settings do to the roster (programme phase 9 D22, D27): switching it off, or attendance as a whole, takes the published days from tomorrow on
 * away, in the same transaction, and a shift the roster still uses is not deleted. Imports nothing of HR on purpose: the settings save is
 * reached from modules the HR AI boundary guards (settings-save.service.ts).
 */
import { Prisma } from "@prisma/client";
import { ROSTER_MAX_PEOPLE, rosterAddDays, type RosterImpact } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import { dateOf, lockedUntil, rosterToday } from "./days.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;
const WAITING = { in: ["ASKED", "AGREED"] };

/** The published days that are still to come, for the workspace and for each person: a colleague ahead of us may be working already. */
async function comingDays(db: Tx, now: Date): Promise<Prisma.AttendanceRosterDayWhereInput> {
  const tomorrow = rosterAddDays(rosterToday(now), 1);
  const first = await db.attendanceRosterDay.findMany({ where: { date: dateOf(tomorrow) }, select: { userId: true } });
  const people = first.length === 0 ? [] : await db.user.findMany({ where: { id: { in: first.map((r) => r.userId) } }, select: { id: true, timezone: true } });
  const started = people.filter((p) => lockedUntil(p.timezone, now) >= tomorrow).map((p) => p.id);
  const coming = { date: { gte: dateOf(tomorrow) } };
  return started.length === 0 ? coming : { ...coming, NOT: { date: dateOf(tomorrow), userId: { in: started } } };
}

export async function rosterImpact(now: Date = new Date()): Promise<RosterImpact> {
  const [days, swaps] = await Promise.all([prisma.attendanceRosterDay.count({ where: await comingDays(prisma, now) }), prisma.attendanceRosterSwap.count({ where: { status: WAITING } })]);
  return { days, swaps };
}

/** Inside the settings save, after the settings row was written, so its lock keeps every roster write out. Drafts stay. Returns whom to tell. */
export async function clearComingRoster(tx: Tx, actorId: string, now: Date = new Date()): Promise<string[]> {
  const coming = await comingDays(tx, now);
  const [planned, asked] = [
    await tx.attendanceRosterDay.findMany({ where: coming, distinct: ["userId"], select: { userId: true } }),
    await tx.attendanceRosterSwap.findMany({ where: { status: WAITING }, select: { askerId: true, colleagueId: true } })
  ];
  const days = await tx.attendanceRosterDay.deleteMany({ where: coming });
  const swaps = await tx.attendanceRosterSwap.updateMany({ where: { status: WAITING }, data: { status: "EXPIRED", version: { increment: 1 } } });
  await auditTx(tx, actorId, "attendance.roster_switched_off", "GlobalAttendanceSettings", "global", { days: days.count, swaps: swaps.count });
  return [...new Set([...planned.map((r) => r.userId), ...asked.flatMap((r) => [r.askerId, r.colleagueId])])];
}

type TellEnded = (userIds: readonly string[]) => void;
let tellEnded: TellEnded | null = null;
/** notices.ts registers itself here when it loads (the roster routes import it), so that this file imports nothing of HR. */
export function registerRosterEndedNotice(tell: TellEnded): void {
  tellEnded = tell;
}
/** D28: after the commit of the settings save, to the people whose coming days or waiting swaps have ended. */
export function tellRosterEnded(userIds: readonly string[]): void {
  if (userIds.length === 0) return;
  if (tellEnded === null) console.error("[roster-notice] nobody was told that the roster ended: notices.ts was not loaded");
  tellEnded?.(userIds);
}

const shiftOnRoster = () => new AppError(409, "This shift is still used by a roster: on a published day to come, in a draft, or as people needed. Change the roster first.", { code: "SHIFT_ON_ROSTER" });

type Named = { shiftId?: unknown };
const entriesOf = (value: Prisma.JsonValue | null): Prisma.JsonArray => (Array.isArray(value) ? value : []);
const isFor = (entry: Prisma.JsonValue, id: string) => entry !== null && typeof entry === "object" && !Array.isArray(entry) && (entry as Named).shiftId === id;
const namesShift = (value: Prisma.JsonValue | null, id: string) => entriesOf(value).some((entry) => isFor(entry, id));
const withoutShift = (value: Prisma.JsonValue | null, id: string) => entriesOf(value).filter((entry) => !isFor(entry, id)) as Prisma.InputJsonArray;

/** The drafts and the numbers of people needed that name this shift. A draft of a week that is over holds nothing back. */
async function plansNaming(tx: Tx, id: string, today: string) {
  const [weeks, teams] = [
    await tx.attendanceRosterWeek.findMany({ where: { weekStart: { gte: dateOf(rosterAddDays(today, -6)) } }, select: { id: true, managerId: true, draft: true } }),
    await tx.attendanceRosterTeam.findMany({ select: { managerId: true, needs: true } })
  ];
  return { weeks: weeks.filter((w) => namesShift(w.draft, id)), teams: teams.filter((t) => namesShift(t.needs, id)) };
}

/** Nobody can change these teams' plans: the roster is off, no active person reports to the manager any more, or too many do. */
async function plansNobodyCanOpen(tx: Tx, managerIds: readonly string[], rosterIsOn: boolean): Promise<Set<string>> {
  if (!rosterIsOn) return new Set(managerIds);
  // The people of a team as the roster counts them (shared.ts teamWhere). This file imports nothing of HR.
  const reports = await tx.user.findMany({
    where: { managerId: { in: [...managerIds] }, ...ACTIVE_EMPLOYEE_WHERE },
    select: { id: true, managerId: true }
  });
  const people = (managerId: string) => reports.filter((r) => r.managerId === managerId && r.id !== managerId).length;
  return new Set(managerIds.filter((m) => people(m) === 0 || people(m) > ROSTER_MAX_PEOPLE));
}

/** Takes the shift out of those plans. Their versions go up, so a page that is still open has to load again. */
async function takeOutOfPlans(tx: Tx, id: string, plans: Awaited<ReturnType<typeof plansNaming>>): Promise<void> {
  for (const week of plans.weeks) {
    const draft = withoutShift(week.draft, id);
    await tx.attendanceRosterWeek.update({ where: { id: week.id }, data: { draft: draft.length === 0 ? Prisma.DbNull : draft, version: { increment: 1 } } });
  }
  for (const team of plans.teams) await tx.attendanceRosterTeam.update({ where: { managerId: team.managerId }, data: { needs: withoutShift(team.needs, id), needsVersion: { increment: 1 } } });
}

/**
 * Deletes a shift nobody is rostered on any more. Locks as every roster write does: the settings row, the teams, the shift. Plans that
 * nobody can change lose the shift instead of holding it for ever. null: there is no such shift. Otherwise how many plans lost it.
 */
export async function deleteShiftOffRoster(id: string, now: Date = new Date()): Promise<{ draftWeeks: number; teamNeeds: number } | null> {
  return prisma.$transaction(async (tx) => {
    const today = rosterToday(now);
    const [settings] = await tx.$queryRaw<Array<{ attendanceEnabled: unknown; rosterEnabled: unknown }>>`SELECT attendanceEnabled, rosterEnabled FROM \`GlobalAttendanceSettings\` WHERE id = 'global' LOCK IN SHARE MODE`;
    const rosterIsOn = Number(settings?.attendanceEnabled) === 1 && Number(settings?.rosterEnabled) === 1;
    const seen = await plansNaming(tx, id, today);
    const held = [...new Set([...seen.weeks, ...seen.teams].map((p) => p.managerId))].sort((a, b) => a.localeCompare(b));
    for (const managerId of held) await tx.$queryRaw`SELECT managerId FROM \`AttendanceRosterTeam\` WHERE managerId = ${managerId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM \`AttendanceShift\` WHERE id = ${id} FOR UPDATE`;
    if ((await tx.attendanceRosterDay.findFirst({ where: { shiftId: id, date: { gt: dateOf(today) } }, select: { id: true } })) !== null) throw shiftOnRoster();
    // Read again now that nobody can add the shift. A team that did so before we held it still counts as using it.
    const plans = await plansNaming(tx, id, today);
    const free = await plansNobodyCanOpen(tx, held, rosterIsOn);
    if ([...plans.weeks, ...plans.teams].some((p) => !free.has(p.managerId))) throw shiftOnRoster();
    await takeOutOfPlans(tx, id, plans);
    const { count } = await tx.attendanceShift.deleteMany({ where: { id } });
    return count === 0 ? null : { draftWeeks: plans.weeks.length, teamNeeds: plans.teams.length };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}
