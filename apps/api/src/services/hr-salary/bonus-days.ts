/**
 * The days worked in the accounting year of a statutory bonus: what the locked attendance months say, where that is not enough, and what
 * people have decided instead. Attendance comes first wherever it settles the question. Then a decision about one person counts, and then
 * the one for everybody about the months in which attendance was switched off.
 */
import { createHash } from "node:crypto";
import type { HrSalaryBonusDays, HrSalaryBonusDecisions } from "@timesheet/shared";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import type { LockedMonth } from "./gather.js";

/** Of one person, over the months they are in. */
export interface Attendance {
  months: Set<string>;
  /** At work and on paid leave. */
  recorded: number;
  /** Paid working days without a record, from when attendance was switched off. */
  untracked: number;
  /** Paid all the same while attendance was on: "absent is unpaid" is off by default. */
  absentPaid: number;
  /** Weekly offs and holidays with a record of work. Whether they count is a question for a payroll professional. */
  daysOff: number;
}
const NO_DAYS: Attendance = { months: new Set(), recorded: 0, untracked: 0, absentPaid: 0, daysOff: 0 };

/** A day without a punch that is paid all the same is no proof that nobody worked. Such days are counted apart. */
export function addDays(all: Map<string, Attendance>, month: string, { report }: Pick<LockedMonth, "report">): void {
  for (const row of report.rows) {
    const was = all.get(row.userId) ?? NO_DAYS;
    all.set(row.userId, {
      months: new Set([...was.months, month]),
      recorded: was.recorded + row.present + row.paidLeave,
      untracked: was.untracked + row.untracked,
      absentPaid: was.absentPaid + (report.rules.absentIsUnpaid ? 0 : row.absent),
      daysOff: was.daysOff + row.workedOnDayOff
    });
  }
}

type DaysDecision = NonNullable<HrSalaryBonusDecisions["people"][number]["days"]>;
/** What is known about the days of one person before anybody decides. */
export interface DaysStanding {
  /** For the screen, without what is not there. */
  told: Omit<HrSalaryBonusDays, "decided">;
  /** Attendance settles it: enough days, or too few whatever the open ones were. */
  settled: boolean;
  /** More days than these can't have been worked. */
  most: number;
  /** With the days from when attendance was switched off, where those are enough by themselves. */
  withUntracked: number | null;
}
const daysIn = (month: string): number => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
/** `paidMonths`: with wages of their own. One of them that no locked attendance has this person in leaves the days open, unless the others are enough. */
export function standingOfDays(attendance: Attendance | undefined, paidMonths: readonly string[], asked: number): DaysStanding {
  const { months, recorded, untracked, absentPaid, daysOff } = attendance ?? NO_DAYS;
  const withoutRecord = untracked + absentPaid;
  const missing = paidMonths.filter((m) => !months.has(m)).sort((a, b) => a.localeCompare(b));
  const known = recorded + withoutRecord + daysOff;
  const settled = recorded >= asked || (missing.length === 0 && known < asked);
  return {
    told: { recorded, withoutRecord, ...(daysOff > 0 ? { workedOnDayOff: daysOff } : {}), ...(missing.length > 0 ? { missingMonths: missing } : {}) },
    settled,
    most: known + missing.reduce((t, m) => t + daysIn(m), 0),
    withUntracked: !settled && recorded + untracked >= asked ? recorded + untracked : null
  };
}

/** What the decision for everybody rests on. The names don't come out of it, and the same facts give the same mark. */
export const markOfUntracked = (all: ReadonlyArray<{ userId: string; recorded: number; worked: number }>): string =>
  createHash("sha256").update(JSON.stringify(all.map((p) => [p.userId, p.recorded, p.worked]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))))).digest("hex");

