/**
 * Pure wording and ordering for the 7.x absence insights (absence score, absence pattern) and the
 * leave coverage warning. No figure is computed here: every number comes from the API, and these
 * functions only word, sort and join them (tests/unit/absence-insights.test.ts).
 */
import type { AbsenceBand, AbsenceSpell, PatternDate, PatternReason, TeamAbsenceRow } from "../services/absence-api";
import type { CalendarCoverageDay, CoverageResult } from "../services/leave-api";

const dayOf = (iso: string) => new Date(`${iso}T12:00:00Z`);
export const shortDate = (iso: string) => dayOf(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const weekdayDate = (iso: string) => dayOf(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** Badge tone for a band: the top band is the strongest; below the first threshold there is no badge. */
export function bandVariant(level: number): "warning" | "destructive" | "muted" {
  if (level >= 3) return "destructive";
  if (level >= 1) return "warning";
  return "muted";
}

/** "Review · 64" for a badge, or null below the first threshold. */
export function bandBadgeText(band: AbsenceBand | null | undefined, score: number | null | undefined): string | null {
  if (!band || band.level === 0 || !band.label) return null;
  return score == null ? band.label : `${band.label} · ${score}`;
}

/** Days as the screen says them: "1 day", "2.5 days". */
export function daysWord(n: number): string {
  const v = Number.isInteger(n) ? String(n) : n.toFixed(1);
  return `${v} ${n === 1 ? "day" : "days"}`;
}

/** "3 Mar" or "3–5 Mar" or "28 Feb – 2 Mar". */
export function spellRangeText(spell: Pick<AbsenceSpell, "start" | "end">): string {
  if (spell.start === spell.end) return shortDate(spell.start);
  const a = dayOf(spell.start);
  const b = dayOf(spell.end);
  if (a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear()) return `${a.getUTCDate()}–${shortDate(spell.end)}`;
  return `${shortDate(spell.start)} – ${shortDate(spell.end)}`;
}

/** What a spell was made of: "Sick leave", "Unapproved absence", or both. */
export function spellSourceText(spell: AbsenceSpell): string {
  const parts = new Set(spell.items.map((i) => (i.source === "LEAVE" ? (i.leaveType ?? "Leave") : "Unapproved absence")));
  return [...parts].join(", ");
}

/** The score in plain words, the way a person reading their own would want it. */
export function scoreExplanation(spells: number, days: number, score: number): string {
  if (spells === 0) return "No counted absence in the last 52 weeks, so the score is 0.";
  const spellWord = spells === 1 ? "1 separate absence" : `${spells} separate absences`;
  return `${spellWord} adding up to ${daysWord(days)} in the last 52 weeks: ${spells} × ${spells} × ${days} = ${score}. Several short absences score higher than one long one.`;
}

const REASON_TEXT: Record<PatternReason, string> = {
  WEEK_START: "first day of the working week",
  WEEK_END: "last day of the working week",
  NEXT_TO_HOLIDAY: "next to a holiday",
  NEXT_TO_LEAVE: "next to other leave"
};

export function patternReasonText(reasons: readonly PatternReason[]): string {
  return reasons.map((r) => REASON_TEXT[r]).join(", ");
}

/** "Thu 4 Dec (last day of the working week)" per date, newest first. */
export function patternDateLines(dates: readonly PatternDate[]): string[] {
  return [...dates].sort((a, b) => b.date.localeCompare(a.date)).map((d) => `${weekdayDate(d.date)} (${patternReasonText(d.reasons)})`);
}

/** "4 of 6 counted days" for the pattern badge's title. */
export function patternSummary(matching: number, total: number): string {
  return `${matching} of ${total} counted ${total === 1 ? "day" : "days"} fall around weekends or holidays`;
}

/* --------------------------------------- the people table --------------------------------------- */

export type AbsenceSortKey = "name" | "score" | "spells" | "days" | "pattern";

/** Sorted rows; a missing value always sorts last whatever the direction. */
export function sortAbsenceRows(rows: readonly TeamAbsenceRow[], key: AbsenceSortKey, dir: "asc" | "desc"): TeamAbsenceRow[] {
  const sign = dir === "asc" ? 1 : -1;
  const value = (r: TeamAbsenceRow): number | string | null => {
    if (key === "name") return r.name;
    if (key === "pattern") return r.pattern ? r.pattern.matching : null;
    return r[key];
  };
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x == null && y == null) return a.name.localeCompare(b.name);
    if (x == null) return 1;
    if (y == null) return -1;
    const cmp = typeof x === "string" ? x.localeCompare(y as string) : x - (y as number);
    return cmp * sign || a.name.localeCompare(b.name);
  });
}

