/**
 * 7.0.0 birthday and work-anniversary strip ("this week", Monday to Sunday). OFF by default
 * (GlobalAttendanceSettings.celebrationsEnabled, and Attendance & Leave on).
 *
 *   - Day and month only. Never the year of birth, never an age. An anniversary shows its years
 *     of service only when they are 1 or more (a joining day this week is not an anniversary).
 *   - People who opted out (User.celebrationsOptOut) are left out.
 *   - Visibility (V28, a product decision): the whole workspace. Every counted person (active, not
 *     deleted, not an AI agent: COUNTED_PEOPLE) sees every other counted person who has not opted
 *     out, whatever their role. Deactivated, deleted and agent accounts are never shown.
 *   - The birth year: the tenant client omits User.dateOfBirth unless a query names it. Only
 *     getMyCelebrationProfile (the person) and adminCelebrationFields (super admins) return it.
 *   - A 29 February birthday falls on 28 February in a common year.
 *   - HRMS phase 2 (plan 2 D9; spec C9): while People (HR) is on, the date of birth is part of the
 *     HR profile and changes only through a PROFILE_SENSITIVE request, so the self-edit refuses a
 *     CHANGED date (409 HR_FIELD_NEEDS_REQUEST). The opt-out still saves, and the stored date
 *     re-sent is no change (it is not written: an approved change landing meanwhile must not be
 *     overwritten with the old value).
 */
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { audit } from "./audit.service.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { todayKeyFor } from "./attendance-day-status.js";
import { attendanceOrLeaveOn } from "./leave-capacity.service.js";
import { addDaysKey } from "./leave-calc.js";
import { COUNTED_PEOPLE } from "./people-visibility.service.js";
import { isHrmsModuleOn } from "./hrms-settings.service.js";

export interface CelebrationItem {
  userId: string;
  name: string;
  avatarUrl: string | null;
  /** The person's job title (User.designation), only when set. Display-only, already shown to the
   *  whole workspace on the people list and org chart. */
  designation?: string;
  /** The person's department (User.department), only when set. Display-only, like the job title. */
  department?: string;
  /** GitHub login, only when set. Shown to the whole workspace on profile and celebration cards: it
   *  is a public handle. Only the login column is ever selected — never a token or any other field
   *  of an integration — and opted-out people are filtered out before this is built. */
  githubUsername?: string;
  kind: "BIRTHDAY" | "ANNIVERSARY";
  /** "MM-DD" — never a year. */
  monthDay: string;
  /** The day it falls on this week, "YYYY-MM-DD" (this week's year, not a birth year). */
  date: string;
  /** Anniversaries only, and only when >= 1. */
  years?: number;
}

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Pure: Monday..Sunday of the week holding `today`. */
export function weekOf(today: string): { from: string; to: string } {
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  const from = addDaysKey(today, -((dow + 6) % 7));
  return { from, to: addDaysKey(from, 6) };
}

/** Pure: when "MM-DD" falls in year `y` (29 Feb → 28 Feb in a common year). */
function occurrence(monthDay: string, y: number): string {
  if (monthDay === "02-29" && !isLeap(y)) return `${y}-02-28`;
  return `${y}-${monthDay}`;
}

/** The person's part of an item: job title and GitHub login only when set (trimmed). */
function personBase(p: { id: string; name: string; avatarUrl?: string | null; designation?: string | null; department?: string | null; githubUsername?: string | null }) {
  const title = p.designation?.trim();
  const dept = p.department?.trim();
  const login = p.githubUsername?.trim();
  return {
    userId: p.id,
    name: p.name,
    avatarUrl: p.avatarUrl ?? null,
    ...(title ? { designation: title } : {}),
    ...(dept ? { department: dept } : {}),
    ...(login ? { githubUsername: login } : {})
  };
}

