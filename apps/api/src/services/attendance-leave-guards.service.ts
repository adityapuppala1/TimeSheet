/**
 * Punch / leave guards — four small checks so a punch and a leave request never contradict each
 * other silently. NONE of them changes how a day's status is computed (attendance-day-status.ts
 * stays the one rule) and NONE creates or cancels anything: they only tell people.
 *
 *   1. Leave form: "you punched in on one of these days" (getLeavePunchOverlap), and the approver
 *      sees "has a punch on N of these days" (punchDaysForRequests).
 *   2. Punch-in pop-up: "you're on approved leave today" (leaveTodayPrompt, served by getMyToday).
 *      Only the interactive web prompt asks; kiosk / API / QR punches are never blocked.
 *   3. Next-day nudge: a past working day with no punch, no approved or pending leave, no holiday,
 *      no missed-day reason and no correction (unexplainedDays), for the person (their card, and an
 *      opt-in next-morning email: runUnexplainedNudge), their manager's Team → Insights list, and one
 *      weekly digest per manager (bell, plus an opt-in email).
 *   4. Short day: punched out well before a full day (shortDayHint, SHORT_DAY_RATIO).
 *
 * The pure functions carry the rules (tests/unit/attendance-leave-guards.test.ts); the async ones
 * only load facts. Scope: every "me" read is the caller's own rows; the team read is exactly the
 * Team Activity scope (peopleWhere), so a manager sees direct reports and nobody else.
 */
import { withTeamFilters, type TeamFilters } from "./attendance-team-filters.service.js";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { zonedParts } from "../utils/recipient-time.js";
import { isUnexplainedDay, resolveDayStatus, todayKeyFor, type ShiftWindow } from "./attendance-day-status.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { isAttendanceOn } from "./attendance-punch.service.js";
import { assertTeamScope, loadHolidays, peopleWhere, teamScopeFor } from "./attendance-team.service.js";
import { rosterWorksInRange, shiftsForUsersInRange } from "./attendance-shift.service.js";
import { dayPortions, type LeaveHalf } from "./leave-calc.js";
import { loadApprovedLeave, type LeaveOnDay } from "./leave-query.service.js";
import { expectedHoursByDay } from "./leave-capacity.service.js";
import { getPlanningSettings } from "./planning.service.js";
import { COUNTED_PEOPLE } from "./people-visibility.service.js";
import { dispatchNotification } from "./notify.service.js";
import { templates, unexplainedDigestRows, UNEXPLAINED_DIGEST_MAX_ROWS } from "./mail-templates.js";

/** Worked less than this share of the expected day → suggest a half day. */
export const SHORT_DAY_RATIO = 0.6;
/** How far back the nudge, the team list and the digest look. */
export const UNEXPLAINED_WINDOW_DAYS = 14;
/** Local hour that splits a day into its first and second half for the leave prompts. */
export const HALF_DAY_SPLIT_HOUR = 13;
/** AttendanceInsightDismissal ids: per-person dismissals (period = the date) and the digest claim (period = ISO week). */
export const SHORT_DAY_HINT_ID = "guard:short-day";
export const UNEXPLAINED_HINT_ID = "guard:unexplained-day";
export const DIGEST_CLAIM_ID = "guard:unexplained-digest";
export const GUARD_HINT_IDS = [SHORT_DAY_HINT_ID, UNEXPLAINED_HINT_ID] as const;

const key = (d: Date) => d.toISOString().slice(0, 10);
const dayDate = (k: string) => new Date(`${k}T00:00:00Z`);

