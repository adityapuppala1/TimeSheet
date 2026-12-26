/**
 * Swapping days (programme phase 9 D28): two people of one team exchange what the roster says on one or two published days. The colleague
 * agrees, then who plans the team decides, and only then the days change. Every step runs under the team's lock (see plan.ts), compares
 * the days with what they were when it was asked, and ends the swap when they are not the same.
 */
import { Prisma } from "@prisma/client";
import {
  permissions,
  rosterAddDays,
  rosterSwapAnswerSchema,
  rosterSwapDecisionSchema,
  rosterSwapInputSchema,
  rosterSwapQuerySchema,
  rosterSwapStatuses,
  rosterSwapWithdrawSchema,
  rosterWarnings,
  rosterWeekStart,
  type RosterPublishedCell,
  type RosterSwap,
  type RosterSwapList,
  type RosterSwapOptions,
  type RosterSwapStatus,
  type RosterWarning
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { grants, holdsRoleWhere } from "../hr-recipients.js";
import { approverWithModule, keepWithModule } from "../module-access.service.js";
import { waitingSwapDays } from "./board.js";
import { tellRoster } from "./notices.js";
import {
  assertRosterOn,
  cellOf,
  dateOf,
  dayLocked,
  keyOf,
  loadMember,
  loadTeam,
  lockedUntil,
  lockRosterTeam,
  managerOf,
  notPublished,
  plansEveryTeam,
  rosterChanged,
  rosterPersonOf,
  rosterSwitches,
  rosterToday,
  rosterTransaction,
  sameCell,
  swapDone,
  swapExists,
  swapNotFound,
  swapSame,
  swapsOff,
  swapStale,
  teamNotFound,
  type RosterActor,
  type RosterDayRecord,
  type RosterMember,
  type Tx
} from "./shared.js";
import { loadPublishedCells, loadRosterFacts, weekOf, type RosterFacts } from "./week-facts.js";

type SwapRecord = Prisma.AttendanceRosterSwapGetPayload<object>;
type SwapDay = RosterSwap["days"][number];
const LIST_MAX = 100;
const WAITING: readonly string[] = ["ASKED", "AGREED"];
const isWaiting = (status: string) => WAITING.includes(status);
const ipOf = (actor: RosterActor) => (actor.ip ? { ipAddress: actor.ip } : undefined);
const daysOf = (r: Pick<SwapRecord, "days">) => r.days as unknown as SwapDay[];
const datesOf = (r: Pick<SwapRecord, "date" | "otherDate">) => [r.date, r.otherDate].flatMap((d) => (d === null ? [] : [keyOf(d)]));

/* ---------- Views ---------- */

const planned = (actor: RosterActor, r: SwapRecord) => (r.managerId === actor.id || plansEveryTeam(actor)) && r.askerId !== actor.id && r.colleagueId !== actor.id;

/** The swap as if it had happened, judged by the board's own rules: only what concerns these two (nobody else's day changes). */
function warningsAfter(r: SwapRecord, pair: readonly [RosterMember, RosterMember], facts: RosterFacts): RosterWarning[] {
  const after = new Map<string, RosterPublishedCell>(daysOf(r).flatMap((d) => [[`${r.askerId}|${d.date}`, d.colleague] as const, [`${r.colleagueId}|${d.date}`, d.asker] as const]));
  const weeks = [...new Set(datesOf(r).map(rosterWeekStart))].sort((a, b) => a.localeCompare(b));
  return weeks.flatMap((weekStart) => {
    const people = pair.map((p) => ({
      ...rosterPersonOf(p),
      days: weekOf(facts, p, weekStart).map((day) => ({ ...day, published: after.get(`${p.id}|${day.date}`) ?? day.published })),
      before: facts.shiftOn(p, rosterAddDays(weekStart, -1))
    }));
    return rosterWarnings({ people, shifts: [], needs: [], weekStart });
  });
}

/** Warnings are only for who decides, and only while there is something to decide. One read for all of them. */
async function warningsFor(actor: RosterActor, rows: readonly SwapRecord[], people: ReadonlyMap<string, RosterMember>, now: Date): Promise<Map<string, RosterWarning[]>> {
  const open = rows.filter((r) => r.status === "AGREED" && planned(actor, r));
  if (open.length === 0) return new Map();
  const dates = open.flatMap(datesOf).sort((a, b) => a.localeCompare(b));
  const members = [...new Set(open.flatMap((r) => [r.askerId, r.colleagueId]))].flatMap((id) => people.get(id) ?? []);
  const facts = await loadRosterFacts(members, rosterWeekStart(dates[0]), rosterAddDays(rosterWeekStart(dates.at(-1) ?? dates[0]), 6), now);
  return new Map(
    open.flatMap((r) => {
      const [asker, colleague] = [people.get(r.askerId), people.get(r.colleagueId)];
      return asker && colleague ? [[r.id, warningsAfter(r, [asker, colleague], facts)] as const] : [];
    })
  );
}

const gone = (id: string): RosterMember => ({ id, name: "Former user", avatarUrl: null, designation: null, timezone: null, managerId: null, holidayCalendarId: null });

async function viewsOf(actor: RosterActor, rows: readonly SwapRecord[], now: Date): Promise<RosterSwap[]> {
  const ids = [...new Set(rows.flatMap((r) => [r.askerId, r.colleagueId, ...(r.decidedById ? [r.decidedById] : [])]))];
  const [found, switches] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, avatarUrl: true, designation: true, timezone: true, managerId: true, holidayCalendarId: true } }),
    rosterSwitches()
  ]);
  const people = new Map(found.map((p) => [p.id, p]));
  const warnings = await warningsFor(actor, rows, people, now);
  return rows.map((r): RosterSwap => {
    const [asker, colleague] = [people.get(r.askerId) ?? gone(r.askerId), people.get(r.colleagueId) ?? gone(r.colleagueId)];
    return {
      id: r.id,
      version: r.version,
      status: rosterSwapStatuses.find((s) => s === r.status) ?? "EXPIRED",
      asker: rosterPersonOf(asker),
      colleague: rosterPersonOf(colleague),
      days: daysOf(r),
      note: r.note,
      decisionNote: r.decisionNote,
      decidedBy: r.decidedById === null ? null : (people.get(r.decidedById)?.name ?? "Former user"),
      createdAt: r.createdAt.toISOString(),
      warnings: warnings.get(r.id) ?? [],
      can: {
        answer: switches.on && r.status === "ASKED" && r.colleagueId === actor.id,
        decide: switches.on && r.status === "AGREED" && planned(actor, r),
        withdraw: isWaiting(r.status) && r.askerId === actor.id
      }
    };
  });
}

