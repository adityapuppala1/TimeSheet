/**
 * AI weekly attendance summary — the PURE half: weeks, the fact sheet, what the model is given, how
 * its answer is checked, the template used instead of it, and the link allowlist. No database, no
 * clock, no network: attendance-ai-summary.service.ts loads the facts and stores the result.
 *
 * PRIVACY, the rules this file exists to keep (tests/unit/attendance-ai-summary.test.ts asserts each):
 *   - People reach the prompt as P1, P2 ... only. The label-to-user map lives in `FactSheet.labels`,
 *     which `promptFacts` never copies, so no name, email or user id can be in the prompt.
 *   - Only counts and rates from the day facts: never a Bradford score, an absence-pattern flag, a
 *     birth date, a coordinate, face data or a reason anyone typed (none of them is even an input here).
 *   - Team aggregates below minGroupSize are not sent (`team` is null and `teamHidden` says why).
 *   - The answer is plain text: markup, links and URLs are stripped, labels the sheet does not have
 *     become "a team member", and actions are kept only when their key is in ACTION_ROUTES.
 */
import type { DayFact, PersonFacts } from "./attendance-analytics.service.js";

/* ------------------------------------------------------------------ *
 * Weeks
 * ------------------------------------------------------------------ */

export interface WeekRange {
  from: string;
  to: string;
}

export interface SummaryWeeks {
  /** The Monday of the local week the summary belongs to (its storage key). */
  weekStart: string;
  /** The full week before weekStart (Monday to Sunday). */
  last: WeekRange;
  /** The week before that. */
  previous: WeekRange;
  /** weekStart's own week: "next week" from Monday morning's point of view. */
  next: WeekRange;
}

