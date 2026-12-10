/**
 * Pure calculations behind Attendance → Team → Insights. No figure is invented here: every input is
 * a field the API returned, and these functions only join, rank, compare and word them.
 *
 * RULE KEPT FROM lib/attendance-analytics.ts: a figure the server could not compute (null) stays
 * null all the way to the screen as "—", never 0.
 */
import type { AnalyticsPersonRow, TeamBreakdownDimension, TeamBreakdownRow, TeamDailyBar, TeamPersonOverview, TeamUnexplained } from "../services/attendance-api";
import { REPEATED_SHORT_DAYS } from "./work-hours";
import type { AbsenceBand, PatternDate, TeamAbsenceRow } from "../services/absence-api";

const DAY_MS = 86_400_000;

/** A person with this many late days in the period is listed under "Needs attention" even with nothing unexplained. */
export const LATE_ATTENTION_MIN = 3;

const dayOf = (iso: string) => new Date(`${iso}T12:00:00Z`);

/** The period of the same length that ends the day before `from`. */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const days = Math.round((dayOf(to).getTime() - dayOf(from).getTime()) / DAY_MS) + 1;
  const prevTo = new Date(dayOf(from).getTime() - DAY_MS);
  const prevFrom = new Date(prevTo.getTime() - (days - 1) * DAY_MS);
  return { from: prevFrom.toISOString().slice(0, 10), to: prevTo.toISOString().slice(0, 10) };
}

