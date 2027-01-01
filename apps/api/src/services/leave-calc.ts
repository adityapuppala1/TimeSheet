/**
 * V17 Phase B — the arithmetic of leave, as PURE functions.
 *
 * WHY PURE: every number a person argues about ("why is this 2.5 days?", "where did my 3 days go
 * at year end?") comes out of this file, and each of them depends only on a handful of facts —
 * the dates, the halves, the workspace's working days, the person's holidays, the type's quota
 * rules and the ledger sum. Keeping I/O out makes every edge (half days at both ends, a holiday in
 * the middle, an April leave year, carry-forward of a negative balance) testable without a
 * database — tests/unit/leave-calc.test.ts.
 *
 * DATES are `YYYY-MM-DD` calendar keys throughout, compared as strings, stepped at UTC noon so no
 * zone or DST rule can move a day (the attendance-day-status.ts convention).
 */

import { moveDayKey } from "../utils/day-key.js";

export type LeaveHalf = "FULL" | "FIRST_HALF" | "SECOND_HALF";

export function addDaysKey(dateKey: string, days: number): string {
  return moveDayKey(dateKey, days);
}

function weekdayOf(dateKey: string): number {
  return new Date(`${dateKey}T12:00:00Z`).getUTCDay();
}

export const portionFraction = (half: LeaveHalf): number => (half === "FULL" ? 1 : 0.5);

const HALF_SUFFIX: Record<LeaveHalf, string> = { FULL: "", FIRST_HALF: "first half", SECOND_HALF: "second half" };

/** "first half" / "second half" / "" — for labels. */
export function halfLabel(half: LeaveHalf): string {
  return HALF_SUFFIX[half];
}

/** `2026-11-30` or `2026-11-30 to 2026-12-02`. */
export function rangeLabel(startDate: string, endDate: string): string {
  return startDate === endDate ? startDate : `${startDate} to ${endDate}`;
}

export interface LeaveSpan {
  startDate: string;
  endDate: string;
  startHalf: LeaveHalf;
  endHalf: LeaveHalf;
}

/**
 * The shape rules for halves, as a list of problems (empty = fine).
 * - single day: any of FULL / FIRST_HALF / SECOND_HALF, and endHalf must match startHalf;
 * - several days: the start may only be FULL or SECOND_HALF (leave from the afternoon), the end
 *   only FULL or FIRST_HALF (back after lunch) — anything else would leave a hole in the middle.
 */
export function spanErrors(span: LeaveSpan, allowHalfDay = true): string[] {
  const errors: string[] = [];
  if (span.endDate < span.startDate) errors.push("The end date is before the start date.");
  const halves = span.startHalf !== "FULL" || span.endHalf !== "FULL";
  if (halves && !allowHalfDay) errors.push("This leave type does not allow half days.");
  if (span.startDate === span.endDate) {
    if (span.endHalf !== span.startHalf) errors.push("A one-day request has a single half: send the same startHalf and endHalf.");
  } else {
    if (span.startHalf === "FIRST_HALF") errors.push("A request spanning several days can only start FULL or SECOND_HALF.");
    if (span.endHalf === "SECOND_HALF") errors.push("A request spanning several days can only end FULL or FIRST_HALF.");
  }
  return errors;
}

/** Each calendar day the span touches, with the portion of it taken. Weekends included. */
export function dayPortions(span: LeaveSpan): Map<string, LeaveHalf> {
  const out = new Map<string, LeaveHalf>();
  if (span.endDate < span.startDate) return out;
  if (span.startDate === span.endDate) {
    out.set(span.startDate, span.startHalf);
    return out;
  }
  for (let d = span.startDate; d <= span.endDate; d = addDaysKey(d, 1)) {
    let half: LeaveHalf = "FULL";
    if (d === span.startDate && span.startHalf === "SECOND_HALF") half = "SECOND_HALF";
    if (d === span.endDate && span.endHalf === "FIRST_HALF") half = "FIRST_HALF";
    out.set(d, half);
    // Ends on the last day, not after it: one stored leave up to 9999-12-31 must not stop a page of many people.
    if (d === span.endDate || out.size > 800) break;
  }
  return out;
}

