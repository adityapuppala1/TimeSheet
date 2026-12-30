/**
 * Absence insights (7.x): the Bradford factor and the absence pattern flag, computed ON READ from
 * range-wide queries (one query per fact for everybody in scope, never one per person) and the pure
 * rules in absence-score.ts. Nothing is stored except the alert claims (AbsenceScoreAlert).
 *
 * THESE ARE SENSITIVE JUDGEMENTS ABOUT INDIVIDUALS. Every switch is OFF by default, and who sees what
 * is decided HERE, server-side, in one place:
 *   - SUPER_ADMIN / ADMIN: everyone (the Team Activity rule, attendance-team.service.ts#peopleWhere).
 *   - MANAGER / TEAM_LEAD: their direct reports only. Anyone else's id answers 403.
 *   - The person: their OWN score, spells and pattern, only while bradfordVisibleToEmployee is on.
 *   - Everybody else (a peer): 403. There is no route that lists another person's score for them.
 * Not in any export, not in the AI payloads, not on celebrations or profile cards: no other module
 * imports this one except the alert sweep and its routes.
 *
 * NO CACHE: the attendance analytics this sits beside are computed on read without a cache (only the
 * AI suggestions are cached), so a decision taken a minute ago is never hidden by a stale score.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { resolveDayStatus, todayKeyFor, weekdayOfDateKey } from "./attendance-day-status.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { shiftsForUsersInRange, workWindowLookup } from "./attendance-shift.service.js";
import { withTeamFilters, type TeamFilters } from "./attendance-team-filters.service.js";
import { loadHolidays, peopleWhere, teamScopeFor } from "./attendance-team.service.js";
import { dayPortions } from "./leave-calc.js";
import { countedPortion, countingOf, leaveDayVerdicts, parseCountedDays, type LeaveDayVerdict } from "./leave-counted-days.js";
import { templates } from "./mail-templates.js";
import { dispatchNotification } from "./notify.service.js";
import { COUNTED_PEOPLE, ACTIVE_PERSON_WHERE } from "./people-visibility.service.js";
import { getPlanningSettings } from "./planning.service.js";
import {
  absencePatternOf,
  bandOf,
  bradfordOf,
  classifyAbsenceDay,
  spellsOf,
  type BandConfig,
  type ClassifiedDay,
  type PatternResult
} from "./absence-score.js";

/** The Bradford window: a rolling 52 weeks, today included. */
export const BRADFORD_WINDOW_DAYS = 364;
const DAY_MS = 86_400_000;
const ADMIN_ROLES = new Set(["SUPER_ADMIN", "ADMIN"]);
/** People per batch in the alert sweep: bounds memory on a big workspace. */
const SWEEP_BATCH = 400;

/** Shown wherever a score is: the score starts a conversation, it never decides anything. */
export const ABSENCE_CAVEAT =
  "The absence score is a prompt for a conversation, not a decision. Absence related to a disability or pregnancy must not count: keep those leave types unflagged.";

export interface AbsenceConfig {
  bradford: boolean;
  pattern: boolean;
  countUnapproved: boolean;
  visibleToEmployee: boolean;
  bands: BandConfig;
  patternWindowDays: number;
  patternSharePercent: number;
  patternMinDays: number;
  minGroupSize: number;
  /** Attendance is on, so unapproved absence can be judged at all. */
  attendanceTracked: boolean;
  leaveOn: boolean;
}

type Settings = NonNullable<Awaited<ReturnType<typeof getAttendanceSettings>>>;

/** The settings as the rules need them, or null when both features are off. Pure. */
export function absenceConfigOf(s: Partial<Settings> | null | undefined): AbsenceConfig | null {
  if (!s || (!s.bradfordEnabled && !s.absencePatternEnabled)) return null;
  return {
    bradford: Boolean(s.bradfordEnabled),
    pattern: Boolean(s.absencePatternEnabled),
    countUnapproved: s.bradfordCountUnapproved !== false,
    visibleToEmployee: Boolean(s.bradfordVisibleToEmployee),
    bands: {
      thresholds: [Number(s.bradfordReviewThreshold ?? 50), Number(s.bradfordConcernThreshold ?? 125), Number(s.bradfordSeriousThreshold ?? 400)],
      labels: [s.bradfordReviewLabel || "Review", s.bradfordConcernLabel || "Concern", s.bradfordSeriousLabel || "Serious"]
    },
    patternWindowDays: Math.min(365, Math.max(14, Number(s.absencePatternWindowDays ?? 90))),
    patternSharePercent: Math.min(100, Math.max(1, Number(s.absencePatternSharePercent ?? 60))),
    patternMinDays: Math.max(1, Number(s.absencePatternMinDays ?? 3)),
    minGroupSize: Math.max(3, Number(s.minGroupSize ?? 5)),
    attendanceTracked: Boolean(s.attendanceEnabled),
    leaveOn: Boolean(s.leaveEnabled)
  };
}

