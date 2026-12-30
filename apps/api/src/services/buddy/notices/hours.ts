/**
 * Is this person at work now? By what the rest of the app knows of their hours: their shift or roster for the day, else the workspace's day (the
 * expected start and the weekly hours); no weekend, no holiday, no full day of leave; in their own time zone.
 *
 * WITHOUT A SHIFT the hours are only a guess for this person, so an hour before and after still counts as work.
 */
import { prisma } from "../../../config/prisma.js";
import { serverTimezone } from "../../../config/env.js";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { findHoliday, findLeaveForDay } from "../../attendance-punch.service.js";
import { getAttendanceSettings } from "../../attendance-settings.service.js";
import { currentWorkDay } from "../../attendance-shift.service.js";
import { windowInstants, workspaceDayOf, workWindowFor } from "../../attendance-work-window.js";
import { getPlanningSettings } from "../../planning.service.js";

const AROUND_MS = 60 * 60_000;
/** A person who gets many notices is not asked about for each of them. */
const KEPT_MS = 5 * 60_000;
const MOST_KEPT = 5_000;
const known = new Map<string, { working: boolean; until: number }>();
/** For tests. */
export const forgetHours = (): void => known.clear();

async function atWork(userId: string, now: Date): Promise<boolean> {
  const [settings, planning, user] = await Promise.all([getAttendanceSettings(), getPlanningSettings(), prisma.user.findUnique({ where: { id: userId }, select: { timezone: true, holidayCalendarId: true, weeklyCapacityHours: true } })]);
  if (!user) return false;
  const { dateKey, shift } = await currentWorkDay(userId, now, user.timezone, serverTimezone, settings);
  const base = { expectedStartMinute: settings?.expectedStartMinute ?? 600, defaultWeeklyCapacityHours: planning.defaultWeeklyCapacityHours, workingDays: planning.workingDays };
  const window = workWindowFor(dateKey, shift, workspaceDayOf(base, user.weeklyCapacityHours));
  if (!window.isWorkingWeekday) return false;
  const { startAt, endAt } = windowInstants(dateKey, window, user.timezone, serverTimezone);
  const around = window.source === "SHIFT" ? 0 : AROUND_MS;
  if (now.getTime() < startAt.getTime() - around || now.getTime() >= endAt.getTime() + around) return false;
  const [holiday, leave] = await Promise.all([findHoliday(user.holidayCalendarId, dateKey, userId), findLeaveForDay(userId, dateKey)]);
  return holiday === null && (leave === null || leave.half !== "FULL");
}

export async function isAtWork(userId: string, now = new Date()): Promise<boolean> {
  const key = `${requireTenantContext().orgId} ${userId}`;
  const before = known.get(key);
  if (before && before.until > now.getTime() && before.until - KEPT_MS <= now.getTime()) return before.working;
  const working = await atWork(userId, now);
  if (known.size >= MOST_KEPT) known.clear();
  known.set(key, { working, until: now.getTime() + KEPT_MS });
  return working;
}
