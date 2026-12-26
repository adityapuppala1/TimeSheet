/**
 * Planning a week (programme phase 9 D24, D26): save the draft, publish it, throw it away, clear it, and how many people a shift needs.
 *
 * LOCKS, in this order: the settings row (shared), the team's row, the shifts in id order, then the week, swap and day rows. The team is
 * read again inside the transaction. A refusal that would come back at every try (a day that is over, a person who left the team) takes
 * those cells out of the draft first, so the planner is never stuck with them.
 */
import { Prisma } from "@prisma/client";
import {
  rosterDraftInputSchema,
  rosterNeedsInputSchema,
  rosterWeekActionSchema,
  rosterWeekDays,
  type RosterBoard,
  type RosterNeed,
  type RosterPublishedCell
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { auditTx } from "../audit.service.js";
import type { AppError } from "../../middleware/error.js";
import { draftOf, needsOf, rosterBoardOf, type DraftCell } from "./board.js";
import { tellRoster } from "./notices.js";
import {
  assertRosterOn,
  assertWeek,
  cellOf,
  dateOf,
  dayLocked,
  holdShifts,
  keyOf,
  lockedUntil,
  lockRosterTeam,
  plannedTeam,
  readableTeam,
  rosterChanged,
  rosterTransaction,
  sameCell,
  shiftView,
  teamWhere,
  wrongWeek,
  type RosterActor,
  type RosterMember,
  type ShiftRecord,
  type Tx
} from "./shared.js";
import { endWaitingSwaps } from "./swap-ends.js";

const ipOf = (actor: RosterActor) => (actor.ip ? { ipAddress: actor.ip } : undefined);
const cellKey = (c: { personId: string; date: string }) => `${c.personId}|${c.date}`;
const jsonOf = (cells: readonly DraftCell[]) => (cells.length === 0 ? Prisma.DbNull : (cells.map((c) => ({ ...c })) as Prisma.InputJsonValue));

interface WeekHeld {
  id: string | null;
  version: number;
  draft: DraftCell[];
}
async function holdWeek(tx: Tx, managerId: string, weekStart: string, version: number): Promise<WeekHeld> {
  const row = await tx.attendanceRosterWeek.findUnique({ where: { managerId_weekStart: { managerId, weekStart: dateOf(weekStart) } } });
  if ((row?.version ?? 0) !== version) throw rosterChanged();
  return { id: row?.id ?? null, version, draft: draftOf(row?.draft) };
}
async function writeWeek(tx: Tx, managerId: string, weekStart: string, held: WeekHeld, data: Omit<Prisma.AttendanceRosterWeekUncheckedUpdateInput, "version">): Promise<void> {
  if (held.id === null) {
    await tx.attendanceRosterWeek.create({ data: { ...(data as Omit<Prisma.AttendanceRosterWeekUncheckedCreateInput, "managerId" | "weekStart">), managerId, weekStart: dateOf(weekStart), version: 1 } });
    return;
  }
  const { count } = await tx.attendanceRosterWeek.updateMany({ where: { id: held.id, version: held.version }, data: { ...data, version: { increment: 1 } } });
  if (count !== 1) throw rosterChanged();
}

async function publishedIn(tx: Tx, team: readonly RosterMember[], weekStart: string): Promise<Map<string, RosterPublishedCell>> {
  const rows = await tx.attendanceRosterDay.findMany({ where: { userId: { in: team.map((p) => p.id) }, date: { in: rosterWeekDays(weekStart).map(dateOf) } } });
  return new Map(rows.map((r) => [`${r.userId}|${keyOf(r.date)}`, cellOf(r)]));
}
/** What a cell will be once it is published. null: the usual shift. */
function plannedCell(cell: DraftCell, shifts: ReadonlyMap<string, ShiftRecord>): RosterPublishedCell | null {
  if (cell.kind === "USUAL") return null;
  const shift = cell.shiftId === null ? undefined : shifts.get(cell.shiftId);
  return cell.kind === "SHIFT" && shift !== undefined ? { kind: "SHIFT", shift: shiftView(shift) } : { kind: "OFF" };
}
const shiftIdsOf = (cells: readonly DraftCell[]) => cells.flatMap((c) => (c.shiftId === null ? [] : [c.shiftId]));

/** Why these cells cannot be planned, or null. Nobody plans their own days (D23): for the planner those are locked. */
function refusalOf(cells: readonly DraftCell[], team: readonly RosterMember[], actorId: string, now: Date): AppError | null {
  const until = new Map(team.map((p) => [p.id, lockedUntil(p.timezone, now)]));
  if (cells.some((c) => !until.has(c.personId))) return rosterChanged();
  return cells.some((c) => c.personId === actorId || c.date <= (until.get(c.personId) ?? c.date)) ? dayLocked() : null;
}

/* ---------- Draft ---------- */

export async function saveRosterDraft(actor: RosterActor, body: unknown, clock: () => Date = () => new Date()): Promise<RosterBoard> {
  const { managerId, weekStart, version, cells } = rosterDraftInputSchema.parse(body);
  await plannedTeam(prisma, actor, managerId);
  assertWeek(weekStart, clock());
  const days = new Set(rosterWeekDays(weekStart));
  if (cells.some((c) => !days.has(c.date))) throw wrongWeek();
  await assertRosterOn();
  await rosterTransaction(async (tx) => {
    await lockRosterTeam(tx, managerId, "ROSTER");
    const team = await plannedTeam(tx, actor, managerId);
    // The day is read after the wait for the lock (race 8).
    const now = clock();
    const refusal = refusalOf(cells, team, actor.id, now);
    if (refusal) throw refusal;
    const asked = new Map(cells.map((c) => [cellKey(c), c]));
    const held = await holdWeek(tx, managerId, weekStart, version);
    const kept = held.draft.filter((c) => !asked.has(cellKey(c)) && refusalOf([c], team, "", now) === null);
    const shifts = await holdShifts(tx, shiftIdsOf([...kept, ...cells]));
    const published = await publishedIn(tx, team, weekStart);
    const draft = [...kept, ...cells].filter((c) => !sameCell(plannedCell(c, shifts), published.get(cellKey(c)) ?? null));
    await writeWeek(tx, managerId, weekStart, held, { draft: jsonOf(draft) });
  });
  return rosterBoardOf(actor, managerId, weekStart, clock());
}

export async function discardRosterDraft(actor: RosterActor, body: unknown, clock: () => Date = () => new Date()): Promise<RosterBoard> {
  const { managerId, weekStart, version } = rosterWeekActionSchema.parse(body);
  await plannedTeam(prisma, actor, managerId);
  await assertRosterOn();
  await rosterTransaction(async (tx) => {
    await lockRosterTeam(tx, managerId, "ROSTER");
    await plannedTeam(tx, actor, managerId);
    const held = await holdWeek(tx, managerId, weekStart, version);
    // Somebody else planned the days of the caller: those are not the caller's to throw away.
    const own = held.draft.filter((c) => c.personId === actor.id);
    await writeWeek(tx, managerId, weekStart, held, { draft: jsonOf(own) });
    await auditTx(tx, actor.id, "attendance.roster_discarded", "AttendanceRosterWeek", held.id ?? undefined, { teamId: managerId, week: weekStart, days: held.draft.length - own.length }, ipOf(actor));
  });
  return rosterBoardOf(actor, managerId, weekStart, clock());
}

/* ---------- Clearing ---------- */

/**
 * Takes the published days that have not started, and the drafts, of one week away: the usual shifts count again. The only write for a
 * team that is too large to plan, so its published days are never out of reach. Nobody clears their own days.
 */
export async function clearRosterWeek(actor: RosterActor, body: unknown, clock: () => Date = () => new Date()): Promise<RosterBoard> {
  const { managerId, weekStart, version } = rosterWeekActionSchema.parse(body);
  await readableTeam(actor, managerId);
  assertWeek(weekStart, clock());
  await assertRosterOn();
  const { people, endedSwaps } = await rosterTransaction(async (tx) => {
    await lockRosterTeam(tx, managerId, "ROSTER");
    const team = await tx.user.findMany({ where: teamWhere(managerId), select: { id: true, timezone: true } });
    const held = await holdWeek(tx, managerId, weekStart, version);
    const now = clock();
    const until = new Map(team.filter((p) => p.id !== actor.id).map((p) => [p.id, lockedUntil(p.timezone, now)]));
    const rows = await tx.attendanceRosterDay.findMany({
      where: { userId: { in: [...until.keys()] }, date: { in: rosterWeekDays(weekStart).map(dateOf) } },
      select: { id: true, userId: true, date: true }
    });
    const open = rows.filter((r) => keyOf(r.date) > (until.get(r.userId) ?? keyOf(r.date)));
    await writeWeek(tx, managerId, weekStart, held, { draft: jsonOf(held.draft.filter((c) => c.personId === actor.id)) });
    const ended = await endWaitingSwaps(tx, open.map((r) => `${r.userId}|${keyOf(r.date)}`));
    await tx.attendanceRosterDay.deleteMany({ where: { id: { in: open.map((r) => r.id) } } });
    const told = [...new Set(open.map((r) => r.userId))];
    await auditTx(tx, actor.id, "attendance.roster_cleared", "AttendanceRosterWeek", held.id ?? undefined, { teamId: managerId, week: weekStart, days: open.length, people: told.length }, ipOf(actor));
    return { people: told, endedSwaps: ended };
  });
  tellRoster(people, "CLEARED");
  tellRoster(endedSwaps, "SWAP_ENDED");
  return rosterBoardOf(actor, managerId, weekStart, clock());
}

/* ---------- Publishing ---------- */

interface Published {
  /** Set when nothing was published, and the draft was cleaned instead. */
  refusal: AppError | null;
  people: string[];
  endedSwaps: string[];
}

export async function publishRosterWeek(actor: RosterActor, body: unknown, clock: () => Date = () => new Date()): Promise<RosterBoard> {
  const { managerId, weekStart, version } = rosterWeekActionSchema.parse(body);
  await plannedTeam(prisma, actor, managerId);
  assertWeek(weekStart, clock());
  await assertRosterOn();
  const done = await rosterTransaction(async (tx) => {
    await lockRosterTeam(tx, managerId, "ROSTER");
    const team = await plannedTeam(tx, actor, managerId);
    const held = await holdWeek(tx, managerId, weekStart, version);
    return publishHeld(tx, { actor, managerId, weekStart, team, held, now: clock() });
  });
  if (done.refusal) throw done.refusal;
  tellRoster(done.people, "PUBLISHED");
  tellRoster(done.endedSwaps, "SWAP_ENDED");
  return rosterBoardOf(actor, managerId, weekStart, clock());
}

async function publishHeld(tx: Tx, at: { actor: RosterActor; managerId: string; weekStart: string; team: RosterMember[]; held: WeekHeld; now: Date }): Promise<Published> {
  const { actor, managerId, weekStart, team, held, now } = at;
  const own = held.draft.filter((c) => c.personId === actor.id);
  const cells = held.draft.filter((c) => c.personId !== actor.id);
  if (cells.length === 0) throw rosterChanged();
  const refusal = refusalOf(cells, team, actor.id, now);
  if (refusal) {
    await writeWeek(tx, managerId, weekStart, held, { draft: jsonOf(held.draft.filter((c) => refusalOf([c], team, "", now) === null)) });
    return { refusal, people: [], endedSwaps: [] };
  }
  const shifts = await holdShifts(tx, shiftIdsOf(cells));
  const published = await publishedIn(tx, team, weekStart);
  const changed = cells.filter((c) => !sameCell(plannedCell(c, shifts), published.get(cellKey(c)) ?? null));
  await writeWeek(tx, managerId, weekStart, held, { draft: jsonOf(own), publishedAt: new Date(), publishedById: actor.id });
  const endedSwaps = await endWaitingSwaps(tx, changed.map(cellKey));
  await writeDays(tx, managerId, changed, shifts);
  const people = [...new Set(changed.map((c) => c.personId))];
  await auditTx(tx, actor.id, "attendance.roster_published", "AttendanceRosterWeek", held.id ?? undefined, { teamId: managerId, week: weekStart, days: changed.length, people: people.length }, ipOf(actor));
  return { refusal: null, people, endedSwaps };
}

/** One row per person and day, or none for USUAL. A day another manager published before is replaced: the person is in this team now. */
async function writeDays(tx: Tx, managerId: string, cells: readonly DraftCell[], shifts: ReadonlyMap<string, ShiftRecord>): Promise<void> {
  if (cells.length === 0) return;
  await tx.attendanceRosterDay.deleteMany({ where: { OR: cells.map((c) => ({ userId: c.personId, date: dateOf(c.date) })) } });
  const rows = cells.filter((c) => c.kind !== "USUAL").map((c): Prisma.AttendanceRosterDayCreateManyInput => {
    const day = { userId: c.personId, date: dateOf(c.date), managerId };
    const shift = c.shiftId === null ? undefined : shifts.get(c.shiftId);
    if (c.kind !== "SHIFT" || shift === undefined) return { ...day, kind: "OFF" };
    return {
      ...day,
      kind: "SHIFT",
      shiftId: shift.id,
      shiftName: shift.name,
      startMinute: shift.startMinute,
      endMinute: shift.endMinute,
      breakMinutes: shift.breakMinutes,
      graceMinutes: shift.graceMinutes,
      shiftWeekdays: (shift.workingDays ?? []) as Prisma.InputJsonValue
    };
  });
  await tx.attendanceRosterDay.createMany({ data: rows });
}

/* ---------- People needed per shift ---------- */

export async function saveRosterNeeds(actor: RosterActor, body: unknown): Promise<{ needs: RosterNeed[]; needsVersion: number }> {
  const { managerId, version, needs } = rosterNeedsInputSchema.parse(body);
  await plannedTeam(prisma, actor, managerId);
  await assertRosterOn();
  return rosterTransaction(async (tx) => {
    await lockRosterTeam(tx, managerId, "ROSTER");
    await plannedTeam(tx, actor, managerId);
    const row = await tx.attendanceRosterTeam.findUniqueOrThrow({ where: { managerId } });
    if (row.needsVersion !== version) throw rosterChanged();
    await holdShifts(tx, needs.map((n) => n.shiftId));
    const saved = await tx.attendanceRosterTeam.update({ where: { managerId }, data: { needs: needs.map((n) => ({ ...n })), needsVersion: version + 1, updatedById: actor.id } });
    await auditTx(tx, actor.id, "attendance.roster_needs_updated", "AttendanceRosterTeam", managerId, { needs: needs.length }, ipOf(actor));
    return { needs: needsOf(saved.needs), needsVersion: saved.needsVersion };
  });
}
