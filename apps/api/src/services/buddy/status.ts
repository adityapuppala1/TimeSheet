/**
 * "On leave until Monday" and "Shift ended" beside a name: POST /buddy/people/status.
 *
 * WHAT IT TELLS A COLLEAGUE about somebody's health and hours is kept to the least:
 *   leave         approved, a whole day, and today. Never the kind, the reason, a half day, or leave that is still to come. The day they are back only
 *                 when it is near: a long absence is "On leave", and how long it lasts is not said.
 *   shift ended   only for somebody with a planned shift or a published roster, by the plan. Punches are never looked at, so nobody learns whether
 *                 somebody came, left early or stayed longer. Nothing before the shift, on a day off or on a holiday. A night shift counts for the
 *                 day it begins, so its end is told in the morning after it.
 *
 * WHO LEARNS IT: buddies, and people in a chat where this person has written (live/presence.ts, mayWatch), as long as they may use Buddy Chat
 * themselves: whoever can't, can't hide it either. That, and what the workspace has in its settings and its plan, is asked again each time.
 * NOTHING IS STORED or logged: what was found is kept in memory for half a minute, the holidays it was worked out with for another half, and the
 * browser keeps an answer for four (lib/buddy/engine.ts). So nothing is said that has not been true for five minutes.
 */
import { buddyPeopleStatusSchema, type BuddyPeopleStatus, type BuddyPersonStatus } from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { shiftCrossesMidnight, weekdayOfDateKey, workDateKeyFor } from "../attendance-day-status.js";
import { isAttendanceOn } from "../attendance-punch.service.js";
import { shiftsForUsersInRange } from "../attendance-shift.service.js";
import { loadHolidays } from "../attendance-team.service.js";
import { windowInstants } from "../attendance-work-window.js";
import { loadApprovedLeave } from "../leave-query.service.js";
import { isLeaveOn } from "../leave.service.js";
import { planLeavesOut } from "../module-access.service.js";
import { getPlanningSettings } from "../planning.service.js";
import type { BuddyCaller } from "./gate.js";
import { mayWatch } from "./live/presence.js";
import { keepReachable } from "./people.js";
import { gathered } from "./shared-read.js";

/** The day somebody is back is told when it is at most this many days away. */
export const BACK_WITHIN_DAYS = 14;
export const STATUS_KEPT_MS = 30_000;
const MOST_KEPT = 5_000;
type Standing = { state: "LEAVE"; until: string | null } | { state: "SHIFT_ENDED" } | null;
/** Also while it is still being looked up, so that whoever asks meanwhile waits for the same answer. */
const known = new Map<string, { standing: Promise<Standing>; until: number }>();
type HolidayOf = Awaited<ReturnType<typeof loadHolidays>>;
/** All calendars of a workspace, for as long: who has which is worked out over all its people. */
const calendars = new Map<string, { holidayOf: Promise<HolidayOf>; until: number }>();
/** For tests. */
export function forgetStatus(): void {
  known.clear();
  calendars.clear();
}

