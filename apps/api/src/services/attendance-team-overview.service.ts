/**
 * Team → Insights overview: the few figures a manager reads first, derived from the day facts that
 * getTeamAnalytics has ALREADY loaded (no extra query), so they respect the same scope and filters.
 *
 *  - totals: pooled attendance, on-time, average punch-in and leave days for the filtered group.
 *  - daily: per calendar day, how many people were present / late / on leave / absent / not yet in.
 *  - people: one compact row per person (job title, department, late and leave days).
 *  - breakdown: the same figures per department, manager and location.
 *
 * K-ANONYMITY, same rule as the rest of analytics: pooled figures (totals, daily, a breakdown group)
 * over fewer than minGroupSize people are null, never one person's day with the name filed off. The
 * per-person rows are not suppressed — they describe people the manager can already open one by one.
 *
 * LATE is not a status: it is a PRESENT working day with a punch-in after the expected start, and
 * exists only while the workspace has lateness switched on (otherwise every late figure is null).
 */
import type { AnalyticsOptions, DayFact, PersonFacts } from "./attendance-analytics.service.js";
import { groupOf, NONE_KEY, orgFactsOf, type OrgFacts, type TeamGroupKey } from "./attendance-team-filters.service.js";
import { addWorkDay, emptyWorkTotals, type WorkTotals } from "./attendance-work-hours.js";

export interface PersonMeta {
  avatarUrl: string | null;
  designation: string | null;
  facts: OrgFacts;
}

interface Tally {
  people: number;
  present: number;
  late: number;
  leave: number;
  absent: number;
  pending: number;
  punchSum: number;
  punchCount: number;
  onTime: number;
  work: WorkTotals;
}

const emptyTally = (): Tally => ({ people: 0, present: 0, late: 0, leave: 0, absent: 0, pending: 0, punchSum: 0, punchCount: 0, onTime: 0, work: emptyWorkTotals() });

const ratio = (num: number, den: number): number | null => (den > 0 ? Math.round((num / den) * 1000) / 1000 : null);

/**
 * A day's punch-in was late: against that day's own window (shift start + grace) when the loader
 * judged it, else the workspace start (older fixtures). Pure; callers gate on latenessEnabled.
 */
export function isLateDay(d: Pick<DayFact, "punchMinute" | "late">, opts: Pick<AnalyticsOptions, "expectedStartMinute">): boolean {
  if (d.punchMinute == null) return false;
  return d.late ?? d.punchMinute > opts.expectedStartMinute;
}

function countStatus(into: Tally, status: DayFact["status"]): void {
  if (status === "PRESENT") into.present += 1;
  else if (status === "LEAVE") into.leave += 1;
  else if (status === "ABSENT") into.absent += 1;
  else if (status === "PENDING") into.pending += 1;
}

function addPerson(into: Tally, person: PersonFacts, opts: AnalyticsOptions): void {
  into.people += 1;
  for (const d of person.days) {
    countStatus(into, d.status);
    if (d.isWorkingDay && d.punchMinute != null) {
      into.punchSum += d.punchMinute;
      into.punchCount += 1;
      if (!isLateDay(d, opts)) into.onTime += 1;
      else if (d.status === "PRESENT" && opts.latenessEnabled) into.late += 1;
    }
    if (d.work) addWorkDay(into.work, d.work);
  }
}

/** Worked-hours figures for a tally, or null while the feature is off. Minutes → hours, 1 decimal. */
export interface WorkFigures {
  workedHours: number;
  expectedHours: number;
  overtimeHours: number;
  shortDays: number;
  /** Hours worked on a weekly off / holiday / leave, shown apart from overtime. */
  dayOffHours: number;
  /** Auto-closed days: estimates, never counted. */
  estimateDays: number;
}

const hours1 = (minutes: number) => Math.round(minutes / 6) / 10;

function workFiguresOf(t: Tally, opts: AnalyticsOptions): WorkFigures | null {
  if (!opts.workHoursEnabled) return null;
  return {
    workedHours: hours1(t.work.workedMinutes),
    expectedHours: hours1(t.work.expectedMinutes),
    overtimeHours: hours1(t.work.overtimeMinutes),
    shortDays: t.work.shortDays,
    dayOffHours: hours1(t.work.dayOffMinutes),
    estimateDays: t.work.estimateDays
  };
}