async function swapView(actor: RosterActor, id: string, now: Date): Promise<RosterSwap> {
  const [view] = await viewsOf(actor, [await prisma.attendanceRosterSwap.findUniqueOrThrow({ where: { id } })], now);
  return view;
}

/** Whoever plans sees a swap once the colleague has agreed: before that it is between the two. */
const DECIDE_STATUSES = ["AGREED", "APPROVED", "REJECTED"] satisfies RosterSwapStatus[];
const DECIDED = DECIDE_STATUSES.filter((s) => s !== "AGREED");

export async function listRosterSwaps(actor: RosterActor, query: unknown, now: Date = new Date()): Promise<RosterSwapList> {
  const { scope } = rosterSwapQuerySchema.parse(query);
  const mine = scope === "mine";
  const where: Prisma.AttendanceRosterSwapWhereInput = mine
    ? { OR: [{ askerId: actor.id }, { colleagueId: actor.id }] }
    : { ...(plansEveryTeam(actor) ? {} : { managerId: actor.id }), NOT: { OR: [{ askerId: actor.id }, { colleagueId: actor.id }] } };
  const read = (status: string[]) => prisma.attendanceRosterSwap.findMany({ where: { ...where, status: { in: status } }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: LIST_MAX });
  const [waiting, over] = await Promise.all([read(mine ? [...WAITING] : ["AGREED"]), read(mine ? rosterSwapStatuses.filter((s) => !isWaiting(s)) : DECIDED)]);
  const rows = [...waiting, ...over].slice(0, LIST_MAX);
  return { items: rows.length === 0 ? [] : await viewsOf(actor, rows, now) };
}

/* ---------- Asking ---------- */

