/** What the roster services share (programme phase 9): the refusals, who plans which team, the days that are over, and the locks. */
import type { Prisma } from "@prisma/client";
import {
  permissions,
  ROSTER_MAX_PEOPLE,
  ROSTER_WEEKS_AHEAD,
  rosterAddDays,
  rosterWeekStart,
  type RosterPerson,
  type RosterPublishedCell,
  type RosterShift
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { isAttendanceOn } from "../attendance-punch.service.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { rosterToday } from "./days.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

export type Tx = Prisma.TransactionClient;
export type RosterActor = HrViewer & { ip?: string };

/* ---------- Refusals: fixed texts, stable codes, never a name ---------- */

export const teamNotFound = () => new AppError(404, "This team was not found.", { code: "ROSTER_TEAM_NOT_FOUND" });
export const swapNotFound = () => new AppError(404, "This swap was not found.", { code: "ROSTER_SWAP_NOT_FOUND" });
export const rosterOff = () => new AppError(403, "The roster is switched off.", { code: "ROSTER_OFF" });
export const swapsOff = () => new AppError(403, "Swapping days is switched off.", { code: "ROSTER_SWAPS_OFF" });
export const rosterChanged = () => new AppError(409, "This roster has changed. Load the new version, then try again.", { code: "ROSTER_CHANGED" });
export const rosterBusy = () => new AppError(409, "Somebody else is changing this roster. Try again.", { code: "ROSTER_BUSY" });
export const dayLocked = () => new AppError(409, "This day cannot be changed any more. Only days from tomorrow on can.", { code: "ROSTER_DAY_LOCKED" });
export const swapStale = () => new AppError(409, "The roster has changed since this swap was asked for, so the swap has ended.", { code: "ROSTER_SWAP_STALE" });
export const swapExists = () => new AppError(409, "One of you already has a swap waiting for this day.", { code: "ROSTER_SWAP_EXISTS" });
export const swapDone = () => new AppError(409, "This swap has been answered already.", { code: "ROSTER_SWAP_DONE" });
export const swapSame = () => new AppError(422, "You both have the same on this day, so there is nothing to swap.", { code: "ROSTER_SWAP_SAME" });
export const wrongWeek = () => new AppError(422, `Choose a week that starts on a Monday, at most ${ROSTER_WEEKS_AHEAD} weeks ahead.`, { code: "ROSTER_WEEK" });
export const shiftUnknown = () => new AppError(422, "This shift does not exist any more. Choose another.", { code: "ROSTER_SHIFT_UNKNOWN" });
export const notPublished = () => new AppError(422, "Only days with a published roster can be swapped.", { code: "ROSTER_NOT_PUBLISHED" });
export const teamTooLarge = () => new AppError(422, `A roster is for teams of at most ${ROSTER_MAX_PEOPLE} people.`, { code: "ROSTER_TEAM_TOO_LARGE" });

/* ---------- Days ---------- */

export { dateOf, keyOf, lockedUntil, rosterToday } from "./days.js";

export function assertWeek(weekStart: string, now: Date): void {
  if (rosterWeekStart(weekStart) !== weekStart || weekStart > rosterAddDays(rosterWeekStart(rosterToday(now)), ROSTER_WEEKS_AHEAD * 7)) throw wrongWeek();
}

/* ---------- Cells ---------- */

export type RosterDayRecord = Prisma.AttendanceRosterDayGetPayload<object>;
type DayCopy = Pick<RosterDayRecord, "kind" | "shiftId" | "shiftName" | "startMinute" | "endMinute" | "breakMinutes">;

export function cellOf(row: DayCopy): RosterPublishedCell {
  if (row.kind !== "SHIFT") return { kind: "OFF" };
  return { kind: "SHIFT", shift: { id: row.shiftId ?? "", name: row.shiftName ?? "", startMinute: row.startMinute ?? 0, endMinute: row.endMinute ?? 0, breakMinutes: row.breakMinutes ?? 0 } };
}
const sameTimes = (a: RosterShift, b: RosterShift) => a.startMinute === b.startMinute && a.endMinute === b.endMinute && a.breakMinutes === b.breakMinutes;
export function sameCell(a: RosterPublishedCell | null, b: RosterPublishedCell | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "OFF" || b.kind === "OFF") return a.kind === b.kind;
  return a.shift.id === b.shift.id && sameTimes(a.shift, b.shift);
}

/* ---------- Teams (D23) ---------- */

export interface RosterMember {
  id: string;
  name: string;
  avatarUrl: string | null;
  designation: string | null;
  timezone: string | null;
  managerId: string | null;
  holidayCalendarId: string | null;
}
const MEMBER = { id: true, name: true, avatarUrl: true, designation: true, timezone: true, managerId: true, holidayCalendarId: true } as const;

/** A person as the roster shows them. */
export const rosterPersonOf = (p: Pick<RosterMember, "id" | "name" | "avatarUrl" | "designation">): RosterPerson => ({ id: p.id, name: p.name, avatarUrl: p.avatarUrl, jobTitle: p.designation?.trim() || null });

/** Everybody who reports to this manager. Somebody who is their own manager is in no team. */
export const teamWhere = (managerId: string): Prisma.UserWhereInput => ({ ...ACTIVE_EMPLOYEE_WHERE, managerId, id: { not: managerId } });