/** "1–10 Dec", "28 Nov – 10 Dec" or "28 Dec – 6 Jan 2027" (year only when it differs). */
export function periodLabel(from: string, to: string): string {
  const f = dayOf(from);
  const t = dayOf(to);
  const fmt = (d: Date, opts: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-GB", { ...opts, timeZone: "UTC" });
  if (f.getUTCFullYear() !== t.getUTCFullYear()) return `${fmt(f, { day: "numeric", month: "short", year: "numeric" })} – ${fmt(t, { day: "numeric", month: "short", year: "numeric" })}`;
  if (f.getUTCMonth() === t.getUTCMonth()) return f.getTime() === t.getTime() ? fmt(t, { day: "numeric", month: "short" }) : `${f.getUTCDate()}–${fmt(t, { day: "numeric", month: "short" })}`;
  return `${fmt(f, { day: "numeric", month: "short" })} – ${fmt(t, { day: "numeric", month: "short" })}`;
}

export type DeltaKind = "points" | "minutes" | "days" | "hours";

export interface Delta {
  /** Signed difference, in percentage points, minutes or days. */
  diff: number;
  direction: "up" | "down" | "flat";
  text: string;
}

/** Current minus previous, or null when either side is missing (no comparison is better than a wrong one). */
export function deltaOf(current: number | null | undefined, previous: number | null | undefined, kind: DeltaKind): Delta | null {
  if (current == null || previous == null) return null;
  const raw = kind === "points" ? (current - previous) * 100 : current - previous;
  const diff = Math.round(raw);
  if (diff === 0) return { diff: 0, direction: "flat", text: "no change" };
  const sign = diff > 0 ? "+" : "−";
  const abs = Math.abs(diff);
  let unit = "";
  if (kind === "points") unit = " pts";
  else if (kind === "minutes") unit = " min";
  else if (kind === "hours") unit = " h";
  else unit = abs === 1 ? " day" : " days";
  return { diff, direction: diff > 0 ? "up" : "down", text: `${sign}${abs}${unit}` };
}

/** "1 person" / "27 people". */
export function peopleText(n: number): string {
  return n === 1 ? "1 person" : `${n} people`;
}

export function daysText(n: number): string {
  return n === 1 ? "1 day" : `${n} days`;
}

/* ------------------------------------- needs attention ------------------------------------- */

export interface AttentionRow {
  userId: string;
  name: string;
  avatarUrl: string | null;
  /** Job title, then department, joined with a middle dot; empty when neither is set. */
  subtitle: string;
  unexplainedDates: string[];
  /** Null while lateness is off. */
  lateDays: number | null;
  /** Days short of the expected hours (worked hours from punches); null while that feature is off. */
  shortDays: number | null;
  /** 7.x: open late-mark proposals (waiting, or confirmed and flagged). Absent when none or the rule is off. */
  lateMarks?: number;
  /** 7.x absence score: the band (at or above the first threshold) and the score. Absent when none or off. */
  absenceBand?: AbsenceBand;
  absenceScore?: number | null;
  /** 7.x absence pattern: the dates behind a flagged pattern. Absent when not flagged or off. */
  patternDates?: PatternDate[];
}

function subtitleOf(o: Pick<TeamPersonOverview, "designation" | "department"> | undefined): string {
  return [o?.designation, o?.department].filter((s): s is string => Boolean(s)).join(" · ");
}

/**
 * Everyone who deserves a look, most serious first: more unexplained days, then more open late marks,
 * then more late days, then more short days, then name. Unexplained comes from the guard list for the
 * selected period; late days and short days (repeated: REPEATED_SHORT_DAYS or more, worked hours on)
 * from the overview; open late marks (7.x, only while that rule is on) from the analytics' `lateMarks`.
 */
export function attentionRows(
  unexplained: TeamUnexplained["items"],
  overview: readonly TeamPersonOverview[],
  rows: readonly AnalyticsPersonRow[],
  lateMarks: Readonly<Record<string, number>> = {},
  absence: readonly TeamAbsenceRow[] = []
): AttentionRow[] {
  // 7.x absence insights: a band at or above the first threshold, or a flagged pattern, earns a row.
  const absenceOf = new Map(absence.filter((a) => (a.band?.level ?? 0) > 0 || a.pattern?.flagged).map((a) => [a.userId, a]));
  const absenceFields = (id: string) => {
    const a = absenceOf.get(id);
    if (!a) return {};
    return {
      ...(a.band && a.band.level > 0 ? { absenceBand: a.band, absenceScore: a.score } : {}),
      ...(a.pattern?.flagged ? { patternDates: a.pattern.dates } : {})
    };
  };
  const marksOf = (id: string) => ({ ...(lateMarks[id] > 0 ? { lateMarks: lateMarks[id] } : {}), ...absenceFields(id) });
  const overviewOf = new Map(overview.map((o) => [o.userId, o]));
  const nameOf = new Map(rows.map((r) => [r.userId, r.name]));
  const out = new Map<string, AttentionRow>();
  for (const item of unexplained) {
    const o = overviewOf.get(item.user.id);
    out.set(item.user.id, {
      userId: item.user.id,
      name: item.user.name,
      avatarUrl: item.user.avatarUrl ?? o?.avatarUrl ?? null,
      subtitle: subtitleOf(o),
      unexplainedDates: [...item.days].sort((a, b) => b.localeCompare(a)),
      lateDays: o?.lateDays ?? null,
      shortDays: o?.work?.shortDays ?? null,
      ...marksOf(item.user.id)
    });
  }
  for (const o of overview) {
    const late = o.lateDays != null && o.lateDays >= LATE_ATTENTION_MIN;
    const short = (o.work?.shortDays ?? 0) >= REPEATED_SHORT_DAYS;
    const marked = (lateMarks[o.userId] ?? 0) > 0 || absenceOf.has(o.userId);
    if (out.has(o.userId) || (!late && !short && !marked)) continue;
    out.set(o.userId, {
      userId: o.userId,
      name: nameOf.get(o.userId) ?? "Unknown",
      avatarUrl: o.avatarUrl,
      subtitle: subtitleOf(o),
      unexplainedDates: [],
      lateDays: o.lateDays,
      shortDays: o.work?.shortDays ?? null,
      ...marksOf(o.userId)
    });
  }
  // Absence rows for people the overview does not carry (it always should; this keeps them anyway).
  for (const a of absenceOf.values()) {
    if (out.has(a.userId)) continue;
    out.set(a.userId, { userId: a.userId, name: a.name, avatarUrl: a.avatarUrl, subtitle: subtitleOf(a), unexplainedDates: [], lateDays: null, shortDays: null, ...marksOf(a.userId) });
  }
  return [...out.values()].sort(
    (a, b) =>
      b.unexplainedDates.length - a.unexplainedDates.length ||
      (b.absenceBand?.level ?? 0) - (a.absenceBand?.level ?? 0) ||
      (b.lateMarks ?? 0) - (a.lateMarks ?? 0) ||
      (b.lateDays ?? 0) - (a.lateDays ?? 0) ||
      (b.shortDays ?? 0) - (a.shortDays ?? 0) ||
      (b.patternDates?.length ?? 0) - (a.patternDates?.length ?? 0) ||
      a.name.localeCompare(b.name)
  );
}

/** Unexplained days and the people they belong to. */
export function unexplainedTotals(items: TeamUnexplained["items"]): { days: number; people: number } {
  return { days: items.reduce((n, i) => n + i.days.length, 0), people: items.length };
}

/* ------------------------------------------ summary ------------------------------------------ */

export interface SummaryInput {
  people: number;
  from: string;
  to: string;
  /** Null when the server suppressed the group or had nothing to divide by. */
  presenceRate: number | null;
  needAttention: number;
}

/** One plain sentence: "27 people · 1–10 Dec · 82% attendance, 3 people need a look". */
export function summarySentence(s: SummaryInput): string {
  const parts = [peopleText(s.people), periodLabel(s.from, s.to)];
  const attendance = s.presenceRate == null ? "attendance not available" : `${Math.round(s.presenceRate * 100)}% attendance`;
  let look = "nobody needs a look";
  if (s.needAttention === 1) look = "1 person needs a look";
  else if (s.needAttention > 1) look = `${s.needAttention} people need a look`;
  return `${parts.join(" · ")} · ${attendance}, ${look}`;
}

/* -------------------------------------------- trend -------------------------------------------- */

export interface TrendPoint {
  date: string;
  label: string;
  kind: TeamDailyBar["kind"];
  present: number;
  late: number;
  leave: number;
  /** Absent with a reason, a correction or a pending leave request on file (the server's absentExplained). */
  absent: number;
  unexplained: number;
}

/**
 * The chart rows, straight from the server's per-day split (absentExplained + unexplained = absent,
 * one computation on the server, so nothing is subtracted here). The stack shows "absent, reason
 * given" and "unexplained" on top: the bar's total is still everyone who was expected. Weekend and
 * holiday bars are empty on purpose and carry their kind so the chart can mute them.
 */
export function trendPoints(daily: readonly TeamDailyBar[]): TrendPoint[] {
  return daily.map((d) => ({
    date: d.date,
    label: dayOf(d.date).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }),
    kind: d.kind,
    present: d.present,
    late: d.late,
    leave: d.leave,
    absent: d.absentExplained,
    unexplained: d.unexplained
  }));
}