async function myTeam(db: Tx, actor: RosterActor): Promise<{ me: RosterMember; managerId: string; mates: RosterMember[] }> {
  const me = await loadMember(db, actor.id);
  const managerId = managerOf(me);
  if (me === null || managerId === null) throw teamNotFound();
  return { me, managerId, mates: (await loadTeam(db, managerId)).filter((p) => p.id !== me.id) };
}

export async function getSwapOptions(actor: RosterActor, date: string, now: Date = new Date()): Promise<RosterSwapOptions> {
  await assertSwapsOn();
  const { me, mates } = await myTeam(prisma, actor);
  const to = rosterAddDays(rosterWeekStart(date), 13);
  const [cells, waiting] = await Promise.all([loadPublishedCells([me.id, ...mates.map((p) => p.id)], rosterToday(now) < date ? rosterToday(now) : date, to), waitingSwapDays(prisma, [me.id, ...mates.map((p) => p.id)])]);
  const cell = (id: string, day: string) => cells.get(`${id}|${day}`) ?? null;
  const mine = cell(me.id, date);
  if (mine === null) throw notPublished();
  const until = (p: RosterMember) => lockedUntil(p.timezone, now);
  if (date <= until(me)) throw dayLocked();
  const free = (p: RosterMember, day: string) => day > until(p) && !waiting.has(`${p.id}|${day}`);
  const coming = Array.from({ length: 14 }, (_, n) => rosterAddDays(rosterWeekStart(date), n)).filter((d) => d !== date && free(me, d) && cell(me.id, d)?.kind === "OFF");
  const colleagues = mates.flatMap((p) => {
    const theirs = cell(p.id, date);
    if (theirs === null || !free(p, date) || sameCell(theirs, mine)) return [];
    const backOn = coming.flatMap((d) => {
      const back = cell(p.id, d);
      return back?.kind === "SHIFT" && free(p, d) ? [{ date: d, shift: back.shift }] : [];
    });
    return [{ ...rosterPersonOf(p), cell: theirs, backOn }];
  });
  return { date, mine, colleagues };
}

async function assertSwapsOn(): Promise<void> {
  await assertRosterOn();
  if (!(await rosterSwitches()).swaps) throw swapsOff();
}

/** The published rows of the two on these days, held. A day without a row for both cannot be swapped. */
async function holdDays(tx: Tx, askerId: string, colleagueId: string, dates: readonly string[]): Promise<Map<string, RosterDayRecord>> {
  const rows = await tx.attendanceRosterDay.findMany({ where: { userId: { in: [askerId, colleagueId] }, date: { in: dates.map(dateOf) } } });
  for (const id of rows.map((r) => r.id).sort()) await tx.$queryRaw`SELECT id FROM \`AttendanceRosterDay\` WHERE id = ${id} FOR UPDATE`;
  return new Map(rows.map((r) => [`${r.userId}|${keyOf(r.date)}`, r]));
}
function daysNow(rows: ReadonlyMap<string, RosterDayRecord>, askerId: string, colleagueId: string, dates: readonly string[]): SwapDay[] | null {
  const days = dates.flatMap((date): SwapDay[] => {
    const [asker, colleague] = [rows.get(`${askerId}|${date}`), rows.get(`${colleagueId}|${date}`)];
    return asker && colleague ? [{ date, asker: cellOf(asker), colleague: cellOf(colleague) }] : [];
  });
  return days.length === dates.length ? days : null;
}

