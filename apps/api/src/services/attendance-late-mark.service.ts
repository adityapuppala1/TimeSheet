/**
 * 7.x late marks: N late punch-ins in a calendar month become a PROPOSED leave deduction (the classic
 * "3 lates = half a day"). OFF by default (GlobalAttendanceSettings.lateMark*).
 *
 * NOTHING IS DEDUCTED AUTOMATICALLY. The evaluation (hourly, workers/daily-reminder.worker.ts, and a
 * super admin's "Recalculate") only writes AttendanceLateMark rows: one per person, month and
 * threshold crossing (sequence 1 = the first N lates, 2 = the next N while `lateMarkRepeat` is on).
 * UNIQUE (userId, month, sequence) is why a re-run can never propose twice.
 *
 * WHAT COUNTS AS LATE: the same rule as every other surface (attendance-work-window.ts#isLatePunch):
 * the punch-in more than the grace after the start of the person's working window that day (their
 * shift, else the workspace day), in their own timezone, on a PRESENT day. Half-day leave days are
 * left out (the person was not due at the start), revoked punches are left out, and late days from
 * before the rule was switched on (`lateMarkEnabledAt`) never count. The month is the work date's
 * month, and work dates are already the person's local calendar days.
 *
 * SELF-HEALING (reconcile): when the lates behind a crossing are gone (an approved correction, a
 * shift or grace change, a revoked punch, a higher threshold), a PROPOSED row turns VOID at the next
 * evaluation and comes back to PROPOSED if they return. A CONFIRMED row is NEVER reversed
 * automatically: it is flagged `needsReview` for an administrator.
 *
 * WHO DECIDES: a SUPER_ADMIN, the same role as a manual leave-balance adjustment
 * (leave.controller.ts /admin/adjustments). Managers and admins see their Team scope's proposals
 * (attendance-team.service.ts#peopleWhere) and decide nothing; a person sees only their own.
 *
 * CONCURRENCY (confirm and reverse), the leave code's pattern (leave.service.ts header):
 *   1. lockPerson (SELECT … FOR UPDATE on User): balance-reading writes for one person run one at a time;
 *   2. a CONDITIONAL status update (`updateMany where { id, status }`): of two racing clicks or two
 *      admins only one sees count = 1, the other gets 409 and writes nothing;
 *   3. the ledger row carries idempotencyKey `LATEMARK:<id>` / `LATEMARK-REVERSAL:<id>`, UNIQUE in the
 *      database, so even without (2) a second insert fails and its transaction rolls back.
 *
 * THE DEDUCTION: from `lateMarkLeaveTypeId` (snapshotted on the proposal) as far as the balance covers
 * it, in half days (leave.service.ts#coverableDays). The rest, or all of it when no type is set, the
 * type is gone or out of the person's scope, or leave is off, is recorded on the proposal as
 * `unpaidDays` for payroll, with NO ledger write: this product has no loss-of-pay ledger, and an
 * unpaid leave type's balance is not a payroll figure. lateMarkMonthSummary() is the payroll view.
 *
 * NOTIFICATIONS (dispatchNotification, so each email copy inherits every gate there; none goes to the
 * super-admin audit BCC): one late away (`attendance.late_mark_near`, claimed per month and count),
 * confirmed / reversed / waived (`attendance.late_mark_decided`; the status update is the claim; a
 * waive is in-app only), and the review summary to super admins (`attendance.late_mark_review`, at
 * most one per admin per local day). A failed notification never undoes a decision or stops the
 * evaluation.
 */
