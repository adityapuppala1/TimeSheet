/**
 * The leave of a payroll month (payroll-export.service.ts): which days are on leave, what each request debited in the month, by type, paid
 * and unpaid.
 *
 * TWO WAYS TO COUNT. Without a published roster a request's days are the person's working days (shift-aware) plus what the sandwich rule
 * debited, worked out from the stored total. Where a roster decides one of its days, now or when it was asked for, the days stored with the
 * request count instead (leave-counted-days.ts), so that the month pays exactly what the balance was debited, whatever was published since.
 */
import type { RosterRead } from "./attendance-roster/published-days.js";
import { rosterWorksInRange, type RosterWorks } from "./attendance-shift.service.js";
import { dayPortions, isWorkday, mergePortions, portionFraction, sandwichedDays, type DayRules, type LeaveHalf } from "./leave-calc.js";
import { countedPortion, countingOf, leaveDayVerdicts, parseCountedDays, rebuiltDays, sumPortions, type LeaveCounting, type LeaveDayVerdict } from "./leave-counted-days.js";

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface LeaveRow {
  userId: string;
  startDate: Date;
  endDate: Date;
  startHalf: LeaveHalf;
  endHalf: LeaveHalf;
  days?: unknown;
  countedDays?: unknown;
  leaveType: { code: string; isPaid: boolean; sandwichRule?: boolean; countCalendarDays?: boolean };
}

export const spanOf = (r: Pick<LeaveRow, "startDate" | "endDate" | "startHalf" | "endHalf">) => ({ startDate: toKey(r.startDate), endDate: toKey(r.endDate), startHalf: r.startHalf, endHalf: r.endHalf });

/** How a sandwich debit was worked out when the request was made: the WORKSPACE working days, and the roster where it said something. */
type SandwichRules = Pick<DayRules, "workingDays" | "worksOn" | "isHoliday">;

type CountedLeave = { row: LeaveRow; counting: LeaveCounting };

export interface MonthLeave {
  /** Approved leave of (person, day) inside the month: the first type's code and the merged half. */
  leaveDay: (userId: string, dateKey: string) => { type: string; half: LeaveHalf } | null;
  /** The days whose working or not is settled by a stored request, keyed `${userId}|${day}`. Empty without a roster. */
  verdicts: ReadonlyMap<string, LeaveDayVerdict>;
  /** What a published roster says, also on the days of these requests outside the month. */
  rosterWorks: RosterWorks;
  of: (userId: string) => readonly CountedLeave[];
}

/** What a published roster says of the days of these leaves, also outside the month. */
async function rosterOfLeaves(leaves: readonly LeaveRow[], read: RosterRead): Promise<RosterWorks> {
  if (leaves.length === 0) return () => null;
  const starts = leaves.map((l) => toKey(l.startDate)).sort((a, b) => a.localeCompare(b));
  const ends = leaves.map((l) => toKey(l.endDate)).sort((a, b) => a.localeCompare(b));
  return rosterWorksInRange([...new Set(leaves.map((l) => l.userId))], starts[0], ends.at(-1)!, read);
}

/** The workspace's week and each person's holidays, for a request from before its days were stored. */
export interface PlainDays {
  workingDays: readonly number[];
  isHoliday: (userId: string, dateKey: string) => boolean;
}

const rebuiltOf = (row: LeaveRow, plain: PlainDays) =>
  rebuiltDays(spanOf(row), Number(row.days), {
    workingDays: plain.workingDays,
    isHoliday: (d) => plain.isHoliday(row.userId, d),
    sandwich: row.leaveType.sandwichRule,
    calendarDays: row.leaveType.countCalendarDays
  });

export async function loadMonthLeave(rows: readonly LeaveRow[], from: string, to: string, plain: PlainDays, read: RosterRead): Promise<MonthLeave> {
  const rosterWorks = await rosterOfLeaves(rows, read);
  const byPerson = new Map<string, CountedLeave[]>();
  const stored = rows.map((row) => {
    const leave = { userId: row.userId, span: spanOf(row), counted: parseCountedDays(row.countedDays) ?? rebuiltOf(row, plain) };
    const counting = countingOf(leave, (d) => rosterWorks(row.userId, d) !== null);
    byPerson.set(row.userId, [...(byPerson.get(row.userId) ?? []), { row, counting }]);
    return { row, leave, counting };
  });
  const map = new Map<string, { type: string; half: LeaveHalf }>();
  for (const { row, leave, counting } of stored) {
    for (const [d, half] of dayPortions(leave.span)) {
      const own = d < from || d > to ? null : countedPortion(counting, d, half);
      if (own === null) continue;
      const key = `${row.userId}|${d}`;
      const prior = map.get(key);
      map.set(key, { type: prior?.type ?? row.leaveType.code, half: mergePortions(prior?.half, own) });
    }
  }
  return {
    leaveDay: (userId, d) => map.get(`${userId}|${d}`) ?? null,
    verdicts: leaveDayVerdicts(stored),
    rosterWorks,
    of: (userId) => byPerson.get(userId) ?? []
  };
}