export interface DayRules {
  /** GlobalPlanningSettings.workingDays — 0 = Sunday … 6 = Saturday. */
  workingDays: readonly number[];
  /** What a published roster says of the day; null or omitted = `workingDays` decides. */
  worksOn?: (dateKey: string) => boolean | null;
  /** True when `dateKey` is a holiday in the person's calendar. */
  isHoliday: (dateKey: string) => boolean;
  /** 7.0.0: the leave type's sandwich rule (LeaveType.sandwichRule). Omitted = off. */
  sandwich?: boolean;
  /** 7.6: LeaveType.countCalendarDays — every calendar day counts (maternity "26 weeks"). */
  calendarDays?: boolean;
}

/** A working weekday, or what the roster says of this one day. Holidays are the caller's. */
export const isWorkday = (dateKey: string, rules: Pick<DayRules, "workingDays" | "worksOn">): boolean => rules.worksOn?.(dateKey) ?? rules.workingDays.includes(weekdayOf(dateKey));

/**
 * 7.0.0 SANDWICH RULE: the weekends and holidays FULLY ENCLOSED by leave days of this one request —
 * a non-working day with a counted leave day (a working, non-holiday day) both before and after it
 * inside the span. Days at the start or end of the span are never enclosed (Sat-Mon costs only
 * Monday). A half day at an edge still encloses: a span may only start on a SECOND_HALF and end on a
 * FIRST_HALF, i.e. the half that touches the gap, so the person is away across the whole gap. An
 * enclosed day counts as a full day. Empty when the rule is off. Pure.
 */
export function sandwichedDays(span: LeaveSpan, rules: DayRules): string[] {
  if (!rules.sandwich) return [];
  const days = [...dayPortions(span).keys()];
  const counted = days.map((d) => isWorkday(d, rules) && !rules.isHoliday(d));
  const first = counted.indexOf(true);
  const last = counted.lastIndexOf(true);
  if (first < 0 || first === last) return [];
  return days.filter((_, i) => i > first && i < last && !counted[i]);
}

/**
 * What a request COSTS: working days in the span that are not holidays, a half counting 0.5, plus —
 * with the sandwich rule on — every enclosed weekend and holiday as a full day.
 * A request made entirely of weekends and holidays costs 0 (and the service refuses it).
 */
export function countLeaveDays(span: LeaveSpan, rules: DayRules): number {
  let total = 0;
  if (rules.calendarDays) {
    // Weekends and holidays inside the span are part of the leave; the sandwich rule is moot.
    for (const half of dayPortions(span).values()) total += portionFraction(half);
    return total;
  }
  for (const [d, half] of dayPortions(span)) {
    if (!isWorkday(d, rules)) continue;
    if (rules.isHoliday(d)) continue;
    total += portionFraction(half);
  }
  return total + sandwichedDays(span, rules).length;
}

/** Two portions of the SAME day clash unless they are the two different halves. */
export function portionsClash(a: LeaveHalf, b: LeaveHalf): boolean {
  if (a === "FULL" || b === "FULL") return true;
  return a === b;
}

/**
 * The first existing request (pending or approved) that clashes with `span`, or null. A morning
 * off and an afternoon off on the same day do not clash; anything else on a shared day does.
 */
export function findClash<T extends LeaveSpan>(span: LeaveSpan, existing: readonly T[]): T | null {
  const mine = dayPortions(span);
  for (const other of existing) {
    if (other.endDate < span.startDate || other.startDate > span.endDate) continue;
    for (const [d, half] of dayPortions(other)) {
      const own = mine.get(d);
      if (own && portionsClash(own, half)) return other;
    }
  }
  return null;
}

/** Two halves of one day make a full day; anything with FULL is FULL. */
export function mergePortions(a: LeaveHalf | undefined, b: LeaveHalf): LeaveHalf {
  if (!a) return b;
  if (a === "FULL" || b === "FULL" || a !== b) return "FULL";
  return a;
}

/* ------------------------------------------------------------------ *
 * Leave years
 * ------------------------------------------------------------------ */