function tallyOf(people: ReadonlyArray<PersonFacts>, opts: AnalyticsOptions): Tally {
  const t = emptyTally();
  for (const p of people) addPerson(t, p, opts);
  return t;
}

export interface OverviewTotals {
  people: number;
  presentDays: number;
  absentDays: number;
  leaveDays: number;
  /** Null while lateness is off. */
  lateDays: number | null;
  presenceRate: number | null;
  onTimeRate: number | null;
  /** Mean punch-in, minutes after local midnight, over working-day punch-ins. */
  averagePunchMinute: number | null;
  /** Worked hours from punches; only while that feature is on (absent otherwise). */
  work?: WorkFigures;
}

function totalsOf(t: Tally, opts: AnalyticsOptions): OverviewTotals {
  const work = workFiguresOf(t, opts);
  return {
    ...(work ? { work } : {}),
    people: t.people,
    presentDays: t.present,
    absentDays: t.absent,
    leaveDays: t.leave,
    lateDays: opts.latenessEnabled ? t.late : null,
    presenceRate: ratio(t.present, t.present + t.absent),
    onTimeRate: opts.latenessEnabled ? ratio(t.onTime, t.punchCount) : null,
    averagePunchMinute: t.punchCount > 0 ? Math.round(t.punchSum / t.punchCount) : null
  };
}

export interface DailyBar {
  date: string;
  weekday: number;
  /** WEEKEND / HOLIDAY when at least half the group is off that day; the chart mutes those days. */
  kind: "WORKING" | "WEEKEND" | "HOLIDAY";
  /** Present and on time (all present people while lateness is off). */
  present: number;
  late: number;
  leave: number;
  /** Everyone absent: always absentExplained + unexplained. */
  absent: number;
  /** Absent with a reason, a correction or a pending leave request on file. */
  absentExplained: number;
  /** Absent and nothing explains it (isUnexplainedDay): a subset of `absent`, from the same day fact. */
  unexplained: number;
  pending: number;
}

type DayRow = DailyBar & { weekend: number; holiday: number };

const STATUS_COLUMN = { LEAVE: "leave", PENDING: "pending", WEEKEND: "weekend", HOLIDAY: "holiday" } as const;

function countDay(row: DayRow, d: PersonFacts["days"][number], opts: AnalyticsOptions): void {
  if (d.status === "PRESENT") {
    const isLate = opts.latenessEnabled && d.isWorkingDay && isLateDay(d, opts);
    row[isLate ? "late" : "present"] += 1;
    return;
  }
  if (d.status === "ABSENT") {
    row.absent += 1;
    row[d.unexplained ? "unexplained" : "absentExplained"] += 1;
    return;
  }
  const column = STATUS_COLUMN[d.status as keyof typeof STATUS_COLUMN];
  if (column) row[column] += 1;
}

function dayKind(row: DayRow, n: number): DailyBar["kind"] {
  if (row.weekend * 2 >= n) return "WEEKEND";
  if (row.holiday * 2 >= n) return "HOLIDAY";
  return "WORKING";
}