const dayCount = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
/** Joined as people say it: "a", "a and b", "a, b and c". */
const inWords = (parts: readonly string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);
function whyOpen({ told }: DaysStanding, asked: number): string {
  const { recorded, withoutRecord, workedOnDayOff = 0, missingMonths = [] } = told;
  const parts = [`${dayCount(recorded)} at work or on paid leave`];
  if (withoutRecord > 0) parts.push(`${dayCount(withoutRecord)} that ${withoutRecord === 1 ? "was" : "were"} paid without any record`);
  if (workedOnDayOff > 0) parts.push(`${dayCount(workedOnDayOff)} of work on weekly offs or holidays`);
  const counts = `Attendance records ${inWords(parts)}.`;
  const those = missingMonths.length === 1 ? "that month" : "those months";
  const absent = missingMonths.length > 0 ? ` This person was paid for ${inWords(missingMonths.map(payrollMonthLabel))} and is not in the locked attendance of ${those}.` : "";
  return `${counts}${absent} The bonus asks for ${asked}, so a person has to decide the days worked.`;
}
/** Decisions from before these were kept hold what they have. */
const sameFacts = (decided: DaysDecision, told: DaysStanding["told"]): boolean =>
  decided.recorded === told.recorded && (decided.withoutRecord === undefined || (decided.withoutRecord === told.withoutRecord && (decided.workedOnDayOff ?? 0) === (told.workedOnDayOff ?? 0)));
const recordOf = (d: Pick<HrSalaryBonusDays, "recorded" | "withoutRecord"> & { workedOnDayOff?: number }) => `${dayCount(d.recorded)}, ${d.withoutRecord} without a record and ${d.workedOnDayOff ?? 0} worked on days off`;
function whyAgain(decided: DaysDecision, { told, most }: DaysStanding): string | null {
  if (!sameFacts(decided, told)) {
    const [was, now] = decided.withoutRecord === undefined ? [dayCount(decided.recorded), String(told.recorded)] : [recordOf({ ...decided, withoutRecord: decided.withoutRecord }), recordOf(told)];
    return `Attendance recorded ${was} when the days worked were decided, and records ${now} now. A person has to decide them again.`;
  }
  return decided.worked > most ? `${dayCount(decided.worked)} were decided, and no more than ${most} can have been worked. A person has to decide them again.` : null;
}

export interface DaysResult {
  worked: number;
  told?: HrSalaryBonusDays;
  /** Why a person has to decide. */
  unknown: string | null;
}
/** `everybody`: whether the days from when attendance was switched off count by a decision, and whether it still rests on the same facts. */
export function daysWorked(standing: DaysStanding, asked: number, decided: DaysDecision | null, everybody: "NONE" | "HOLDS" | "CHANGED"): DaysResult {
  const { told, settled, withUntracked } = standing;
  const { recorded } = told;
  if (settled) return { worked: recorded, ...(decided ? { told: { ...told, decided: decided.worked, notUsed: true as const } } : {}), unknown: null };
  const open = (unknown: string): DaysResult => ({ worked: recorded, told: { ...told, decided: null }, unknown });
  if (decided) {
    const again = whyAgain(decided, standing);
    return again === null ? { worked: decided.worked, told: { ...told, decided: decided.worked }, unknown: null } : open(again);
  }
  if (withUntracked !== null && everybody === "HOLDS") return { worked: withUntracked, told: { ...told, decided: null, counted: withUntracked }, unknown: null };
  if (withUntracked !== null && everybody === "CHANGED") return open("The attendance or the pay that the decision for everybody rests on has changed since. A person has to decide it again.");
  return open(whyOpen(standing, asked));
}

/** Why days can't be decided for somebody. null: they can. */
export function daysProblem(name: string, standing: DaysStanding, decided: DaysDecision): string | null {
  if (standing.settled) return `Attendance settles the days worked of ${name} (${dayCount(standing.told.recorded)} at work or on paid leave). They can't be decided by a person.`;
  if (decided.withoutRecord === undefined || !sameFacts(decided, standing.told)) return `Attendance says something else about ${name} than when this was opened. Work the year out again and decide their days from that.`;
  return decided.worked > standing.most ? `${name} can't have worked ${dayCount(decided.worked)}: with every day that was paid or worked it is ${standing.most} at most.` : null;
}
