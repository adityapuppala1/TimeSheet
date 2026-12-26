/**
 * Who worked here on a day, who joined and who left (programme phase 9 D5): one read of days and groups, folded in memory. The people of
 * phase 8's exit numbers (hr-exit-work/numbers.ts): a completed exit's last day, else the last day noted on an ended account.
 * Somebody without a joining date counts today and on no past day.
 */
import { hrOrgTextKey } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { EMPLOYEE_WHERE } from "../people-visibility.service.js";

const ACTIVE = { status: "ACTIVE", deletedAt: null };
const keyOf = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

export interface InsightPerson {
  active: boolean;
  joined: string | null;
  /** Their last day. "UNKNOWN": the account ended and nobody noted when. */
  left: string | null;
  /** The day they count as a leaver. */
  leaving: string | null;
  department: string | null;
  siteId: string | null;
  employmentType: string | null;
}
const UNKNOWN = "UNKNOWN";

/** Every employee, ended ones included, with the columns every count here and in phase 8's attrition needs. */
export const loadInsightUsers = () =>
  prisma.user.findMany({
    where: EMPLOYEE_WHERE,
    select: { id: true, status: true, deletedAt: true, joinDate: true, createdAt: true, lastWorkingDate: true, department: true, siteId: true, employmentType: true, managerId: true }
  });
/** Exits with a last day: completed ones, and accepted ones that are still to come. The earliest first. */
export const loadInsightExits = () =>
  prisma.hrExit.findMany({
    where: { status: { in: ["COMPLETED", "ACCEPTED"] }, lastWorkingDate: { not: null } },
    orderBy: { lastWorkingDate: "asc" },
    select: { id: true, userId: true, type: true, status: true, lastWorkingDate: true, interviewAt: true, erasedAt: true }
  });
/** The exits of the people counted here: the exit of somebody who is no longer an employee is in no figure. */
export function exitsOfUsers(exits: InsightExits, users: InsightUsers): InsightExits {
  const counted = new Set(users.map((u) => u.id));
  return exits.filter((e) => counted.has(e.userId));
}
export type InsightUsers = Awaited<ReturnType<typeof loadInsightUsers>>;
export type InsightExits = Awaited<ReturnType<typeof loadInsightExits>>;
export const completedExits = (exits: InsightExits): InsightExits => exits.filter((e) => e.status === "COMPLETED");
/** Accepted, with a last day in these days. */
export const leavingIn = (exits: InsightExits, from: string, to: string): number => exits.filter((e) => e.status === "ACCEPTED" && keyOf(e.lastWorkingDate)! >= from && keyOf(e.lastWorkingDate)! <= to).length;
export const isActiveUser = (u: { status: string; deletedAt: Date | null }): boolean => u.status === ACTIVE.status && u.deletedAt === null;

export async function loadInsightPeople(): Promise<InsightPerson[]> {
  const [users, exits] = await Promise.all([loadInsightUsers(), loadInsightExits()]);
  return insightPeopleOf(users, exits);
}

export function insightPeopleOf(users: InsightUsers, all: InsightExits): InsightPerson[] {
  const exits = completedExits(all);
  const lastExit = new Map(exits.map((e) => [e.userId, e.lastWorkingDate]));
  return users.map((u) => {
    const active = isActiveUser(u);
    const exitDay = keyOf(lastExit.get(u.id) ?? null);
    const noted = active ? null : keyOf(u.lastWorkingDate);
    return {
      active,
      joined: keyOf(u.joinDate),
      left: active ? null : (exitDay ?? noted ?? keyOf(u.deletedAt) ?? UNKNOWN),
      leaving: exitDay ?? noted,
      department: u.department,
      siteId: u.siteId,
      employmentType: u.employmentType
    };
  });
}

/** `today` asks who works here now, joining date or not. */
export function headcountAt(people: readonly InsightPerson[], day: string, today: string): number {
  if (day >= today) return people.filter((p) => p.active).length;
  return people.filter((p) => p.joined !== null && p.joined <= day && (p.left === null || (p.left !== UNKNOWN && p.left >= day))).length;
}
/** Joined in these days, up to today. */
export const joinedIn = (people: readonly InsightPerson[], from: string, to: string, today: string): number => people.filter((p) => p.joined !== null && p.joined >= from && p.joined <= to && p.joined <= today).length;
export const leftIn = (people: readonly InsightPerson[], from: string, to: string): number => people.filter((p) => p.leaving !== null && p.leaving >= from && p.leaving <= to).length;
export const withoutJoinDate = (people: readonly InsightPerson[]): boolean => people.some((p) => p.active && p.joined === null);

export interface InsightMonth {
  /** "2026-12". */
  month: string;
  from: string;
  to: string;
}
const lastDayOf = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
const nextMonth = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 7);

/** The months of a range, cut to it, none after today. */
export function monthsOf(from: string, to: string, today: string): InsightMonth[] {
  const end = to < today ? to : today;
  const out: InsightMonth[] = [];
  for (let month = from.slice(0, 7); month <= end.slice(0, 7); month = nextMonth(month)) {
    const last = lastDayOf(month);
    out.push({ month, from: month === from.slice(0, 7) ? from : `${month}-01`, to: last < to ? last : to });
  }
  return out;
}

export interface MonthCounts {
  month: string;
  people: number;
  joined: number;
  left: number;
}
export const monthCounts = (people: readonly InsightPerson[], months: readonly InsightMonth[], today: string): MonthCounts[] =>
  months.map((m) => ({ month: m.month, people: headcountAt(people, m.to, today), joined: joinedIn(people, m.from, m.to, today), left: leftIn(people, m.from, m.to) }));

export interface InsightGroup {
  /** The department's id, or its text when it belongs to no department. */
  id: string;
  name: string;
}
export const NO_DEPARTMENT: InsightGroup = { id: "", name: "No department" };

/** A person's department text to the department that owns it: the way positions and the headcount plan count (D4). */
export async function loadDepartmentOf(): Promise<(text: string | null) => InsightGroup> {
  const [texts, departments] = await Promise.all([
    prisma.hrOrgText.findMany({ where: { kind: "DEPARTMENT" }, select: { textKey: true, targetId: true } }),
    prisma.hrDepartment.findMany({ select: { id: true, name: true } })
  ]);
  const byId = new Map(departments.map((d) => [d.id, d]));
  const byKey = new Map(texts.map((t) => [hrOrgTextKey(t.textKey), byId.get(t.targetId)]));
  return (text) => {
    const key = hrOrgTextKey(text);
    if (key === "") return NO_DEPARTMENT;
    return byKey.get(key) ?? { id: `text:${key}`, name: text!.trim() };
  };
}
