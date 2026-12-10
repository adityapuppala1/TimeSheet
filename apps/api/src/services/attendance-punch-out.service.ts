/**
 * Punch-out reminder and auto-close of forgotten punch-outs (7.x). Two workspace settings, both OFF
 * by default (GlobalAttendanceSettings.punchOutReminderEnabled / autoPunchOutEnabled):
 *
 *   - REMINDER: someone still punched in `punchOutReminderAfterMinutes` after their shift end gets
 *     ONE in-app notification for that day.
 *   - AUTO-CLOSE: a day still open `autoPunchOutAfterMinutes` after the shift end is closed with the
 *     punch-out AT THE SHIFT END (never the time the sweep ran, never later than now) and marked
 *     `autoClosedAt`, so every view can say the hours are a guess. Audited, and the person is told
 *     once, with a link to the correction flow.
 *
 * THE SHIFT END is the end of the person's working window for that work date
 * (attendance-work-window.ts, the one resolver every attendance surface uses): their shift, else the
 * WORKSPACE DAY, the expected start (GlobalAttendanceSettings.expectedStartMinute, 10:00 unless an
 * admin changed it) plus their expected daily hours (their weekly capacity, else the workspace
 * default, ÷ working days: the per-day figure leave-calc.ts uses). The instant is taken in the person's own timezone
 * (shiftEndUtc → zonedWallTimeToUtc), never the server's. Someone who punched in AFTER that end is
 * measured from their punch-in instead, so a late start is not closed minutes after it began.
 *
 * ONCE, EVERYWHERE. Both writes are conditional updates on the record itself, so two workers (two
 * API replicas, a re-run after a crash) and a person punching out at the same moment cannot double
 * up: the reminder claims `punchOutReminderAt` (null → now) and only the claimer notifies; the close
 * claims "still open" (punchOutAt null, not voided, not already closed, not a correction) and only the
 * claimer audits and notifies. A real punch-out that lands first makes the close a no-op; one that
 * lands after it replaces the guess and clears the marker (attendance-ingest.service.ts).
 *
 * NEVER TOUCHED: a day with a punch-out, a revoked (voided) day, and a day with an APPROVED correction
 * (the person already said what the day was). Only recent days are looked at (LOOKBACK_DAYS), so
 * switching the feature on does not sweep years of history, and a reminder is only sent inside its
 * own window (REMINDER_WINDOW_MS), so nobody is told today about last week.
 *
 * EMAIL: both go through dispatchNotification, so each email copy inherits every gate there: its own
 * category toggle (emailPunchOutReminder and emailAutoPunchOut, both ON by default), the per-role mute
 * matrix, an active recipient, and no super-admin audit BCC (notify.service.ts#skipsAuditBcc). The
 * claim above comes first and the email is the detached last step of the dispatch, so a re-run never
 * mails twice and a failed send never undoes the bell row or stops the sweep.
 */
import type { AttendanceSourceKind } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { isAttendanceOn } from "./attendance-punch.service.js";
import { getPlanningSettings } from "./planning.service.js";
import { shiftsForUsersInRange, workWindowLookup, type WorkWindowLookup } from "./attendance-shift.service.js";
import { shiftEndUtc } from "./attendance-day-status.js";
import { audit } from "./audit.service.js";
import { dispatchNotification } from "./notify.service.js";
import { templates } from "./mail-templates.js";
import { lockedMonthsAmong, monthsBetweenKeys } from "./payroll-month-guard.service.js";

const MINUTE_MS = 60_000;
/** Work dates older than this many days (UTC) are never swept: the longest auto-close (24h after a
 *  night shift that ends the next morning) plus a day of timezone slack fits inside it. */
export const LOOKBACK_DAYS = 4;
/** A reminder is only worth sending in the hours after its threshold, not days later. */
export const REMINDER_WINDOW_MS = 12 * 60 * MINUTE_MS;
/** A bound on one sweep, so a backlog is worked through over a few ticks rather than in one. */
const MAX_PER_RUN = 2000;

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** The workspace day now lives in the shared window resolver; re-exported for existing callers. */
export { workspaceDayWindow } from "./attendance-work-window.js";

/** The instant the thresholds count from: the shift end, or the punch-in when it came later. Pure. */
export function punchOutBaseline(punchInAt: Date, shiftEnd: Date): Date {
  return punchInAt.getTime() > shiftEnd.getTime() ? punchInAt : shiftEnd;
}

export type PunchOutAction = "AUTO_CLOSE" | "REMIND" | null;

/**
 * What the sweep should do with one open day. Pure (tests/unit/attendance-punch-out.test.ts).
 * `protectedDay`: an approved correction owns the day, so nothing happens to it.
 */
export function punchOutActionFor(input: {
  now: Date;
  baseline: Date;
  reminderAfterMinutes: number | null;
  autoAfterMinutes: number | null;
  alreadyReminded: boolean;
  protectedDay: boolean;
}): PunchOutAction {
  if (input.protectedDay) return null;
  const now = input.now.getTime();
  const base = input.baseline.getTime();
  if (input.autoAfterMinutes != null && now >= base + input.autoAfterMinutes * MINUTE_MS) return "AUTO_CLOSE";
  if (input.reminderAfterMinutes == null || input.alreadyReminded) return null;
  const due = base + input.reminderAfterMinutes * MINUTE_MS;
  return now >= due && now < due + REMINDER_WINDOW_MS ? "REMIND" : null;
}