/** Pure: the celebrations falling in [from, to] (a week may straddle New Year). */
export function celebrationsInRange(
  people: ReadonlyArray<{ id: string; name: string; avatarUrl?: string | null; designation?: string | null; department?: string | null; githubUsername?: string | null; dateOfBirth?: Date | null; joinDate?: Date | null; celebrationsOptOut?: boolean }>,
  from: string,
  to: string
): CelebrationItem[] {
  const years = [...new Set([Number(from.slice(0, 4)), Number(to.slice(0, 4))])];
  const out: CelebrationItem[] = [];
  // Each occurrence of "MM-DD" inside [from, to] (two candidate years when the week crosses New Year).
  const hits = (day: Date) => {
    const key = toKey(day);
    return years.map((y) => ({ y, date: occurrence(key.slice(5), y), md: key.slice(5), since: Number(key.slice(0, 4)) })).filter((h) => h.date >= from && h.date <= to);
  };
  for (const p of people.filter((x) => !x.celebrationsOptOut)) {
    const base = personBase(p);
    for (const h of p.dateOfBirth ? hits(p.dateOfBirth) : []) out.push({ ...base, kind: "BIRTHDAY", monthDay: h.md, date: h.date });
    for (const h of p.joinDate ? hits(p.joinDate) : []) {
      if (h.y - h.since >= 1) out.push({ ...base, kind: "ANNIVERSARY", monthDay: h.md, date: h.date, years: h.y - h.since });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

export async function isCelebrationsOn(): Promise<boolean> {
  if (!(await attendanceOrLeaveOn())) return false;
  return Boolean((await getAttendanceSettings())?.celebrationsEnabled);
}

/**
 * Who `actor` may see on the strip and the Celebrations page: everyone counted in the workspace
 * (V28: celebrations are open to the whole workspace, not scoped like the team view). The actor is
 * kept in the signature so every caller still states whose view it is, and so a future scope has
 * one place to land. Opt-outs are filtered by the callers.
 */
export function visibleWhere(_actor: { id: string; role: string }) {
  return { ...COUNTED_PEOPLE };
}

/** V28: how far "Coming up" reaches past today. */
export const UPCOMING_DAYS = 30;

export type CelebrationRange = "week" | "upcoming";

/** Pure: the window a range covers. "upcoming" = this week (Monday) through today + 30 days. */
export function rangeFor(today: string, range: CelebrationRange): { from: string; to: string; weekFrom: string; weekTo: string } {
  const week = weekOf(today);
  if (range === "week") return { from: week.from, to: week.to, weekFrom: week.from, weekTo: week.to };
  const horizon = addDaysKey(today, UPCOMING_DAYS);
  return { from: week.from, to: horizon > week.to ? horizon : week.to, weekFrom: week.from, weekTo: week.to };
}

export type CelebrationSection = "TODAY" | "THIS_WEEK" | "COMING_UP";

/** Pure: which part of the page an occasion belongs to. */
export function sectionFor(date: string, today: string, weekTo: string): CelebrationSection {
  if (date === today) return "TODAY";
  return date <= weekTo ? "THIS_WEEK" : "COMING_UP";
}

/**
 * The strip (`range` "week", Monday to Sunday) or the Celebrations page's window ("upcoming", this
 * week through the next 30 days). { enabled:false } while off, so the web hides it without an error.
 */
export async function listCelebrations(actor: { id: string; role: string }, now = new Date(), range: CelebrationRange = "week") {
  if (!(await isCelebrationsOn())) return { enabled: false as const, from: null, to: null, items: [] as CelebrationItem[] };
  const today = todayKeyFor(now, null, serverTimezone);
  const { from, to, weekFrom, weekTo } = rangeFor(today, range);
  const people = await findCelebrants(actor);
  return { enabled: true as const, from, to, today, weekFrom, weekTo, items: celebrationsInRange(people, from, to) };
}

/** The ONE query behind the strip, the page and the month calendar: same visibility function, same
 *  opt-out filter, same field list. dateOfBirth is read to find the day; only "MM-DD" leaves. */
function findCelebrants(actor: { id: string; role: string }) {
  return prisma.user.findMany({
    where: { AND: [visibleWhere(actor), { celebrationsOptOut: false }, { OR: [{ dateOfBirth: { not: null } }, { joinDate: { not: null } }] }] },
    select: { id: true, name: true, avatarUrl: true, designation: true, department: true, githubUsername: true, dateOfBirth: true, joinDate: true, celebrationsOptOut: true },
    take: 5000
  });
}

/** How far the calendar may browse from the current month, either way. */
export const CALENDAR_MONTHS = 12;

/** "YYYY-MM", a real month. */
export const calendarMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM");

/** Pure: first and last day of "YYYY-MM". */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  return { from: `${month}-01`, to: toKey(new Date(Date.UTC(y, m, 0))) };
}

/** Pure: whether `month` is within CALENDAR_MONTHS of the month holding `today`. */
export function monthInWindow(month: string, today: string): boolean {
  const idx = (k: string) => Number(k.slice(0, 4)) * 12 + Number(k.slice(5, 7)) - 1;
  return Math.abs(idx(month) - idx(today)) <= CALENDAR_MONTHS;
}

/**
 * The calendar's month (GET /attendance/celebrations/month): the same items listCelebrations builds
 * for that month's days, nothing generated. Invalid or out-of-window months are a 422.
 */
export async function listCelebrationsMonth(actor: { id: string; role: string }, month: string, now = new Date()) {
  const parsed = calendarMonth.safeParse(month);
  if (!parsed.success) throw new AppError(422, "Use a month as YYYY-MM.");
  const today = todayKeyFor(now, null, serverTimezone);
  if (!monthInWindow(month, today)) throw new AppError(422, `Choose a month within ${CALENDAR_MONTHS} months of today.`);
  if (!(await isCelebrationsOn())) return { enabled: false as const, from: null, to: null, items: [] as CelebrationItem[] };
  const { from, to } = monthRange(month);
  const { from: weekFrom, to: weekTo } = weekOf(today);
  const people = await findCelebrants(actor);
  return { enabled: true as const, from, to, today, weekFrom, weekTo, items: celebrationsInRange(people, from, to) };
}

/* ------------------------------------------------------------------ *
 * The person's own fields (Profile)
 * ------------------------------------------------------------------ */

const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && toKey(d) === s && s >= "1900-01-01";
  }, "Not a real date");