const plusDays = (dateKey: string, days: number): string => new Date(new Date(`${dateKey}T12:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);

/** The first day after `today` they work again, if it is near. */
function backOn(today: string, works: (day: string) => boolean): string | null {
  return Array.from({ length: BACK_WITHIN_DAYS }, (_, n) => plusDays(today, n + 1)).find(works) ?? null;
}

/** What the workspace has, in its settings and its plan. */
async function modulesShown(): Promise<ReadonlySet<NonNullable<Standing>["state"]>> {
  const [leaveOn, shiftsOn] = await Promise.all([isLeaveOn(), isAttendanceOn()]);
  const shown = new Set<NonNullable<Standing>["state"]>();
  if (leaveOn && !planLeavesOut("leave.requests")) shown.add("LEAVE");
  if (shiftsOn && !planLeavesOut("attendance.punch")) shown.add("SHIFT_ENDED");
  return shown;
}

/** Kept from now on, with room made for it. */
function keep<T>(kept: Map<string, T & { until: number }>, key: string, found: T, now: number): void {
  if (kept.size >= MOST_KEPT) kept.clear();
  kept.set(key, { ...found, until: now + STATUS_KEPT_MS });
}

/** Of every calendar, on days that are near for people anywhere. */
function holidaysNow(orgId: string, now: Date): Promise<HolidayOf> {
  const held = calendars.get(orgId);
  if (held && held.until > now.getTime()) return held.holidayOf;
  const today = now.toISOString().slice(0, 10);
  const read = async () => {
    const all = await prisma.holidayCalendar.findMany({ select: { id: true } });
    return loadHolidays([null, ...all.map((c) => c.id)], plusDays(today, -2), plusDays(today, BACK_WITHIN_DAYS + 2));
  };
  const holidayOf = read();
  keep(calendars, orgId, { holidayOf }, now.getTime());
  holidayOf.catch(() => calendars.delete(orgId));
  return holidayOf;
}

interface Days {
  today: string;
  isOff: (day: string) => boolean;
  worksOn: (day: string) => boolean;
  /** The planned shift of this day, by its first and last moment. `night`: that is on the day after. */
  shiftOn: (day: string) => { startAt: Date; endAt: Date; night: boolean } | null;
}
function standingOf({ today, isOff, worksOn, shiftOn }: Days, now: Date): Standing {
  const yesterday = plusDays(today, -1);
  const before = worksOn(yesterday) && !isOff(yesterday) ? shiftOn(yesterday) : null;
  const lastNight = before?.night ? before : null;
  // Still in the night that began yesterday.
  if (lastNight && now < lastNight.endAt) return null;
  if (isOff(today)) return { state: "LEAVE", until: backOn(today, (day) => !isOff(day) && worksOn(day)) };
  const shift = worksOn(today) ? shiftOn(today) : null;
  const latest = shift && now >= shift.startAt ? shift : lastNight;
  return latest && now >= latest.endAt ? { state: "SHIFT_ENDED" } : null;
}

/** A few questions, however many people. */
async function look(orgId: string, ids: readonly string[], shown: ReadonlySet<string>, now: Date): Promise<Map<string, Standing>> {
  if (shown.size === 0) return new Map();
  const people = await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, managerId: true, timezone: true, holidayCalendarId: true } });
  if (people.length === 0) return new Map();
  const todayOf = new Map(people.map((p) => [p.id, workDateKeyFor(now, p.timezone, serverTimezone, null)]));
  const days = [...todayOf.values()].sort((a, b) => a.localeCompare(b));
  const [from, to] = [plusDays(days[0], -1), plusDays(days.at(-1)!, BACK_WITHIN_DAYS)];
  const [leaveOf, shifts, holidayOf, planning] = await Promise.all([
    shown.has("LEAVE") ? loadApprovedLeave(ids, from, to) : () => null,
    shiftsForUsersInRange(people, from, to),
    holidaysNow(orgId, now),
    getPlanningSettings()
  ]);
  return new Map(
    people.map(({ id, timezone, holidayCalendarId }) => {
      const planned = (day: string) => shifts.get(id)?.(day) ?? null;
      const days: Days = {
        today: todayOf.get(id)!,
        isOff: (day) => leaveOf(id, day)?.half === "FULL",
        worksOn: (day) => (planned(day)?.workingDays ?? planning.workingDays).includes(weekdayOfDateKey(day)) && holidayOf(holidayCalendarId, day, id) === null,
        shiftOn: (day) => {
          const shift = shown.has("SHIFT_ENDED") ? planned(day) : null;
          return shift && { ...windowInstants(day, shift, timezone, serverTimezone), night: shiftCrossesMidnight(shift) };
        }
      };
      return [id, standingOf(days, now)];
    })
  );
}

interface Question {
  ids: readonly string[];
  shown: ReadonlySet<string>;
  now: Date;
}
/** One look for everybody who asks about somebody new in the same moment. */
const lookTogether = gathered<Question & { orgId: string }, Map<string, Standing>>(20, async (questions) => {
  const [{ orgId, shown, now }] = questions;
  const found = await look(orgId, [...new Set(questions.flatMap((q) => q.ids))], shown, now);
  return questions.map(() => found);
});

/** What is known of each, or looked up now. */
function standingsOf(orgId: string, { ids, shown, now }: Question): Promise<Standing>[] {
  const time = now.getTime();
  // An answer without a module is not the answer with it.
  const group = `${orgId} ${[...shown].join("+")}`;
  const held = ids.map((id) => known.get(`${group} ${id}`));
  const missing = ids.filter((_, i) => (held[i]?.until ?? 0) <= time);
  if (missing.length === 0) return held.map((entry) => entry!.standing);
  const found = lookTogether(group, { orgId, ids: missing, shown, now });
  return ids.map((id, i) => {
    if ((held[i]?.until ?? 0) > time) return held[i]!.standing;
    const key = `${group} ${id}`;
    const standing = found.then((all) => all.get(id) ?? null);
    keep(known, key, { standing }, time);
    standing.catch(() => known.delete(key));
    return standing;
  });
}

/** `now`: for tests. */
export async function statusOfPeople(caller: BuddyCaller, input: unknown, now = new Date()): Promise<BuddyPeopleStatus> {
  const asked = [...new Set(buddyPeopleStatusSchema.parse(input).userIds)];
  if (caller.readOnly || !caller.settings.onlineStatus || asked.length === 0) return { people: [] };
  const [shown, watched] = await Promise.all([modulesShown(), mayWatch(prisma, caller.id, asked, "standing")]);
  if (shown.size === 0) return { people: [] };
  const ids = [...(await keepReachable([...watched]))];
  const standings = await Promise.all(standingsOf(caller.orgId, { ids, shown, now }));
  return {
    people: ids.flatMap((userId, i): BuddyPersonStatus[] => {
      const standing = standings[i];
      return standing === null ? [] : [{ userId, ...standing }];
    })
  };
}