import type { AttendanceLateMark, LeaveType, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { MONTH_PATTERN } from "@timesheet/shared";
import { zonedParts } from "../utils/recipient-time.js";
import { localMinuteOf } from "./attendance-analytics.service.js";
import { resolveDayStatus, todayKeyFor } from "./attendance-day-status.js";
import { findLeaveInRange, isAttendanceOn } from "./attendance-punch.service.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { shiftsForUsersInRange, workWindowLookup } from "./attendance-shift.service.js";
import { assertTeamScope, loadHolidays, peopleWhere, workspaceBaseOf } from "./attendance-team.service.js";
import { isLatePunch, type WorkWindow } from "./attendance-work-window.js";
import { recordOwnDecision } from "./admin-notices.js";
import { audit } from "./audit.service.js";
import { holderWhere } from "./hr-recipients.js";
import { inPolicyScope, leaveYearBounds, leaveYearOf } from "./leave-calc.js";
import { settleLateMovement } from "./leave-settlement.service.js";
import { anotherActiveHolder, coverableDays, isLeaveOn, lockPerson } from "./leave.service.js";
import { templates } from "./mail-templates.js";
import { dispatchNotification } from "./notify.service.js";
import { COUNTED_PEOPLE } from "./people-visibility.service.js";
import { getPlanningSettings } from "./planning.service.js";
import { parseReason, REVOKE_REASON_MAX, REVOKE_REASON_MIN } from "./revoke-reason.js";
import { assertMonthOpen, lockedMonthsAmong } from "./payroll-month-guard.service.js";

export type LateMarkStatus = "PROPOSED" | "CONFIRMED" | "WAIVED" | "VOID" | "REVERSED";

/** AttendanceInsightDismissal claim ids: "one late away" per (person, month#count), the review summary per (admin, day). */
export const NEAR_CLAIM_ID = "latemark:near";
export const REVIEW_CLAIM_ID = "latemark:review";
/** Local hour (each admin's own timezone) from which the daily review summary may go out. */
export const REVIEW_FROM_HOUR = 9;
/** How far back a recalculation may reach, in months before the current one. */
export const RECALC_MAX_MONTHS_BACK = 12;

const LINK_ME = "/app/attendance";
const LINK_TEAM = "/app/attendance/team";
const DAY_MS = 86_400_000;

/* ------------------------------------------------------------------ *
 * Rules
 * ------------------------------------------------------------------ */

export interface LateMarkRules {
  threshold: number;
  deductionDays: number;
  repeat: boolean;
  leaveTypeId: string | null;
  enabledAt: Date | null;
}

type SettingsLike = {
  lateMarkEnabled?: boolean | null;
  lateMarkThreshold?: number | null;
  lateMarkDeductionDays?: unknown;
  lateMarkRepeat?: boolean | null;
  lateMarkLeaveTypeId?: string | null;
  lateMarkEnabledAt?: Date | null;
} | null | undefined;

/** The rules as saved, or null while the feature is off. Out-of-range values are clamped. Pure. */
export function lateMarkRulesOf(settings: SettingsLike): LateMarkRules | null {
  if (!settings?.lateMarkEnabled) return null;
  const threshold = Math.min(10, Math.max(2, Math.round(Number(settings.lateMarkThreshold ?? 3)) || 3));
  const deduction = Number(settings.lateMarkDeductionDays ?? 0.5);
  return {
    threshold,
    deductionDays: deduction === 1 ? 1 : 0.5,
    repeat: settings.lateMarkRepeat !== false,
    leaveTypeId: settings.lateMarkLeaveTypeId ?? null,
    enabledAt: settings.lateMarkEnabledAt ?? null
  };
}

/* ------------------------------------------------------------------ *
 * Pure helpers
 * ------------------------------------------------------------------ */

/** "2026-12-05" -> "2026-12". Pure. */
export function monthOfKey(dateKey: string): string {
  return dateKey.slice(0, 7);
}

/** First and last day of a "YYYY-MM" month. Pure. */
export function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/** The month before "YYYY-MM". Pure. */
export function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** How many months `a` is before `b` (both "YYYY-MM"; negative when after). Pure. */
export function monthsBetween(a: string, b: string): number {
  const [ay, am] = a.split("-").map(Number);
  const [by, bm] = b.split("-").map(Number);
  return (by - ay) * 12 + (bm - am);
}

/** "December 2026". Pure. */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

export interface Crossing {
  sequence: number;
  /** The late dates behind this crossing, oldest first. */
  dates: string[];
}

/**
 * The threshold crossings of one month's late dates: every full block of `threshold` dates is one,
 * or only the first block when `repeat` is off. 6 lates at 3 = two crossings. Pure.
 */
export function planCrossings(lateDates: readonly string[], threshold: number, repeat: boolean): Crossing[] {
  const sorted = [...new Set(lateDates)].sort();
  const n = threshold > 0 ? Math.floor(sorted.length / threshold) : 0;
  const count = repeat ? n : Math.min(1, n);
  return Array.from({ length: count }, (_, i) => ({ sequence: i + 1, dates: sorted.slice(i * threshold, (i + 1) * threshold) }));
}

export interface ExistingMark {
  id: string;
  sequence: number;
  status: LateMarkStatus;
  needsReview: boolean;
  /** A super admin already looked at this flag and kept the deduction ("Keep as is"): never re-flagged. */
  reviewKept?: boolean;
  lateDates: string[];
}

export interface ReconcileActions {
  /** New crossings: create a PROPOSED row. */
  create: Crossing[];
  /** A VOID row whose crossing is back: PROPOSED again. */
  revive: Array<{ id: string; crossing: Crossing }>;
  /** A PROPOSED row whose dates moved (same crossing, other days). */
  refresh: Array<{ id: string; crossing: Crossing }>;
  /** A PROPOSED row whose crossing is gone: VOID. */
  void: string[];
  /** A CONFIRMED row whose crossing is gone: flag for review, never reverse. */
  flag: string[];
  /** A flagged CONFIRMED row whose crossing is back: clear the flag. */
  unflag: string[];
}

const sameDates = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((d, i) => d === b[i]);

/**
 * What the evaluation must change so the rows match the crossings. WAIVED and REVERSED rows are a
 * decision already taken and are never touched; their sequence stays used. Pure.
 */
export function reconcile(existing: readonly ExistingMark[], crossings: readonly Crossing[]): ReconcileActions {
  const out: ReconcileActions = { create: [], revive: [], refresh: [], void: [], flag: [], unflag: [] };
  const bySeq = new Map(existing.map((e) => [e.sequence, e]));
  const met = new Set(crossings.map((c) => c.sequence));
  for (const c of crossings) {
    const row = bySeq.get(c.sequence);
    if (!row) out.create.push(c);
    else if (row.status === "VOID") out.revive.push({ id: row.id, crossing: c });
    else if (row.status === "PROPOSED" && !sameDates(row.lateDates, c.dates)) out.refresh.push({ id: row.id, crossing: c });
    else if (row.status === "CONFIRMED" && row.needsReview) out.unflag.push(row.id);
  }
  for (const row of existing) {
    if (met.has(row.sequence)) continue;
    if (row.status === "PROPOSED") out.void.push(row.id);
    else if (row.status === "CONFIRMED" && !row.needsReview && !row.reviewKept) out.flag.push(row.id);
  }
  return out;
}

/** One more late and a proposal is made (and with repeat off, none was made yet this month). Pure. */
export function nearThreshold(lateCount: number, threshold: number, repeat: boolean): boolean {
  if (lateCount <= 0 || threshold < 2) return false;
  if (!repeat && lateCount >= threshold) return false;
  return lateCount % threshold === threshold - 1;
}

/** The part of `proposed` the balance covers, and the rest as unpaid days. Half-day steps. Pure. */
export function splitDeduction(proposed: number, coverable: number): { deducted: number; unpaid: number } {
  const deducted = Math.max(0, Math.min(proposed, Math.floor(Math.max(0, coverable) * 2) / 2));
  return { deducted, unpaid: Math.round((proposed - deducted) * 100) / 100 };
}

/** "0.5 day", "1 day", "1.5 days". Pure. */
export function dayWord(n: number): string {
  return `${Math.round(n * 100) / 100} ${n === 0.5 || n === 1 ? "day" : "days"}`;
}

/** "0.5 day of Casual leave and 0.5 unpaid day" / "1 unpaid day" / "nothing". Pure. */
export function deductionText(deducted: number, unpaid: number, typeName: string | null): string {
  const parts: string[] = [];
  if (deducted > 0) parts.push(`${dayWord(deducted)} of ${typeName ?? "leave"}`);
  if (unpaid > 0) parts.push(dayWord(unpaid).replace(/ (days?)$/, " unpaid $1"));
  return parts.length ? parts.join(" and ") : "nothing";
}

export interface LateDayInput {
  from: string;
  to: string;
  /** The person's today: later dates are never looked at. */
  today: string;
  /** Late days before this date never count (the rule did not exist yet). */
  since: string | null;
  workingDays: readonly number[];
  timeZone: string | null;
  now: Date;
  holidayOn: (dateKey: string) => { name: string } | null;
  leaveOn: (dateKey: string) => { type: string; half?: "FULL" | "FIRST_HALF" | "SECOND_HALF" } | null;
  punchOn: (dateKey: string) => Date | null;
  windowOn: (dateKey: string) => WorkWindow;
  minuteOf: (instant: Date, zone: string | null) => number;
}

/**
 * The late work dates in [from, min(to, today)], oldest first: a PRESENT day (not half-day leave)
 * whose punch-in is late against THAT day's window (isLatePunch: start + grace). Pure.
 */
export function lateDatesFor(input: LateDayInput): string[] {
  const out: string[] = [];
  const last = input.to < input.today ? input.to : input.today;
  for (let d = input.from; d <= last; d = addDays(d, 1)) {
    if (input.since && d < input.since) continue;
    const punch = input.punchOn(d);
    if (!punch) continue;
    const window = input.windowOn(d);
    const day = resolveDayStatus({
      dateKey: d,
      workingDays: input.workingDays,
      holiday: input.holidayOn(d),
      leave: input.leaveOn(d),
      punchedIn: true,
      now: input.now,
      timeZone: input.timeZone,
      fallbackZone: serverTimezone,
      shift: window.source === "SHIFT" ? window : null
    });
    if (day.status !== "PRESENT" || day.leaveHalf) continue;
    if (isLatePunch(input.minuteOf(punch, input.timeZone), window)) out.push(d);
  }
  return out;
}

function addDays(dateKey: string, days: number): string {
  return new Date(new Date(`${dateKey}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

const num = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;
const toKey = (d: Date) => d.toISOString().slice(0, 10);
const datesOf = (v: Prisma.JsonValue | unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").sort() : []);

/* ------------------------------------------------------------------ *
 * Loading late days
 * ------------------------------------------------------------------ */

interface LatePerson {
  id: string;
  name: string;
  managerId: string | null;
  timezone: string | null;
  holidayCalendarId: string | null;
  weeklyCapacityHours: Prisma.Decimal | number | null;
}

const PERSON_SELECT = { id: true, name: true, managerId: true, timezone: true, holidayCalendarId: true, weeklyCapacityHours: true } as const;

/** Late dates per person over [from, to]: one query per fact for everyone. */
async function loadLateDates(people: readonly LatePerson[], from: string, to: string, now: Date, rules: LateMarkRules): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (people.length === 0 || to < from) return out;
  const ids = people.map((p) => p.id);
  const [settings, planning, holidayOf, leaveOf, shiftOf, records] = await Promise.all([
    getAttendanceSettings(),
    getPlanningSettings(),
    loadHolidays(people.map((p) => p.holidayCalendarId), from, to),
    findLeaveInRange(ids, from, to),
    shiftsForUsersInRange(people, from, to),
    prisma.attendanceRecord.findMany({
      where: { userId: { in: ids }, workDate: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) }, voidedAt: null },
      select: { userId: true, workDate: true, punchInAt: true }
    })
  ]);
  const punchBy = new Map(records.map((r) => [`${r.userId}|${toKey(r.workDate)}`, r.punchInAt]));
  const windowOf = workWindowLookup(people, (id, d) => shiftOf.get(id)?.(d) ?? null, workspaceBaseOf(settings, planning));
  for (const p of people) {
    out.set(
      p.id,
      lateDatesFor({
        from,
        to,
        today: todayKeyFor(now, p.timezone, serverTimezone),
        since: rules.enabledAt ? todayKeyFor(rules.enabledAt, p.timezone, serverTimezone) : null,
        workingDays: planning.workingDays,
        timeZone: p.timezone,
        now,
        holidayOn: (d) => holidayOf(p.holidayCalendarId, d, p.id),
        leaveOn: (d) => leaveOf(p.id, d),
        punchOn: (d) => punchBy.get(`${p.id}|${d}`) ?? null,
        windowOn: (d) => windowOf(p.id, d),
        minuteOf: localMinuteOf
      })
    );
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Claims (AttendanceInsightDismissal: the unique key IS the lock)
 * ------------------------------------------------------------------ */

const isUnique = (error: unknown) => (error as { code?: string } | null)?.code === "P2002";

async function claimSlot(userId: string, insightId: string, period: string): Promise<boolean> {
  // skipDuplicates, not create + catch P2002: "already claimed" is the normal answer on every tick, and Prisma logs a
  // thrown unique violation as an error before any catch runs. The unique key still decides the race.
  const { count } = await prisma.attendanceInsightDismissal.createMany({ data: [{ userId, insightId, period }], skipDuplicates: true });
  return count === 1;
}

/* ------------------------------------------------------------------ *
 * Evaluation
 * ------------------------------------------------------------------ */

export interface EvaluationResult {
  people: number;
  created: number;
  revived: number;
  refreshed: number;
  voided: number;
  flagged: number;
  unflagged: number;
  nearNotices: number;
  reviewNotices: number;
}

const ZERO: EvaluationResult = { people: 0, created: 0, revived: 0, refreshed: 0, voided: 0, flagged: 0, unflagged: 0, nearNotices: 0, reviewNotices: 0 };

export interface EvaluationOptions {
  /** Only this month ("YYYY-MM", within RECALC_MAX_MONTHS_BACK); default: each person's current and previous month. */
  month?: string;
  userIds?: readonly string[];
  /** The SUPER_ADMIN who pressed Recalculate; absent when the nightly sweep runs it. */
  actorId?: string;
}

/**
 * Who an evaluation write is attributed to: the person who asked for the recalculation, or the
 * sweep itself (actorType SYSTEM) — never an unattributed NULL (audit-provenance.test.ts).
 */
async function auditEvaluation(actorId: string | undefined, action: string, id: string, metadata: Record<string, unknown>): Promise<void> {
  if (actorId) {
    await audit(actorId, action, "AttendanceLateMark", id, metadata, { actorLabel: "late-mark-recalculate" });
    return;
  }
  await audit(undefined, action, "AttendanceLateMark", id, metadata, { actorType: "SYSTEM", actorLabel: "late-mark-sweep" });
}

/**
 * Brings the proposals in line with the late days. Idempotent: run it twice, nothing changes the
 * second time. A no-op while the rule or attendance is off (rows already written stay for review).
 */
export async function runLateMarkEvaluation(now: Date = new Date(), opts: EvaluationOptions = {}): Promise<EvaluationResult> {
  const rules = lateMarkRulesOf(await getAttendanceSettings());
  if (!rules || !(await isAttendanceOn())) return { ...ZERO };
  const people = await prisma.user.findMany({
    where: { ...COUNTED_PEOPLE, status: "ACTIVE", ...(opts.userIds ? { id: { in: [...opts.userIds] } } : {}) },
    select: PERSON_SELECT
  });
  const result: EvaluationResult = { ...ZERO, people: people.length };
  if (people.length === 0) return result;

  const monthsOf = new Map<string, { current: string; months: string[]; today: string }>();
  for (const p of people) {
    const today = todayKeyFor(now, p.timezone, serverTimezone);
    const current = monthOfKey(today);
    monthsOf.set(p.id, { current, today, months: opts.month ? [opts.month] : [current, previousMonth(current)] });
  }
  // A locked payroll month (payroll-month-guard.service.ts) is frozen: no proposal is created,
  // revived, voided or flagged in it until it is unlocked.
  const locked = await lockedMonthsAmong([...new Set([...monthsOf.values()].flatMap((m) => m.months))]);
  for (const m of monthsOf.values()) m.months = m.months.filter((month) => !locked.has(month));
  const allMonths = [...new Set([...monthsOf.values()].flatMap((m) => m.months))].sort();
  if (allMonths.length === 0) return result;
  const from = monthBounds(allMonths[0]).from;
  const to = [...monthsOf.values()].map((m) => m.today).sort().at(-1)!;
  const lateBy = await loadLateDates(people, from, to, now, rules);
  const existing = await prisma.attendanceLateMark.findMany({
    where: { userId: { in: people.map((p) => p.id) }, month: { in: allMonths } },
    select: { id: true, userId: true, month: true, sequence: true, status: true, needsReview: true, reviewKeptAt: true, lateDates: true }
  });

  for (const p of people) {
    const { current, months } = monthsOf.get(p.id)!;
    const mine = existing.filter((e) => e.userId === p.id);
    for (const month of months) await evaluateMonth(p, month, month === current, lateBy.get(p.id) ?? [], mine, { rules, now, result, actorId: opts.actorId });
  }
  try {
    result.reviewNotices = await notifyReviewers(now);
  } catch (error) {
    console.error("[late-mark] review summary failed:", (error as Error).message);
  }
  return result;
}

type ExistingRow = { id: string; month: string; sequence: number; status: string; needsReview: boolean; reviewKeptAt?: Date | null; lateDates: Prisma.JsonValue };
type EvalRun = { rules: LateMarkRules; now: Date; result: EvaluationResult; actorId?: string };

/** One person's month: reconcile the proposals, then the "one late away" notice for the current month. */
async function evaluateMonth(p: LatePerson, month: string, isCurrent: boolean, allDates: readonly string[], existing: readonly ExistingRow[], run: EvalRun): Promise<void> {
  const { rules, now, result, actorId } = run;
  const bounds = monthBounds(month);
  const dates = allDates.filter((d) => d >= bounds.from && d <= bounds.to);
  const rows = existing
    .filter((e) => e.month === month)
    .map((e) => ({ id: e.id, sequence: e.sequence, status: e.status as LateMarkStatus, needsReview: e.needsReview, reviewKept: Boolean(e.reviewKeptAt), lateDates: datesOf(e.lateDates) }));
  try {
    await applyActions(p, month, reconcile(rows, planCrossings(dates, rules.threshold, rules.repeat)), rules, now, result, actorId);
    if (isCurrent && nearThreshold(dates.length, rules.threshold, rules.repeat) && (await notifyNear(p, month, dates.length, rules))) result.nearNotices += 1;
  } catch (error) {
    // One person's failure never stops everyone else's evaluation.
    console.error(`[late-mark] evaluation failed for one person (${month}):`, (error as Error).message);
  }
}

async function applyActions(p: LatePerson, month: string, actions: ReconcileActions, rules: LateMarkRules, now: Date, result: EvaluationResult, actorId?: string): Promise<void> {
  await applyCreates(p, month, actions.create, rules, result, actorId);
  await applyRevives(p, month, actions.revive, rules, result, actorId);
  await applyUpdates(p, month, actions, now, result, actorId);
}

async function applyCreates(p: LatePerson, month: string, create: readonly Crossing[], rules: LateMarkRules, result: EvaluationResult, actorId?: string): Promise<void> {
  for (const c of create) {
    try {
      const row = await prisma.attendanceLateMark.create({
        data: {
          userId: p.id,
          month,
          sequence: c.sequence,
          lateDates: c.dates,
          threshold: rules.threshold,
          proposedDays: rules.deductionDays,
          leaveTypeId: rules.leaveTypeId,
          status: "PROPOSED"
        }
      });
      result.created += 1;
      await auditEvaluation(actorId, "attendance.late_mark_proposed", row.id, { targetUserId: p.id, month, sequence: c.sequence, lateDates: c.dates, proposedDays: rules.deductionDays });
    } catch (error) {
      // A concurrent evaluation proposed it first: the unique key did its job.
      if (!isUnique(error)) throw error;
    }
  }
}

async function applyRevives(p: LatePerson, month: string, revive: ReconcileActions["revive"], rules: LateMarkRules, result: EvaluationResult, actorId?: string): Promise<void> {
  for (const { id, crossing } of revive) {
    const { count } = await prisma.attendanceLateMark.updateMany({
      where: { id, status: "VOID" },
      data: { status: "PROPOSED", lateDates: crossing.dates, threshold: rules.threshold, proposedDays: rules.deductionDays, leaveTypeId: rules.leaveTypeId, voidedAt: null }
    });
    if (count === 1) {
      result.revived += 1;
      await auditEvaluation(actorId, "attendance.late_mark_proposed", id, { targetUserId: p.id, month, sequence: crossing.sequence, lateDates: crossing.dates, revived: true });
    }
  }
}

/** Refresh, void, flag and unflag: each a conditional update, so a concurrent decision always wins. */
async function applyUpdates(p: LatePerson, month: string, actions: ReconcileActions, now: Date, result: EvaluationResult, actorId?: string): Promise<void> {
  for (const { id, crossing } of actions.refresh) {
    const { count } = await prisma.attendanceLateMark.updateMany({ where: { id, status: "PROPOSED" }, data: { lateDates: crossing.dates } });
    result.refreshed += count;
  }
  for (const id of actions.void) {
    const { count } = await prisma.attendanceLateMark.updateMany({ where: { id, status: "PROPOSED" }, data: { status: "VOID", voidedAt: now } });
    if (count === 1) {
      result.voided += 1;
      await auditEvaluation(actorId, "attendance.late_mark_voided", id, { targetUserId: p.id, month, reason: "The late days behind it no longer meet the threshold." });
    }
  }
  for (const id of actions.flag) {
    const { count } = await prisma.attendanceLateMark.updateMany({ where: { id, status: "CONFIRMED", needsReview: false, reviewKeptAt: null }, data: { needsReview: true, needsReviewAt: now } });
    if (count === 1) {
      result.flagged += 1;
      await auditEvaluation(actorId, "attendance.late_mark_needs_review", id, { targetUserId: p.id, month, reason: "Confirmed, but the late days behind it no longer meet the threshold." });
    }
  }
  for (const id of actions.unflag) {
    const { count } = await prisma.attendanceLateMark.updateMany({ where: { id, status: "CONFIRMED", needsReview: true }, data: { needsReview: false, needsReviewAt: null } });
    result.unflagged += count;
  }
}

/** "One late away": claimed per (month, count) BEFORE the dispatch, so it is sent once whatever runs. */
async function notifyNear(p: LatePerson, month: string, lateCount: number, rules: LateMarkRules): Promise<boolean> {
  if (!(await claimSlot(p.id, NEAR_CLAIM_ID, `${month}#${lateCount}`))) return false;
  const label = monthLabel(month);
  const title = "One late punch-in away from a deduction";
  const body = `You have ${lateCount} late punch-ins in ${label}. One more and a deduction of ${dayWord(rules.deductionDays)} is proposed for review. Nothing has been deducted.`;
  const name = p.name ?? "";
  try {
    await dispatchNotification({
      userId: p.id,
      category: "attendance.late_mark_near",
      title,
      body,
      link: LINK_ME,
      email: {
        templateKey: "attendance.late_mark_near",
        vars: { name, lateCount, threshold: lateCount + 1, month: label },
        fallback: { subject: `${lateCount} late punch-ins in ${label}`, html: templates.lateMarkNear({ name, lateCount, threshold: lateCount + 1, month: label }) },
        text: `${title}\n\n${body}\n\n{{appUrl}}${LINK_ME}\n`
      }
    });
  } catch (error) {
    console.error("[late-mark] near notice failed:", (error as Error).message);
  }
  return true;
}

/**
 * The review summary: to each active SUPER_ADMIN, from REVIEW_FROM_HOUR in their own timezone, at
 * most once per local day (claimed first), and only when proposals were created since their last
 * summary. Counts only: never a name or a date in an inbox.
 */
async function notifyReviewers(now: Date): Promise<number> {
  const admins = await prisma.user.findMany({
    where: holderWhere(["SUPER_ADMIN"]),
    select: { id: true, name: true, timezone: true }
  });
  let sent = 0;
  for (const a of admins) {
    if (await notifyReviewer(a, now)) sent += 1;
  }
  return sent;
}

/** "3 confirmed deductions need another look." / "" */
function needsReviewSentence(n: number): string {
  if (n <= 0) return "";
  const verb = n === 1 ? "deduction needs" : "deductions need";
  return `${n} confirmed ${verb} another look.`;
}

async function notifyReviewer(a: { id: string; name: string | null; timezone: string | null }, now: Date): Promise<boolean> {
  const parts = zonedParts(now, a.timezone, serverTimezone);
  if (parts.hour < REVIEW_FROM_HOUR) return false;
  const last = await prisma.attendanceInsightDismissal.findFirst({ where: { userId: a.id, insightId: REVIEW_CLAIM_ID }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  // The people the review list shows (listLateMarks): a mark of somebody else cannot be acted on there.
  const user = COUNTED_PEOPLE;
  const fresh = await prisma.attendanceLateMark.count({ where: { user, status: "PROPOSED", ...(last ? { updatedAt: { gt: last.createdAt } } : {}) } });
  if (fresh === 0 || !(await claimSlot(a.id, REVIEW_CLAIM_ID, parts.dateKey))) return false;
  const [pending, needsReview] = await Promise.all([
    prisma.attendanceLateMark.count({ where: { user, status: "PROPOSED" } }),
    prisma.attendanceLateMark.count({ where: { user, status: "CONFIRMED", needsReview: true } })
  ]);
  const needsReviewText = needsReviewSentence(needsReview);
  const title = `${pending} late-mark ${pending === 1 ? "proposal" : "proposals"} waiting for review`;
  const body = `${fresh} new since your last summary. ${needsReviewText}`.trim();
  const name = a.name ?? "";
  try {
    await dispatchNotification({
      userId: a.id,
      category: "attendance.late_mark_review",
      title,
      body,
      link: LINK_TEAM,
      email: {
        templateKey: "attendance.late_mark_review",
        vars: { name, pendingCount: pending, newCount: fresh, needsReviewText },
        fallback: { subject: `${pending} late-mark proposal(s) waiting for review`, html: templates.lateMarkReview({ name, pendingCount: pending, newCount: fresh, needsReviewText }) },
        text: `${title}\n\n${body}\n\n{{appUrl}}${LINK_TEAM}\n`
      }
    });
    return true;
  } catch (error) {
    console.error("[late-mark] review notice failed:", (error as Error).message);
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * Public shape
 * ------------------------------------------------------------------ */

type MarkRow = AttendanceLateMark;

export interface PublicLateMark {
  id: string;
  userId: string;
  month: string;
  sequence: number;
  lateDates: string[];
  threshold: number;
  proposedDays: number;
  leaveType: { id: string; name: string } | null;
  status: LateMarkStatus;
  needsReview: boolean;
  deductedDays: number;
  unpaidDays: number;
  decidedAt: string | null;
  decisionNote: string | null;
  reversedAt: string | null;
  reverseReason: string | null;
  /** "Keep as is" on a needs-review flag: when, and the super admin's reason. */
  reviewKeptAt: string | null;
  reviewKeptReason: string | null;
  createdAt: string;
}

export function publicMark(r: MarkRow, typeName: ReadonlyMap<string, string>): PublicLateMark {
  return {
    id: r.id,
    userId: r.userId,
    month: r.month,
    sequence: r.sequence,
    lateDates: datesOf(r.lateDates),
    threshold: r.threshold,
    proposedDays: num(r.proposedDays),
    leaveType: r.leaveTypeId ? { id: r.leaveTypeId, name: typeName.get(r.leaveTypeId) ?? "Removed leave type" } : null,
    status: r.status as LateMarkStatus,
    needsReview: r.needsReview,
    deductedDays: num(r.deductedDays),
    unpaidDays: num(r.unpaidDays),
    decidedAt: r.decidedAt?.toISOString() ?? null,
    decisionNote: r.decisionNote ?? null,
    reversedAt: r.reversedAt?.toISOString() ?? null,
    reverseReason: r.reverseReason ?? null,
    reviewKeptAt: r.reviewKeptAt?.toISOString() ?? null,
    reviewKeptReason: r.reviewKeptReason ?? null,
    createdAt: r.createdAt.toISOString()
  };
}

async function typeNames(rows: ReadonlyArray<{ leaveTypeId: string | null }>): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.leaveTypeId).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map();
  const types = await prisma.leaveType.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  return new Map(types.map((t) => [t.id, t.name]));
}

/* ------------------------------------------------------------------ *
 * Reads
 * ------------------------------------------------------------------ */

/** Only a SUPER_ADMIN confirms, waives, reverses or recalculates (the leave-adjustment role). Pure. */
export function canDecideLateMarks(role: string): boolean {
  return role === "SUPER_ADMIN";
}

function assertDecider(actor: { role: string }): void {
  if (!canDecideLateMarks(actor.role)) throw new AppError(403, "Only a super admin can decide late-mark proposals.");
}

/** The caller's own month: "late this month: 2 of 3", the dates, and their recent proposals. */
export async function getMyLateMarks(userId: string, now: Date = new Date()) {
  const rules = lateMarkRulesOf(await getAttendanceSettings());
  if (!rules || !(await isAttendanceOn())) return { enabled: false as const };
  const person = await prisma.user.findUnique({ where: { id: userId }, select: PERSON_SELECT });
  if (!person) throw new AppError(404, "User not found");
  const today = todayKeyFor(now, person.timezone, serverTimezone);
  const month = monthOfKey(today);
  const lateDates = (await loadLateDates([person], monthBounds(month).from, today, now, rules)).get(userId) ?? [];
  const rows = await prisma.attendanceLateMark.findMany({
    where: { userId, status: { not: "VOID" } },
    orderBy: [{ month: "desc" }, { sequence: "asc" }],
    take: 24
  });
  const names = await typeNames(rows);
  return {
    enabled: true as const,
    month,
    threshold: rules.threshold,
    deductionDays: rules.deductionDays,
    repeat: rules.repeat,
    lateCount: lateDates.length,
    lateDates,
    proposals: rows.map((r) => publicMark(r, names))
  };
}

export const lateMarkListQuery = z
  .object({
    view: z.enum(["open", "all"]).optional(),
    month: z.string().regex(MONTH_PATTERN, "Use YYYY-MM").optional()
  })
  .strict();

/**
 * Proposals of the people in the caller's Team scope (managers: direct reports; admins: everyone).
 * "open" (default) = waiting (PROPOSED) or a confirmed one flagged for review.
 */
export async function listLateMarks(actor: { id: string; role: string }, q: z.infer<typeof lateMarkListQuery>) {
  const scope = assertTeamScope(actor.role);
  const people = await prisma.user.findMany({ where: peopleWhere(scope, actor.id), select: { id: true, name: true, avatarUrl: true }, take: 5000 });
  const personOf = new Map(people.map((p) => [p.id, p]));
  const open = (q.view ?? "open") === "open";
  const rows = people.length
    ? await prisma.attendanceLateMark.findMany({
        where: {
          userId: { in: people.map((p) => p.id) },
          ...(q.month ? { month: q.month } : {}),
          ...(open ? { OR: [{ status: "PROPOSED" }, { status: "CONFIRMED", needsReview: true }] } : { status: { not: "VOID" } })
        },
        orderBy: [{ month: "desc" }, { createdAt: "asc" }],
        take: 500
      })
    : [];
  const names = await typeNames(rows);
  return {
    canDecide: canDecideLateMarks(actor.role),
    items: rows.map((r) => ({ ...publicMark(r, names), user: personOf.get(r.userId) ?? null }))
  };
}

/** Open proposals per person (waiting, or confirmed and flagged), for Team Insights. */
export async function openLateMarksByUser(userIds: readonly string[]): Promise<Map<string, number>> {
  if (userIds.length === 0) return new Map();
  const rows = await prisma.attendanceLateMark.findMany({
    where: { userId: { in: [...userIds] }, OR: [{ status: "PROPOSED" }, { status: "CONFIRMED", needsReview: true }] },
    select: { userId: true }
  });
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.userId, (out.get(r.userId) ?? 0) + 1);
  return out;
}

/* ------------------------------------------------------------------ *
 * Decisions (SUPER_ADMIN)
 * ------------------------------------------------------------------ */

export const confirmBody = z.object({ note: z.string().trim().max(500).optional() }).strict();
export const reasonBody = z.object({ reason: z.string().max(2000) }).strict();
export const recalculateBody = z.object({ month: z.string().regex(MONTH_PATTERN, "Use YYYY-MM").optional() }).strict();

const NOT_FOUND = "Late-mark proposal not found";
const statusWord: Record<LateMarkStatus, string> = { PROPOSED: "waiting", CONFIRMED: "confirmed", WAIVED: "waived", VOID: "void", REVERSED: "reversed" };

function requireReason(raw: unknown, what: string): string {
  const reason = parseReason(raw);
  if (reason === null) {
    throw new AppError(422, `Give a reason between ${REVOKE_REASON_MIN} and ${REVOKE_REASON_MAX} characters saying why you are ${what}; the person is told.`, { code: "LATE_MARK_REASON_REQUIRED" });
  }
  return reason;
}

/** Nobody decides their own late marks while another super admin is there to do it. The check is on the person. */
async function assertNotOwnMark(actorId: string, userId: string): Promise<void> {
  if (actorId === userId && (await anotherActiveHolder(actorId, ["SUPER_ADMIN"]))) {
    throw new AppError(403, "You can't decide your own late marks. Ask another super admin.", { code: "LATE_MARK_OWN" });
  }
}

/** Their own late mark, which nobody else could decide (assertNotOwnMark let it through): on record, and the others are told. */
async function noteOwnMark(actor: { id: string; name?: string | null }, mark: { id: string; userId: string }, decision: "CONFIRMED" | "WAIVED" | "REVERSED" | "KEPT"): Promise<void> {
  if (actor.id !== mark.userId) return;
  await recordOwnDecision(actor, { action: "attendance.late_mark_self_decided", entity: "AttendanceLateMark", entityId: mark.id, decision, what: "late mark" });
}

async function loadForDecision(actorId: string, id: string) {
  const mark = await prisma.attendanceLateMark.findUnique({ where: { id } });
  if (!mark) throw new AppError(404, NOT_FOUND);
  await assertNotOwnMark(actorId, mark.userId);
  const person = await prisma.user.findUnique({ where: { id: mark.userId }, select: { id: true, name: true, timezone: true, createdAt: true, joinDate: true, employmentType: true, siteId: true, gender: true } });
  if (!person) throw new AppError(404, NOT_FOUND);
  return { mark, person };
}

/** A date key held inside [from, to]. */
function clampKey(d: string, from: string, to: string): string {
  if (d < from) return from;
  return d > to ? to : d;
}

const changed = () => new AppError(409, "This proposal changed while you were deciding. Refresh and try again.", { code: "LATE_MARK_CHANGED" });

/**
 * PROPOSED -> CONFIRMED, and ONE ledger deduction for what the balance covers (the rest: unpaid days
 * on the proposal). Status first, ledger only for the winner, all in one transaction under the
 * person's row lock.
 */
export async function confirmLateMark(actor: { id: string; role: string; name?: string | null }, id: string, note: string | null = null, now: Date = new Date()): Promise<PublicLateMark> {
  assertDecider(actor);
  const { mark, person } = await loadForDecision(actor.id, id);
  if (mark.status !== "PROPOSED") throw new AppError(409, `This proposal is already ${statusWord[mark.status as LateMarkStatus]}.`, { code: "LATE_MARK_NOT_PROPOSED" });
  await assertMonthOpen(mark.userId, `${mark.month}-01`);
  const settings = await getAttendanceSettings();
  const startMonth = settings.leaveYearStartMonth ?? 1;
  const leaveYear = leaveYearOf(monthBounds(mark.month).from, startMonth);
  const type: LeaveType | null = mark.leaveTypeId ? await prisma.leaveType.findUnique({ where: { id: mark.leaveTypeId } }) : null;
  const usable = Boolean(type?.enabled && inPolicyScope(type, person)) && (await isLeaveOn());
  const bounds = leaveYearBounds(leaveYear, startMonth);
  const today = todayKeyFor(now, person.timezone, serverTimezone);
  const asOf = clampKey(today, bounds.from, bounds.to);
  const proposed = num(mark.proposedDays);
  const lateDates = datesOf(mark.lateDates);
  const cleanNote = note?.trim() ? note.trim().slice(0, 500) : null;

  const { deducted, unpaid } = await prisma.$transaction(async (tx) => {
    await lockPerson(tx, mark.userId);
    const claimed = await tx.attendanceLateMark.updateMany({
      where: { id, status: "PROPOSED" },
      data: { status: "CONFIRMED", decidedById: actor.id, decidedAt: now, decisionNote: cleanNote, needsReview: false, needsReviewAt: null }
    });
    if (claimed.count !== 1) throw changed();
    const cover = usable && type ? await coverableDays(tx, { userId: mark.userId, type, leaveYear, startMonth, asOf, joined: person, days: proposed }) : 0;
    const split = splitDeduction(proposed, cover);
    if (split.deducted > 0 && type) {
      await tx.leaveBalanceLedger.create({
        data: {
          userId: mark.userId,
          leaveTypeId: type.id,
          leaveYear,
          delta: -split.deducted,
          kind: "ADJUSTMENT",
          reason: `Late marks ${mark.month} (${lateDates.length} late days)`.slice(0, 255),
          actorId: actor.id,
          idempotencyKey: `LATEMARK:${id}`
        }
      });
      await settleLateMovement(tx, { userId: mark.userId, type, year: leaveYear, sourceKey: `LATEMARK:${id}`, actorId: actor.id });
    }
    await tx.attendanceLateMark.update({ where: { id }, data: { deductedDays: split.deducted, unpaidDays: split.unpaid, leaveYear } });
    return split;
  });

  await audit(actor.id, "attendance.late_mark_confirmed", "AttendanceLateMark", id, {
    targetUserId: mark.userId,
    month: mark.month,
    sequence: mark.sequence,
    lateDates,
    leaveType: deducted > 0 ? type?.code : null,
    leaveYear,
    deductedDays: deducted,
    unpaidDays: unpaid,
    ...(cleanNote ? { note: cleanNote } : {})
  });
  await noteOwnMark(actor, mark, "CONFIRMED");
  const text = deductionText(deducted, unpaid, type?.name ?? null);
  await tellPerson(person, mark.month, "confirmed", text, actor, cleanNote, true);
  return reload(id);
}

/** PROPOSED -> WAIVED with a reason. No ledger. The person is told in the app. */
export async function waiveLateMark(actor: { id: string; role: string; name?: string | null }, id: string, rawReason: unknown): Promise<PublicLateMark> {
  assertDecider(actor);
  const reason = requireReason(rawReason, "waiving it");
  const { mark, person } = await loadForDecision(actor.id, id);
  if (mark.status !== "PROPOSED") throw new AppError(409, `This proposal is already ${statusWord[mark.status as LateMarkStatus]}.`, { code: "LATE_MARK_NOT_PROPOSED" });
  await assertMonthOpen(mark.userId, `${mark.month}-01`);
  const { count } = await prisma.attendanceLateMark.updateMany({
    where: { id, status: "PROPOSED" },
    data: { status: "WAIVED", decidedById: actor.id, decidedAt: new Date(), decisionNote: reason }
  });
  if (count !== 1) throw changed();
  await audit(actor.id, "attendance.late_mark_waived", "AttendanceLateMark", id, { targetUserId: mark.userId, month: mark.month, sequence: mark.sequence, reason });
  await noteOwnMark(actor, mark, "WAIVED");
  await tellPerson(person, mark.month, "waived", "nothing", actor, reason, false);
  return reload(id);
}

/** CONFIRMED -> REVERSED with a reason, and ONE compensating ledger row for what was deducted. */
export async function reverseLateMark(actor: { id: string; role: string; name?: string | null }, id: string, rawReason: unknown, now: Date = new Date()): Promise<PublicLateMark> {
  assertDecider(actor);
  const reason = requireReason(rawReason, "reversing it");
  const { mark, person } = await loadForDecision(actor.id, id);
  if (mark.status !== "CONFIRMED") throw new AppError(409, `Only a confirmed deduction can be reversed; this one is ${statusWord[mark.status as LateMarkStatus]}.`, { code: "LATE_MARK_NOT_CONFIRMED" });
  await assertMonthOpen(mark.userId, `${mark.month}-01`);
  const deducted = num(mark.deductedDays);
  const type = mark.leaveTypeId && deducted > 0 ? await prisma.leaveType.findUnique({ where: { id: mark.leaveTypeId } }) : null;

  await prisma.$transaction(async (tx) => {
    await lockPerson(tx, mark.userId);
    const claimed = await tx.attendanceLateMark.updateMany({
      where: { id, status: "CONFIRMED" },
      data: { status: "REVERSED", reversedById: actor.id, reversedAt: now, reverseReason: reason, needsReview: false, needsReviewAt: null }
    });
    if (claimed.count !== 1) throw changed();
    if (deducted > 0 && type && mark.leaveYear != null) {
      await tx.leaveBalanceLedger.create({
        data: {
          userId: mark.userId,
          leaveTypeId: type.id,
          leaveYear: mark.leaveYear,
          delta: deducted,
          kind: "ADJUSTMENT",
          reason: `Late marks ${mark.month} reversed`,
          actorId: actor.id,
          idempotencyKey: `LATEMARK-REVERSAL:${id}`
        }
      });
      await settleLateMovement(tx, { userId: mark.userId, type, year: mark.leaveYear, sourceKey: `LATEMARK-REVERSAL:${id}`, actorId: actor.id });
    }
  });

  await audit(actor.id, "attendance.late_mark_reversed", "AttendanceLateMark", id, {
    targetUserId: mark.userId,
    month: mark.month,
    sequence: mark.sequence,
    restoredDays: type ? deducted : 0,
    clearedUnpaidDays: num(mark.unpaidDays),
    reason
  });
  await noteOwnMark(actor, mark, "REVERSED");
  await tellPerson(person, mark.month, "reversed", deductionText(type ? deducted : 0, num(mark.unpaidDays), type?.name ?? null), actor, reason, true);
  return reload(id);
}

/**
 * "Keep as is": a CONFIRMED deduction flagged needsReview (its late days no longer meet the
 * threshold, e.g. after a correction) is looked at by a SUPER_ADMIN, who decides the deduction stands.
 * Reason required, audited. It clears the flag and records the decision on the row (reviewKept*), so
 * the hourly evaluation never flags it again. NO ledger write: the deduction already posted stays as
 * it is (to undo it, Reverse). Allowed in a locked payroll month: no figure of the month changes.
 */
export async function keepLateMark(actor: { id: string; role: string; name?: string | null }, id: string, rawReason: unknown, now: Date = new Date()): Promise<PublicLateMark> {
  assertDecider(actor);
  const reason = requireReason(rawReason, "keeping it");
  const { mark } = await loadForDecision(actor.id, id);
  if (mark.status !== "CONFIRMED" || !mark.needsReview) {
    throw new AppError(409, "Only a confirmed deduction flagged for review can be kept as is.", { code: "LATE_MARK_NOT_FLAGGED" });
  }
  const { count } = await prisma.attendanceLateMark.updateMany({
    where: { id, status: "CONFIRMED", needsReview: true },
    data: { needsReview: false, needsReviewAt: null, reviewKeptAt: now, reviewKeptById: actor.id, reviewKeptReason: reason }
  });
  if (count !== 1) throw changed();
  await audit(actor.id, "attendance.late_mark_kept", "AttendanceLateMark", id, {
    targetUserId: mark.userId,
    month: mark.month,
    sequence: mark.sequence,
    deductedDays: num(mark.deductedDays),
    unpaidDays: num(mark.unpaidDays),
    reason
  });
  await noteOwnMark(actor, mark, "KEPT");
  return reload(id);
}

async function reload(id: string): Promise<PublicLateMark> {
  const row = await prisma.attendanceLateMark.findUnique({ where: { id } });
  if (!row) throw new AppError(404, NOT_FOUND);
  return publicMark(row, await typeNames([row]));
}

const DECISION_BODY: Record<"confirmed" | "reversed" | "waived", (label: string, daysText: string) => string> = {
  waived: (label) => `No deduction for your late punch-ins in ${label}.`,
  confirmed: (label, daysText) => `${daysText} deducted for your late punch-ins in ${label}.`,
  reversed: (label, daysText) => `The deduction for ${label} was reversed: ${daysText} restored.`
};

/**
 * The person hears about a decision on their own record. Confirm and reverse carry an email copy
 * (emailLateMarkDecided, ON by default); a waive is in-app only. The status update above was the
 * claim, so this runs once per decision; a failure here never undoes the decision.
 */
async function tellPerson(
  person: { id: string; name: string | null },
  month: string,
  decision: "confirmed" | "reversed" | "waived",
  daysText: string,
  actor: { name?: string | null },
  note: string | null,
  email: boolean
): Promise<void> {
  const label = monthLabel(month);
  const decidedBy = actor.name?.trim() || "An administrator";
  const title = `Late-mark deduction ${decision}`;
  const body = DECISION_BODY[decision](label, daysText);
  const noteLine = note ? "\nNote: " + note : "";
  const name = person.name ?? "";
  try {
    await dispatchNotification({
      userId: person.id,
      category: "attendance.late_mark_decided",
      title,
      body: note ? `${body} Note: ${note}` : body,
      link: LINK_ME,
      ...(email
        ? {
            email: {
              templateKey: "attendance.late_mark_decided",
              vars: { name, month: label, decision, decidedBy, daysText, note: note ?? "" },
              fallback: { subject: `Late-mark deduction for ${label} ${decision}`, html: templates.lateMarkDecided({ name, month: label, decision, decidedBy, daysText, note }) },
              text: `${title}\n\n${body}${noteLine}\n\n{{appUrl}}${LINK_ME}\n`
            }
          }
        : {})
    });
  } catch (error) {
    console.error("[late-mark] decision notice failed:", (error as Error).message);
  }
}

/** On-demand evaluation for one month (default: the current ones). Bounded so it cannot sweep years. */
export async function recalculateLateMarks(actor: { id: string; role: string }, month: string | undefined, now: Date = new Date()): Promise<EvaluationResult> {
  assertDecider(actor);
  if (month) {
    const current = monthOfKey(todayKeyFor(now, null, serverTimezone));
    const back = monthsBetween(month, current);
    if (back < 0) throw new AppError(422, "That month has not started yet.");
    if (back > RECALC_MAX_MONTHS_BACK) throw new AppError(422, `Recalculate at most ${RECALC_MAX_MONTHS_BACK} months back.`);
  }
  const result = await runLateMarkEvaluation(now, month ? { month, actorId: actor.id } : { actorId: actor.id });
  await audit(actor.id, "attendance.late_marks_recalculated", "AttendanceLateMark", undefined, { month: month ?? null, ...result });
  return result;
}

/* ------------------------------------------------------------------ *
 * Payroll view (Round 5 reads this)
 * ------------------------------------------------------------------ */

export interface LateMarkMonthSummary {
  userId: string;
  month: string;
  lateCount: number;
  lateDates: string[];
  proposals: PublicLateMark[];
  /** Days still waiting for a decision. */
  pendingDays: number;
  /** Days taken from a leave balance by CONFIRMED proposals (a reversal takes them back out). */
  confirmedDeductionDays: number;
  /** Days of CONFIRMED proposals no balance covered: loss of pay for payroll. */
  unpaidDays: number;
  /** A confirmed deduction whose lates are gone: payroll should not treat it as final. */
  needsReview: boolean;
}

/**
 * One row per person for a month: the late count (recomputed now, so a correction shows), every
 * non-void proposal, and the confirmed deduction and unpaid days. Not gated on the rule being on:
 * confirmed deductions stay a payroll fact after the rule is switched off.
 */
export async function lateMarkMonthSummary(month: string, opts: { userIds?: readonly string[]; now?: Date } = {}): Promise<LateMarkMonthSummary[]> {
  const now = opts.now ?? new Date();
  const settings = await getAttendanceSettings();
  const rules = lateMarkRulesOf(settings) ?? lateMarkRulesOf({ ...settings, lateMarkEnabled: true })!;
  const people = await prisma.user.findMany({ where: { ...COUNTED_PEOPLE, ...(opts.userIds ? { id: { in: [...opts.userIds] } } : {}) }, select: PERSON_SELECT });
  const bounds = monthBounds(month);
  const lateBy = await loadLateDates(people, bounds.from, bounds.to, now, rules);
  const rows = people.length ? await prisma.attendanceLateMark.findMany({ where: { userId: { in: people.map((p) => p.id) }, month, status: { not: "VOID" } }, orderBy: { sequence: "asc" } }) : [];
  const names = await typeNames(rows);
  return people.map((p) => {
    const mine = rows.filter((r) => r.userId === p.id).map((r) => publicMark(r, names));
    const confirmed = mine.filter((m) => m.status === "CONFIRMED");
    const lateDates = lateBy.get(p.id) ?? [];
    return {
      userId: p.id,
      month,
      lateCount: lateDates.length,
      lateDates,
      proposals: mine,
      pendingDays: num(mine.filter((m) => m.status === "PROPOSED").reduce((s, m) => s + m.proposedDays, 0)),
      confirmedDeductionDays: num(confirmed.reduce((s, m) => s + m.deductedDays, 0)),
      unpaidDays: num(confirmed.reduce((s, m) => s + m.unpaidDays, 0)),
      needsReview: confirmed.some((m) => m.needsReview)
    };
  });
}
