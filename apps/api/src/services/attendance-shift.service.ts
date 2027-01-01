/**
 * 7.0.0 shifts/rosters: which shift a person works on a given work date.
 *
 * RESOLUTION (one place, so the punch, the pop-up, Team Activity and lateness never disagree):
 * the person's own assignment covering the date beats a team assignment (managerId = their
 * manager); among several, the latest effectiveFrom wins. No assignment = null = the workspace day,
 * so a workspace that never defines a shift behaves exactly as before.
 *
 * A PUBLISHED ROSTER DAY comes before all of that (HRMS programme phase 9 D25): a shift day gives the times saved
 * when the week was published, a day off gives the usual shift (or the workspace day) without that weekday. Nobody
 * rostered on the days asked for: every answer is the one above.
 *
 * The time arithmetic (midnight crossing, work date = start date, end instant) is pure and lives
 * in attendance-day-status.ts so the resolver stays the single source of day status.
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { dayKeySchema } from "../utils/day-key.js";
import { zonedWallTimeToUtc } from "../utils/recipient-time.js";
import { shiftExpectedMinutes, weekdayOfDateKey, workDateKeyFor, type ShiftWindow } from "./attendance-day-status.js";
import { loadPublishedDays, ROSTER_SHIFT_ID, type PublishedDay, type RosterRead, type RosterSettings } from "./attendance-roster/published-days.js";
import { workspaceDayOf, workspaceDayWindow, workWindowFor, type WorkspaceBase, type WorkWindow } from "./attendance-work-window.js";
import { getPlanningSettings } from "./planning.service.js";

export interface ResolvedShift extends ShiftWindow {
  id: string;
  name: string;
  crossesMidnight: boolean;
  expectedMinutes: number;
  /** Minutes after the start before a punch-in is late (0 = any minute after the start). */
  graceMinutes: number;
  /** Set only when a published roster day decided this answer. */
  roster?: PublishedDay["kind"];
}

const minuteOfDay = z.number().int().min(0).max(1439);

export const shiftBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    startMinute: minuteOfDay,
    endMinute: minuteOfDay,
    breakMinutes: z.number().int().min(0).max(720).default(0),
    // Lateness grace: a punch-in up to this many minutes after the start is still on time.
    graceMinutes: z.number().int().min(0).max(240).default(0),
    workingDays: z.array(z.number().int().min(0).max(6)).min(1).max(7)
  })
  .strict()
  .refine((s) => s.startMinute !== s.endMinute, { message: "A shift must not start and end at the same minute." });

const dateKey = dayKeySchema();

export const shiftAssignmentBody = z
  .object({
    shiftId: z.string().min(1).max(64),
    userId: z.string().min(1).max(64).optional(),
    managerId: z.string().min(1).max(64).optional(),
    effectiveFrom: dateKey,
    effectiveTo: dateKey.nullable().optional()
  })
  .strict()
  .refine((a) => Boolean(a.userId) !== Boolean(a.managerId), { message: "Assign either one person or one team." })
  .refine((a) => !a.effectiveTo || a.effectiveTo >= a.effectiveFrom, { message: "effectiveTo must not be before effectiveFrom." });

function toWindow(s: { id: string; name: string; startMinute: number; endMinute: number; breakMinutes: number; graceMinutes?: number | null; workingDays: unknown }): ResolvedShift {
  const workingDays = Array.isArray(s.workingDays) ? (s.workingDays as unknown[]).filter((d): d is number => typeof d === "number") : [];
  const w = { startMinute: s.startMinute, endMinute: s.endMinute, breakMinutes: s.breakMinutes, workingDays };
  return { id: s.id, name: s.name, ...w, crossesMidnight: s.endMinute <= s.startMinute, expectedMinutes: shiftExpectedMinutes(w), graceMinutes: Math.max(0, s.graceMinutes ?? 0) };
}

type Candidate = { userId: string | null; managerId: string | null; effectiveFrom: Date };

/** Pure: pick the winning assignment for one person among those covering the date. */
export function pickAssignment<T extends Candidate>(rows: readonly T[], userId: string): T | null {
  const own = rows.filter((r) => r.userId === userId);
  const pool = own.length ? own : rows.filter((r) => r.userId === null);
  let best: T | null = null;
  for (const r of pool) if (!best || r.effectiveFrom.getTime() > best.effectiveFrom.getTime()) best = r;
  return best;
}

