/** Reading the roster (programme phase 9 D23, D24, D29, D30): the planner's board, and what an employee sees of the published week. */
import type { Prisma } from "@prisma/client";
import {
  ROSTER_MAX_PEOPLE,
  rosterAddDays,
  rosterBoardQuerySchema,
  rosterCellKinds,
  rosterWeekDays,
  rosterWeekStart,
  type RosterBoard,
  type RosterCellKind,
  type RosterMyDay,
  type RosterMyWeek,
  type RosterNeed,
  type RosterStatus,
  type RosterTeams
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { isAttendanceOn } from "../attendance-punch.service.js";
import {
  assertWeek,
  dateOf,
  keyOf,
  loadMember,
  loadTeam,
  managerOf,
  plansEveryTeam,
  readableTeam,
  rosterPersonOf,
  rosterSwitches,
  rosterToday,
  shiftView,
  type RosterActor,
  type RosterMember,
  type Tx
} from "./shared.js";
import { loadPublishedCells, loadRosterFacts, weekOf } from "./week-facts.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

/** A changed day of a draft, as the week row stores it. */
export interface DraftCell {
  personId: string;
  date: string;
  kind: RosterCellKind;
  shiftId: string | null;
}
const objectsIn = (value: Prisma.JsonValue | null | undefined): Prisma.JsonObject[] =>
  Array.isArray(value) ? value.filter((v): v is Prisma.JsonObject => v !== null && typeof v === "object" && !Array.isArray(v)) : [];

export function draftOf(value: Prisma.JsonValue | null | undefined): DraftCell[] {
  return objectsIn(value).flatMap((v): DraftCell[] => {
    const kind = rosterCellKinds.find((k) => k === v.kind);
    if (kind === undefined || typeof v.personId !== "string" || typeof v.date !== "string") return [];
    return [{ personId: v.personId, date: v.date, kind, shiftId: typeof v.shiftId === "string" ? v.shiftId : null }];
  });
}
export function needsOf(value: Prisma.JsonValue | null | undefined): RosterNeed[] {
  return objectsIn(value).flatMap(({ shiftId, weekday, people }): RosterNeed[] =>
    typeof shiftId === "string" && typeof weekday === "number" && typeof people === "number" ? [{ shiftId, weekday, people }] : []
  );
}

/* ---------- Status and teams ---------- */

const hasReports = async (id: string) => (await prisma.user.count({ where: { ...ACTIVE_EMPLOYEE_WHERE, managerId: id, id: { not: id } } })) > 0;

export async function getRosterStatus(actor: RosterActor, now: Date = new Date()): Promise<RosterStatus> {
  const everyTeam = plansEveryTeam(actor);
  const today = rosterToday(now);
  const [{ on }, member, reports] = await Promise.all([rosterSwitches(), loadMember(prisma, actor.id), hasReports(actor.id)]);
  // Planning follows the team, not the planner's own account type: an External manager or HR person keeps the tab.
  if (member === null && !reports && !everyTeam) return { on: false, hasRoster: false, plans: false, today };
  const mine = [{ userId: actor.id }, { managerId: actor.id }, ...(member?.managerId ? [{ managerId: member.managerId }] : [])];
  const some = await prisma.attendanceRosterDay.findFirst({ where: everyTeam ? {} : { OR: mine }, select: { id: true } });
  const plans = reports || (everyTeam && (await prisma.user.count({ where: { ...ACTIVE_EMPLOYEE_WHERE, managerId: { not: null } } })) > 0);
  return { on, hasRoster: some !== null, plans, today };
}

export async function getRosterTeams(actor: RosterActor): Promise<RosterTeams> {
  const people = await prisma.user.findMany({
    where: { ...ACTIVE_EMPLOYEE_WHERE, managerId: plansEveryTeam(actor) ? { not: null } : actor.id },
    select: { id: true, managerId: true }
  });
  const sizes = new Map<string, number>();
  for (const { id, managerId } of people) if (managerId !== null && managerId !== id) sizes.set(managerId, (sizes.get(managerId) ?? 0) + 1);
  if (sizes.size === 0) return { items: [] };
  const [managers, waiting] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...sizes.keys()] } }, select: { id: true, name: true } }),
    prisma.attendanceRosterSwap.groupBy({ by: ["managerId"], where: { managerId: { in: [...sizes.keys()] }, status: "AGREED" }, _count: { _all: true } })
  ]);
  const swaps = new Map(waiting.map((w) => [w.managerId, w._count._all]));
  const first = (id: string) => (id === actor.id ? 0 : 1);
  const items = managers.map((m) => ({ managerId: m.id, name: m.name, people: sizes.get(m.id) ?? 0, swapsWaiting: swaps.get(m.id) ?? 0 }));
  return { items: items.sort((a, b) => first(a.managerId) - first(b.managerId) || a.name.localeCompare(b.name) || a.managerId.localeCompare(b.managerId)) };
}