interface OpenRecord {
  id: string;
  userId: string;
  workDate: Date;
  punchInAt: Date;
  source: AttendanceSourceKind;
  punchOutReminderAt: Date | null;
  user: { id: string; name?: string | null; managerId: string | null; timezone: string | null; weeklyCapacityHours?: number | { toString(): string } | null };
}

export interface PunchOutSweepResult {
  reminded: number;
  closed: number;
}

/** "userId|YYYY-MM-DD" of every day in range that has an APPROVED correction. */
async function approvedCorrectionDays(userIds: string[], from: string, to: string): Promise<Set<string>> {
  const rows = await prisma.attendanceRegularizationRequest.findMany({
    where: { userId: { in: userIds }, status: "APPROVED", workDate: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
    select: { userId: true, workDate: true }
  });
  return new Set(rows.map((r) => `${r.userId}|${toKey(r.workDate)}`));
}

async function remind(r: OpenRecord, dateKey: string, endLabel: string, now: Date): Promise<boolean> {
  // The claim IS the dedupe: only the caller whose update flips null → now sends anything.
  const { count } = await prisma.attendanceRecord.updateMany({
    where: { id: r.id, punchOutAt: null, voidedAt: null, punchOutReminderAt: null },
    data: { punchOutReminderAt: now }
  });
  if (count !== 1) return false;
  const body = `Your day on ${dateKey} was due to end at ${endLabel}. Punch out when you finish so your hours are right.`;
  const name = r.user.name ?? "";
  await dispatchNotification({
    userId: r.userId,
    category: "reminder.punch_out",
    title: "You are still punched in",
    body,
    link: "/app/attendance",
    email: {
      templateKey: "reminder.punch_out",
      vars: { name, date: dateKey, endTime: endLabel },
      fallback: {
        subject: `You are still punched in (${dateKey})`,
        html: templates.punchOutReminder({ name, date: dateKey, endTime: endLabel })
      },
      text: plainText("You are still punched in", body, "/app/attendance")
    }
  });
  return true;
}

/** The text/plain alternative: the in-app wording plus the one link. `{{appUrl}}` is the tenant's own
 *  host, filled in by dispatchNotification exactly as it is for the HTML. */
export function plainText(title: string, body: string, path: string): string {
  return `${title}\n\n${body}\n\n{{appUrl}}${path}\n`;
}

async function autoClose(
  r: OpenRecord,
  dateKey: string,
  closeAt: Date,
  meta: { shiftEnd: Date; endLabel: string; fromPunchIn: boolean; afterMinutes: number; correctionsOn: boolean },
  now: Date
): Promise<boolean> {
  // Conditional: only a day that is STILL open, live, unclosed and not taken over by a correction.
  // A punch-out (the person's own, or a device's) that landed first wins; this then changes nothing.
  const { count } = await prisma.attendanceRecord.updateMany({
    where: { id: r.id, punchOutAt: null, voidedAt: null, autoClosedAt: null, source: { not: "REGULARIZATION" } },
    data: { punchOutAt: closeAt, autoClosedAt: now }
  });
  if (count !== 1) return false;
  await audit(
    undefined,
    "attendance.auto_punched_out",
    "AttendanceRecord",
    r.id,
    { userId: r.userId, workDate: dateKey, punchOutAt: closeAt.toISOString(), shiftEnd: meta.shiftEnd.toISOString(), afterMinutes: meta.afterMinutes },
    { actorType: "SYSTEM", actorLabel: "punch-out-sweep", before: { punchOutAt: null }, after: { punchOutAt: closeAt.toISOString(), autoClosed: true } }
  );
  const when = meta.fromPunchIn ? "at your punch-in time" : `at your shift end (${meta.endLabel})`;
  const fix = meta.correctionsOn ? "Request a correction if the time is wrong." : "Ask your manager if the time is wrong.";
  const title = "Your punch-out was closed automatically";
  const body = `Your punch-out for ${dateKey} was closed automatically ${when}. ${fix}`;
  // Opens that day on My attendance, where "Request correction" lives (Regularization.tsx).
  const link = `/app/attendance?day=${dateKey}`;
  const actionLabel = meta.correctionsOn ? "Request a correction" : "Open My attendance";
  const name = r.user.name ?? "";
  await dispatchNotification({
    userId: r.userId,
    category: "attendance.auto_punch_out",
    title,
    body,
    link,
    email: {
      templateKey: "attendance.auto_punch_out",
      vars: { name, date: dateKey, closedAt: when, fixHint: fix, actionLabel },
      fallback: {
        subject: `Your punch-out for ${dateKey} was closed automatically`,
        html: templates.autoPunchOut({ name, date: dateKey, closedAt: when, fixHint: fix, actionLabel })
      },
      text: plainText(title, body, link)
    }
  });
  return true;
}

/**
 * One sweep for the current tenant. Runs from the reminder worker every few minutes; safe to run
 * on several replicas at once and to re-run (see the file header).
 */
export async function runPunchOutSweep(now: Date = new Date()): Promise<PunchOutSweepResult> {
  const result: PunchOutSweepResult = { reminded: 0, closed: 0 };
  const settings = await getAttendanceSettings();
  const remindOn = Boolean(settings?.punchOutReminderEnabled);
  const autoOn = Boolean(settings?.autoPunchOutEnabled);
  if (!settings?.attendanceEnabled || (!remindOn && !autoOn)) return result;
  if (!(await isAttendanceOn())) return result;

  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - LOOKBACK_DAYS));
  const open: OpenRecord[] = await prisma.attendanceRecord.findMany({
    where: { punchOutAt: null, voidedAt: null, autoClosedAt: null, workDate: { gte: since } },
    select: {
      id: true,
      userId: true,
      workDate: true,
      punchInAt: true,
      source: true,
      punchOutReminderAt: true,
      user: { select: { id: true, name: true, managerId: true, timezone: true, weeklyCapacityHours: true } }
    },
    orderBy: { workDate: "asc" },
    take: MAX_PER_RUN
  });
  if (open.length === 0) return result;

  const keys = open.map((r) => toKey(r.workDate)).sort((a, b) => a.localeCompare(b));
  const from = keys[0];
  const to = keys.at(-1)!;
  const people = [...new Map(open.map((r) => [r.user.id, { id: r.user.id, managerId: r.user.managerId, weeklyCapacityHours: r.user.weeklyCapacityHours ?? null }])).values()];
  const [planning, shiftOf, corrected, locked] = await Promise.all([
    getPlanningSettings(),
    shiftsForUsersInRange(people, from, to),
    approvedCorrectionDays(people.map((p) => p.id), from, to),
    // A locked payroll month is frozen: no reminder, no automatic punch-out for its days.
    lockedMonthsAmong(monthsBetweenKeys(from, to), settings)
  ]);
  const rules: SweepRules = {
    windowOf: workWindowLookup(people, (userId, dateKey) => shiftOf.get(userId)?.(dateKey) ?? null, {
      expectedStartMinute: settings.expectedStartMinute ?? 600,
      defaultWeeklyCapacityHours: planning.defaultWeeklyCapacityHours,
      workingDays: planning.workingDays
    }),
    reminderAfter: remindOn ? Number(settings.punchOutReminderAfterMinutes ?? 30) : null,
    autoAfter: autoOn ? Number(settings.autoPunchOutAfterMinutes ?? 240) : null,
    correctionsOn: Boolean(settings.regularizationEnabled),
    corrected,
    locked
  };

  for (const r of open) {
    try {
      const done = await sweepOne(r, rules, now);
      if (done === "AUTO_CLOSE") result.closed += 1;
      if (done === "REMIND") result.reminded += 1;
    } catch (error) {
      // One person's failure must not stop everyone else's day being closed.
      console.error(`[attendance.punch_out] record ${r.id} failed:`, (error as Error).message);
    }
  }
  return result;
}