/**
 * Weekends / holidays a request DEBITED by the sandwich rule that fall in [from, to]. The stored
 * day count is the truth: whatever it holds above the span's working days was sandwiched (so a type
 * whose rule was switched off later still pays what it debited). Inside the month that surplus is
 * the answer; a straddling request counts its in-month enclosed days, capped by the surplus.
 */
function sandwichUnder(l: LeaveRow, from: string, to: string, rules: SandwichRules): number {
  const leaveSpan = spanOf(l);
  const working = [...dayPortions(leaveSpan)].filter(([d]) => isWorkday(d, rules) && !rules.isHoliday(d)).reduce((sum, [, half]) => sum + portionFraction(half), 0);
  const stored = Number(l.days);
  // An enclosed day is a whole day, and only a day the rule could have enclosed counts.
  const enclosed = sandwichedDays(leaveSpan, { ...rules, sandwich: true });
  const surplus = Number.isFinite(stored) ? Math.min(Math.floor(r2(stored - working)), enclosed.length) : 0;
  if (surplus <= 0) return 0;
  if (leaveSpan.startDate >= from && leaveSpan.endDate <= to) return surplus;
  return Math.min(surplus, enclosed.filter((d) => d >= from && d <= to).length);
}

/**
 * A request without stored days: which roster stood when it was counted is not known. A type with the
 * sandwich rule goes by the roster of now. Without the rule, a day off rostered later would look like an enclosed day, and a rostered
 * Saturday counted as a day of work like a surplus: so both ways have to find it.
 */
function sandwichInRange(l: LeaveRow, from: string, to: string, rules: SandwichRules): number {
  const rostered = sandwichUnder(l, from, to, rules);
  return l.leaveType.sandwichRule ? rostered : Math.min(rostered, sandwichUnder(l, from, to, { ...rules, worksOn: undefined }));
}

export interface MonthDays {
  from: string;
  to: string;
  /** The day bucket's working days. */
  counted: (dateKey: string) => boolean;
  /** Before joining, or after a leaver's last day: not payable already, so never deducted a second time. */
  notEmployed: (dateKey: string) => boolean;
}

/** One request inside the month: its days in the day buckets, and what it debited beside them. */
function debitOf({ row, counting }: CountedLeave, month: MonthDays, rules: SandwichRules): { inBuckets: number; beside: number } {
  const span = spanOf(row);
  const mine = (d: string) => d >= month.from && d <= month.to;
  const extra = () => sumPortions(span, counting.extra!.filter((d) => mine(d) && !month.notEmployed(d)));
  if (counting.days === null) {
    const days = [...dayPortions(span).keys()].filter((d) => mine(d) && month.counted(d));
    return { inBuckets: sumPortions(span, days), beside: counting.extra === null ? sandwichInRange(row, month.from, month.to, rules) : extra() };
  }
  const days = [...counting.days].filter((d) => mine(d) && !month.notEmployed(d));
  // Debited, and a holiday by now: in the holiday bucket, so it is counted beside, as for a request without a roster.
  const moved = days.filter((d) => !month.counted(d));
  return { inBuckets: sumPortions(span, days.filter((d) => month.counted(d))), beside: sumPortions(span, moved) + extra() };
}

/**
 * One person's approved leave inside the month: by type (the person's working days plus debited sandwich days), and paid / unpaid. The
 * type columns less `sandwich` add up to leaveDays exactly.
 */
export function leaveTotals(leaves: readonly CountedLeave[], month: MonthDays, rules: SandwichRules) {
  const byType: Record<string, number> = {};
  let paid = 0;
  let unpaid = 0;
  let sandwich = 0;
  for (const leave of leaves) {
    const { code, isPaid } = leave.row.leaveType;
    const { inBuckets, beside } = debitOf(leave, month, rules);
    sandwich += beside;
    const days = inBuckets + beside;
    if (days === 0) continue;
    byType[code] = r2((byType[code] ?? 0) + days);
    if (isPaid) paid += days;
    else unpaid += days;
  }
  return { byType, paid, unpaid, sandwich: r2(sandwich) };
}
