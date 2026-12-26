/** What the roster screens show of a person's day: published, usual, away, holiday, locked. A fixed number of queries for any team. */
import { rosterAddDays, rosterWeekday, rosterWeekDays, type RosterAway, type RosterBoardDay, type RosterPublishedCell, type RosterShift } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { usualShiftsForUsersInRange } from "../attendance-shift.service.js";
import { loadHolidays } from "../attendance-team.service.js";
import { dayPortions } from "../leave-calc.js";
import { getPlanningSettings } from "../planning.service.js";
import { cellOf, dateOf, keyOf, lockedUntil, shiftView, type RosterMember, type ShiftRecord } from "./shared.js";

type DayKey = `${string}|${string}`;
const keyFor = (userId: string, date: string): DayKey => `${userId}|${date}`;

export async function loadPublishedCells(userIds: readonly string[], from: string, to: string): Promise<Map<string, RosterPublishedCell>> {
  const rows = await prisma.attendanceRosterDay.findMany({ where: { userId: { in: [...userIds] }, date: { gte: dateOf(from), lte: dateOf(to) } } });
  return new Map(rows.map((r) => [keyFor(r.userId, keyOf(r.date)), cellOf(r)]));
}

const isLeaveOn = async () => (await prisma.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { leaveEnabled: true } }))?.leaveEnabled === true;

/** D29: that somebody is away, never which leave or why. */
export async function loadAway(userIds: readonly string[], from: string, to: string, leaveOn?: boolean): Promise<Map<string, RosterAway>> {
  // With leave off nobody is away, as for the rest of attendance.
  if (!(leaveOn ?? (await isLeaveOn()))) return new Map();
  const rows = await prisma.leaveRequest.findMany({
    where: { userId: { in: [...userIds] }, status: { in: ["APPROVED", "PENDING"] }, startDate: { lte: dateOf(to) }, endDate: { gte: dateOf(from) } },
    select: { userId: true, status: true, startDate: true, endDate: true, startHalf: true, endHalf: true }
  });
  const away = new Map<string, { approved: number; pending: boolean }>();
  for (const row of rows) {
    for (const [date, half] of dayPortions({ startDate: keyOf(row.startDate), endDate: keyOf(row.endDate), startHalf: row.startHalf, endHalf: row.endHalf })) {
      const key = keyFor(row.userId, date);
      const day = away.get(key) ?? { approved: 0, pending: false };
      if (row.status === "APPROVED") day.approved += half === "FULL" ? 1 : 0.5;
      else day.pending = true;
      away.set(key, day);
    }
  }
  const kind = (day: { approved: number }): RosterAway => {
    if (day.approved >= 1) return "FULL";
    return day.approved > 0 ? "HALF" : "PENDING";
  };
  return new Map([...away].map(([key, day]) => [key, kind(day)]));
}

export interface RosterFacts {
  dayOf: (person: RosterMember, date: string) => RosterBoardDay;
  holidayOn: (person: RosterMember, date: string) => string | null;
  /** What the person works on `date`, for the rest before the next day. null: nothing, or the normal hours of the workspace. */
  shiftOn: (person: RosterMember, date: string) => RosterShift | null;
}

/** What the caller has read already, so that it is not read twice. */
export interface KnownFacts {
  shifts?: readonly ShiftRecord[];
  leaveOn?: boolean;
}
/** [from, to] and the day before it, which decides the rest before the first shift. */
export async function loadRosterFacts(people: readonly RosterMember[], from: string, to: string, now: Date, known: KnownFacts = {}): Promise<RosterFacts> {
  const ids = people.map((p) => p.id);
  const before = rosterAddDays(from, -1);
  const [published, usualOf, planning, holidayOf, away] = await Promise.all([
    loadPublishedCells(ids, before, to),
    usualShiftsForUsersInRange(people, before, to, known.shifts),
    getPlanningSettings(),
    loadHolidays(people.map((p) => p.holidayCalendarId), from, to),
    loadAway(ids, from, to, known.leaveOn)
  ]);
  const usual = (person: RosterMember, date: string): RosterBoardDay["usual"] => {
    const shift = usualOf.get(person.id)?.(date) ?? null;
    return { working: (shift?.workingDays ?? planning.workingDays).includes(rosterWeekday(date)), shift: shift === null ? null : shiftView(shift) };
  };
  const until = new Map(people.map((p) => [p.id, lockedUntil(p.timezone, now)]));
  return {
    dayOf: (person, date) => ({
      date,
      published: published.get(keyFor(person.id, date)) ?? null,
      draft: null,
      usual: usual(person, date),
      away: away.get(keyFor(person.id, date)) ?? null,
      holiday: holidayOf(person.holidayCalendarId, date, person.id) !== null,
      locked: date <= (until.get(person.id) ?? date)
    }),
    holidayOn: (person, date) => holidayOf(person.holidayCalendarId, date, person.id)?.name ?? null,
    shiftOn: (person, date) => {
      const cell = published.get(keyFor(person.id, date));
      if (cell !== undefined) return cell.kind === "SHIFT" ? cell.shift : null;
      const day = usual(person, date);
      return day.working ? day.shift : null;
    }
  };
}

export const weekOf = (facts: RosterFacts, person: RosterMember, weekStart: string): RosterBoardDay[] => rosterWeekDays(weekStart).map((date) => facts.dayOf(person, date));