/** What a day off needs when the person has no usual shift: the workspace day in the person's own capacity. */
async function workspaceShifts(userIds: readonly string[]): Promise<Map<string, ResolvedShift>> {
  if (userIds.length === 0) return new Map();
  const [settings, planning, people] = await Promise.all([
    prisma.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { expectedStartMinute: true } }),
    getPlanningSettings(),
    prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, weeklyCapacityHours: true } })
  ]);
  const base = { expectedStartMinute: settings?.expectedStartMinute ?? 600, defaultWeeklyCapacityHours: planning.defaultWeeklyCapacityHours, workingDays: planning.workingDays };
  return new Map(
    people.map((p) => {
      const day = workspaceDayOf(base, p.weeklyCapacityHours);
      const window = workspaceDayWindow(day.expectedStartMinute, day.weeklyCapacityHours, day.workingDays);
      return [p.id, toWindow({ id: ROSTER_SHIFT_ID, name: "Usual hours", ...window })];
    })
  );
}

/** Pure: the published day over the usual answer. `usual` is only used for a day off. */
function rosteredShift(day: PublishedDay, dateKeyValue: string, usual: ResolvedShift): ResolvedShift {
  if (day.kind === "SHIFT") return { ...toWindow(day.shift), roster: "SHIFT" };
  const weekday = weekdayOfDateKey(dateKeyValue);
  return { ...usual, workingDays: usual.workingDays.filter((d) => d !== weekday), roster: "OFF" };
}

type ShiftOfDay = (dateKey: string) => ResolvedShift | null;

/** Lays the published days over the usual shifts. People without one are not touched. */
async function withPublishedDays(usualOf: ReadonlyMap<string, ShiftOfDay>, published: ReadonlyMap<string, ReadonlyMap<string, PublishedDay>>): Promise<Map<string, ShiftOfDay>> {
  const out = new Map(usualOf);
  const usual = (id: string, key: string) => usualOf.get(id)?.(key) ?? null;
  const noUsual = [...published].filter(([id, days]) => [...days].some(([key, day]) => day.kind === "OFF" && usual(id, key) === null)).map(([id]) => id);
  const workspace = await workspaceShifts(noUsual);
  for (const [id, days] of published) {
    out.set(id, (key) => {
      const day = days.get(key);
      const before = usual(id, key);
      if (day === undefined) return before;
      const under = before ?? workspace.get(id) ?? null;
      if (day.kind === "OFF" && under === null) return null;
      return rosteredShift(day, key, under as ResolvedShift);
    });
  }
  return out;
}

/** The shifts of many people on one work date (Team Activity, lateness). Missing key = workspace day. */
export async function shiftsForUsers(people: ReadonlyArray<{ id: string; managerId: string | null }>, dateKeyValue: string): Promise<Map<string, ResolvedShift>> {
  return laidOver(people, dateKeyValue, await loadPublishedFor(people, dateKeyValue, dateKeyValue));
}

/** One date, with the published days read already. */
async function laidOver(people: ReadonlyArray<{ id: string; managerId: string | null }>, dateKeyValue: string, published: ReadonlyMap<string, ReadonlyMap<string, PublishedDay>>): Promise<Map<string, ResolvedShift>> {
  const usual = await usualShiftsForUsers(people, dateKeyValue);
  if (published.size === 0) return usual;
  const laid = await withPublishedDays(new Map([...usual].map(([id, shift]) => [id, () => shift])), published);
  const out = new Map<string, ResolvedShift>();
  for (const [id, shiftOn] of laid) {
    const shift = shiftOn(dateKeyValue);
    if (shift) out.set(id, shift);
  }
  return out;
}

/** Only the people whose day a published roster decides, with their shift. Nobody rostered: the usual shifts are not looked up at all. */
export async function rosteredShiftsForUsers(people: ReadonlyArray<{ id: string; managerId: string | null }>, dateKeyValue: string, read?: RosterRead): Promise<Map<string, ResolvedShift>> {
  const published = await loadPublishedFor(people, dateKeyValue, dateKeyValue, read);
  const rostered = people.filter((p) => published.has(p.id));
  if (rostered.length === 0) return new Map();
  return new Map([...(await laidOver(rostered, dateKeyValue, published))].filter(([, shift]) => shift.roster !== undefined));
}

const loadPublishedFor = async (people: ReadonlyArray<{ id: string }>, from: string, to: string, read?: RosterRead) =>
  people.length === 0 || to < from ? new Map<string, Map<string, PublishedDay>>() : loadPublishedDays(people.map((p) => p.id), from, to, read);