export function addDaysKey(dateKey: string, days: number): string {
  return new Date(new Date(`${dateKey}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const dayDate = (k: string) => new Date(`${k}T00:00:00Z`);

/* ------------------------------------------------------------------ *
 * Loading (batched)
 * ------------------------------------------------------------------ */

const PERSON_SELECT = {
  id: true,
  name: true,
  managerId: true,
  timezone: true,
  holidayCalendarId: true,
  weeklyCapacityHours: true,
  joinDate: true
} as const;

export interface AbsencePerson {
  id: string;
  name: string;
  managerId: string | null;
  timezone: string | null;
  holidayCalendarId: string | null;
  weeklyCapacityHours: Prisma.Decimal | number | null;
  joinDate?: Date | null;
}

export interface SpellView {
  start: string;
  end: string;
  days: number;
  /** Each counted day: a flagged leave type's name, or "Unapproved absence". */
  items: Array<{ date: string; amount: number; source: "LEAVE" | "UNAPPROVED"; leaveType: string | null }>;
}

export interface PersonAbsence {
  userId: string;
  name: string;
  /** The person's own window, in their own calendar. */
  from: string;
  to: string;
  bradford: { score: number; spells: number; days: number; band: { level: 0 | 1 | 2 | 3; label: string | null }; spellList: SpellView[] } | null;
  pattern: (PatternResult & { from: string; windowDays: number }) | null;
}

interface LeaveDay {
  flagged: number;
  other: number;
  flaggedType: string | null;
}

type Half = "FULL" | "FIRST_HALF" | "SECOND_HALF";
type SpanRow = { userId: string; startDate: Date; endDate: Date; startHalf: Half; endHalf: Half };
type LeaveRow = SpanRow & { countedDays?: unknown; leaveType: { name: string; countsTowardAbsenceScore: boolean } };
const personDayKey = (userId: string, date: string) => `${userId}|${date}`;
const spanOf = (r: SpanRow) => ({ startDate: toKey(r.startDate), endDate: toKey(r.endDate), startHalf: r.startHalf, endHalf: r.endHalf });
const portionsOf = (r: SpanRow) => dayPortions(spanOf(r));

/** A roster published over booked leave neither adds a day to an absence nor takes one away: the days the request was counted on decide, as in payroll. */
function countLeave(rows: readonly LeaveRow[], rosterDecides: (userId: string, date: string) => boolean) {
  return rows.map((row) => {
    const leave = { userId: row.userId, span: spanOf(row), counted: parseCountedDays(row.countedDays) };
    return { row, leave, counting: countingOf(leave, (d) => rosterDecides(row.userId, d)) };
  });
}

/** Approved leave per person-day, split into flagged types and every other type (each 0..1). Pure. */
function leaveDaysOf(counted: ReturnType<typeof countLeave>): Map<string, LeaveDay> {
  const out = new Map<string, LeaveDay>();
  for (const { row: r, counting } of counted) {
    for (const [date, half] of portionsOf(r)) {
      if (countedPortion(counting, date, half) === null) continue;
      const amount = half === "FULL" ? 1 : 0.5;
      const key = personDayKey(r.userId, date);
      const cur = out.get(key) ?? { flagged: 0, other: 0, flaggedType: null };
      if (r.leaveType.countsTowardAbsenceScore) {
        cur.flagged = Math.min(1, cur.flagged + amount);
        cur.flaggedType ??= r.leaveType.name;
      } else {
        cur.other = Math.min(1, cur.other + amount);
      }
      out.set(key, cur);
    }
  }
  return out;
}

/** Person-days something explains: a pending / approved correction, logged time, a pending request. Pure. */
function explainedDaysOf(dated: ReadonlyArray<{ userId: string; workDate: Date }>, pendingLeave: readonly SpanRow[]): Set<string> {
  const out = new Set(dated.map((r) => personDayKey(r.userId, toKey(r.workDate))));
  for (const r of pendingLeave) for (const d of portionsOf(r).keys()) out.add(personDayKey(r.userId, d));
  return out;
}

/** One query per fact for everybody in `ids` over [from, to]; the unapproved-absence facts only when needed. */
async function loadAbsenceFacts(people: readonly AbsencePerson[], cfg: AbsenceConfig, from: string, to: string, unapproved: boolean) {
  const ids = people.map((p) => p.id);
  const range = { gte: dayDate(from), lte: dayDate(to) };
  const spanWhere = { userId: { in: ids }, startDate: { lte: dayDate(to) }, endDate: { gte: dayDate(from) } };
  const spanSelect = { userId: true, startDate: true, endDate: true, startHalf: true, endHalf: true } as const;
  const [planning, settings, holidayOf, shiftOf, leaveRows, records, firstRecords, corrections, pendingLeave, logged] = await Promise.all([
    getPlanningSettings(),
    getAttendanceSettings(),
    loadHolidays(people.map((p) => p.holidayCalendarId), from, to),
    shiftsForUsersInRange(people, from, to),
    cfg.leaveOn
      ? prisma.leaveRequest.findMany({ where: { ...spanWhere, status: "APPROVED" }, select: { ...spanSelect, countedDays: true, leaveType: { select: { name: true, countsTowardAbsenceScore: true } } } })
      : Promise.resolve([]),
    // A day with a punch is a worked day. Only the day: never a time, a place or a device.
    prisma.attendanceRecord.findMany({ where: { userId: { in: ids }, workDate: range, voidedAt: null }, select: { userId: true, workDate: true } }),
    // Unapproved absence is judged only from a person's first punch ever: before it, attendance was
    // not being recorded for them, and "no punch" means nothing.
    unapproved
      ? prisma.attendanceRecord.groupBy({ by: ["userId"], where: { userId: { in: ids }, voidedAt: null }, _min: { workDate: true } })
      : Promise.resolve([] as Array<{ userId: string; _min: { workDate: Date | null } }>),
    unapproved
      ? prisma.attendanceRegularizationRequest.findMany({ where: { userId: { in: ids }, status: { in: ["PENDING", "APPROVED"] }, workDate: range }, select: { userId: true, workDate: true } })
      : Promise.resolve([]),
    unapproved && cfg.leaveOn ? prisma.leaveRequest.findMany({ where: { ...spanWhere, status: "PENDING" }, select: spanSelect }) : Promise.resolve([]),
    unapproved
      ? prisma.timesheet.groupBy({ by: ["userId", "workDate"], where: { userId: { in: ids }, workDate: range } })
      : Promise.resolve([] as Array<{ userId: string; workDate: Date }>)
  ]);
  const counted = countLeave(leaveRows as LeaveRow[], (id, d) => shiftOf.get(id)?.(d)?.roster !== undefined);
  return {
    planning,
    holidayOf,
    leaveOf: leaveDaysOf(counted),
    verdicts: leaveDayVerdicts(counted),
    punched: new Set(records.map((r) => personDayKey(r.userId, toKey(r.workDate)))),
    trackedFrom: new Map(firstRecords.map((r) => [r.userId, r._min.workDate ? toKey(r._min.workDate) : null])),
    explained: explainedDaysOf([...corrections, ...logged], pendingLeave as SpanRow[]),
    windowOf: workWindowLookup(people, (id, d) => shiftOf.get(id)?.(d) ?? null, {
      expectedStartMinute: settings?.expectedStartMinute ?? 600,
      defaultWeeklyCapacityHours: planning.defaultWeeklyCapacityHours,
      workingDays: planning.workingDays
    })
  };
}

type AbsenceFacts = Awaited<ReturnType<typeof loadAbsenceFacts>>;

/** The day's leave as resolveDayStatus wants it: full, a half, or none. Pure. */
function dayLeaveOf(leave: LeaveDay): { type: string; half: "FULL" | "FIRST_HALF" } | null {
  const total = Math.min(1, leave.flagged + leave.other);
  if (total >= 1) return { type: "LEAVE", half: "FULL" };
  return total > 0 ? { type: "LEAVE", half: "FIRST_HALF" } : null;
}

/** The working days that make the stored answer of a request the answer for this day; null: the ordinary rule. Pure. */
function settledDay(verdict: LeaveDayVerdict | undefined, date: string): { workingDays: number[] } | null {
  if (verdict === undefined || verdict.works === null) return null;
  return { workingDays: verdict.works ? [weekdayOfDateKey(date)] : [] };
}

/** One person's days from `start` to `today` (their own calendar), classified. */
function classifyPersonDays(p: AbsencePerson, start: string, today: string, facts: AbsenceFacts, unapproved: boolean, now: Date): ClassifiedDay[] {
  const joinKey = p.joinDate ? toKey(p.joinDate) : null;
  const tracked = facts.trackedFrom.get(p.id) ?? null;
  const days: ClassifiedDay[] = [];
  for (let date = start; date <= today; date = addDaysKey(date, 1)) {
    if (joinKey && date < joinKey) continue;
    const window = facts.windowOf(p.id, date);
    const key = personDayKey(p.id, date);
    const leave = facts.leaveOf.get(key) ?? { flagged: 0, other: 0, flaggedType: null };
    const verdict = facts.verdicts.get(key);
    const settled = settledDay(verdict, date);
    // Half a day of leave on a day the roster has taken away: nobody was to work the other half.
    const restOff = verdict !== undefined && (verdict.restOff || !window.workingDays.includes(weekdayOfDateKey(date)));
    const status = resolveDayStatus({
      dateKey: date,
      workingDays: facts.planning.workingDays,
      ...settled,
      holiday: facts.holidayOf(p.holidayCalendarId, date, p.id),
      leave: dayLeaveOf(leave),
      punchedIn: facts.punched.has(key),
      now,
      timeZone: p.timezone,
      fallbackZone: serverTimezone,
      shift: window.source === "SHIFT" ? { ...window, ...settled } : null
    }).status;
    days.push(
      classifyAbsenceDay({
        date,
        status,
        flaggedLeave: leave.flagged,
        otherLeave: leave.other,
        flaggedLeaveType: leave.flaggedType,
        countUnapproved: unapproved && tracked !== null && date >= tracked,
        explained: restOff || facts.explained.has(key)
      })
    );
  }
  return days;
}

/**
 * Every person's 52 weeks in one pass: one query per fact for everybody (leave, punches, corrections,
 * pending leave, logged time, first punch ever), then the pure rules per person-day.
 */
export async function computeAbsence(people: readonly AbsencePerson[], cfg: AbsenceConfig, now: Date): Promise<Map<string, PersonAbsence>> {
  const out = new Map<string, PersonAbsence>();
  if (people.length === 0) return out;
  const serverToday = todayKeyFor(now, null, serverTimezone);
  // A zone is at most a day either side of the server's calendar: load a day of slack each way.
  const from = addDaysKey(serverToday, -(BRADFORD_WINDOW_DAYS + 1));
  const to = addDaysKey(serverToday, 1);
  const unapproved = cfg.countUnapproved && cfg.attendanceTracked;
  const facts = await loadAbsenceFacts(people, cfg, from, to, unapproved);
  for (const p of people) {
    const today = todayKeyFor(now, p.timezone, serverTimezone);
    const start = addDaysKey(today, -(BRADFORD_WINDOW_DAYS - 1));
    const days = classifyPersonDays(p, start, today, facts, unapproved, now);
    out.set(p.id, personAbsenceOf(p, days, start, today, cfg, (d) => facts.windowOf(p.id, d).workingDays));
  }
  return out;
}

/** The score and the pattern from a person's classified days. Pure. */
export function personAbsenceOf(
  p: { id: string; name: string },
  days: readonly ClassifiedDay[],
  from: string,
  to: string,
  cfg: Pick<AbsenceConfig, "bradford" | "pattern" | "bands" | "patternWindowDays" | "patternSharePercent" | "patternMinDays">,
  workingDaysOn: (date: string) => readonly number[]
): PersonAbsence {
  const byDate = new Map(days.map((d) => [d.date, d]));
  let bradford: PersonAbsence["bradford"] = null;
  if (cfg.bradford) {
    const spells = spellsOf(days);
    const result = bradfordOf(spells);
    const band = bandOf(result.score, cfg.bands);
    bradford = {
      ...result,
      band: { level: band.level, label: band.label },
      spellList: spells
        .map((s) => ({
          start: s.start,
          end: s.end,
          days: s.days,
          items: s.dates.map((date) => {
            const d = byDate.get(date)!;
            return { date, amount: d.amount, source: d.source ?? "UNAPPROVED", leaveType: d.source === "LEAVE" ? (d.leaveType ?? null) : null };
          })
        }))
        .reverse()
    };
  }
  let pattern: PersonAbsence["pattern"] = null;
  if (cfg.pattern) {
    const patternFrom = addDaysKey(to, -(cfg.patternWindowDays - 1));
    pattern = { ...absencePatternOf(days, workingDaysOn, { sharePercent: cfg.patternSharePercent, minDays: cfg.patternMinDays }, patternFrom), from: patternFrom, windowDays: cfg.patternWindowDays };
  }
  return { userId: p.id, name: p.name, from, to, bradford, pattern };
}

/* ------------------------------------------------------------------ *
 * Who sees what
 * ------------------------------------------------------------------ */

async function loadConfig(): Promise<AbsenceConfig | null> {
  return absenceConfigOf(await getAttendanceSettings());
}

function bandsOut(cfg: AbsenceConfig) {
  return {
    bradford: cfg.bradford,
    pattern: cfg.pattern,
    bands: cfg.bradford ? { thresholds: [...cfg.bands.thresholds], labels: [...cfg.bands.labels] } : null,
    patternWindowDays: cfg.pattern ? cfg.patternWindowDays : null,
    patternSharePercent: cfg.pattern ? cfg.patternSharePercent : null,
    patternMinDays: cfg.pattern ? cfg.patternMinDays : null,
    caveat: ABSENCE_CAVEAT
  };
}

/** The caller's own score: only while the workspace shows people their own. Never anyone else's. */
export async function getMyAbsence(userId: string, now: Date = new Date()) {
  const cfg = await loadConfig();
  if (!cfg || !cfg.visibleToEmployee) return { enabled: false as const };
  const person = await prisma.user.findFirst({ where: { id: userId, ...COUNTED_PEOPLE }, select: PERSON_SELECT });
  if (!person) throw new AppError(404, "User not found");
  const result = (await computeAbsence([person], cfg, now)).get(person.id)!;
  return { enabled: true as const, ...bandsOut(cfg), person: result };
}

/**
 * One person's score, spells and pattern. Admins: anyone; managers and team leads: a direct report;
 * the person: themselves while bradfordVisibleToEmployee is on. Everyone else: 403, so guessing an id
 * never answers a score (IDOR).
 */
export async function getPersonAbsence(actor: { id: string; role: string }, targetId: string, now: Date = new Date()) {
  const cfg = await loadConfig();
  if (!cfg) return { enabled: false as const };
  const scope = teamScopeFor(actor.role);
  if (actor.id === targetId && !ADMIN_ROLES.has(actor.role)) {
    if (!cfg.visibleToEmployee) throw new AppError(403, "Absence scores are not shown to people for themselves in this workspace.");
    return getMyAbsence(actor.id, now);
  }
  if (!scope) throw new AppError(403, "Absence scores are for managers and admins.");
  const person = await prisma.user.findFirst({ where: { AND: [peopleWhere(scope, actor.id), { id: targetId }] }, select: PERSON_SELECT });
  if (!person) throw new AppError(403, "You can only see the absence score of people who report to you.");
  const result = (await computeAbsence([person], cfg, now)).get(person.id)!;
  return { enabled: true as const, ...bandsOut(cfg), person: result };
}

export interface TeamAbsenceRow {
  userId: string;
  name: string;
  avatarUrl: string | null;
  designation: string | null;
  department: string | null;
  score: number | null;
  band: { level: 0 | 1 | 2 | 3; label: string | null } | null;
  spells: number | null;
  days: number | null;
  pattern: { flagged: boolean; matching: number; total: number; dates: PatternResult["dates"] } | null;
}

/**
 * The caller's Team scope (narrowed by the Team filter bar), one row per person. The per-person rows
 * describe people the manager can already open one by one; the pooled counts per band are null below
 * the workspace's smallest group size, like every other group figure in analytics.
 */
export async function getTeamAbsence(actor: { id: string; role: string }, filters: TeamFilters | null, now: Date = new Date()) {
  const scope = teamScopeFor(actor.role);
  if (!scope) throw new AppError(403, "Absence scores are for managers and admins.");
  const cfg = await loadConfig();
  if (!cfg) return { enabled: false as const };
  const people = await prisma.user.findMany({
    where: withTeamFilters({ ...peopleWhere(scope, actor.id), status: "ACTIVE" }, filters),
    select: { ...PERSON_SELECT, avatarUrl: true, designation: true, department: true },
    orderBy: { name: "asc" },
    take: 5000
  });
  const results = await computeAbsence(people, cfg, now);
  const rows: TeamAbsenceRow[] = people.map((p) => {
    const r = results.get(p.id)!;
    return {
      userId: p.id,
      name: p.name,
      avatarUrl: p.avatarUrl ?? null,
      designation: p.designation?.trim() || null,
      department: p.department?.trim() || null,
      score: r.bradford?.score ?? null,
      band: r.bradford ? r.bradford.band : null,
      spells: r.bradford?.spells ?? null,
      days: r.bradford?.days ?? null,
      pattern: r.pattern ? { flagged: r.pattern.flagged, matching: r.pattern.matching, total: r.pattern.total, dates: r.pattern.flagged ? r.pattern.dates : [] } : null
    };
  });
  const pooled = rows.length >= cfg.minGroupSize;
  return {
    enabled: true as const,
    ...bandsOut(cfg),
    minGroupSize: cfg.minGroupSize,
    people: rows,
    summary: pooled
      ? {
          people: rows.length,
          byBand: [1, 2, 3].map((level) => rows.filter((r) => (r.band?.level ?? 0) === level).length),
          patternFlagged: rows.filter((r) => r.pattern?.flagged).length
        }
      : null
  };
}

/* ------------------------------------------------------------------ *
 * Alerts: a band newly crossed upward, once per person per band per 52 weeks
 * ------------------------------------------------------------------ */

/**
 * Claims (person, band) for this rolling period. True when THIS call claimed it: a fresh row, or a
 * row older than the 52 weeks taken over by a conditional update. Two sweeps at once: one wins.
 */
export async function claimBand(userId: string, band: number, score: number, now: Date): Promise<boolean> {
  // skipDuplicates, not create + catch P2002: "already claimed" is the normal answer on every tick, and Prisma logs a
  // thrown unique violation as an error before any catch runs. The unique key still decides the race.
  const { count } = await prisma.absenceScoreAlert.createMany({ data: [{ userId, band, score, alertedAt: now }], skipDuplicates: true });
  if (count === 1) return true;
  const expired = new Date(now.getTime() - BRADFORD_WINDOW_DAYS * DAY_MS);
  const taken = await prisma.absenceScoreAlert.updateMany({ where: { userId, band, alertedAt: { lt: expired } }, data: { alertedAt: now, score } });
  return taken.count === 1;
}

/**
 * The bands to claim for a person at `level`, and which one to announce: every band up to the
 * current one is claimed; only a newly claimed CURRENT band is announced (a re-claimed lower band
 * while the person sits higher is silent). Pure.
 */
export function bandToAnnounce(level: number, claimed: readonly number[]): number | null {
  if (level < 1) return null;
  return claimed.includes(level) ? level : null;
}

async function recipientsFor(person: { id: string; managerId: string | null }, admins: ReadonlyArray<{ id: string; name: string }>) {
  const out = new Map<string, { id: string; name: string }>();
  if (person.managerId && person.managerId !== person.id) {
    const manager = await prisma.user.findFirst({ where: { id: person.managerId, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true } });
    if (manager) out.set(manager.id, manager);
  }
  for (const a of admins) if (a.id !== person.id) out.set(a.id, a);
  return [...out.values()];
}

/**
 * Takes the silent baseline when none is recorded yet. "first" = this call took it; "busy" = another
 * sweep is taking it right now; "done" = it was taken before.
 */
async function takeBaseline(baselineAt: Date | null | undefined, now: Date): Promise<"first" | "busy" | "done"> {
  if (baselineAt) return "done";
  const won = await prisma.globalAttendanceSettings.updateMany({ where: { id: "global", bradfordBaselineAt: null }, data: { bradfordBaselineAt: now } });
  return won.count === 1 ? "first" : "busy";
}

/** Claims every band up to `level` for this rolling period; returns the ones this call claimed. */
async function claimUpTo(userId: string, level: number, score: number, now: Date): Promise<number[]> {
  const won: number[] = [];
  for (let band = 1; band <= level; band += 1) {
    if (await claimBand(userId, band, score, now)) won.push(band);
  }
  return won;
}

/** The in-app notice (and, behind emailAbsenceScoreAlert, the email) to each recipient. Never the person. */
async function announceBand(p: { id: string; name: string }, band: number, label: string, recipients: ReadonlyArray<{ id: string; name: string }>): Promise<number> {
  for (const r of recipients) {
    await dispatchNotification({
      userId: r.id,
      category: "attendance.absence_score",
      title: `${p.name} reached the ${label} absence band`,
      body: "Absence score (Bradford factor) over the last 52 weeks. A prompt for a conversation, not a decision.",
      link: "/app/attendance/team",
      email: {
        templateKey: "attendance.absence_score",
        vars: { name: r.name, personName: p.name, bandLabel: label },
        fallback: { subject: `${p.name} reached the ${label} absence band`, html: templates.absenceScoreAlert({ name: r.name, personName: p.name, bandLabel: label }) },
        text: `${p.name} reached the ${label} band of the absence score (Bradford factor) over the last 52 weeks. The score is a prompt for a conversation, not a decision. Open Team insights: {{appUrl}}/app/attendance/team`
      },
      metadata: { subjectUserId: p.id, band }
    });
  }
  return recipients.length;
}

/** One batch of the sweep: claim each person's bands, announce a newly crossed one (never on the baseline). */
async function sweepBatch(
  batch: ReadonlyArray<AbsencePerson>,
  cfg: AbsenceConfig,
  now: Date,
  baseline: boolean,
  admins: ReadonlyArray<{ id: string; name: string }>
): Promise<{ notified: number; claimed: number }> {
  let notified = 0;
  let claimed = 0;
  const results = await computeAbsence(batch, cfg, now);
  for (const p of batch) {
    const b = results.get(p.id)?.bradford;
    if (!b || b.band.level === 0) continue;
    const won = await claimUpTo(p.id, b.band.level, b.score, now);
    claimed += won.length;
    const announce = baseline ? null : bandToAnnounce(b.band.level, won);
    if (announce !== null) notified += await announceBand(p, announce, cfg.bands.labels[announce - 1], await recipientsFor(p, admins));
  }
  return { notified, claimed };
}

/**
 * The daily sweep (workers/daily-reminder.worker.ts). A no-op unless the Bradford factor and
 * attendance are on. The FIRST sweep after the score is switched on records everyone's current band
 * silently, so switching it on never floods managers with alerts about absence that came before it.
 * Never notifies the person the score is about; the email copy rides emailAbsenceScoreAlert (OFF).
 */
export async function runAbsenceScoreAlerts(now: Date = new Date()): Promise<{ notified: number; claimed: number; baseline: boolean }> {
  const settings = await getAttendanceSettings();
  const cfg = absenceConfigOf(settings);
  if (!cfg?.bradford || !settings?.attendanceEnabled) return { notified: 0, claimed: 0, baseline: false };
  const state = await takeBaseline(settings.bradfordBaselineAt, now);
  // Another sweep is taking the baseline right now: let it.
  if (state === "busy") return { notified: 0, claimed: 0, baseline: false };
  const baseline = state === "first";
  const admins = baseline
    ? []
    : await prisma.user.findMany({ where: { ...ACTIVE_PERSON_WHERE, role: { name: { in: ["SUPER_ADMIN", "ADMIN"] as never } } }, select: { id: true, name: true }, take: 200 });
  let notified = 0;
  let claimed = 0;
  let cursor: string | undefined;
  for (;;) {
    const batch = await prisma.user.findMany({
      where: { ...COUNTED_PEOPLE, status: "ACTIVE", ...(cursor ? { id: { gt: cursor } } : {}) },
      select: PERSON_SELECT,
      orderBy: { id: "asc" },
      take: SWEEP_BATCH
    });
    if (batch.length === 0) break;
    cursor = batch[batch.length - 1].id;
    const done = await sweepBatch(batch, cfg, now, baseline, admins);
    notified += done.notified;
    claimed += done.claimed;
    if (batch.length < SWEEP_BATCH) break;
  }
  return { notified, claimed, baseline };
}
