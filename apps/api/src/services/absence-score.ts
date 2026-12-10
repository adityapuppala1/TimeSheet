/**
 * Absence insights, the PURE half: the Bradford factor (S x S x D) and the absence pattern flag.
 * No I/O: absence-score.service.ts loads the facts once for everybody in scope and calls these, so
 * every rule below is unit-tested on fixtures (tests/unit/absence-score.test.ts).
 *
 * WHAT COUNTS (classifyAbsenceDay), in this order:
 *   1. a weekly off (the person's shift days, else the workspace working days) or a holiday is
 *      NEUTRAL: it never counts and never breaks a spell;
 *   2. approved leave of a type flagged "counts toward absence score" COUNTS (a half day = 0.5);
 *   3. a full day of any other approved leave (planned leave, parental, bereavement ...) is NEUTRAL:
 *      it is never counted, and time away does not split one absence into two;
 *   4. an ABSENT working day (over, no punch, no leave) COUNTS as unapproved absence only when the
 *      workspace counts those, attendance is tracked for that person on that day, and nothing is
 *      pending or logged for it (a pending leave request or correction, or time on a timesheet);
 *   5. anything else (a worked day, a day not over yet) BREAKS a spell.
 *
 * A SPELL is a run of counted days with no breaking day between them: weekends, holidays, shift
 * off-days and other approved leave between two counted days do not split it.
 */
import type { AttendanceDayStatus } from "./attendance-day-status.js";

export type AbsenceDayKind = "COUNTED" | "NEUTRAL" | "BREAK";
export type AbsenceSource = "LEAVE" | "UNAPPROVED";

export interface ClassifiedDay {
  date: string;
  kind: AbsenceDayKind;
  /** Counted days only: 1, or 0.5 for a half day. */
  amount: number;
  source?: AbsenceSource;
  /** The leave type's name behind a counted leave day. */
  leaveType?: string | null;
  /** What the day was, for the pattern rule's "next to a holiday or leave" walk. */
  off?: "WEEKLY_OFF" | "HOLIDAY" | "PLANNED_LEAVE";
}

export interface ClassifyInput {
  date: string;
  /** resolveDayStatus for the day, given the person's leave and punch. */
  status: AttendanceDayStatus;
  /** Approved leave of flagged types on the day: 0, 0.5 or 1. */
  flaggedLeave: number;
  /** Approved leave of every other type on the day: 0, 0.5 or 1. */
  otherLeave: number;
  flaggedLeaveType?: string | null;
  /** Unapproved absence is counted for this person on this day (setting on, tracked, joined). */
  countUnapproved: boolean;
  /** A pending leave request, a pending/approved correction or logged time explains the day. */
  explained: boolean;
}

/** One day, classified (the order in the file header). Pure. */
export function classifyAbsenceDay(input: ClassifyInput): ClassifiedDay {
  const base = { date: input.date, amount: 0 };
  if (input.status === "WEEKEND") return { ...base, kind: "NEUTRAL", off: "WEEKLY_OFF" };
  if (input.status === "HOLIDAY") return { ...base, kind: "NEUTRAL", off: "HOLIDAY" };
  if (input.flaggedLeave > 0) {
    return { date: input.date, kind: "COUNTED", amount: Math.min(1, input.flaggedLeave), source: "LEAVE", leaveType: input.flaggedLeaveType ?? null };
  }
  if (input.otherLeave >= 1 || input.status === "LEAVE") return { ...base, kind: "NEUTRAL", off: "PLANNED_LEAVE" };
  if (input.status === "ABSENT" && input.countUnapproved && !input.explained) {
    return { date: input.date, kind: "COUNTED", amount: Math.max(0.5, 1 - input.otherLeave), source: "UNAPPROVED" };
  }
  // A half day of planned leave with the other half worked or not yet over, a worked day, today.
  if (input.status === "PENDING") return { ...base, kind: "NEUTRAL" };
  return { ...base, kind: "BREAK" };
}

export interface Spell {
  start: string;
  end: string;
  /** Counted days in the spell (half days are 0.5). */
  days: number;
  dates: string[];
}

/** Spells from days in ascending date order (gaps in the list are treated as neutral). Pure. */
export function spellsOf(days: readonly ClassifiedDay[]): Spell[] {
  const out: Spell[] = [];
  let current: Spell | null = null;
  for (const d of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    if (d.kind === "COUNTED") {
      if (current) {
        current.end = d.date;
        current.days += d.amount;
        current.dates.push(d.date);
      } else {
        current = { start: d.date, end: d.date, days: d.amount, dates: [d.date] };
        out.push(current);
      }
    } else if (d.kind === "BREAK") {
      current = null;
    }
  }
  return out;
}

export interface BradfordResult {
  spells: number;
  days: number;
  /** S x S x D, rounded to a whole number (half days make D fractional). */
  score: number;
}

/** S x S x D. Pure. */
export function bradfordOf(spells: readonly Spell[]): BradfordResult {
  const s = spells.length;
  const d = Math.round(spells.reduce((sum, x) => sum + x.days, 0) * 10) / 10;
  return { spells: s, days: d, score: Math.round(s * s * d) };
}

export interface BandConfig {
  /** Ascending. */
  thresholds: readonly [number, number, number];
  labels: readonly [string, string, string];
}

export const DEFAULT_BANDS: BandConfig = { thresholds: [50, 125, 400], labels: ["Review", "Concern", "Serious"] };