/** A sentence for a screen reader and a table-less summary under the chart. */
export function trendSummary(points: readonly TrendPoint[]): string {
  const working = points.filter((p) => p.kind === "WORKING");
  if (working.length === 0) return "No working days in this period.";
  const sum = (k: "present" | "late" | "leave" | "absent" | "unexplained") => working.reduce((n, p) => n + p[k], 0);
  const worst = [...working].sort((a, b) => b.absent + b.unexplained - (a.absent + a.unexplained))[0];
  const away = worst.absent + worst.unexplained;
  const tail = away > 0 ? ` Most people away on ${worst.label} (${away} absent).` : "";
  return `${working.length} working days: ${sum("present")} present, ${sum("late")} late, ${sum("leave")} on leave, ${sum("absent")} absent, ${sum("unexplained")} unexplained person-days.${tail}`;
}

/* ----------------------------------------- breakdown ----------------------------------------- */

export type BreakdownSortKey = "label" | "people" | "presenceRate" | "lateDays" | "unexplained" | "overtimeHours" | "shortDays";

export interface BreakdownView extends TeamBreakdownRow {
  /** Unexplained days of the people in this group; null for a suppressed group. */
  unexplained: number | null;
}

/** Sort rows; a missing value always sorts last whatever the direction, as the server does. */
export function sortBreakdown(rows: readonly BreakdownView[], key: BreakdownSortKey, dir: "asc" | "desc"): BreakdownView[] {
  const sign = dir === "asc" ? 1 : -1;
  const value = (r: BreakdownView): number | string | null => (key === "label" ? r.label : (r[key] ?? null));
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x == null && y == null) return a.label.localeCompare(b.label);
    if (x == null) return 1;
    if (y == null) return -1;
    const cmp = typeof x === "string" ? x.localeCompare(y as string) : x - (y as number);
    return cmp * sign || a.label.localeCompare(b.label);
  });
}

const NONE_KEY = "__none__";

/** The Team-filter value of the group a person falls into for one dimension (matches the server's breakdown rows). */
export function groupValueOf(dimension: TeamBreakdownDimension, p: Pick<TeamPersonOverview, "department" | "managerId" | "siteId">): string {
  if (dimension === "department") return p.department?.trim() || NONE_KEY;
  return (dimension === "manager" ? p.managerId : p.siteId) ?? NONE_KEY;
}

/** Join the unexplained days onto each group by the people's own org facts. */
export function withUnexplained(
  dimension: TeamBreakdownDimension,
  rows: readonly TeamBreakdownRow[],
  items: TeamUnexplained["items"],
  people: readonly TeamPersonOverview[]
): BreakdownView[] {
  const byUser = new Map(people.map((p) => [p.userId, p]));
  const perGroup = new Map<string, number>();
  for (const item of items) {
    const person = byUser.get(item.user.id);
    if (!person) continue;
    const g = groupValueOf(dimension, person).toLowerCase();
    perGroup.set(g, (perGroup.get(g) ?? 0) + item.days.length);
  }
  return rows.map((r) => ({ ...r, unexplained: r.suppressed ? null : (perGroup.get(r.filterValue.toLowerCase()) ?? 0) }));
}