export async function askRosterSwap(actor: RosterActor, body: unknown, clock: () => Date = () => new Date()): Promise<RosterSwap> {
  const { colleagueId, date, otherDate, note } = rosterSwapInputSchema.parse(body);
  await assertSwapsOn();
  const { managerId } = await myTeam(prisma, actor);
  const dates = [date, ...(otherDate === null ? [] : [otherDate])].sort((a, b) => a.localeCompare(b));
  const id = await rosterTransaction(async (tx) => {
    await lockRosterTeam(tx, managerId, "SWAPS");
    const { me, managerId: managerNow, mates } = await myTeam(tx, actor);
    if (managerNow !== managerId) throw rosterChanged();
    const colleague = mates.find((p) => p.id === colleagueId);
    if (colleague === undefined) throw teamNotFound();
    const now = clock();
    if ([me, colleague].some((p) => dates[0] <= lockedUntil(p.timezone, now))) throw dayLocked();
    const days = daysNow(await holdDays(tx, me.id, colleague.id, dates), me.id, colleague.id, dates);
    if (days === null) throw notPublished();
    if (days.every((d) => sameCell(d.asker, d.colleague))) throw swapSame();
    const waiting = await waitingSwapDays(tx, [me.id, colleague.id]);
    if (dates.some((d) => waiting.has(`${me.id}|${d}`) || waiting.has(`${colleague.id}|${d}`))) throw swapExists();
    const swap = await tx.attendanceRosterSwap.create({
      data: {
        managerId,
        askerId: me.id,
        colleagueId: colleague.id,
        firstDate: dateOf(dates[0]),
        date: dateOf(date),
        otherDate: otherDate === null ? null : dateOf(otherDate),
        days: days as unknown as Prisma.InputJsonValue,
        status: "ASKED",
        note: note === "" ? null : note
      }
    });
    await auditTx(tx, actor.id, "attendance.roster_swap_asked", "AttendanceRosterSwap", swap.id, { status: "ASKED" }, ipOf(actor));
    return swap.id;
  });
  tellRoster([colleagueId], "SWAP_ASKED");
  return swapView(actor, id, clock());
}

/* ---------- Answering, deciding, taking back ---------- */

interface Step {
  /** Who may take this step on this swap; anybody else gets the 404 of an unknown one. */
  may: (r: SwapRecord) => boolean;
  from: readonly RosterSwapStatus[];
  to: RosterSwapStatus;
  /** false: refusing and withdrawing work while the roster is off. */
  needsOn: "SWAPS" | "ROSTER" | false;
  /** The days have to be as they were when it was asked. */
  needsDays: boolean;
  data?: Prisma.AttendanceRosterSwapUncheckedUpdateManyInput;
}

/** Whether the two are still in this team, and their days still to come and as they were. */
async function daysStand(tx: Tx, r: SwapRecord, now: Date): Promise<Map<string, RosterDayRecord> | null> {
  const pair = (await loadTeam(tx, r.managerId)).filter((p) => p.id === r.askerId || p.id === r.colleagueId);
  if (pair.length !== 2 || pair.some((p) => keyOf(r.firstDate) <= lockedUntil(p.timezone, now))) return null;
  const dates = daysOf(r).map((d) => d.date);
  const rows = await holdDays(tx, r.askerId, r.colleagueId, dates);
  const days = daysNow(rows, r.askerId, r.colleagueId, dates);
  const same = days !== null && daysOf(r).every((d, n) => sameCell(d.asker, days[n].asker) && sameCell(d.colleague, days[n].colleague));
  return same ? rows : null;
}

async function takeStep(actor: RosterActor, id: string, version: number, step: Step, clock: () => Date): Promise<SwapRecord> {
  const seen = await prisma.attendanceRosterSwap.findUnique({ where: { id } });
  if (seen?.id !== id || !step.may(seen)) throw swapNotFound();
  if (step.needsOn !== false) await assertRosterOn();
  const { swap, refusal } = await rosterTransaction(async (tx): Promise<{ swap: SwapRecord; refusal: AppError | null }> => {
    await lockRosterTeam(tx, seen.managerId, step.needsOn);
    const r = await tx.attendanceRosterSwap.findUniqueOrThrow({ where: { id } });
    if (!step.from.some((s) => s === r.status)) throw isWaiting(r.status) ? rosterChanged() : swapDone();
    if (r.version !== version) throw rosterChanged();
    const rows = step.needsDays ? await daysStand(tx, r, clock()) : null;
    const stale = step.needsDays && rows === null;
    const status: RosterSwapStatus = stale ? "EXPIRED" : step.to;
    const { count } = await tx.attendanceRosterSwap.updateMany({ where: { id, version }, data: { ...(stale ? {} : step.data), status, version: { increment: 1 } } });
    if (count !== 1) throw rosterChanged();
    if (status === "APPROVED" && rows !== null) await exchange(tx, r, rows);
    await auditTx(tx, actor.id, `attendance.roster_swap_${status.toLowerCase()}`, "AttendanceRosterSwap", id, { status }, ipOf(actor));
    return { swap: r, refusal: stale ? swapStale() : null };
  });
  if (refusal) {
    tellRoster([swap.askerId, swap.colleagueId], "SWAP_ENDED");
    throw refusal;
  }
  return swap;
}