export function addDays(dateKey: string, days: number): string {
  const d = new Date(`${dateKey}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** ISO-8601 week of a calendar day, "2026-W50". Pure. */
export function isoWeekKey(dateKey: string): string {
  const d = new Date(`${dateKey}T12:00:00Z`);
  const weekday = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1, 12));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/* ================================ 1. leave form ================================ */

export interface LeaveSpanInput {
  startDate: string;
  endDate: string;
  startHalf: LeaveHalf;
  endHalf: LeaveHalf;
}

export interface PunchOverlapDay {
  date: string;
  punchInAt: string;
  punchOutAt: string | null;
  /** The part of this day the leave would cover. */
  leaveHalf: LeaveHalf;
  /** The half that would leave the punched part of the day as worked time. */
  suggestHalf: "FIRST_HALF" | "SECOND_HALF";
}

/**
 * Days in the span with a punch, the half the leave covers there, and the half to switch to.
 * A punch before the split hour means the morning was worked, so the SECOND half is the leave.
 * A day the leave covers only by the OTHER half is not a clash (that half was owed anyway). Pure.
 */
export function punchOverlap(
  span: LeaveSpanInput,
  records: ReadonlyArray<{ date: string; punchInAt: Date; punchOutAt: Date | null }>,
  timeZone: string | null | undefined
): PunchOverlapDay[] {
  const portions = dayPortions(span);
  const out: PunchOverlapDay[] = [];
  for (const r of [...records].sort((a, b) => a.date.localeCompare(b.date))) {
    const half = portions.get(r.date);
    if (!half) continue;
    const morning = zonedParts(r.punchInAt, timeZone, serverTimezone).hour < HALF_DAY_SPLIT_HOUR;
    const suggestHalf = morning ? "SECOND_HALF" : "FIRST_HALF";
    // Half-day leave on the half the punch did NOT fall in: no contradiction.
    if (half !== "FULL" && half === suggestHalf) continue;
    out.push({ date: r.date, punchInAt: r.punchInAt.toISOString(), punchOutAt: r.punchOutAt?.toISOString() ?? null, leaveHalf: half, suggestHalf });
  }
  return out;
}

/** The person's own punches (and approved corrections, which ARE records) inside a span. */
export async function getLeavePunchOverlap(userId: string, span: LeaveSpanInput): Promise<{ days: PunchOverlapDay[] }> {
  if (span.endDate < span.startDate) return { days: [] };
  const [user, records] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } }),
    prisma.attendanceRecord.findMany({
      where: { userId, voidedAt: null, workDate: { gte: dayDate(span.startDate), lte: dayDate(span.endDate) } },
      select: { workDate: true, punchInAt: true, punchOutAt: true }
    })
  ]);
  return {
    days: punchOverlap(
      span,
      records.map((r) => ({ date: key(r.workDate), punchInAt: r.punchInAt, punchOutAt: r.punchOutAt })),
      user?.timezone
    )
  };
}

/** For an approver's list: per request, on how many of its days the person has a punch. One query per page. */
export async function punchDaysForRequests(
  rows: ReadonlyArray<{ id: string; userId: string; startDate: Date; endDate: Date; startHalf: LeaveHalf; endHalf: LeaveHalf }>
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (rows.length === 0) return out;
  const from = rows.reduce((m, r) => (r.startDate < m ? r.startDate : m), rows[0].startDate);
  const to = rows.reduce((m, r) => (r.endDate > m ? r.endDate : m), rows[0].endDate);
  const records = await prisma.attendanceRecord.findMany({
    where: { userId: { in: [...new Set(rows.map((r) => r.userId))] }, voidedAt: null, workDate: { gte: from, lte: to } },
    select: { userId: true, workDate: true }
  });
  const punched = new Set(records.map((r) => `${r.userId}|${key(r.workDate)}`));
  for (const r of rows) {
    const days = dayPortions({ startDate: key(r.startDate), endDate: key(r.endDate), startHalf: r.startHalf, endHalf: r.endHalf });
    let n = 0;
    for (const d of days.keys()) if (punched.has(`${r.userId}|${d}`)) n += 1;
    out.set(r.id, n);
  }
  return out;
}

/* ================================ 2. punch-in pop-up ================================ */

export interface LeaveTodayPrompt {
  /** BLOCKING = approved leave covers the half being punched into: ask "cancel, or punch in anyway?".
   *  SOFT = a pending request covers it: a notice only. */
  kind: "BLOCKING" | "SOFT";
  requestId: string;
  leaveTypeName: string;
  half: LeaveHalf;
  status: "APPROVED" | "PENDING";
  /** Whether the person's own cancel flow would accept a cancel right now (cancelLeave's rules). */
  canCancel: boolean;
  /** The cancel must carry a reason (5 to 500 characters): approved leave that starts today. */
  cancelNeedsReason: boolean;
}

/**
 * Which prompt, if any, for leave covering today. Half-day leave only matters for the half the
 * person is punching into: FIRST_HALF leave and a 14:00 punch is someone arriving for the afternoon. Pure.
 */
export function leaveTodayPromptKind(half: LeaveHalf, status: "APPROVED" | "PENDING", localHour: number): LeaveTodayPrompt["kind"] | null {
  const morning = localHour < HALF_DAY_SPLIT_HOUR;
  const relevant = half === "FULL" || (half === "FIRST_HALF" ? morning : !morning);
  if (!relevant) return null;
  return status === "APPROVED" ? "BLOCKING" : "SOFT";
}

/**
 * THE rule for a person cancelling their OWN leave; cancelLeave enforces it and the punch-in prompt
 * reflects it, so the two never disagree. Pure. `today` is the person's own local day (todayKeyFor).
 *
 *   ALLOWED       pending leave, approved leave that has not started, or an administrator's own leave.
 *   NEEDS_REASON  approved leave that starts TODAY (the person came in after all): cancellable by its
 *                 owner with a reason of 5 to 500 characters, audited. Nothing before today is refunded
 *                 because nothing before today belongs to it.
 *   ADMIN_ONLY    approved leave that started BEFORE today. A request is one row with one `days` total
 *                 and one REVERSAL ledger row, so there is no partial cancel: cancelling it would refund
 *                 days already taken. Only an administrator decides that.
 */
export type OwnCancelRule = "ALLOWED" | "NEEDS_REASON" | "ADMIN_ONLY";

export function ownCancelRule(status: string, startDate: string, today: string, role: string | undefined): OwnCancelRule {
  if (status !== "APPROVED") return "ALLOWED";
  if (role === "SUPER_ADMIN" || role === "ADMIN") return "ALLOWED";
  if (startDate > today) return "ALLOWED";
  return startDate === today ? "NEEDS_REASON" : "ADMIN_ONLY";
}

/** ownCancelRule as a yes/no for the prompt. Pure. */
export function canCancelOwnLeave(status: "APPROVED" | "PENDING", startDate: string, today: string, role: string | undefined): boolean {
  return ownCancelRule(status, startDate, today, role) !== "ADMIN_ONLY";
}

/** The prompt for the person's work date `dateKey`, or null. Only the person's own requests are read. */
export async function leaveTodayPrompt(
  userId: string,
  dateKey: string,
  opts: { now: Date; timeZone: string | null | undefined; role?: string }
): Promise<LeaveTodayPrompt | null> {
  const settings = await getAttendanceSettings();
  if (!settings?.leaveEnabled) return null;
  const rows = await prisma.leaveRequest.findMany({
    where: { userId, status: { in: ["APPROVED", "PENDING"] }, startDate: { lte: dayDate(dateKey) }, endDate: { gte: dayDate(dateKey) } },
    select: { id: true, status: true, startDate: true, endDate: true, startHalf: true, endHalf: true, leaveType: { select: { name: true } } },
    orderBy: { status: "asc" }
  });
  const hour = zonedParts(opts.now, opts.timeZone, serverTimezone).hour;
  const today = todayKeyFor(opts.now, opts.timeZone, serverTimezone);
  let soft: LeaveTodayPrompt | null = null;
  for (const r of rows) {
    const half = dayPortions({ startDate: key(r.startDate), endDate: key(r.endDate), startHalf: r.startHalf, endHalf: r.endHalf }).get(dateKey);
    if (!half) continue;
    const status = r.status as "APPROVED" | "PENDING";
    const kind = leaveTodayPromptKind(half, status, hour);
    if (!kind) continue;
    const rule = ownCancelRule(status, key(r.startDate), today, opts.role);
    const prompt: LeaveTodayPrompt = {
      kind,
      requestId: r.id,
      leaveTypeName: r.leaveType.name,
      half,
      status,
      canCancel: rule !== "ADMIN_ONLY",
      cancelNeedsReason: rule === "NEEDS_REASON"
    };
    if (kind === "BLOCKING") return prompt;
    soft ??= prompt;
  }
  return soft;
}

/** Team Activity marker: a punch on a day of FULL approved leave (status stays LEAVE). Pure. */
export function punchedOnLeave(leave: Pick<LeaveOnDay, "half"> | null, hasPunch: boolean): boolean {
  return hasPunch && Boolean(leave) && (!leave?.half || leave.half === "FULL");
}

/* ================================ 3. unexplained days ================================ */

export interface UnexplainedInput {
  /** Days to judge, oldest first. Anything on or after the person's today is ignored. */
  dates: readonly string[];
  now: Date;
  timeZone: string | null | undefined;
  workingDays: readonly number[];
  shiftOn?: (dateKey: string) => ShiftWindow | null;
  isHoliday: (dateKey: string) => boolean;
  approvedLeave: (dateKey: string) => LeaveOnDay | null;
  /** Each of these already explains the day: a pending leave request, a missed-day reason, a correction (pending or approved). */
  pendingLeave: ReadonlySet<string>;
  reasons: ReadonlySet<string>;
  corrections: ReadonlySet<string>;
  punched: ReadonlySet<string>;
}

/**
 * The working days that are OVER (resolveDayStatus says ABSENT) and that nothing explains. A half
 * day of approved leave with no punch still counts: the other half was owed. Pure.
 */
export function unexplainedDays(input: UnexplainedInput): string[] {
  const out: string[] = [];
  for (const d of input.dates) {
    if (input.punched.has(d)) continue;
    const day = resolveDayStatus({
      dateKey: d,
      workingDays: input.workingDays,
      holiday: input.isHoliday(d) ? { name: "holiday" } : null,
      leave: input.approvedLeave(d),
      punchedIn: false,
      now: input.now,
      timeZone: input.timeZone,
      fallbackZone: serverTimezone,
      shift: input.shiftOn?.(d) ?? null
    });
    if (isUnexplainedDay(day.status, { punched: false, reason: input.reasons.has(d), correction: input.corrections.has(d), pendingLeave: input.pendingLeave.has(d) })) out.push(d);
  }
  return out;
}

interface Person {
  id: string;
  name: string;
  avatarUrl: string | null;
  timezone: string | null;
  holidayCalendarId: string | null;
  managerId: string | null;
}

const PERSON_SELECT = { id: true, name: true, avatarUrl: true, timezone: true, holidayCalendarId: true, managerId: true } as const;

/** Unexplained days for many people over each one's own last UNEXPLAINED_WINDOW_DAYS. One query per fact. */
export async function computeUnexplained(people: readonly Person[], now: Date, lookbackDays: number = UNEXPLAINED_WINDOW_DAYS): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (people.length === 0) return out;
  const todays = new Map(people.map((p) => [p.id, todayKeyFor(now, p.timezone, serverTimezone)]));
  const latest = [...todays.values()].sort().at(-1)!;
  const earliest = [...todays.values()].sort()[0];
  const from = addDays(earliest, -lookbackDays);
  const to = addDays(latest, -1);
  const ids = people.map((p) => p.id);
  const range = { gte: dayDate(from), lte: dayDate(to) };
  const [planning, holidayOf, leaveOf, shifts, records, reasons, corrections, pending] = await Promise.all([
    getPlanningSettings(),
    loadHolidays(people.map((p) => p.holidayCalendarId), from, to),
    loadApprovedLeave(ids, from, to),
    shiftsForUsersInRange(people, from, to),
    prisma.attendanceRecord.findMany({ where: { userId: { in: ids }, voidedAt: null, workDate: range }, select: { userId: true, workDate: true } }),
    prisma.missedDayReason.findMany({ where: { userId: { in: ids }, workDate: range }, select: { userId: true, workDate: true } }),
    prisma.attendanceRegularizationRequest.findMany({
      where: { userId: { in: ids }, status: { in: ["PENDING", "APPROVED"] }, workDate: range },
      select: { userId: true, workDate: true }
    }),
    prisma.leaveRequest.findMany({
      where: { userId: { in: ids }, status: "PENDING", startDate: { lte: dayDate(to) }, endDate: { gte: dayDate(from) } },
      select: { userId: true, startDate: true, endDate: true, startHalf: true, endHalf: true }
    })
  ]);
  const setsBy = (rows: ReadonlyArray<{ userId: string; workDate: Date }>) => {
    const m = new Map<string, Set<string>>();
    for (const r of rows) m.set(r.userId, (m.get(r.userId) ?? new Set()).add(key(r.workDate)));
    return m;
  };
  const punchedBy = setsBy(records);
  const reasonBy = setsBy(reasons);
  const correctionBy = setsBy(corrections);
  const pendingBy = new Map<string, Set<string>>();
  for (const r of pending) {
    const s = pendingBy.get(r.userId) ?? new Set<string>();
    for (const d of dayPortions({ startDate: key(r.startDate), endDate: key(r.endDate), startHalf: r.startHalf, endHalf: r.endHalf }).keys()) s.add(d);
    pendingBy.set(r.userId, s);
  }
  const empty = new Set<string>();
  for (const p of people) {
    const today = todays.get(p.id)!;
    const dates: string[] = [];
    for (let d = addDays(today, -lookbackDays); d < today; d = addDays(d, 1)) dates.push(d);
    const days = unexplainedDays({
      dates,
      now,
      timeZone: p.timezone,
      workingDays: planning.workingDays,
      shiftOn: shifts.get(p.id),
      isHoliday: (d) => Boolean(holidayOf(p.holidayCalendarId, d, p.id)),
      approvedLeave: (d) => leaveOf(p.id, d),
      pendingLeave: pendingBy.get(p.id) ?? empty,
      reasons: reasonBy.get(p.id) ?? empty,
      corrections: correctionBy.get(p.id) ?? empty,
      punched: punchedBy.get(p.id) ?? empty
    });
    if (days.length) out.set(p.id, days);
  }
  return out;
}

/* ================================ 4. short day ================================ */

/** "Worked well under a full day": only once punched out, only with an expected day, never on a leave day. Pure. */
export function shortDayHint(
  record: { punchInAt: Date; punchOutAt: Date | null },
  expectedMinutes: number,
  leaveOnDay: boolean
): { workedMinutes: number; expectedMinutes: number } | null {
  if (!record.punchOutAt || leaveOnDay || expectedMinutes <= 0) return null;
  const worked = Math.round((record.punchOutAt.getTime() - record.punchInAt.getTime()) / 60_000);
  if (worked <= 0 || worked >= expectedMinutes * SHORT_DAY_RATIO) return null;
  return { workedMinutes: worked, expectedMinutes: Math.round(expectedMinutes) };
}

/* ================================ the person's own card ================================ */

export interface MyGuards {
  nudgeEnabled: boolean;
  unexplained: string[];
  shortDays: Array<{ date: string; workedMinutes: number; expectedMinutes: number }>;
}

/** The caller's own nudges: unexplained days (when the nudge is on) and short days, minus what they dismissed. */
export async function getMyGuards(userId: string, now: Date = new Date()): Promise<MyGuards> {
  const settings = await getAttendanceSettings();
  const person = await prisma.user.findUnique({ where: { id: userId }, select: PERSON_SELECT });
  if (!person) return { nudgeEnabled: false, unexplained: [], shortDays: [] };
  const today = todayKeyFor(now, person.timezone, serverTimezone);
  const from = addDays(today, -UNEXPLAINED_WINDOW_DAYS);
  const nudgeEnabled = Boolean(settings?.unexplainedDayNudgeEnabled);
  const [unexplained, records, dismissed, leaveOf] = await Promise.all([
    nudgeEnabled ? computeUnexplained([person], now) : Promise.resolve(new Map<string, string[]>()),
    // The short-day hint suggests half-day LEAVE, so it is only offered while leave is on.
    settings?.leaveEnabled
      ? prisma.attendanceRecord.findMany({
          where: { userId, voidedAt: null, punchOutAt: { not: null }, workDate: { gte: dayDate(from), lte: dayDate(today) } },
          select: { workDate: true, punchInAt: true, punchOutAt: true }
        })
      : Promise.resolve([]),
    prisma.attendanceInsightDismissal.findMany({ where: { userId, insightId: { in: [...GUARD_HINT_IDS] } }, select: { insightId: true, period: true } }),
    loadApprovedLeave([userId], from, today)
  ]);
  const gone = new Set(dismissed.map((d) => `${d.insightId}|${d.period}`));
  const expected = records.length ? (await expectedHoursByDay([userId], from, today)).get(userId) : undefined;
  const shortDays: MyGuards["shortDays"] = [];
  for (const r of records) {
    const d = key(r.workDate);
    if (gone.has(`${SHORT_DAY_HINT_ID}|${d}`)) continue;
    const hint = shortDayHint(r, (expected?.get(d) ?? 0) * 60, Boolean(leaveOf(userId, d)));
    if (hint) shortDays.push({ date: d, ...hint });
  }
  shortDays.sort((a, b) => b.date.localeCompare(a.date));
  return {
    nudgeEnabled,
    unexplained: (unexplained.get(userId) ?? []).filter((d) => !gone.has(`${UNEXPLAINED_HINT_ID}|${d}`)).reverse(),
    shortDays
  };
}

export async function dismissGuardHint(userId: string, kind: "short-day" | "unexplained-day", date: string): Promise<void> {
  const insightId = kind === "short-day" ? SHORT_DAY_HINT_ID : UNEXPLAINED_HINT_ID;
  await prisma.attendanceInsightDismissal.upsert({
    where: { userId_insightId_period: { userId, insightId, period: date } },
    create: { userId, insightId, period: date },
    update: {}
  });
}

/* ================================ team list ================================ */

export interface TeamUnexplainedRow {
  user: { id: string; name: string; avatarUrl: string | null };
  days: string[];
}

/** Period lengths the team list accepts (the Insights selector's, plus the 14-day default). Hard cap: 90. */
export const TEAM_UNEXPLAINED_PERIODS = [7, 14, 30, 90] as const;
export type TeamUnexplainedPeriod = (typeof TEAM_UNEXPLAINED_PERIODS)[number];

/**
 * Team → Insights: the actor's Team Activity people (same scope rule) with at least one unexplained day.
 * `periodDays` is a period of that many days ENDING TODAY (so it lines up with the Insights range, whose
 * last day is today); today itself is never judged, so the days looked at are today-(N-1) .. yesterday.
 * Omitted = the fixed 14 days before today, as the nudge and the weekly digest use. Still one query per
 * fact for the whole team, whatever the period.
 */
export async function getTeamUnexplained(
  actor: { id: string; role: string },
  now: Date = new Date(),
  filters: TeamFilters | null = null,
  periodDays?: TeamUnexplainedPeriod
): Promise<{ windowDays: number; items: TeamUnexplainedRow[] }> {
  const scope = assertTeamScope(actor.role);
  const where = withTeamFilters({ ...peopleWhere(scope, actor.id), status: "ACTIVE" }, filters);
  const people = await prisma.user.findMany({ where, select: PERSON_SELECT, take: 1000, orderBy: { name: "asc" } });
  const windowDays = periodDays ?? UNEXPLAINED_WINDOW_DAYS;
  const byPerson = await computeUnexplained(people, now, periodDays ? periodDays - 1 : UNEXPLAINED_WINDOW_DAYS);
  return {
    windowDays,
    items: people
      .filter((p) => byPerson.has(p.id))
      .map((p) => ({ user: { id: p.id, name: p.name, avatarUrl: p.avatarUrl }, days: byPerson.get(p.id)!.slice().reverse() }))
  };
}

/* ================================ weekly digest ================================ */

/** Local Monday, from this hour on: the digest goes out once that week. */
export const DIGEST_WEEKDAY = 1;
export const DIGEST_FROM_HOUR = 9;

/** Insert a (person, claim id, period) row; false when it already exists. The unique key IS the lock. */
async function claimSlot(userId: string, insightId: string, period: string): Promise<boolean> {
  // skipDuplicates, not create + catch P2002: "already claimed" is the normal answer on every tick, and Prisma logs a
  // thrown unique violation as an error before any catch runs. The unique key still decides the race.
  const { count } = await prisma.attendanceInsightDismissal.createMany({ data: [{ userId, insightId, period }], skipDuplicates: true });
  return count === 1;
}

/** Claim the (manager, ISO week) slot. False when it was already claimed: at most one digest per week. */
export async function claimDigestWeek(managerId: string, weekKey: string): Promise<boolean> {
  return claimSlot(managerId, DIGEST_CLAIM_ID, weekKey);
}

const DIGEST_LINK = "/app/attendance/team?view=insights";

/** Plain-text alternative for the digest email: names and day counts, nothing else. Pure. */
export function unexplainedDigestText(title: string, rows: ReadonlyArray<{ name: string; days: number }>): string {
  const shown = rows.slice(0, UNEXPLAINED_DIGEST_MAX_ROWS);
  const lines = shown.map((r) => `- ${r.name}: ${r.days} ${r.days === 1 ? "day" : "days"}`);
  if (rows.length > shown.length) lines.push(`- and ${rows.length - shown.length} more in Team insights`);
  return `${title}\n\nNo punch, no leave and no reason in the last ${UNEXPLAINED_WINDOW_DAYS} days:\n${lines.join("\n")}\n\n{{appUrl}}${DIGEST_LINK}\n`;
}

/**
 * Monday, in each manager's own timezone: ONE message per manager per week about their direct
 * reports' unexplained days, never one per person. The bell row always; the email copy only through
 * dispatchNotification's gates (emailUnexplainedDayDigest, ON by default; the role matrix; no audit
 * BCC). The week is claimed BEFORE the dispatch, so a re-run or a second worker never sends twice.
 * Managers with nothing to report get nothing. The list is only `managerId === manager` people.
 */
export async function runUnexplainedDigest(now: Date = new Date()): Promise<{ sent: number }> {
  const settings = await getAttendanceSettings();
  if (!settings?.attendanceEnabled || !settings.unexplainedDayDigestEnabled) return { sent: 0 };
  if (!(await isAttendanceOn())) return { sent: 0 };
  const reports = await prisma.user.findMany({ where: { ...COUNTED_PEOPLE, status: "ACTIVE", managerId: { not: null } }, select: PERSON_SELECT });
  const managerIds = [...new Set(reports.map((r) => r.managerId!))];
  if (managerIds.length === 0) return { sent: 0 };
  const managers = (
    await prisma.user.findMany({ where: { id: { in: managerIds }, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true, timezone: true, role: { select: { name: true } } } })
  ).filter((m) => teamScopeFor(m.role.name) !== null);
  const due = managers.filter((m) => {
    const parts = zonedParts(now, m.timezone, serverTimezone);
    return parts.weekday === DIGEST_WEEKDAY && parts.hour >= DIGEST_FROM_HOUR;
  });
  if (due.length === 0) return { sent: 0 };
  const dueIds = new Set(due.map((m) => m.id));
  const byPerson = await computeUnexplained(reports.filter((r) => dueIds.has(r.managerId!)), now);
  let sent = 0;
  for (const m of due) {
    const mine = reports.filter((r) => r.managerId === m.id && byPerson.has(r.id));
    if (mine.length === 0) continue;
    const week = isoWeekKey(todayKeyFor(now, m.timezone, serverTimezone));
    if (!(await claimDigestWeek(m.id, week))) continue;
    const days = mine.reduce((n, r) => n + byPerson.get(r.id)!.length, 0);
    const names = mine.slice(0, 3).map((r) => r.name).join(", ") + (mine.length > 3 ? ` and ${mine.length - 3} more` : "");
    const title = `${days} unexplained ${days === 1 ? "day" : "days"} in your team`;
    // Most days first, then by name: the person to talk to first is at the top.
    const rows = mine
      .map((r) => ({ name: r.name, days: byPerson.get(r.id)!.length }))
      .sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));
    const managerName = m.name ?? "";
    await dispatchNotification({
      userId: m.id,
      category: "attendance.unexplained_digest",
      title,
      body: `No punch and no leave in the last ${UNEXPLAINED_WINDOW_DAYS} days: ${names}.`,
      link: DIGEST_LINK,
      email: {
        templateKey: "attendance.unexplained_digest",
        vars: { name: managerName, totalDays: days, peopleCount: rows.length, windowDays: UNEXPLAINED_WINDOW_DAYS, rowsHtml: unexplainedDigestRows(rows) },
        fallback: {
          subject: title,
          html: templates.unexplainedDigest({
            name: managerName,
            totalDays: days,
            peopleCount: rows.length,
            windowDays: UNEXPLAINED_WINDOW_DAYS,
            rowsHtml: unexplainedDigestRows(rows)
          })
        },
        text: unexplainedDigestText(title, rows)
      }
    });
    sent += 1;
  }
  return { sent };
}

/* ================================ next-day nudge ================================ */

/** Local hour (each person's own timezone) the next-day nudge goes out, on their working days only. */
export const NUDGE_HOUR = 9;
/** AttendanceInsightDismissal claim id for the nudge: one row per (person, missed date). */
export const NUDGE_CLAIM_ID = "guard:unexplained-nudge";

/** The last working day before `today`, looking back at most a week; null when there is none. `rosterWorks`: what a published roster says of a day. Pure. */
export function previousWorkingDay(today: string, workingDays: readonly number[], rosterWorks: (dateKey: string) => boolean | null = () => null): string | null {
  for (let back = 1; back <= 7; back += 1) {
    const d = addDays(today, -back);
    if (rosterWorks(d) ?? workingDays.includes(new Date(`${d}T12:00:00Z`).getUTCDay())) return d;
  }
  return null;
}

/**
 * The next-day nudge, to the person themselves: at NUDGE_HOUR on a working day (their timezone), when
 * their PREVIOUS working day is unexplained (unexplainedDays: no punch, no approved or pending leave,
 * no holiday, no reason, no correction) and they have not hidden it on their My attendance card.
 *
 * ITS OWN SWITCH, OFF BY DEFAULT: the My attendance card (getMyGuards, unexplainedDayNudgeEnabled)
 * has always been this nudge's in-app surface, so a bell row on top of it, for everyone, every
 * working morning, is new noise no workspace asked for. The sweep runs only while BOTH the card and
 * unexplainedDayNudgeNotifyEnabled are on — never because an email toggle is on (the email toggles
 * ship ON, 2026-12-11). The email copy (emailUnexplainedDayNudge) is then just one of
 * dispatchNotification's gates (category toggle, role matrix, active recipient, no audit BCC); with
 * it off the bell row is still written.
 *
 * ONCE per (person, missed date): the claim row is written BEFORE the dispatch, so a re-run, the
 * :30 safety tick or a second worker never sends twice, and the email (detached, last) cannot undo
 * the claim or the bell row. One query per fact for everyone due.
 */
export async function runUnexplainedNudge(now: Date = new Date()): Promise<{ sent: number }> {
  const settings = await getAttendanceSettings();
  if (!settings?.attendanceEnabled || !settings.unexplainedDayNudgeEnabled || !settings.unexplainedDayNudgeNotifyEnabled) return { sent: 0 };
  if (!(await isAttendanceOn())) return { sent: 0 };

  const planning = await getPlanningSettings();
  const people = await prisma.user.findMany({ where: { ...COUNTED_PEOPLE, status: "ACTIVE" }, select: PERSON_SELECT });
  const now9 = people.map((person) => ({ person, parts: zonedParts(now, person.timezone, serverTimezone) })).filter(({ parts }) => parts.hour === NUDGE_HOUR);
  if (now9.length === 0) return { sent: 0 };
  const todays = now9.map(({ parts }) => parts.dateKey).sort((a, b) => a.localeCompare(b));
  const rosterWorks = await rosterWorksInRange(now9.map(({ person }) => person.id), addDays(todays[0], -7), todays.at(-1)!);
  const due: Array<{ person: Person; today: string; missed: string }> = [];
  for (const { person, parts } of now9) {
    if (!(rosterWorks(person.id, parts.dateKey) ?? planning.workingDays.includes(parts.weekday))) continue;
    const missed = previousWorkingDay(parts.dateKey, planning.workingDays, (d) => rosterWorks(person.id, d));
    if (missed) due.push({ person, today: parts.dateKey, missed });
  }
  if (due.length === 0) return { sent: 0 };

  // Already nudged for that day, or the person hid that day's card: skip before computing anything.
  const seen = await prisma.attendanceInsightDismissal.findMany({
    where: { userId: { in: due.map((d) => d.person.id) }, insightId: { in: [NUDGE_CLAIM_ID, UNEXPLAINED_HINT_ID] } },
    select: { userId: true, period: true }
  });
  const skip = new Set(seen.map((s) => `${s.userId}|${s.period}`));
  const open = due.filter((d) => !skip.has(`${d.person.id}|${d.missed}`));
  if (open.length === 0) return { sent: 0 };

  const lookback = Math.max(...open.map((d) => Math.round((dayDate(d.today).getTime() - dayDate(d.missed).getTime()) / 86_400_000)));
  const byPerson = await computeUnexplained(open.map((d) => d.person), now, lookback);
  let sent = 0;
  for (const { person, missed } of open) {
    if (!byPerson.get(person.id)?.includes(missed)) continue;
    if (!(await claimSlot(person.id, NUDGE_CLAIM_ID, missed))) continue;
    const title = `Nothing recorded for ${missed}`;
    const body = `There is no punch, no leave and no reason for ${missed}. Add a reason, request leave or ask for a correction.`;
    const link = `/app/attendance?day=${missed}`;
    await dispatchNotification({
      userId: person.id,
      category: "attendance.unexplained_day",
      title,
      body,
      link,
      email: {
        templateKey: "attendance.unexplained_day",
        vars: { name: person.name, date: missed },
        fallback: { subject: title, html: templates.unexplainedDay({ name: person.name, date: missed }) },
        text: `${title}\n\n${body}\n\n{{appUrl}}${link}\n`
      }
    });
    sent += 1;
  }
  return { sent };
}
