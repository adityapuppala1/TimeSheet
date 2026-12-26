/**
 * The days a leave request was counted on when it was made (LeaveRequest.countedDays), and what they mean to a reader that counts leave again.
 *
 * WHY: the balance is debited the number counted then, and a roster can be published, changed or cleared over booked leave afterwards. Counted
 * again by today's roster, payroll would dock a rostered Saturday nobody debited, or pay a Monday off that was. So where a roster decides one
 * of the request's days now, or did when it was asked for, the stored days answer. Everywhere else nothing changes: an assigned shift, the
 * workspace week and a request from before the column (NULL) are counted as they always were.
 *
 * Pure. Used by payroll (payroll-leave.ts) and the absence score, which are not display only.
 */
import { dayPortions, isWorkday, portionFraction, sandwichedDays, type DayRules, type LeaveHalf, type LeaveSpan } from "./leave-calc.js";

export interface CountedDays {
  /** Counted as days of work, each with its portion of the span. */
  days: string[];
  /** Counted although nobody works then: enclosed by the sandwich rule, or a type that counts calendar days. */
  extra: string[];
  /** The days a published roster decided when the request was made. */
  roster: string[];
}

/** The days behind countLeaveDays: their portions add up to exactly that number. */
export function countedDaysOf(span: LeaveSpan, rules: DayRules): CountedDays {
  const all = [...dayPortions(span).keys()];
  const days = all.filter((d) => isWorkday(d, rules) && !rules.isHoliday(d));
  const works = new Set(days);
  return {
    days,
    extra: rules.calendarDays ? all.filter((d) => !works.has(d)) : sandwichedDays(span, rules),
    roster: all.filter((d) => (rules.worksOn?.(d) ?? null) !== null)
  };
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const keysOf = (value: unknown): string[] | null => (Array.isArray(value) && value.every((v) => typeof v === "string" && DATE_KEY.test(v)) ? (value as string[]) : null);

/** The column as stored: JSON, or its text (MariaDB keeps JSON as text). null: an old row, or nothing we wrote, which is logged. */
export function parseCountedDays(value: unknown): CountedDays | null {
  if (value === null || value === undefined) return null;
  const read = readCountedDays(value);
  if (read === null) console.warn("[leave] unreadable counted days on a request: it is counted as one from before they were stored");
  return read;
}

function readCountedDays(value: unknown): CountedDays | null {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (raw === null || typeof raw !== "object") return null;
  const { days, extra, roster } = raw as Record<string, unknown>;
  const read = { days: keysOf(days), extra: keysOf(extra), roster: keysOf(roster) };
  return read.days && read.extra && read.roster ? (read as CountedDays) : null;
}

/**
 * The days of a request from before the column. No roster could be published then, so they are the days without one, as long as they add up
 * to what the request was debited. null: they do not (the working week, a holiday or the type changed since), so it is not known.
 */
export function rebuiltDays(span: LeaveSpan, debited: number, rules: Omit<DayRules, "worksOn">): CountedDays | null {
  const counted = countedDaysOf(span, rules);
  return sumPortions(span, [...counted.days, ...counted.extra]) === debited ? counted : null;
}

export interface StoredLeave {
  userId: string;
  span: LeaveSpan;
  counted: CountedDays | null;
}

/** How one request is counted. null for `days` and `extra`: as before the column. */
export interface LeaveCounting {
  days: ReadonlySet<string> | null;
  extra: readonly string[] | null;
}

/**
 * `rosterDecides`: a published roster row stands on that day now. One such day settles the whole request, in every month it runs over: with
 * one month by the stored days and the other by today's rules, a holiday changed since would be counted in both or in neither.
 */
export function countingOf(leave: StoredLeave, rosterDecides: (dateKey: string) => boolean): LeaveCounting {
  const { counted, span } = leave;
  if (counted === null) return { days: null, extra: null };
  const then = new Set(counted.roster);
  const touched = [...dayPortions(span).keys()].some((d) => then.has(d) || rosterDecides(d));
  return touched ? { days: new Set(counted.days), extra: counted.extra } : { days: null, extra: null };
}

/** What a request says of one of its days: whether it is a day of work then, and the part of it on leave. */
export interface LeaveDayVerdict {
  /** true: counted as a day of work. false: not counted, so a weekly off, whatever the roster says now. null: the ordinary rule decides. */
  works: boolean | null;
  /** A request covers part of this day without counting it: the rest of the day is off, not absent. */
  restOff: boolean;
}

/** Every day of these requests that the stored counting decides, keyed `${userId}|${day}`. */
export function leaveDayVerdicts(leaves: ReadonlyArray<{ leave: StoredLeave; counting: LeaveCounting }>): Map<string, LeaveDayVerdict> {
  const out = new Map<string, LeaveDayVerdict>();
  const ordinary = new Set<string>();
  for (const { leave, counting } of leaves) {
    for (const d of dayPortions(leave.span).keys()) {
      const key = `${leave.userId}|${d}`;
      if (counting.days === null) {
        ordinary.add(key);
        continue;
      }
      const works = counting.days.has(d);
      const prior = out.get(key);
      out.set(key, { works: works || prior?.works === true, restOff: !works || prior?.restOff === true });
    }
  }
  // Two halves of one day by two requests, one of them without stored days: a day somebody counts is a day of work, else the ordinary rule.
  for (const key of ordinary) {
    const verdict = out.get(key);
    if (verdict?.works === false) out.set(key, { works: null, restOff: true });
  }
  return out;
}

/** The portion of `dateKey` this request takes under `counting`; null: none, because it was not counted on that day. */
export const countedPortion = (counting: LeaveCounting, dateKey: string, half: LeaveHalf): LeaveHalf | null => (counting.days === null || counting.days.has(dateKey) ? half : null);

/** The sum of the given days of the span, halves counting 0.5. */
export function sumPortions(span: LeaveSpan, dateKeys: Iterable<string>): number {
  const portions = dayPortions(span);
  let total = 0;
  for (const d of dateKeys) {
    const half = portions.get(d);
    if (half) total += portionFraction(half);
  }
  return total;
}