interface SweepRules {
  /** The person's window on a work date: their shift, else the workspace day (attendance-work-window.ts). */
  windowOf: WorkWindowLookup;
  reminderAfter: number | null;
  autoAfter: number | null;
  correctionsOn: boolean;
  corrected: Set<string>;
  /** Locked payroll months ("YYYY-MM"): their days are left alone. */
  locked: Set<string>;
}

/** One open day: work out its shift end, decide, and act. Returns what was actually done. */
async function sweepOne(r: OpenRecord, rules: SweepRules, now: Date): Promise<PunchOutAction> {
  const dateKey = toKey(r.workDate);
  if (rules.locked.has(dateKey.slice(0, 7))) return null;
  const window = rules.windowOf(r.userId, dateKey);
  const shiftEnd = shiftEndUtc(dateKey, window, r.user.timezone, serverTimezone);
  const baseline = punchOutBaseline(r.punchInAt, shiftEnd);
  const action = punchOutActionFor({
    now,
    baseline,
    reminderAfterMinutes: rules.reminderAfter,
    autoAfterMinutes: rules.autoAfter,
    alreadyReminded: Boolean(r.punchOutReminderAt),
    protectedDay: r.source === "REGULARIZATION" || rules.corrected.has(`${r.userId}|${dateKey}`)
  });
  const endLabel = clock(window.endMinute);
  if (action === "REMIND") return (await remind(r, dateKey, endLabel, now)) ? "REMIND" : null;
  if (action !== "AUTO_CLOSE") return null;
  // The shift end, never later than now (it always is earlier: the threshold is after it).
  const closeAt = new Date(Math.min(baseline.getTime(), now.getTime()));
  const meta = { shiftEnd, endLabel, fromPunchIn: baseline !== shiftEnd, afterMinutes: rules.autoAfter ?? 0, correctionsOn: rules.correctionsOn };
  return (await autoClose(r, dateKey, closeAt, meta, now)) ? "AUTO_CLOSE" : null;
}