/* ---------- The board ---------- */

export async function getRosterBoard(actor: RosterActor, query: unknown, now: Date = new Date()): Promise<RosterBoard> {
  const { managerId, week } = rosterBoardQuerySchema.parse(query);
  assertWeek(week, now);
  return rosterBoardOf(actor, managerId, week, now);
}

/** One row whatever exists: the switches, the week, the people needed and the swaps that wait. */
interface BoardHead {
  attendanceEnabled: unknown;
  rosterEnabled: unknown;
  leaveEnabled: unknown;
  version: number | null;
  draft: unknown;
  publishedAt: Date | null;
  publishedBy: string | null;
  needs: unknown;
  needsVersion: number | null;
  swapsWaiting: bigint | number;
}
const yes = (value: unknown) => Number(value) === 1;
/** A JSON column of a raw read: text with this database driver. */
const jsonValue = (value: unknown): Prisma.JsonValue => (typeof value === "string" ? (JSON.parse(value) as Prisma.JsonValue) : ((value ?? null) as Prisma.JsonValue));

/** Everything about the week that is no person and no day, in one read instead of five. */
async function boardHead(managerId: string, weekStart: string): Promise<BoardHead> {
  const [head] = await prisma.$queryRaw<BoardHead[]>`
    SELECT s.attendanceEnabled, s.rosterEnabled, s.leaveEnabled, w.version, w.draft, w.publishedAt, t.needs, t.needsVersion,
      (SELECT u.name FROM \`User\` u WHERE u.id = w.publishedById) AS publishedBy,
      (SELECT COUNT(*) FROM \`AttendanceRosterSwap\` x WHERE x.managerId = ${managerId} AND x.status = 'AGREED') AS swapsWaiting
    FROM (SELECT 1 AS n) one
    LEFT JOIN \`GlobalAttendanceSettings\` s ON s.id = 'global'
    LEFT JOIN \`AttendanceRosterWeek\` w ON w.managerId = ${managerId} AND w.weekStart = ${weekStart}
    LEFT JOIN \`AttendanceRosterTeam\` t ON t.managerId = ${managerId}`;
  return head;
}