/** The rows worth a look for "Needs attention": in a band, or a flagged pattern. */
export function absenceAttention(rows: readonly TeamAbsenceRow[]): Map<string, { band: AbsenceBand | null; score: number | null; pattern: PatternDate[] | null }> {
  const out = new Map<string, { band: AbsenceBand | null; score: number | null; pattern: PatternDate[] | null }>();
  for (const r of rows) {
    const banded = (r.band?.level ?? 0) > 0;
    const pattern = r.pattern?.flagged ? r.pattern.dates : null;
    if (banded || pattern) out.set(r.userId, { band: banded ? r.band : null, score: banded ? r.score : null, pattern });
  }
  return out;
}

/* ------------------------------------------ coverage ------------------------------------------ */

const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export interface CoverageLine {
  date: string;
  text: string;
  /** Approvers only: who is already off (approved), and who has asked (pending), within their scope. */
  names: string | null;
  soft: boolean;
}

/**
 * One line per day the request would push the group over the threshold: "4 of 10 in Engineering
 * would be off on 18 Dec". With pending requests counted the same day may be over too: that is a
 * softer line ("would be, if pending requests are approved"). Days that are fine are left out.
 */
export function coverageLines(c: CoverageResult | null | undefined): CoverageLine[] {
  if (!c?.evaluated || !c.group) return [];
  const label = c.group.label;
  const out: CoverageLine[] = [];
  for (const d of c.days) {
    if (!d.over && !d.overWithPending) continue;
    const names = namesText(d.names);
    if (d.over) out.push({ date: d.date, text: `${num(d.wouldBeOff)} of ${d.size} in ${label} would be off on ${shortDate(d.date)}`, names, soft: false });
    else out.push({ date: d.date, text: `${num(d.wouldBeOff + d.pendingOff)} of ${d.size} in ${label} would be off on ${shortDate(d.date)} if pending requests are approved too`, names, soft: true });
  }
  return out;
}

/** "Off: Asha, Ben · Asked: Cara", or null when there are no names to show. */
function namesText(names: { approved: string[]; pending: string[] } | undefined): string | null {
  if (!names) return null;
  const parts: string[] = [];
  if (names.approved.length) parts.push(`Off: ${names.approved.join(", ")}`);
  if (names.pending.length) parts.push(`Asked: ${names.pending.join(", ")}`);
  return parts.join(" · ") || null;
}

/** The threshold in words: "more than 30% or more than 3 people". */
export function thresholdText(t: CoverageResult["threshold"]): string {
  const parts: string[] = [];
  if (t.percent != null) parts.push(`more than ${t.percent}%`);
  if (t.people != null) parts.push(`more than ${t.people} ${t.people === 1 ? "person" : "people"}`);
  return parts.join(" or ");
}

/** Team calendar: the dates to mark, and a tooltip line each. */
export function calendarCoverageMarks(days: readonly CalendarCoverageDay[]): Map<string, { over: boolean; text: string }> {
  const out = new Map<string, { over: boolean; text: string }>();
  for (const d of days) {
    const over = d.groups.some((g) => g.over);
    const text = d.groups
      .map((g) => (g.over ? `${num(g.approvedOff)} of ${g.size} in ${g.label} are off` : `${num(g.approvedOff + g.pendingOff)} of ${g.size} in ${g.label} would be off if pending requests are approved`))
      .join("; ");
    out.set(d.date, { over, text });
  }
  return out;
}
