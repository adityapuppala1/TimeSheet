/**
 * GET /attendance/celebrations/my-day: the person's own birthday or work anniversary today, and the holiday of their own calendar, for the phone Home.
 * Same rules as the Celebrations page (switch, opt-out, counted people, day and month only, 29 February, the server's today).
 * Nothing about anybody else leaves, and no AI call is made: the words are the stored note, or a template.
 *
 * TWO "TODAYS", on purpose. An own day follows the SERVER's time zone, like the Celebrations page and its wishes, so the person and their
 * colleagues see it on the same date. A holiday follows the PERSON's own time zone, like their punches and leave, because it is a day of
 * their calendar. Far from the server's zone the two can start some hours apart; `date` is the own day's.
 */
import type { MyDay, MyDayOccasion } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { tenantContext } from "../config/tenant-context.js";
import { errorCodeOf } from "../utils/error-code.js";
import { todayKeyFor } from "./attendance-day-status.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { safeFirstName, templateCopy } from "./celebration-messages.js";
import { celebrationsInRange, isCelebrationsOn, visibleWhere, type CelebrationItem } from "./celebrations.service.js";
import { hasModule } from "./module-access.service.js";
import { assignLooks, greetingLine, seedOf, type Look } from "./my-day-design.js";
import { holidayMomentFor } from "./welcome-moments/designs.js";

type Actor = { id: string; role: string; deniedModules?: readonly string[] };

const SELECT = { id: true, name: true, dateOfBirth: true, joinDate: true, celebrationsOptOut: true } as const;

/**
 * Every stored date that is celebrated on `today`: its day and month in each year since 1900, and 29 February on the 28th of a common
 * year. A list of dates needs no function of the database, so it is the same on MySQL and MariaDB.
 */
export function datesCelebratedOn(today: string): Date[] {
  const year = Number(today.slice(0, 4));
  const isLeap = (y: number) => new Date(Date.UTC(y, 1, 29)).getUTCMonth() === 1;
  const days = today.slice(5) === "02-28" && !isLeap(year) ? ["02-28", "02-29"] : [today.slice(5)];
  const years = Array.from({ length: year - 1899 }, (_, i) => 1900 + i);
  return years.flatMap((y) => days.filter((d) => d !== "02-29" || isLeap(y)).map((d) => new Date(`${y}-${d}T00:00:00Z`)));
}

/** Everybody who celebrates on `today` and may be named; services/company-news/ asks the same. Oldest account first, birthday before anniversary: the order the looks are handed out in. */
export async function celebrantsOf(actor: Actor, today: string): Promise<CelebrationItem[]> {
  // Only the people of this day, and all of them: a limit would leave out somebody, and with them the look they get.
  const day = { in: datesCelebratedOn(today) };
  const people = await prisma.user.findMany({
    where: { AND: [visibleWhere(actor), { celebrationsOptOut: false }, { OR: [{ dateOfBirth: day }, { joinDate: day }] }] },
    select: SELECT,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }]
  });
  return people.flatMap((p) => celebrationsInRange([p], today, today).sort((a, b) => b.kind.localeCompare(a.kind)));
}

async function occasionFor(item: CelebrationItem, look: Look): Promise<MyDayOccasion> {
  const day = new Date(`${item.date}T00:00:00Z`);
  const [stored, wishCount] = await Promise.all([
    prisma.celebrationMessage.findFirst({ where: { userId: item.userId, kind: item.kind, date: day }, select: { short: true, special: true } }),
    prisma.celebrationWish.count({ where: { celebrantId: item.userId, kind: item.kind, date: day } })
  ]);
  const firstName = safeFirstName(item.name);
  const fallback = () => templateCopy(item.kind, firstName, item.years, () => seedOf(item.userId, item.kind, item.date) / 2 ** 32);
  const note = stored?.special || stored?.short || fallback().special;
  return { kind: item.kind, design: look.design, variation: look.variation, ...(item.years ? { years: item.years } : {}), line: greetingLine(note, firstName), note, wishCount };
}

async function ownOccasions(actor: Actor, date: string): Promise<MyDayOccasion[]> {
  // The route is open to every role, for the holiday: a role without Celebrations gets nothing of it here.
  if (!hasModule(actor, "celebrations")) return [];
  if (!(await isCelebrationsOn()) || !(await getAttendanceSettings()).ownDayWelcomeEnabled) return [];
  // One row first: on every other day of the year the rest of the workspace is not read.
  const me = await prisma.user.findFirst({ where: { AND: [visibleWhere(actor), { id: actor.id }, { celebrationsOptOut: false }] }, select: SELECT });
  if (!me || celebrationsInRange([me], date, date).length === 0) return [];
  const all = await celebrantsOf(actor, date);
  const looks = assignLooks(all, tenantContext.getStore()?.orgId ?? "", date);
  const mine = all.map((item, i) => ({ item, look: looks[i] })).filter((x) => x.item.userId === actor.id);
  return Promise.all(mine.map((x) => occasionFor(x.item, x.look)));
}

/** One part that fails is left out and logged; the other still shows. */
async function partOf<T>(what: string, part: Promise<T>, without: T): Promise<T> {
  try {
    return await part;
  } catch (error) {
    console.error(`[my-day] ${what} could not be read: ${errorCodeOf(error)}`);
    return without;
  }
}

/** The two are separate: a holiday shows without Celebrations, and to somebody who opted out of them. */
export async function getMyDay(actor: Actor, now = new Date()): Promise<MyDay> {
  const date = todayKeyFor(now, null, serverTimezone);
  const [own, holiday] = await Promise.all([partOf("own day", ownOccasions(actor, date), []), partOf("holiday", holidayMomentFor(actor.id, now), null)]);
  return { date, own, holiday };
}