/** The same without the roster: a person's own assignment, else their team's. The roster board shows it as "Usual". */
export async function usualShiftsForUsers(people: ReadonlyArray<{ id: string; managerId: string | null }>, dateKeyValue: string): Promise<Map<string, ResolvedShift>> {
  const out = new Map<string, ResolvedShift>();
  if (people.length === 0) return out;
  const day = new Date(`${dateKeyValue}T00:00:00Z`);
  const userIds = people.map((p) => p.id);
  const managerIds = [...new Set(people.map((p) => p.managerId).filter((m): m is string => Boolean(m)))];
  const rows = await prisma.attendanceShiftAssignment.findMany({
    where: {
      effectiveFrom: { lte: day },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }],
      AND: [{ OR: [{ userId: { in: userIds } }, ...(managerIds.length ? [{ managerId: { in: managerIds } }] : [])] }]
    },
    include: { shift: true }
  });
  for (const p of people) {
    const mine = rows.filter((r) => r.userId === p.id || (r.userId === null && r.managerId !== null && r.managerId === p.managerId));
    const win = pickAssignment(mine, p.id);
    if (win) out.set(p.id, toWindow(win.shift));
  }
  return out;
}

/**
 * Shifts of many people over [from, to], in one query: per person a lookup by work date. A day with
 * no covering assignment returns null (the workspace day). Same precedence as shiftsForUsers.
 */
export async function shiftsForUsersInRange(
  people: ReadonlyArray<{ id: string; managerId: string | null }>,
  from: string,
  to: string
): Promise<Map<string, (dateKey: string) => ResolvedShift | null>> {
  const [usual, published] = await Promise.all([usualShiftsForUsersInRange(people, from, to), loadPublishedFor(people, from, to)]);
  return published.size === 0 ? usual : withPublishedDays(usual, published);
}

/** Whether a published roster row says this person works that day. null: no row decides, so the caller's own rule counts. */
export type RosterWorks = (userId: string, dateKey: string) => boolean | null;

/**
 * For the readers that go by the WORKSPACE's week and not by an assigned shift (leave, comp-off, work from home, reminders): only what a
 * published day says, so that everybody without one keeps the answer they had. One query on the unique key (person, day).
 */
export async function rosterWorksInRange(userIds: readonly string[], from: string, to: string, read?: RosterRead): Promise<RosterWorks> {
  const published = await loadPublishedFor(userIds.map((id) => ({ id })), from, to, read);
  return (userId, dateKey) => {
    const day = published.get(userId)?.get(dateKey);
    return day === undefined ? null : day.kind === "SHIFT";
  };
}

type ShiftRow = Prisma.AttendanceShiftGetPayload<object>;
/** The assignments with their shift: joined, or from the shifts the caller has read already. */
async function assignmentsWithShift(where: Prisma.AttendanceShiftAssignmentWhereInput, known: readonly ShiftRow[] | undefined) {
  if (known === undefined) return prisma.attendanceShiftAssignment.findMany({ where, include: { shift: true } });
  const shifts = new Map(known.map((s) => [s.id, s]));
  return (await prisma.attendanceShiftAssignment.findMany({ where })).flatMap((row) => {
    const shift = shifts.get(row.shiftId);
    return shift === undefined ? [] : [{ ...row, shift }];
  });
}

/** The same without the roster (see usualShiftsForUsers). `known`: every shift of the workspace, when the caller has them. */
export async function usualShiftsForUsersInRange(
  people: ReadonlyArray<{ id: string; managerId: string | null }>,
  from: string,
  to: string,
  known?: readonly ShiftRow[]
): Promise<Map<string, (dateKey: string) => ResolvedShift | null>> {
  const out = new Map<string, (dateKey: string) => ResolvedShift | null>();
  if (people.length === 0 || to < from) return out;
  const userIds = people.map((p) => p.id);
  const managerIds = [...new Set(people.map((p) => p.managerId).filter((m): m is string => Boolean(m)))];
  const rows = await assignmentsWithShift(
    {
      effectiveFrom: { lte: new Date(`${to}T00:00:00Z`) },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date(`${from}T00:00:00Z`) } }],
      AND: [{ OR: [{ userId: { in: userIds } }, ...(managerIds.length ? [{ managerId: { in: managerIds } }] : [])] }]
    },
    known
  );
  if (rows.length === 0) return out;
  for (const p of people) {
    const mine = rows.filter((r) => r.userId === p.id || (r.userId === null && r.managerId !== null && r.managerId === p.managerId));
    if (mine.length === 0) continue;
    const cache = new Map<string, ResolvedShift | null>();
    out.set(p.id, (key) => {
      if (cache.has(key)) return cache.get(key) ?? null;
      const day = new Date(`${key}T00:00:00Z`).getTime();
      const covering = mine.filter((r) => r.effectiveFrom.getTime() <= day && (!r.effectiveTo || r.effectiveTo.getTime() >= day));
      const win = pickAssignment(covering, p.id);
      const s = win ? toWindow(win.shift) : null;
      cache.set(key, s);
      return s;
    });
  }
  return out;
}

/** (userId, dateKey) → that person's working window that day (attendance-work-window.ts). */
export type WorkWindowLookup = (userId: string, dateKey: string) => WorkWindow;

