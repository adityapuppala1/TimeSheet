/** Who is told company news: every active employee who has started, with their own day and hour, and who is in whose team. One query for all of them. */
import type { Prisma } from "@prisma/client";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { zonedParts } from "../../utils/recipient-time.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

const PERSON = { id: true, name: true, managerId: true, timezone: true, joinDate: true, lastWorkingDate: true, holidayCalendarId: true } as const satisfies Prisma.UserSelect;
export interface NewsPerson {
  id: string;
  name: string;
  managerId: string | null;
  holidayCalendarId: string | null;
  timezone: string | null;
  /** YYYY-MM-DD */
  joined: string | null;
  /** Their own calendar day and hour now. */
  day: string;
  hour: number;
}

/** A workspace can expect people at 10 in the evening, or not at all: the news still comes in the morning. */
const EARLIEST = 7;
const LATEST = 11;
/** After this hour it is left for another day, or for ever: nobody is greeted at night because a server was down in the morning. */
const UNTIL = 18;
/** The hour it goes out, when the workspace's day begins, so that a push is not held back as outside working hours. */
export const morningHour = (expectedStartMinute: number | null | undefined): number => Math.min(LATEST, Math.max(EARLIEST, Math.ceil((expectedStartMinute ?? 600) / 60)));
export const isMorning = (person: Pick<NewsPerson, "hour">, from: number): boolean => person.hour >= from && person.hour < UNTIL;

const dayKey = (date: Date | null | undefined): string | null => date?.toISOString().slice(0, 10) ?? null;

/** Left out: who has a first day that has not come yet where they are, or a last day that is over while the account is still open. */
export async function loadNewsPeople(now: Date): Promise<NewsPerson[]> {
  const rows = await prisma.user.findMany({ where: ACTIVE_EMPLOYEE_WHERE, select: PERSON, orderBy: { id: "asc" } });
  return rows
    .map(({ joinDate, lastWorkingDate, ...person }) => {
      const { dateKey, hour } = zonedParts(now, person.timezone, serverTimezone);
      const told: NewsPerson = { ...person, joined: dayKey(joinDate), day: dateKey, hour };
      return { told, lastDay: dayKey(lastWorkingDate) };
    })
    .filter(({ told, lastDay }) => (told.joined === null || told.joined <= told.day) && (lastDay === null || lastDay >= told.day))
    .map(({ told }) => told);
}

/** Somebody's team: their manager, whoever has the same manager, and whoever reports to them. So two people are in each other's team, or neither is. */
export function teamsOf(people: readonly NewsPerson[]): (person: NewsPerson) => NewsPerson[] {
  const byId = new Map(people.map((p) => [p.id, p]));
  const reports = new Map<string, NewsPerson[]>();
  for (const p of people) {
    if (p.managerId === null) continue;
    const list = reports.get(p.managerId);
    if (list) list.push(p);
    else reports.set(p.managerId, [p]);
  }
  return (person) => {
    const manager = person.managerId === null ? undefined : byId.get(person.managerId);
    const peers = person.managerId === null ? [] : (reports.get(person.managerId) ?? []);
    const team = new Map([...(manager ? [manager] : []), ...peers, ...(reports.get(person.id) ?? [])].map((p) => [p.id, p]));
    team.delete(person.id);
    return [...team.values()];
  };
}
