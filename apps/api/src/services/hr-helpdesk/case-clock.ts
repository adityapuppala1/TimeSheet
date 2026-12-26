/**
 * The clock of an HR case (programme phase 7 D9): working minutes. A day outside the workspace's working week, or a holiday of the
 * person's calendar, does not count; any other day counts whole. Days are the server zone's, as elsewhere in HR.
 *
 * A running case stores the moment it is due. A stopped one stores the minutes left, which may be below zero and stay so.
 */
import { prisma } from "../../config/prisma.js";
import { addDaysKey } from "../leave-calc.js";
import { attendanceOrLeaveOn } from "../leave-capacity.service.js";
import { readWorkingDays } from "../plan-schedule.service.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { loadHolidays } from "../attendance-team.service.js";

/** Whether a day (YYYY-MM-DD) counts. */
export type HrCaseDays = (day: string) => boolean;

const MINUTE = 60_000;
/** Far beyond any target (60 working days): a calendar without a single working day ends here instead of looping. */
const MAX_DAYS = 800;

const dayStart = (at: Date, move: number) => new Date(at.getFullYear(), at.getMonth(), at.getDate() + move);

/** Working minutes from one moment to another. Below zero when `to` is earlier. */
export function hrWorkingMinutes(from: Date, to: Date, counts: HrCaseDays): number {
  if (to < from) return -hrWorkingMinutes(to, from, counts);
  let total = 0;
  let at = from;
  for (let i = 0; i <= MAX_DAYS && at < to; i += 1) {
    const next = dayStart(at, 1);
    const end = next < to ? next : to;
    if (counts(hrChecklistToday(at))) total += end.getTime() - at.getTime();
    at = next;
  }
  return Math.round(total / MINUTE);
}

/** The next midnight from here, forward or back. At midnight, going back is into the day before. */
function nextEdge(at: Date, forward: boolean): Date {
  if (forward) return dayStart(at, 1);
  const today = dayStart(at, 0);
  return today < at ? today : dayStart(at, -1);
}

/** The moment `minutes` working minutes after `from`; before it for a number below zero. */
export function hrAddWorkingMinutes(from: Date, minutes: number, counts: HrCaseDays): Date {
  const forward = minutes >= 0;
  let left = Math.abs(minutes) * MINUTE;
  let at = from;
  for (let i = 0; i <= MAX_DAYS && left > 0; i += 1) {
    const until = nextEdge(at, forward);
    const inside = forward ? at : new Date(at.getTime() - 1);
    const length = Math.abs(until.getTime() - at.getTime());
    if (counts(hrChecklistToday(inside))) {
      if (left <= length) return new Date(at.getTime() + (forward ? left : -left));
      left -= length;
    }
    at = until;
  }
  return at;
}

/** Working minutes left of a case now, running or stopped. */
export const hrMinutesLeft = (c: { dueAt: Date | null; minutesLeft: number | null }, now: Date, counts: HrCaseDays): number => (c.dueAt === null ? (c.minutesLeft ?? 0) : hrWorkingMinutes(now, c.dueAt, counts));

/** The days that count for one person, around `now`. Read before a transaction: it holds no lock. */
export async function loadHrCaseDays(personId: string, now: Date): Promise<HrCaseDays> {
  const [workingDays, person, holidaysOn] = await Promise.all([readWorkingDays(), prisma.user.findUnique({ where: { id: personId }, select: { holidayCalendarId: true } }), attendanceOrLeaveOn()]);
  const today = hrChecklistToday(now);
  const holidayOf = holidaysOn ? await loadHolidays([person?.holidayCalendarId ?? null], addDaysKey(today, -MAX_DAYS), addDaysKey(today, MAX_DAYS)) : null;
  return (day) => workingDays.includes(new Date(`${day}T00:00:00.000Z`).getUTCDay()) && !holidayOf?.(person?.holidayCalendarId ?? null, day, personId);
}