/** The leave year a day belongs to, named by the calendar year it STARTS in. */
export function leaveYearOf(dateKey: string, startMonth: number): number {
  const year = Number(dateKey.slice(0, 4));
  const month = Number(dateKey.slice(5, 7));
  return month >= startMonth ? year : year - 1;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** First and last day of leave year `year`. */
export function leaveYearBounds(year: number, startMonth: number): { from: string; to: string } {
  const from = `${year}-${pad2(startMonth)}-01`;
  const next = startMonth === 1 ? `${year + 1}-01-01` : `${year + 1}-${pad2(startMonth)}-01`;
  return { from, to: addDaysKey(next, -1) };
}

/** 0 for the first month of the leave year … 11 for the last. */
export function monthIndexInLeaveYear(dateKey: string, startMonth: number): number {
  const month = Number(dateKey.slice(5, 7));
  return (month - startMonth + 12) % 12;
}

/* ------------------------------------------------------------------ *
 * Accrual, carry-forward, projection
 * ------------------------------------------------------------------ */

export interface QuotaRules {
  annualQuota: number;
  accrual: "YEARLY_UPFRONT" | "MONTHLY_PRORATA";
  carryForwardMax: number;
  allowNegative?: boolean;
}

export interface AccrualSlot {
  /** `YYYY-MM` of the month the credit lands in — part of the ledger idempotency key. */
  period: string;
  /** The day it lands on (the first of that month). */
  dateKey: string;
  amount: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The year's credits. Monthly pro-rata splits the quota into twelve 2-dp slices and gives the
 * rounding remainder to the LAST month, so the twelve always sum to exactly the quota (18 / 12 is
 * 1.5 every month; 10 / 12 is 0.83 × 11 + 0.87).
 */
export function accrualSchedule(rules: Pick<QuotaRules, "annualQuota" | "accrual">, year: number, startMonth: number): AccrualSlot[] {
  if (rules.annualQuota <= 0) return [];
  const { from } = leaveYearBounds(year, startMonth);
  if (rules.accrual === "YEARLY_UPFRONT") {
    return [{ period: from.slice(0, 7), dateKey: from, amount: round2(rules.annualQuota) }];
  }
  const slice = Math.floor((rules.annualQuota / 12) * 100) / 100;
  const slots: AccrualSlot[] = [];
  for (let i = 0; i < 12; i++) {
    const month = ((startMonth - 1 + i) % 12) + 1;
    const y = startMonth - 1 + i >= 12 ? year + 1 : year;
    const dateKey = `${y}-${pad2(month)}-01`;
    const amount = i === 11 ? round2(rules.annualQuota - slice * 11) : slice;
    slots.push({ period: dateKey.slice(0, 7), dateKey, amount });
  }
  return slots;
}

/**
 * The slots that have landed by `dateKey` (inclusive) for someone who joined on `joinedKey`.
 * A joiner is entitled from their joining MONTH: monthly pro-rata simply skips the months before
 * it; yearly-upfront lands once, on the first of the joining month, scaled to the months left
 * (joining in month 7 of 12 gets 6/12 of the quota). Someone who joined before the year began gets
 * the plain schedule. The worker and the balance projection both call this, so they agree.
 */
export function accrualDueThrough(
  rules: Pick<QuotaRules, "annualQuota" | "accrual">,
  year: number,
  startMonth: number,
  dateKey: string,
  joinedKey?: string | null
): AccrualSlot[] {
  const bounds = leaveYearBounds(year, startMonth);
  let slots = accrualSchedule(rules, year, startMonth);
  if (joinedKey && joinedKey > bounds.from) {
    if (joinedKey > bounds.to) return [];
    const joinPeriod = joinedKey.slice(0, 7);
    if (rules.accrual === "MONTHLY_PRORATA") {
      slots = slots.filter((s) => s.period >= joinPeriod);
    } else {
      const remaining = 12 - monthIndexInLeaveYear(joinedKey, startMonth);
      slots = [{ period: joinPeriod, dateKey: `${joinPeriod}-01`, amount: round2((rules.annualQuota * remaining) / 12) }];
    }
  }
  return slots.filter((s) => s.dateKey <= dateKey);
}

/** What accrual needs to know about a person's start: their joining date and account creation. */
export interface AccrualJoinFacts {
  joinDate?: Date | null;
  createdAt: Date;
}

/**
 * The date accrual counts from (2026-12 decision): User.joinDate, falling back to createdAt when it
 * is not set. NO RETROACTIVE CHANGE: a person/type/year that already has ACCRUAL posted
 * (`postedAccrual` > 0) keeps the createdAt the worker posted it under. Switching such a year to the
 * joining date would either credit past months after the fact (monthly) or post a second, differently
 * keyed upfront slot (yearly, whose key is the joining month) — a double credit. Accrual owed by an
 * earlier joining date is reported, never auto-credited. The worker, the balance, the apply/approve
 * checks, the forecast and the liability report all call this, so they agree. Pure.
 */
export function accrualJoinKey(person: AccrualJoinFacts | null | undefined, postedAccrual: number): string | null {
  if (!person) return null;
  const from = postedAccrual > 0 ? person.createdAt : (person.joinDate ?? person.createdAt);
  // No date at all (a partial row): no join date, as before, rather than a crash.
  return from instanceof Date ? from.toISOString().slice(0, 10) : null;
}

/** The days accrualDueThrough says have landed by `dateKey` (the balance, the forecast and the
 *  worker all read the same schedule). Pure. */
export function accruedThrough(
  rules: Pick<QuotaRules, "annualQuota" | "accrual">,
  year: number,
  startMonth: number,
  dateKey: string,
  joinedKey?: string | null
): number {
  return round2(accrualDueThrough(rules, year, startMonth, dateKey, joinedKey).reduce((s, a) => s + a.amount, 0));
}

/** One leave type's ledger, split by kind (the balance screen's figures). */
export interface TypeBalanceFacts {
  ledgerSum: number;
  accrued: number;
  carried: number;
  used: number;
  adjusted: number;
  /** EXPIRY rows (the year-end settlement and its re-settlements), as a positive number. */
  expired: number;
}

export const emptyBalanceFacts = (): TypeBalanceFacts => ({ ledgerSum: 0, accrued: 0, carried: 0, used: 0, adjusted: 0, expired: 0 });

/** Ledger sums grouped by (type, kind) → per-type facts. Pure; leave.service.ts and the forecast share it. */
export function ledgerFactsOf(groups: ReadonlyArray<{ leaveTypeId: string; kind: string; sum: number }>): Map<string, TypeBalanceFacts> {
  const out = new Map<string, TypeBalanceFacts>();
  for (const g of groups) {
    const facts = out.get(g.leaveTypeId) ?? emptyBalanceFacts();
    const v = g.sum;
    facts.ledgerSum += v;
    if (g.kind === "ACCRUAL") facts.accrued += v;
    else if (g.kind === "CARRY_FORWARD") facts.carried += v;
    else if (g.kind === "DEBIT" || g.kind === "CREDIT_REVERSAL") facts.used -= v;
    else if (g.kind === "ADJUSTMENT") facts.adjusted += v;
    else facts.expired -= v;
    out.set(g.leaveTypeId, facts);
  }
  return out;
}

/**
 * Year-end for one person and type. Positive unused days: up to carryForwardMax carry, the rest
 * expire. A NEGATIVE balance (allowNegative types) is a debt: it carries in full and nothing
 * expires — forgiving it would make "borrow" free.
 *
 * Returned as two ledger deltas: `expire` is posted to the CLOSING year (bringing it to zero) and
 * `carry` to the NEW year. Both zero when the balance is zero.
 */
export function rolloverDeltas(closingBalance: number, carryForwardMax: number): { expire: number; carry: number } {
  const balance = round2(closingBalance);
  if (balance === 0) return { expire: 0, carry: 0 };
  if (balance < 0) return { expire: round2(-balance), carry: balance };
  const carry = round2(Math.min(balance, Math.max(0, carryForwardMax)));
  return { expire: -balance, carry };
}

export interface ProjectionInput {
  /** Sum of every ledger row for (person, type, leave year). */
  ledgerSum: number;
  /** Sum of the ACCRUAL rows among them. */
  postedAccrual: number;
  /** What the schedule says has accrued by the date being asked about. */
  dueAccrual: number;
  /** Days already asked for and not yet decided (they are not in the ledger yet). */
  pendingDays: number;
}

/**
 * What can still be asked for. The worker may not have run yet today (or this month), so accrual
 * that is DUE but not yet POSTED counts — otherwise a request made at 00:05 on the 1st would be
 * refused for want of a credit that lands at 01:00. Pending requests are reserved.
 */
export function availableBalance(p: ProjectionInput): number {
  const unposted = Math.max(0, round2(p.dueAccrual - p.postedAccrual));
  return round2(p.ledgerSum + unposted - p.pendingDays);
}

/* ------------------------------------------------------------------ *
 * Expected hours
 * ------------------------------------------------------------------ */

export interface ExpectedHoursInput extends DayRules {
  from: string;
  to: string;
  /** Leave taken on `dateKey` as a fraction (0, 0.5 or 1). */
  leaveFraction: (dateKey: string) => number;
  weeklyCapacityHours: number;
  /**
   * 7.0.0: the person's shift on `dateKey`, when one is assigned. A shifted day uses the shift's
   * working days and expected minutes instead of the workspace week. Omitted = the workspace rule.
   */
  shiftOn?: (dateKey: string) => { workingDays: readonly number[]; expectedMinutes: number } | null;
}

export interface ExpectedHours {
  workingDays: number;
  holidays: number;
  leaveDays: number;
  expectedDays: number;
  dailyHours: number;
  expectedHours: number;
}

/**
 * (working days − holidays − leave days) × daily hours, where daily hours = weekly capacity ÷ the
 * workspace's working days per week and a half day of leave counts 0.5. Leave on a holiday or a
 * weekend costs nothing (it is not counted twice).
 */
export function expectedHours(input: ExpectedHoursInput): ExpectedHours {
  const perWeek = input.workingDays.length;
  const workspaceDaily = perWeek > 0 ? input.weeklyCapacityHours / perWeek : 0;
  let workingDays = 0;
  let holidays = 0;
  let leaveDays = 0;
  let hours = 0;
  let anyShift = false;
  let shiftDaily: number | null = null;
  for (let d = input.from; d <= input.to; d = addDaysKey(d, 1)) {
    const shift = input.shiftOn?.(d) ?? null;
    if (shift) anyShift = true;
    if (!(shift ? shift.workingDays : input.workingDays).includes(weekdayOf(d))) continue;
    const daily = shift ? Math.max(0, shift.expectedMinutes) / 60 : workspaceDaily;
    if (shift) shiftDaily = daily;
    workingDays += 1;
    if (input.isHoliday(d)) {
      holidays += 1;
      continue;
    }
    const leave = Math.min(1, Math.max(0, input.leaveFraction(d)));
    leaveDays += leave;
    hours += daily * (1 - leave);
  }
  const expectedDays = round2(workingDays - holidays - leaveDays);
  return {
    workingDays,
    holidays,
    leaveDays: round2(leaveDays),
    expectedDays,
    dailyHours: round2(shiftDaily ?? workspaceDaily),
    // No shift in range: the old single multiplication, so rounding is byte-identical to before.
    expectedHours: round2(anyShift ? hours : expectedDays * workspaceDaily)
  };
}

export interface ExcludedDay {
  date: string;
  reason: "WEEKEND" | "HOLIDAY";
  /** The holiday's name, or the weekday for a weekend ("Saturday"). */
  label: string;
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * The preview's "why is it 3 days, not 5": every day in the span that costs nothing, with the reason.
 * Same rules as countLeaveDays (a non-working weekday first, then a holiday), so the two never drift.
 */
export function excludedDays(span: LeaveSpan, rules: DayRules & { holidayName: (dateKey: string) => string | null }): ExcludedDay[] {
  const out: ExcludedDay[] = [];
  // A sandwiched day is counted, so it is not "excluded".
  const sandwiched = new Set(sandwichedDays(span, rules));
  for (const d of dayPortions(span).keys()) {
    if (sandwiched.has(d)) continue;
    const weekday = weekdayOf(d);
    if (!isWorkday(d, rules)) {
      out.push({ date: d, reason: "WEEKEND", label: WEEKDAY_NAMES[weekday] });
    } else if (rules.isHoliday(d)) {
      out.push({ date: d, reason: "HOLIDAY", label: rules.holidayName(d) ?? "Holiday" });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Overtime (7.0.0)
 * ------------------------------------------------------------------ */

/** The Monday of the ISO week `dateKey` falls in. */
export function weekStartOf(dateKey: string): string {
  const wd = weekdayOf(dateKey);
  return addDaysKey(dateKey, wd === 0 ? -6 : 1 - wd);
}

export interface OvertimeDayInput {
  date: string;
  /** Timesheet hours logged on the work date. */
  worked: number;
  /** Expected hours that day (shift, else the workspace day; 0 on a weekend, holiday or full leave). */
  expected: number;
}

export interface OvertimeThresholds {
  dailyThresholdHours: number;
  weeklyThresholdHours: number;
}

export interface OvertimeWeek {
  weekStart: string;
  workedHours: number;
  expectedHours: number;
  /** Σ per day of max(0, worked − expected − daily threshold). */
  dailyOvertime: number;
  /** max(0, Σworked − Σexpected − weekly threshold). */
  weeklyOvertime: number;
  /** The larger of the two: the same hour is never paid twice. */
  overtimeHours: number;
  days: Array<OvertimeDayInput & { overtime: number }>;
}

/**
 * One week's overtime. Daily and weekly are both measured against expected hours, each with its own
 * grace threshold; the week's overtime is the LARGER of the daily sum and the weekly excess, never
 * their sum. Pure.
 */
export function overtimeForWeek(weekStart: string, days: readonly OvertimeDayInput[], t: OvertimeThresholds): OvertimeWeek {
  let worked = 0;
  let expected = 0;
  let daily = 0;
  const out: OvertimeWeek["days"] = [];
  for (const d of days) {
    worked += d.worked;
    expected += d.expected;
    const ot = round2(Math.max(0, d.worked - d.expected - Math.max(0, t.dailyThresholdHours)));
    daily += ot;
    out.push({ ...d, overtime: ot });
  }
  const weekly = round2(Math.max(0, worked - expected - Math.max(0, t.weeklyThresholdHours)));
  daily = round2(daily);
  return { weekStart, workedHours: round2(worked), expectedHours: round2(expected), dailyOvertime: daily, weeklyOvertime: weekly, overtimeHours: Math.max(daily, weekly), days: out };
}

/* ------------------------------------------------------------------ *
 * Policy scopes (7.0.0): leave types and holiday calendars per employment type or site
 * ------------------------------------------------------------------ */

export const EMPLOYMENT_TYPES = ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const;
export type EmploymentTypeCode = (typeof EMPLOYMENT_TYPES)[number];

/** 7.6: User.gender values. A leave type may be restricted to some of them (maternity, paternity). */
export const GENDERS = ["FEMALE", "MALE", "OTHER"] as const;
export type GenderCode = (typeof GENDERS)[number];

export interface PolicyScope {
  /** JSON arrays as stored; NULL or [] = no restriction on that axis. */
  scopeEmploymentTypes?: unknown;
  scopeSiteIds?: unknown;
  /** 7.6, leave types only (holiday calendars have no gender axis). */
  scopeGenders?: unknown;
}

export interface ScopedPerson {
  employmentType?: string | null;
  siteId?: string | null;
  /** 7.6: NULL / missing = not recorded, which is OUT of scope for a gender-restricted type. */
  gender?: string | null;
}

/** A stored scope column as a clean string list (anything else is "no restriction"). */
export function scopeList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
}

export function hasScope(scope: PolicyScope): boolean {
  return scopeList(scope.scopeEmploymentTypes).length > 0 || scopeList(scope.scopeSiteIds).length > 0;
}

/**
 * Does a scoped policy apply to this person? Every restricted axis must contain the person's value; a
 * person with no value on a restricted axis is OUT of scope (a contractor-only type is not given to
 * someone whose type was never set). An unscoped policy applies to everyone.
 */
export function inPolicyScope(scope: PolicyScope, person: ScopedPerson): boolean {
  const types = scopeList(scope.scopeEmploymentTypes);
  const sites = scopeList(scope.scopeSiteIds);
  if (types.length && !(person.employmentType && types.includes(person.employmentType))) return false;
  if (sites.length && !(person.siteId && sites.includes(person.siteId))) return false;
  const genders = scopeList(scope.scopeGenders);
  if (genders.length && !(person.gender && genders.includes(person.gender))) return false;
  return true;
}

/**
 * The calendar for someone with no calendar of their own: a SCOPED calendar that matches them, else
 * the default. Among several matches a site-scoped one wins (a location's public holidays are the
 * point), then the one restricted on more axes, then by name — deterministic. Pure.
 */
export function pickScopedCalendar<T extends PolicyScope & { id: string; name?: string }>(calendars: readonly T[], person: ScopedPerson): T | null {
  const matches = calendars.filter((c) => hasScope(c) && inPolicyScope(c, person));
  const rank = (c: T) => (scopeList(c.scopeSiteIds).length ? 2 : 0) + (scopeList(c.scopeEmploymentTypes).length ? 1 : 0);
  matches.sort((a, b) => rank(b) - rank(a) || String(a.name ?? a.id).localeCompare(String(b.name ?? b.id)));
  return matches[0] ?? null;
}

/* ------------------------------------------------------------------ *
 * 7.6 notice rule and purposes (LeaveType.minNoticeWorkingDays / purposes)
 * ------------------------------------------------------------------ */

/**
 * Working days strictly between `today` and `startDate` — the notice a request gives. Applying on
 * Monday for Friday gives Tue, Wed, Thu = 3; for Thursday, 2. A start today or in the past gives 0.
 * Weekends and the person's holidays are not notice. Capped at 400 so a far-future start stays cheap.
 */
export function noticeWorkingDays(today: string, startDate: string, rules: Pick<DayRules, "workingDays" | "worksOn" | "isHoliday">): number {
  let count = 0;
  for (let d = addDaysKey(today, 1); d < startDate && count < 400; d = addDaysKey(d, 1)) {
    if (isWorkday(d, rules) && !rules.isHoliday(d)) count++;
  }
  return count;
}

export interface LeavePurpose {
  label: string;
  /** Sickness, emergencies: exempt from the notice rule. */
  unplanned: boolean;
}

/** LeaveType.purposes as stored (JSON) → a clean list. Anything malformed is dropped, never thrown. */
export function purposeList(value: unknown): LeavePurpose[] {
  if (!Array.isArray(value)) return [];
  const out: LeavePurpose[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const label = typeof (item as { label?: unknown })?.label === "string" ? (item as { label: string }).label.trim() : "";
    if (!label || label.length > 80 || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    out.push({ label, unplanned: Boolean((item as { unplanned?: unknown }).unplanned) });
  }
  return out.slice(0, 20);
}

export type NoticeVerdict = { ok: true; shortNotice: boolean; noticeDays: number | null } | { ok: false; message: string; code: string };

/**
 * The notice rule for one request. `purpose` is the label sent (or null). Pure; the service supplies
 * the notice count. External / imported leave never reaches this (the HRMS owns its own rules).
 *   - a type with purposes needs one of them;
 *   - an unplanned purpose is exempt (sick leave is reported on the day, not three days ahead);
 *   - otherwise less notice than minNoticeWorkingDays is short: WARN flags it, BLOCK refuses it.
 */
export function noticeVerdict(
  type: { name: string; minNoticeWorkingDays: number | null; shortNoticeRule: "WARN" | "BLOCK"; purposes: unknown },
  purpose: string | null | undefined,
  noticeDays: number
): NoticeVerdict & { purpose?: string | null } {
  const purposes = purposeList(type.purposes);
  let picked: LeavePurpose | null = null;
  if (purposes.length) {
    const wanted = (purpose ?? "").trim().toLowerCase();
    picked = purposes.find((p) => p.label.toLowerCase() === wanted) ?? null;
    if (!picked) {
      return { ok: false, code: "LEAVE_PURPOSE_REQUIRED", message: `Pick what this ${type.name} is for: ${purposes.map((p) => p.label).join(", ")}.` };
    }
  }
  const min = type.minNoticeWorkingDays;
  if (min == null || min <= 0 || picked?.unplanned) return { ok: true, shortNotice: false, noticeDays: min ? noticeDays : null, purpose: picked?.label ?? null };
  if (noticeDays >= min) return { ok: true, shortNotice: false, noticeDays, purpose: picked?.label ?? null };
  if (type.shortNoticeRule === "BLOCK") {
    const unplanned = purposes.filter((p) => p.unplanned).map((p) => p.label.toLowerCase());
    const hint = unplanned.length ? ` For ${unplanned.join(" or ")}, pick that purpose instead.` : "";
    return {
      ok: false,
      code: "LEAVE_SHORT_NOTICE",
      message: `${type.name} needs ${min} working day(s) of notice; this gives ${noticeDays}.${hint}`
    };
  }
  return { ok: true, shortNotice: true, noticeDays, purpose: picked?.label ?? null };
}

/**
 * Exit encashment split (HR policies): per type, how many of today's available days are paid out on
 * leaving. Encashable types take, in order, their available days (never below zero) until the
 * person's cap is used up; other types get null. Pure.
 */
export function encashableSplit(types: ReadonlyArray<{ available: number; encashable: boolean }>, cap: number): Array<number | null> {
  let left = Math.max(0, cap);
  return types.map((t) => {
    if (!t.encashable) return null;
    const take = Math.min(Math.max(0, Number(t.available) || 0), left);
    left = Math.round((left - take) * 100) / 100;
    return Math.round(take * 100) / 100;
  });
}