type WindowPerson = { id: string; managerId: string | null; weeklyCapacityHours?: number | { toString(): string } | null };

/**
 * Pure: the window lookup from shifts already loaded. `shiftOn` may come from shiftsForUsersInRange
 * (a range) or shiftsForUsers (one date); a person or day with no shift gets the workspace day.
 */
export function workWindowLookup(
  people: ReadonlyArray<WindowPerson>,
  shiftOn: (userId: string, dateKey: string) => ResolvedShift | null,
  base: WorkspaceBase
): WorkWindowLookup {
  const dayOf = new Map(people.map((p) => [p.id, workspaceDayOf(base, p.weeklyCapacityHours)]));
  return (userId, dateKey) => workWindowFor(dateKey, shiftOn(userId, dateKey), dayOf.get(userId) ?? workspaceDayOf(base, null));
}

export async function shiftForUser(userId: string, dateKeyValue: string): Promise<ResolvedShift | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, managerId: true } });
  if (!user) return null;
  return (await shiftsForUsers([user], dateKeyValue)).get(userId) ?? null;
}

/** Minutes since the person's local midnight. */
const minuteOfDayOf = (now: Date, localKey: string, timeZone: string | null | undefined, fallbackZone: string | null | undefined): number =>
  Math.floor((now.getTime() - zonedWallTimeToUtc(localKey, 0, 0, timeZone, fallbackZone).getTime()) / 60_000);

const worksOn = (shift: ResolvedShift, key: string) => shift.workingDays.includes(weekdayOfDateKey(key));

/**
 * A moment on `localKey` around a rostered day: is it still yesterday's work? The usual rule splits the gap between two shifts of the same
 * kind; a roster puts different ones side by side (a night, then an early shift), so the split is half way between yesterday's end and
 * today's own start.
 */
async function belongsToYesterday(userId: string, at: { minute: number; localKey: string; prevKey: string }, prev: ResolvedShift, today: ResolvedShift | null): Promise<boolean> {
  // A day off, or a shift that ended before midnight, holds nothing of today.
  if (!prev.crossesMidnight || !worksOn(prev, at.prevKey)) return false;
  const next = today ?? (await workspaceShifts([userId])).get(userId) ?? null;
  const start = next !== null && worksOn(next, at.localKey) ? next.startMinute : prev.startMinute;
  return at.minute < prev.endMinute + Math.floor((start - prev.endMinute) / 2);
}

/**
 * The work date `now` belongs to for this person, and the shift on it. A night shift is looked up
 * on yesterday's key first: at 02:00 the person is still on the shift that started last night. `settings`: the attendance settings row,
 * when the caller has it: a workspace without a roster then pays nothing for it on the punch path.
 */
export async function currentWorkDay(
  userId: string,
  now: Date,
  timeZone: string | null | undefined,
  fallbackZone: string | null | undefined,
  settings?: RosterSettings | null
): Promise<{ dateKey: string; shift: ResolvedShift | null }> {
  const localKey = workDateKeyFor(now, timeZone, fallbackZone, null);
  const yesterday = new Date(`${localKey}T12:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const prevKey = yesterday.toISOString().slice(0, 10);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, managerId: true } });
  if (!user) return { dateKey: localKey, shift: null };
  const published = await loadPublishedFor([user], prevKey, localKey, { settings, now });
  const shiftOn = async (key: string) => (await laidOver([user], key, published)).get(userId) ?? null;
  const prevShift = await shiftOn(prevKey);
  // Only a rostered day needs both shifts at once.
  const today = published.size > 0 ? { shift: await shiftOn(localKey) } : null;
  if (prevShift && today && (prevShift.roster || today.shift?.roster)) {
    const early = await belongsToYesterday(userId, { minute: minuteOfDayOf(now, localKey, timeZone, fallbackZone), localKey, prevKey }, prevShift, today.shift);
    return early ? { dateKey: prevKey, shift: prevShift } : { dateKey: localKey, shift: today.shift };
  }
  if (prevShift && workDateKeyFor(now, timeZone, fallbackZone, prevShift) === prevKey) return { dateKey: prevKey, shift: prevShift };
  return { dateKey: localKey, shift: today ? today.shift : await shiftOn(localKey) };
}

export function publicShift(s: ResolvedShift | null) {
  if (!s) return null;
  return {
    id: s.id,
    name: s.name,
    startMinute: s.startMinute,
    endMinute: s.endMinute,
    breakMinutes: s.breakMinutes,
    graceMinutes: s.graceMinutes,
    workingDays: [...s.workingDays],
    crossesMidnight: s.crossesMidnight,
    expectedMinutes: s.expectedMinutes
  };
}