export interface Band {
  /** 0 = below the first threshold, 1..3 = that threshold's band. */
  level: 0 | 1 | 2 | 3;
  label: string | null;
  threshold: number | null;
}

/** The band a score is in: AT or above a threshold is in its band. Pure. */
export function bandOf(score: number, cfg: BandConfig): Band {
  for (let i = 2; i >= 0; i -= 1) {
    if (score >= cfg.thresholds[i]) return { level: (i + 1) as 1 | 2 | 3, label: cfg.labels[i], threshold: cfg.thresholds[i] };
  }
  return { level: 0, label: null, threshold: null };
}

/** Why a band can't be saved, or null: thresholds must be whole, positive and strictly rising. Pure. */
export function bandsProblem(thresholds: readonly number[]): string | null {
  if (thresholds.some((t) => !Number.isInteger(t) || t < 1)) return "Each threshold must be a whole number of at least 1.";
  if (!(thresholds[0] < thresholds[1] && thresholds[1] < thresholds[2])) return "The three thresholds must rise: the first below the second, the second below the third.";
  return null;
}

/* ------------------------------------------------------------------ *
 * The absence pattern
 * ------------------------------------------------------------------ */

/**
 * The first and last working weekdays of a week pattern, cyclically (0 = Sunday). Mon-Fri gives
 * Monday and Friday; Sun-Thu gives Sunday and Thursday; a seven-day week has neither. Pure.
 */
export function weekEdges(workingDays: readonly number[]): { first: Set<number>; last: Set<number> } {
  const set = new Set(workingDays);
  const first = new Set<number>();
  const last = new Set<number>();
  if (set.size === 0 || set.size === 7) return { first, last };
  for (const d of set) {
    if (!set.has((d + 6) % 7)) first.add(d);
    if (!set.has((d + 1) % 7)) last.add(d);
  }
  return { first, last };
}

export type PatternReason = "WEEK_START" | "WEEK_END" | "NEXT_TO_HOLIDAY" | "NEXT_TO_LEAVE";

export interface PatternDate {
  date: string;
  reasons: PatternReason[];
}

export interface PatternResult {
  flagged: boolean;
  /** Counted absence days in the window. */
  total: number;
  /** Of those, the days on a week edge or next to a holiday / leave. */
  matching: number;
  /** matching / total, 0..1 (0 when nothing counted). */
  share: number;
  dates: PatternDate[];
}

function shiftKey(dateKey: string, days: number): string {
  const d = new Date(`${dateKey}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Walks from `date` in `step` direction over weekly offs (at most a week) and says what it lands
 * on: a holiday, a block of other approved leave, or nothing of note. Pure.
 */
export function neighbourOff(date: string, step: 1 | -1, dayOf: (d: string) => ClassifiedDay | undefined): "HOLIDAY" | "PLANNED_LEAVE" | null {
  let d = shiftKey(date, step);
  for (let i = 0; i < 7; i += 1) {
    const day = dayOf(d);
    if (!day) return null;
    if (day.off === "HOLIDAY") return "HOLIDAY";
    if (day.off === "PLANNED_LEAVE") return "PLANNED_LEAVE";
    if (day.off !== "WEEKLY_OFF") return null;
    d = shiftKey(d, step);
  }
  return null;
}

export interface PatternConfig {
  /** 1..100: the share of counted days that must match. */
  sharePercent: number;
  /** At least this many matching days. */
  minDays: number;
}

/**
 * The pattern over the counted days on or after `from` (days before it are only looked at as
 * neighbours). `workingDaysOn` gives the
 * person's working weekdays ON that date (their shift's, else the workspace's), so a Sunday-Thursday
 * shift's edges are Sunday and Thursday. Flagged when at least `minDays` counted days match AND they
 * are at least `sharePercent` of all counted days. Pure.
 */
export function absencePatternOf(days: readonly ClassifiedDay[], workingDaysOn: (date: string) => readonly number[], cfg: PatternConfig, from = ""): PatternResult {
  // Every loaded day is a neighbour; only the window's own days are judged.
  const byDate = new Map(days.map((d) => [d.date, d]));
  const counted = days.filter((d) => d.kind === "COUNTED" && d.date >= from);
  const dates: PatternDate[] = [];
  for (const d of counted) {
    const reasons: PatternReason[] = [];
    const weekday = new Date(`${d.date}T12:00:00Z`).getUTCDay();
    const edges = weekEdges(workingDaysOn(d.date));
    if (edges.first.has(weekday)) reasons.push("WEEK_START");
    if (edges.last.has(weekday)) reasons.push("WEEK_END");
    const around = [neighbourOff(d.date, -1, (k) => byDate.get(k)), neighbourOff(d.date, 1, (k) => byDate.get(k))];
    if (around.includes("HOLIDAY")) reasons.push("NEXT_TO_HOLIDAY");
    if (around.includes("PLANNED_LEAVE")) reasons.push("NEXT_TO_LEAVE");
    if (reasons.length) dates.push({ date: d.date, reasons });
  }
  const total = counted.length;
  const matching = dates.length;
  const share = total > 0 ? matching / total : 0;
  const flagged = matching >= Math.max(1, cfg.minDays) && share * 100 >= cfg.sharePercent;
  return { flagged, total, matching, share: Math.round(share * 1000) / 1000, dates };
}