export async function loadTeam(db: Tx, managerId: string): Promise<RosterMember[]> {
  const rows = await db.user.findMany({ where: teamWhere(managerId), select: MEMBER, orderBy: [{ name: "asc" }, { id: "asc" }], take: ROSTER_MAX_PEOPLE + 1 });
  // The id column ignores case: a differently spelt id is not this team.
  return rows.filter((r) => r.managerId === managerId);
}
/** How many people of a team are read, whatever its size. Above ROSTER_MAX_PEOPLE a week can be read and cleared, not planned. */
const READ_MAX = 500;
export const plansEveryTeam = (actor: RosterActor) => may(actor, permissions.HR_MANAGE);

/** The team, for somebody who may plan it: its manager, or hr:manage. Everybody else gets the 404 of an unknown one. */
export async function plannedTeam(db: Tx, actor: RosterActor, managerId: string): Promise<RosterMember[]> {
  if (managerId !== actor.id && !plansEveryTeam(actor)) throw teamNotFound();
  const team = await loadTeam(db, managerId);
  if (team.length === 0) throw teamNotFound();
  if (team.length > ROSTER_MAX_PEOPLE) throw teamTooLarge();
  return team;
}

/** For reading: a team of any size, and its manager's name, in one read. Who may not plan it gets the 404 of an unknown one. */
export async function readableTeam(actor: RosterActor, managerId: string): Promise<{ manager: string | null; team: RosterMember[] }> {
  if (managerId !== actor.id && !plansEveryTeam(actor)) throw teamNotFound();
  const rows = await prisma.user.findMany({ where: { OR: [teamWhere(managerId), { id: managerId }] }, select: MEMBER, orderBy: [{ name: "asc" }, { id: "asc" }], take: READ_MAX + 1 });
  const team = rows.filter((r) => r.managerId === managerId && r.id !== managerId);
  if (team.length === 0) throw teamNotFound();
  return { manager: rows.find((r) => r.id === managerId)?.name ?? null, team };
}

/** The caller as a member of a team, or null: an account that is no employee, or somebody without a manager. */
export const loadMember = (db: Tx, id: string): Promise<RosterMember | null> => db.user.findFirst({ where: { id, ...ACTIVE_EMPLOYEE_WHERE }, select: MEMBER });
export const managerOf = (member: RosterMember | null): string | null => (member === null || member.managerId === member.id ? null : member.managerId);

/* ---------- The switch and the locks ---------- */

export interface RosterSwitches {
  on: boolean;
  swaps: boolean;
}
export async function rosterSwitches(): Promise<RosterSwitches> {
  const [attendance, settings] = await Promise.all([
    isAttendanceOn(),
    prisma.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { rosterEnabled: true, rosterSwapsEnabled: true } })
  ]);
  const on = attendance && settings?.rosterEnabled === true;
  return { on, swaps: on && settings?.rosterSwapsEnabled === true };
}
export async function assertRosterOn(): Promise<void> {
  if (!(await rosterSwitches()).on) throw rosterOff();
}

/** One roster write. Lock contention, and a unique key two writers met, is 409 ROSTER_BUSY: nothing was written. */
export async function rosterTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await hrOrgTransaction(work);
  } catch (error) {
    if (error instanceof AppError && error.code === "HR_REQUEST_BUSY") throw rosterBusy();
    throw error;
  }
}

/**
 * The first two locks of every roster write, in this order: the settings row, shared, so switching off waits for this write and this
 * write sees the switch as it is; then the team's row. `needsOn` false: withdrawing or refusing a swap, which works while it is off.
 */
export async function lockRosterTeam(tx: Tx, managerId: string, needsOn: "ROSTER" | "SWAPS" | false): Promise<void> {
  const [settings] = await tx.$queryRaw<Array<{ attendanceEnabled: unknown; rosterEnabled: unknown; rosterSwapsEnabled: unknown }>>`SELECT attendanceEnabled, rosterEnabled, rosterSwapsEnabled FROM \`GlobalAttendanceSettings\` WHERE id = 'global' LOCK IN SHARE MODE`;
  const yes = (value: unknown) => Number(value) === 1;
  if (needsOn !== false && !(yes(settings?.attendanceEnabled) && yes(settings?.rosterEnabled))) throw rosterOff();
  if (needsOn === "SWAPS" && !yes(settings?.rosterSwapsEnabled)) throw swapsOff();
  // An upsert takes the row's lock at once; "insert ignore, then for update" lets two first planners deadlock.
  await tx.$executeRaw`INSERT INTO \`AttendanceRosterTeam\` (managerId, needs, updatedAt) VALUES (${managerId}, '[]', NOW(3)) ON DUPLICATE KEY UPDATE managerId = managerId`;
}

export type ShiftRecord = Prisma.AttendanceShiftGetPayload<object>;
/** The shifts these ids name, held until the end of the transaction so none is deleted meanwhile. One that is gone is 422. */
export async function holdShifts(tx: Tx, ids: Iterable<string>): Promise<Map<string, ShiftRecord>> {
  const wanted = [...new Set(ids)].sort();
  for (const id of wanted) await tx.$queryRaw`SELECT id FROM \`AttendanceShift\` WHERE id = ${id} LOCK IN SHARE MODE`;
  const rows = wanted.length === 0 ? [] : await tx.attendanceShift.findMany({ where: { id: { in: wanted } } });
  const found = new Map(rows.map((r) => [r.id, r]));
  if (!wanted.every((id) => found.has(id))) throw shiftUnknown();
  return found;
}
export const shiftView = (s: Pick<ShiftRecord, "id" | "name" | "startMinute" | "endMinute" | "breakMinutes">): RosterShift => ({
  id: s.id,
  name: s.name,
  startMinute: s.startMinute,
  endMinute: s.endMinute,
  breakMinutes: s.breakMinutes
});