export function dailyBars(people: ReadonlyArray<PersonFacts>, opts: AnalyticsOptions): DailyBar[] {
  const byDate = new Map<string, DayRow>();
  for (const p of people) {
    for (const d of p.days) {
      const row = byDate.get(d.date) ?? { date: d.date, weekday: d.weekday, kind: "WORKING", present: 0, late: 0, leave: 0, absent: 0, absentExplained: 0, unexplained: 0, pending: 0, weekend: 0, holiday: 0 };
      countDay(row, d, opts);
      byDate.set(d.date, row);
    }
  }
  return [...byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(({ weekend, holiday, ...bar }) => ({ ...bar, kind: dayKind({ ...bar, weekend, holiday }, people.length) }));
}

export interface PersonOverview {
  userId: string;
  avatarUrl: string | null;
  designation: string | null;
  department: string | null;
  managerId: string | null;
  siteId: string | null;
  /** Null while lateness is off. */
  lateDays: number | null;
  leaveDays: number;
  /** Worked hours from punches; only while that feature is on (absent otherwise). */
  work?: WorkFigures;
}

export function personOverviews(people: ReadonlyArray<PersonFacts>, meta: ReadonlyMap<string, PersonMeta>, opts: AnalyticsOptions): PersonOverview[] {
  return people.map((p) => {
    const t = tallyOf([p], opts);
    const m = meta.get(p.userId);
    const work = workFiguresOf(t, opts);
    return {
      ...(work ? { work } : {}),
      userId: p.userId,
      avatarUrl: m?.avatarUrl ?? null,
      designation: m?.designation ?? null,
      department: m?.facts.department ?? null,
      managerId: m?.facts.manager?.id ?? null,
      siteId: m?.facts.site?.id ?? null,
      lateDays: opts.latenessEnabled ? t.late : null,
      leaveDays: t.leave
    };
  });
}

export interface BreakdownRow {
  /** The value to send back as a Team filter (department name, manager id, site id or NONE_KEY). */
  filterValue: string;
  label: string;
  people: number;
  suppressed: boolean;
  presenceRate: number | null;
  lateDays: number | null;
  absentDays: number | null;
  leaveDays: number | null;
  /** Worked hours, only while that feature is on: overtime hours and short days, null when suppressed. */
  overtimeHours?: number | null;
  shortDays?: number | null;
}

export type BreakdownDimension = Exclude<TeamGroupKey, "none">;

export function breakdownBy(dimension: BreakdownDimension, people: ReadonlyArray<PersonFacts>, meta: ReadonlyMap<string, PersonMeta>, opts: AnalyticsOptions): BreakdownRow[] {
  const groups = new Map<string, { label: string; value: string; people: PersonFacts[] }>();
  for (const p of people) {
    const g = groupOf(dimension, meta.get(p.userId)?.facts ?? { department: null, manager: null, site: null });
    let value = g.key;
    if (g.key === NONE_KEY) value = NONE_KEY;
    else if (dimension === "department") value = g.label;
    const entry = groups.get(g.key) ?? { label: g.label, value, people: [] };
    entry.people.push(p);
    groups.set(g.key, entry);
  }
  return [...groups.values()]
    .map((g): BreakdownRow => {
      const workOn = Boolean(opts.workHoursEnabled);
      if (g.people.length < opts.minGroupSize) {
        const hidden = workOn ? { overtimeHours: null, shortDays: null } : {};
        return { filterValue: g.value, label: g.label, people: g.people.length, suppressed: true, presenceRate: null, lateDays: null, absentDays: null, leaveDays: null, ...hidden };
      }
      const t = totalsOf(tallyOf(g.people, opts), opts);
      const work = t.work ? { overtimeHours: t.work.overtimeHours, shortDays: t.work.shortDays } : {};
      return { filterValue: g.value, label: g.label, people: g.people.length, suppressed: false, presenceRate: t.presenceRate, lateDays: t.lateDays, absentDays: t.absentDays, leaveDays: t.leaveDays, ...work };
    })
    .sort((a, b) => b.people - a.people || a.label.localeCompare(b.label));
}

export interface TeamOverview {
  /** Pooled figures; null below minGroupSize. */
  totals: OverviewTotals | null;
  daily: DailyBar[] | null;
  people: PersonOverview[];
  breakdown: Record<BreakdownDimension, BreakdownRow[]>;
}

export function buildTeamOverview(people: ReadonlyArray<PersonFacts>, meta: ReadonlyMap<string, PersonMeta>, opts: AnalyticsOptions): TeamOverview {
  const pooled = people.length >= opts.minGroupSize;
  return {
    totals: pooled ? totalsOf(tallyOf(people, opts), opts) : null,
    daily: pooled ? dailyBars(people, opts) : null,
    people: personOverviews(people, meta, opts),
    breakdown: {
      department: breakdownBy("department", people, meta, opts),
      manager: breakdownBy("manager", people, meta, opts),
      site: breakdownBy("site", people, meta, opts)
    }
  };
}

/** The meta map from the loaded user rows (extra org columns are optional so older fixtures still load). */
export function metaFromUsers(
  users: ReadonlyArray<{ id: string; avatarUrl?: string | null; designation?: string | null; department?: string | null; manager?: { id: string; name: string } | null; site?: { id: string; name: string } | null }>
): Map<string, PersonMeta> {
  return new Map(users.map((u) => [u.id, { avatarUrl: u.avatarUrl ?? null, designation: u.designation?.trim() || null, facts: orgFactsOf(u) }]));
}