/** What a day says, without whose it is. */
const contentOf = (r: RosterDayRecord): Prisma.AttendanceRosterDayUncheckedUpdateInput => ({
  kind: r.kind,
  shiftId: r.shiftId,
  shiftName: r.shiftName,
  startMinute: r.startMinute,
  endMinute: r.endMinute,
  breakMinutes: r.breakMinutes,
  graceMinutes: r.graceMinutes,
  shiftWeekdays: r.shiftWeekdays === null ? Prisma.DbNull : (r.shiftWeekdays as Prisma.InputJsonValue)
});
/** Both rows of each day change places. The weeks move on a version, so a board that was open before cannot publish over it unseen. */
async function exchange(tx: Tx, r: SwapRecord, rows: ReadonlyMap<string, RosterDayRecord>): Promise<void> {
  for (const { date } of daysOf(r)) {
    const [asker, colleague] = [rows.get(`${r.askerId}|${date}`), rows.get(`${r.colleagueId}|${date}`)];
    if (!asker || !colleague) throw rosterChanged();
    await tx.attendanceRosterDay.update({ where: { id: asker.id }, data: { ...contentOf(colleague), managerId: r.managerId } });
    await tx.attendanceRosterDay.update({ where: { id: colleague.id }, data: { ...contentOf(asker), managerId: r.managerId } });
  }
  const weeks = [...new Set(daysOf(r).map((d) => rosterWeekStart(d.date)))];
  await tx.attendanceRosterWeek.updateMany({ where: { managerId: r.managerId, weekStart: { in: weeks.map(dateOf) } }, data: { version: { increment: 1 } } });
}

/** The manager, or when all their roles lost the roster the people who plan every team: somebody has to hear of it. */
async function swapDeciders(managerId: string): Promise<string[]> {
  if ((await approverWithModule(managerId, "attendance.roster")) !== null) return [managerId];
  const planners = await prisma.user.findMany({ where: { AND: [HR_ORG_PERSON_WHERE, holdsRoleWhere(grants(permissions.HR_MANAGE))] }, select: { id: true }, take: 25 });
  return keepWithModule(planners.map((p) => p.id), "attendance.roster");
}

export async function answerRosterSwap(actor: RosterActor, id: string, body: unknown, clock: () => Date = () => new Date()): Promise<RosterSwap> {
  const { version, agree } = rosterSwapAnswerSchema.parse(body);
  const swap = await takeStep(
    actor,
    id,
    version,
    { may: (r) => r.colleagueId === actor.id, from: ["ASKED"], to: agree ? "AGREED" : "DECLINED", needsOn: agree ? "SWAPS" : false, needsDays: agree, data: { answeredAt: new Date() } },
    clock
  );
  if (agree) tellRoster(await swapDeciders(swap.managerId), "SWAP_AGREED");
  else tellRoster([swap.askerId], "SWAP_ENDED");
  return swapView(actor, id, clock());
}

export async function decideRosterSwap(actor: RosterActor, id: string, body: unknown, clock: () => Date = () => new Date()): Promise<RosterSwap> {
  const { version, approve, note } = rosterSwapDecisionSchema.parse(body);
  const swap = await takeStep(
    actor,
    id,
    version,
    {
      may: (r) => planned(actor, r),
      from: ["AGREED"],
      to: approve ? "APPROVED" : "REJECTED",
      needsOn: approve ? "ROSTER" : false,
      needsDays: approve,
      data: { decidedAt: new Date(), decidedById: actor.id, decisionNote: note === "" ? null : note }
    },
    clock
  );
  tellRoster([swap.askerId, swap.colleagueId], approve ? "SWAP_APPROVED" : "SWAP_REFUSED");
  return swapView(actor, id, clock());
}

export async function withdrawRosterSwap(actor: RosterActor, id: string, body: unknown, clock: () => Date = () => new Date()): Promise<RosterSwap> {
  const { version } = rosterSwapWithdrawSchema.parse(body);
  const swap = await takeStep(actor, id, version, { may: (r) => r.askerId === actor.id, from: ["ASKED", "AGREED"], to: "WITHDRAWN", needsOn: false, needsDays: false }, clock);
  tellRoster([swap.colleagueId], "SWAP_ENDED");
  return swapView(actor, id, clock());
}