export async function rosterBoardOf(actor: RosterActor, managerId: string, weekStart: string, now: Date): Promise<RosterBoard> {
  const { team, manager } = await readableTeam(actor, managerId);
  const [week, shifts] = await Promise.all([boardHead(managerId, weekStart), prisma.attendanceShift.findMany({ orderBy: [{ startMinute: "asc" }, { name: "asc" }] })]);
  const [on, facts] = await Promise.all([
    isAttendanceOn({ attendanceEnabled: yes(week.attendanceEnabled) }).then((attendance) => attendance && yes(week.rosterEnabled)),
    loadRosterFacts(team, weekStart, rosterAddDays(weekStart, 6), now, { shifts, leaveOn: yes(week.leaveEnabled) })
  ]);
  const tooLarge = team.length > ROSTER_MAX_PEOPLE;
  const draft = new Map(draftOf(jsonValue(week.draft)).map((c) => [`${c.personId}|${c.date}`, { kind: c.kind, shiftId: c.shiftId }]));
  const daysOf = (person: RosterMember) =>
    weekOf(facts, person, weekStart).map((day) => ({
      ...day,
      draft: day.locked ? null : (draft.get(`${person.id}|${day.date}`) ?? null),
      // Nobody plans their own days: for them the row is closed (D23).
      locked: day.locked || person.id === actor.id
    }));
  const people = team.map((p) => ({ ...rosterPersonOf(p), days: daysOf(p), before: facts.shiftOn(p, rosterAddDays(weekStart, -1)) }));
  return {
    team: { managerId, name: manager ?? "Former user" },
    weekStart,
    day: rosterToday(now),
    version: week.version ?? 0,
    published: week.publishedAt ? { at: week.publishedAt.toISOString(), by: week.publishedBy ?? "Former user" } : null,
    hasDraft: people.some((p) => p.days.some((d) => d.draft !== null)),
    shifts: shifts.map(shiftView),
    needs: needsOf(jsonValue(week.needs)),
    needsVersion: week.needsVersion ?? 0,
    people,
    swapsWaiting: Number(week.swapsWaiting),
    ...(tooLarge ? { tooLarge } : {}),
    can: {
      edit: on && !tooLarge,
      clear: on && people.some((p) => p.days.some((d) => !d.locked && (d.draft !== null || d.published !== null))),
      publish: on && !tooLarge && people.some((p) => p.days.some((d) => d.draft !== null && !d.locked))
    }
  };
}

/* ---------- My week ---------- */

/** The days on which these people have a swap waiting, as "person|day". */
export async function waitingSwapDays(db: Tx, ids: readonly string[]): Promise<Set<string>> {
  const all = [...ids];
  const rows = await db.attendanceRosterSwap.findMany({
    where: { status: { in: ["ASKED", "AGREED"] }, OR: [{ askerId: { in: all } }, { colleagueId: { in: all } }] },
    select: { askerId: true, colleagueId: true, date: true, otherDate: true }
  });
  const days = rows.flatMap((r) => [r.date, r.otherDate].flatMap((d) => (d === null ? [] : [`${r.askerId}|${keyOf(d)}`, `${r.colleagueId}|${keyOf(d)}`])));
  return new Set(days);
}

export async function getMyRoster(actor: RosterActor, week: string | undefined, now: Date = new Date()): Promise<RosterMyWeek> {
  const day = rosterToday(now);
  const weekStart = week ?? rosterWeekStart(day);
  assertWeek(weekStart, now);
  const me = await loadMember(prisma, actor.id);
  if (me === null) return { weekStart, day, publishedAt: null, days: [], team: [] };
  const managerId = managerOf(me);
  const to = rosterAddDays(weekStart, 6);
  const mates = managerId === null ? [] : (await loadTeam(prisma, managerId)).filter((p) => p.id !== me.id);
  const [{ swaps }, facts, cells, waiting, row] = await Promise.all([
    rosterSwitches(),
    loadRosterFacts([me], weekStart, to, now),
    loadPublishedCells(mates.map((p) => p.id), weekStart, to),
    waitingSwapDays(prisma, [me.id]),
    managerId === null ? null : prisma.attendanceRosterWeek.findUnique({ where: { managerId_weekStart: { managerId, weekStart: dateOf(weekStart) } }, select: { publishedAt: true } })
  ]);
  const days = weekOf(facts, me, weekStart).map(
    (d): RosterMyDay => ({
      date: d.date,
      cell: d.published,
      usual: d.usual,
      away: d.away,
      holiday: d.holiday,
      holidayName: facts.holidayOn(me, d.date),
      // A day without work has nothing to give away: the colleague who wants it asks.
      canSwap: swaps && d.published?.kind === "SHIFT" && !d.holiday && d.away !== "FULL" && !d.locked && mates.length > 0 && !waiting.has(`${me.id}|${d.date}`)
    })
  );
  const team = mates.map((p) => ({ ...rosterPersonOf(p), days: rosterWeekDays(weekStart).map((date) => ({ date, cell: cells.get(`${p.id}|${date}`) ?? null })) }));
  return { weekStart, day, publishedAt: row?.publishedAt?.toISOString() ?? null, days, team };
}