export function addDaysKey(dateKey: string, days: number): string {
  const d = new Date(`${dateKey}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The weeks for a manager whose local date is `localToday`. Pure. */
export function summaryWeeks(localToday: string): SummaryWeeks {
  const weekday = new Date(`${localToday}T12:00:00Z`).getUTCDay() || 7;
  const weekStart = addDaysKey(localToday, 1 - weekday);
  return {
    weekStart,
    last: { from: addDaysKey(weekStart, -7), to: addDaysKey(weekStart, -1) },
    previous: { from: addDaysKey(weekStart, -14), to: addDaysKey(weekStart, -8) },
    next: { from: weekStart, to: addDaysKey(weekStart, 6) }
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "30 Nov" for 2026-11-30. Pure. */
export function shortDate(dateKey: string): string {
  const [, m, d] = dateKey.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

/** "30 Nov to 6 Dec". Pure. */
export function weekLabel(range: WeekRange): string {
  return `${shortDate(range.from)} to ${shortDate(range.to)}`;
}

/* ------------------------------------------------------------------ *
 * The fact sheet
 * ------------------------------------------------------------------ */

export interface WeekStats {
  present: number;
  absent: number;
  /** Working days with a punch-in. */
  punched: number;
  late: number;
  unexplained: number;
  leaveDays: number;
  overtimeMinutes: number;
  shortMinutes: number;
}

const inRange = (d: { date: string }, r: WeekRange) => d.date >= r.from && d.date <= r.to;

/** One person's (or many people's) day facts in `range`, counted. Pure. */
/** Leave on one day: a full day 1, a half day 0.5 (whether the rest of it was worked or not). */
function leaveOn(d: DayFact): number {
  if (d.halfLeave) return 0.5;
  return d.status === "LEAVE" ? 1 : 0;
}

function countDay(s: WeekStats, d: DayFact): void {
  s.leaveDays += leaveOn(d);
  if (d.status === "PRESENT") s.present += 1;
  if (d.status === "ABSENT") s.absent += 1;
  if (d.unexplained) s.unexplained += 1;
  const punched = d.isWorkingDay && d.punchMinute != null;
  if (punched) s.punched += 1;
  if (punched && d.late) s.late += 1;
  s.overtimeMinutes += d.work?.overtimeMinutes ?? 0;
  s.shortMinutes += d.work?.shortMinutes ?? 0;
}

export function weekStats(days: readonly DayFact[], range: WeekRange): WeekStats {
  const s: WeekStats = { present: 0, absent: 0, punched: 0, late: 0, unexplained: 0, leaveDays: 0, overtimeMinutes: 0, shortMinutes: 0 };
  for (const d of days) if (inRange(d, range)) countDay(s, d);
  return s;
}

function addStats(a: WeekStats, b: WeekStats): WeekStats {
  return {
    present: a.present + b.present,
    absent: a.absent + b.absent,
    punched: a.punched + b.punched,
    late: a.late + b.late,
    unexplained: a.unexplained + b.unexplained,
    leaveDays: a.leaveDays + b.leaveDays,
    overtimeMinutes: a.overtimeMinutes + b.overtimeMinutes,
    shortMinutes: a.shortMinutes + b.shortMinutes
  };
}

const EMPTY: WeekStats = { present: 0, absent: 0, punched: 0, late: 0, unexplained: 0, leaveDays: 0, overtimeMinutes: 0, shortMinutes: 0 };
const rate = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 100) / 100 : null);
const hours = (minutes: number) => Math.round((minutes / 60) * 10) / 10;

export interface Pair<T> {
  last: T;
  previous: T;
}

export interface TeamFacts {
  attendanceRate: Pair<number | null>;
  /** Only while lateness is on. */
  onTimeRate?: Pair<number | null>;
  lateDays?: Pair<number>;
  unexplainedDays: Pair<number>;
  leaveDaysTaken: Pair<number>;
  leaveDaysNextWeek: number;
  /** Only while worked hours from punches are on. */
  overtimeHours?: Pair<number>;
  shortHours?: Pair<number>;
}

export interface PersonLine {
  label: string;
  unexplainedDays: Pair<number>;
  absentDays: Pair<number>;
  lateDays?: Pair<number>;
  leaveDaysTaken: Pair<number>;
  leaveDaysNextWeek: number;
  overtimeHours?: Pair<number>;
  shortHours?: Pair<number>;
}

export interface FactSheet {
  weeks: SummaryWeeks;
  teamSize: number;
  /** Null below minGroupSize: a team rate over two people is one person's week. */
  team: TeamFacts | null;
  teamHidden: string | null;
  pendingApprovals: { leave: number; corrections: number; timesheets: number };
  /** Working days next week a group of the team is already over the coverage limit. Null while off. */
  coverageRiskDaysNextWeek: number | null;
  /** People with leave that will lapse at the leave-year end (a count). Null while off. */
  peopleAtRiskOfLapsingLeave: number | null;
  people: PersonLine[];
  /** label -> user id. NEVER sent to the model: promptFacts leaves it out. */
  labels: Record<string, string>;
}

export interface FactSheetInput {
  people: ReadonlyArray<Pick<PersonFacts, "userId" | "days">>;
  weeks: SummaryWeeks;
  /** First day counted as "next week" (later than weekStart when a summary is regenerated mid-week). */
  upcomingFrom?: string;
  minGroupSize: number;
  lateness: boolean;
  workHours: boolean;
  pendingApprovals: { leave: number; corrections: number; timesheets: number };
  coverageRiskDays: number | null;
  lapseRiskPeople: number | null;
}

/** People named in the prompt, at most. The rest still count in the team figures. */
export const MAX_PEOPLE_IN_PROMPT = 12;

function notability(p: PersonLine): number {
  return (
    p.unexplainedDays.last * 4 +
    p.absentDays.last * 2 +
    (p.lateDays?.last ?? 0) * 2 +
    p.leaveDaysNextWeek +
    p.leaveDaysTaken.last +
    (p.shortHours?.last ?? 0) / 4 +
    (p.overtimeHours?.last ?? 0) / 4 +
    // A change back to nothing is worth saying too ("no unexplained days, after 3").
    (p.unexplainedDays.previous > 0 && p.unexplainedDays.last === 0 ? 1 : 0) +
    ((p.lateDays?.previous ?? 0) > 0 && (p.lateDays?.last ?? 0) === 0 ? 1 : 0)
  );
}

/** The whole fact sheet from loaded day facts. Pure. */
export function buildFactSheet(input: FactSheetInput): FactSheet {
  const { weeks, lateness, workHours } = input;
  const upcoming: WeekRange = { from: input.upcomingFrom && input.upcomingFrom > weeks.next.from ? input.upcomingFrom : weeks.next.from, to: weeks.next.to };
  const per = input.people.map((p) => ({
    userId: p.userId,
    last: weekStats(p.days, weeks.last),
    previous: weekStats(p.days, weeks.previous),
    next: weekStats(p.days, upcoming)
  }));

  const lines: Array<PersonLine & { userId: string }> = per.map((p) => ({
    userId: p.userId,
    label: "",
    unexplainedDays: { last: p.last.unexplained, previous: p.previous.unexplained },
    absentDays: { last: p.last.absent, previous: p.previous.absent },
    ...(lateness ? { lateDays: { last: p.last.late, previous: p.previous.late } } : {}),
    leaveDaysTaken: { last: p.last.leaveDays, previous: p.previous.leaveDays },
    leaveDaysNextWeek: p.next.leaveDays,
    ...(workHours
      ? { overtimeHours: { last: hours(p.last.overtimeMinutes), previous: hours(p.previous.overtimeMinutes) }, shortHours: { last: hours(p.last.shortMinutes), previous: hours(p.previous.shortMinutes) } }
      : {})
  }));
  // Most to say first; ties by id so the order (and so the labels) is stable for the same facts.
  const notable = lines
    .map((l) => ({ l, score: notability(l) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.l.userId.localeCompare(b.l.userId))
    .slice(0, MAX_PEOPLE_IN_PROMPT)
    .map((x) => x.l);
  const labels: Record<string, string> = {};
  const people: PersonLine[] = notable.map(({ userId, ...rest }, i) => {
    const label = `P${i + 1}`;
    labels[label] = userId;
    return { ...rest, label };
  });

  const teamSize = input.people.length;
  const hidden = teamSize < input.minGroupSize;
  let team: TeamFacts | null = null;
  if (!hidden) {
    const sum = (k: "last" | "previous" | "next") => per.reduce((acc, p) => addStats(acc, p[k]), EMPTY);
    const last = sum("last");
    const prev = sum("previous");
    const next = sum("next");
    team = {
      attendanceRate: { last: rate(last.present, last.present + last.absent), previous: rate(prev.present, prev.present + prev.absent) },
      ...(lateness
        ? {
            onTimeRate: { last: rate(last.punched - last.late, last.punched), previous: rate(prev.punched - prev.late, prev.punched) },
            lateDays: { last: last.late, previous: prev.late }
          }
        : {}),
      unexplainedDays: { last: last.unexplained, previous: prev.unexplained },
      leaveDaysTaken: { last: last.leaveDays, previous: prev.leaveDays },
      leaveDaysNextWeek: next.leaveDays,
      ...(workHours
        ? {
            overtimeHours: { last: hours(last.overtimeMinutes), previous: hours(prev.overtimeMinutes) },
            shortHours: { last: hours(last.shortMinutes), previous: hours(prev.shortMinutes) }
          }
        : {})
    };
  }

  return {
    weeks,
    teamSize,
    team,
    teamHidden: hidden ? `fewer than ${input.minGroupSize} people, so team rates are not shown` : null,
    pendingApprovals: { ...input.pendingApprovals },
    coverageRiskDaysNextWeek: input.coverageRiskDays,
    peopleAtRiskOfLapsingLeave: input.lapseRiskPeople,
    people,
    labels
  };
}

/**
 * EXACTLY what the model is given, field by field (an allowlist, not "the sheet minus something").
 * `labels` is not copied, so no user id; the sheet never had a name. Pure.
 */
export function promptFacts(sheet: FactSheet): Record<string, unknown> {
  return {
    lastWeek: sheet.weeks.last,
    weekBefore: sheet.weeks.previous,
    nextWeek: sheet.weeks.next,
    teamSize: sheet.teamSize,
    ...(sheet.team ? { team: sheet.team } : { teamRates: sheet.teamHidden }),
    pendingApprovals: sheet.pendingApprovals,
    ...(sheet.coverageRiskDaysNextWeek == null ? {} : { coverageRiskDaysNextWeek: sheet.coverageRiskDaysNextWeek }),
    ...(sheet.peopleAtRiskOfLapsingLeave == null ? {} : { peopleWithLeaveThatWillLapse: sheet.peopleAtRiskOfLapsingLeave }),
    people: sheet.people.map((p) => ({ ...p }))
  };
}

/* ------------------------------------------------------------------ *
 * Actions: a fixed allowlist of screens, checked server-side
 * ------------------------------------------------------------------ */

export const ACTION_ROUTES = {
  insights: { href: "/app/attendance/team?view=insights", hint: "Team insights: unexplained days, late punch-ins, absence and leave forecasts" },
  approvals: { href: "/app/attendance/team?view=approvals", hint: "leave requests and attendance corrections waiting for a decision" },
  calendar: { href: "/app/attendance/team?view=calendar", hint: "the team calendar: who is off on which day" },
  timesheets: { href: "/app/approvals", hint: "timesheets waiting for approval" }
} as const;

export type ActionKey = keyof typeof ACTION_ROUTES;

const ALLOWED_HREFS: ReadonlySet<string> = new Set(Object.values(ACTION_ROUTES).map((r) => r.href));

/** The href when it is exactly one of the allowlisted screens, else null. Pure. */
export function safeActionHref(href: unknown): string | null {
  return typeof href === "string" && ALLOWED_HREFS.has(href) ? href : null;
}

/** The action key's screen, or null for anything not on the list. Pure. */
export function actionFor(key: string): { key: ActionKey; href: string } | null {
  const k = key.trim().toLowerCase();
  if (!Object.hasOwn(ACTION_ROUTES, k)) return null;
  return { key: k as ActionKey, href: ACTION_ROUTES[k as ActionKey].href };
}

/** The {{actions}} placeholder: one line per allowed key. */
export function actionKeyList(): string {
  return Object.entries(ACTION_ROUTES)
    .map(([key, r]) => `- ${key}: ${r.hint}`)
    .join("\n");
}

export interface SummaryAction {
  key: ActionKey;
  label: string;
  href: string;
}

export const MAX_BULLETS = 6;
export const MAX_ACTIONS = 3;
const BULLET_MAX_CHARS = 280;
const ACTION_LABEL_MAX = 80;

/** Drops `<...>` tags whole and any stray angle bracket. A single linear pass, no regex. Pure. */
function stripTags(s: string): string {
  let out = "";
  let inTag = false;
  for (const ch of s) {
    if (ch === "<") inTag = true;
    else if (ch === ">") inTag = false;
    else if (!inTag) out += ch;
  }
  return out;
}

/** `[text](target)` keeps its text; the `(target)` part goes. A linear scan, no regex. Pure. */
function stripMarkdownLinks(s: string): string {
  let out = s;
  for (let at = out.indexOf("]("); at !== -1; at = out.indexOf("](", at)) {
    const close = out.indexOf(")", at + 2);
    out = close === -1 ? out.slice(0, at + 1) : out.slice(0, at + 1) + out.slice(close + 1);
  }
  return out.replaceAll("[", "").replaceAll("]", "");
}

const isUrlToken = (token: string) => {
  const t = token.toLowerCase();
  return t.includes("http://") || t.includes("https://") || t.startsWith("www.") || t.startsWith("(www.");
};

/** Model text to one safe plain-text line: no markup, no links, no control characters. Pure. */
export function cleanLine(text: string, labels: ReadonlySet<string>, max = BULLET_MAX_CHARS): string {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  let s = stripTags(stripMarkdownLinks(text.replace(/[\u0000-\u001F\u007F]/g, " ")));
  s = s
    .split(/\s+/)
    .filter((token) => token && !isUrlToken(token))
    .join(" ")
    .replace(/[*_`#]+/g, "");
  // A label the sheet does not have would be mapped to nobody: say so instead of inventing a person.
  s = s.replace(/\bP(\d{1,3})\b/g, (m) => (labels.has(m) ? m : "a team member"));
  s = s.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** "ACTION: key | label" split by hand: [key, label], or null when the line is not one. Pure. */
function actionParts(line: string): [string, string] | null {
  const head = /^action\s?:/i.exec(line);
  if (!head) return null;
  const rest = line.slice(head[0].length);
  const bar = rest.indexOf("|");
  if (bar === -1) return null;
  return [rest.slice(0, bar).trim(), rest.slice(bar + 1).trim()];
}

/** The text after a "- ", "* ", "• " or "1. " marker, or null when the line is not a bullet. Pure. */
function bulletText(line: string): string | null {
  const marker = /^(?:[-*•]|\d{1,2}[.)])\s/.exec(line);
  return marker ? line.slice(marker[0].length).trim() : null;
}

/**
 * The model's answer, checked: 1 to 6 bullets and at most 3 actions with allowlisted keys. Null when
 * nothing usable came back (the caller then stores the template instead). Pure.
 */
export function parseSummaryOutput(raw: string, labelKeys: Iterable<string>): { bullets: string[]; actions: SummaryAction[] } | null {
  const labels = new Set(labelKeys);
  const bullets: string[] = [];
  const actions: SummaryAction[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const action = actionParts(line);
    if (action) {
      const target = actionFor(action[0]);
      const label = cleanLine(action[1], labels, ACTION_LABEL_MAX);
      if (target && label && actions.length < MAX_ACTIONS && !actions.some((a) => a.key === target.key)) actions.push({ ...target, label });
      continue;
    }
    const bullet = bulletText(line);
    if (bullet === null || bullets.length >= MAX_BULLETS) continue;
    const text = cleanLine(bullet, labels);
    if (text) bullets.push(text);
  }
  return bullets.length > 0 ? { bullets, actions } : null;
}

/* ------------------------------------------------------------------ *
 * The template (AI off, over budget, failing, or a useless answer)
 * ------------------------------------------------------------------ */

const pct = (r: number | null) => (r == null ? "n/a" : `${Math.round(r * 100)}%`);
const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The team-rate sentences (only while the team is big enough to have rates). Pure. */
function teamBullets(t: TeamFacts | null): string[] {
  if (!t) return [];
  const out: string[] = [];
  if (t.attendanceRate.last != null) out.push(`Attendance was ${pct(t.attendanceRate.last)} last week (${pct(t.attendanceRate.previous)} the week before).`);
  if (t.lateDays && (t.lateDays.last > 0 || t.lateDays.previous > 0)) out.push(`${t.lateDays.last} late punch-ins last week (${t.lateDays.previous} the week before).`);
  return out;
}

/** Worked hours, when that feature is on and there is something to say. Pure. */
function hoursBullet(t: TeamFacts | null): string[] {
  if (!t?.overtimeHours || !t.shortHours) return [];
  if (t.overtimeHours.last === 0 && t.shortHours.last === 0) return [];
  return [`Worked hours from punches: ${num(t.overtimeHours.last)} h overtime and ${num(t.shortHours.last)} h short last week.`];
}

/** The per-person and workspace sentences. Pure. */
function peopleBullets(sheet: FactSheet): string[] {
  const out: string[] = [];
  const unexplained = sheet.people.filter((p) => p.unexplainedDays.last > 0);
  if (unexplained.length > 0) {
    const list = unexplained.map((p) => `${p.label} (${p.unexplainedDays.last})`).join(", ");
    out.push(`Working days with nothing recorded last week: ${list}. Ask for a reason or a correction.`);
  }
  const onLeave = sheet.people.filter((p) => p.leaveDaysNextWeek > 0);
  if (onLeave.length > 0) {
    const total = onLeave.reduce((s, p) => s + p.leaveDaysNextWeek, 0);
    const dayWord = total === 1 ? "day" : "days";
    out.push(`${plural(onLeave.length, "person is", "people are")} on leave next week (${num(total)} ${dayWord} in all).`);
  }
  if (sheet.coverageRiskDaysNextWeek) out.push(`On ${days(sheet.coverageRiskDaysNextWeek)} next week, more of a group is off than the coverage limit allows.`);
  const { leave, corrections, timesheets } = sheet.pendingApprovals;
  if (leave + corrections + timesheets > 0) {
    out.push(`Waiting for you: ${plural(leave, "leave request", "leave requests")}, ${plural(corrections, "correction", "corrections")}, ${plural(timesheets, "timesheet", "timesheets")}.`);
  }
  return out;
}

/** The fixed actions the facts call for, at most MAX_ACTIONS. Pure. */
function templateActions(sheet: FactSheet): SummaryAction[] {
  const { leave, corrections, timesheets } = sheet.pendingApprovals;
  const wanted: Array<[boolean, ActionKey, string]> = [
    [leave + corrections > 0, "approvals", "Review waiting requests"],
    [timesheets > 0, "timesheets", "Review timesheets"],
    [sheet.people.some((p) => p.unexplainedDays.last > 0), "insights", "See unexplained days"],
    [Boolean(sheet.coverageRiskDaysNextWeek), "calendar", "Check next week's calendar"]
  ];
  return wanted
    .filter(([want]) => want)
    .slice(0, MAX_ACTIONS)
    .map(([, key, label]) => ({ key, label, href: ACTION_ROUTES[key].href }));
}

/** The deterministic summary: the same facts in fixed sentences, people still as labels. Pure. */
export function templateSummary(sheet: FactSheet): { bullets: string[]; actions: SummaryAction[] } {
  const lapse = sheet.peopleAtRiskOfLapsingLeave;
  const bullets = [
    ...teamBullets(sheet.team),
    ...peopleBullets(sheet),
    ...hoursBullet(sheet.team),
    ...(lapse ? [`${plural(lapse, "person has", "people have")} leave that will lapse at the leave-year end if unused.`] : [])
  ];
  if (bullets.length === 0) bullets.push("A quiet week: nothing in your team's attendance needs you.");
  return { bullets: bullets.slice(0, MAX_BULLETS), actions: templateActions(sheet) };
}

/* ------------------------------------------------------------------ *
 * Showing it: labels back to names, and the "how this was made" list
 * ------------------------------------------------------------------ */

/** Replaces P1, P2 ... with names; a label with no name left becomes "a team member". Pure. */
export function withNames(line: string, nameOf: (label: string) => string | null | undefined): string {
  return line.replace(/\bP(\d{1,3})\b/g, (m) => nameOf(m) || "a team member");
}

/** The facts the text was made from, as the manager reads them (names put back). Pure. */
export function factsUsed(sheet: FactSheet, nameOf: (label: string) => string | null | undefined, source: "AI" | "TEMPLATE" = "AI"): string[] {
  const out: string[] = [`Last week ${weekLabel(sheet.weeks.last)}, compared with ${weekLabel(sheet.weeks.previous)}.`, `Team: ${sheet.teamSize} direct ${sheet.teamSize === 1 ? "report" : "reports"}.`];
  const t = sheet.team;
  if (!t) out.push(`Team rates left out: ${sheet.teamHidden ?? "team too small"}.`);
  else {
    out.push(`Attendance rate: ${pct(t.attendanceRate.last)} (week before ${pct(t.attendanceRate.previous)}).`);
    if (t.onTimeRate) out.push(`On-time rate: ${pct(t.onTimeRate.last)} (week before ${pct(t.onTimeRate.previous)}).`);
    if (t.lateDays) out.push(`Late punch-ins: ${t.lateDays.last} (week before ${t.lateDays.previous}).`);
    out.push(`Unexplained days: ${t.unexplainedDays.last} (week before ${t.unexplainedDays.previous}).`);
    out.push(`Leave taken: ${num(t.leaveDaysTaken.last)} days (week before ${num(t.leaveDaysTaken.previous)}); leave next week: ${num(t.leaveDaysNextWeek)} days.`);
    if (t.overtimeHours && t.shortHours) out.push(`Worked hours: ${num(t.overtimeHours.last)} h overtime, ${num(t.shortHours.last)} h short.`);
  }
  const p = sheet.pendingApprovals;
  out.push(`Waiting for you: ${p.leave} leave, ${p.corrections} corrections, ${p.timesheets} timesheets.`);
  if (sheet.coverageRiskDaysNextWeek != null) out.push(`Days next week over the coverage limit: ${sheet.coverageRiskDaysNextWeek}.`);
  if (sheet.peopleAtRiskOfLapsingLeave != null) out.push(`People with leave that will lapse: ${sheet.peopleAtRiskOfLapsingLeave}.`);
  if (sheet.people.length > 0) {
    const names = sheet.people.map((x) => withNames(x.label, nameOf)).join(", ");
    // Only an AI-written summary sent anything to the AI. A template one never left the server.
    out.push(
      source === "AI"
        ? `Per person: ${names} (sent to the AI as ${sheet.people.map((x) => x.label).join(", ")}, never by name).`
        : `Per person: ${names} (nothing was sent to an AI).`
    );
  }
  return out;
}