export const myCelebrationsBody = z
  .object({
    dateOfBirth: isoDay.nullable().optional(),
    celebrationsOptOut: z.boolean().optional()
  })
  .strict();

export async function getMyCelebrationProfile(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { dateOfBirth: true, joinDate: true, celebrationsOptOut: true } });
  if (!u) throw new AppError(404, "User not found");
  return { enabled: await isCelebrationsOn(), dateOfBirth: u.dateOfBirth ? toKey(u.dateOfBirth) : null, joinDate: u.joinDate ? toKey(u.joinDate) : null, celebrationsOptOut: u.celebrationsOptOut };
}

/** "YYYY-MM-DD" of a stored or parsed date, or null: compares a date of birth by its day. */
const dayKeyOrNull = (d: Date | null | undefined): string | null => (d ? toKey(d) : null);

export async function updateMyCelebrationProfile(userId: string, body: z.infer<typeof myCelebrationsBody>, now = new Date()) {
  const data: { dateOfBirth?: Date | null; celebrationsOptOut?: boolean } = {};
  if (body.dateOfBirth !== undefined) {
    if (body.dateOfBirth && body.dateOfBirth > todayKeyFor(now, null, serverTimezone)) throw new AppError(422, "A birthday cannot be in the future.");
    data.dateOfBirth = body.dateOfBirth ? new Date(`${body.dateOfBirth}T00:00:00Z`) : null;
  }
  if (body.celebrationsOptOut !== undefined) data.celebrationsOptOut = body.celebrationsOptOut;
  if (Object.keys(data).length === 0) throw new AppError(422, "Nothing to change.");
  // D9: read the switch once, and only when a date of birth was sent.
  if (data.dateOfBirth !== undefined && (await isHrmsModuleOn("core"))) {
    const stored = await prisma.user.findUnique({ where: { id: userId }, select: { dateOfBirth: true } });
    if (dayKeyOrNull(stored?.dateOfBirth) !== dayKeyOrNull(data.dateOfBirth)) {
      throw new AppError(409, "Your date of birth is part of your HR profile. Change it from My HR profile, where HR approves it.", {
        code: "HR_FIELD_NEEDS_REQUEST"
      });
    }
    delete data.dateOfBirth;
    if (Object.keys(data).length === 0) return getMyCelebrationProfile(userId);
  }
  await prisma.user.update({ where: { id: userId }, data, select: { id: true } });
  // Never the date in the audit row: it is read far more widely than a profile.
  await audit(userId, "user.celebrations_updated", "User", userId, { dateOfBirthSet: data.dateOfBirth === undefined ? undefined : Boolean(data.dateOfBirth), celebrationsOptOut: data.celebrationsOptOut });
  return getMyCelebrationProfile(userId);
}

/** Admin edit dialog: join date for admins; the full birthday only for a super admin. */
export async function adminCelebrationFields(targetId: string, actorRole: string) {
  const u = await prisma.user.findUnique({ where: { id: targetId }, select: { joinDate: true, celebrationsOptOut: true, ...(actorRole === "SUPER_ADMIN" ? { dateOfBirth: true } : {}) } });
  if (!u) throw new AppError(404, "User not found");
  const dob = (u as { dateOfBirth?: Date | null }).dateOfBirth;
  return { joinDate: u.joinDate ? toKey(u.joinDate) : null, celebrationsOptOut: u.celebrationsOptOut, ...(actorRole === "SUPER_ADMIN" ? { dateOfBirth: dob ? toKey(dob) : null } : {}) };
}

export const joinDateSchema = isoDay.nullable().optional();
