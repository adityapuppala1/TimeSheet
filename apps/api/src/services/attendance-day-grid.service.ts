/**
 * V17 integrations (7.0.0) — leave, holidays and attendance absence on the Home dashboard and the
 * Reports page. "What was each visible person's day, for every day in a window?"
 *
 * NOTHING HERE DECIDES A STATUS. Each day goes through the shared pure resolver
 * (attendance-day-status.ts), holidays through attendance-team.service.ts#loadHolidays and approved
 * leave through leave-query.service.ts#loadApprovedLeave — the same three every other attendance
 * surface reads, so the dashboard can never disagree with Team Activity about a day.
 *
 * GATE: the module is on when attendance (toggle AND plan) or leave (toggle AND plan) is on. With
 * both off the answer is `{ enabled: false }` and no other table is read. With leave on but
 * attendance off there is no punch to judge, so a working day is never called ABSENT or PRESENT:
 * it is PENDING ("no attendance verdict"), and the client draws it exactly as it does today.
 *
 * WHO: the dashboard's own scope (team-scope.service.ts#teamScopeUserIds) — users:manage sees
 * everyone, anyone else sees themselves plus their direct reports — so the grid's rows and the
 * statuses on them come from one rule.
 *
 * PRIVACY: the leave TYPE (code and name) and the half only. Never a reason, a decision note, an
 * attachment, or a coordinate: the records query selects userId and workDate and nothing else.
 *
 * NO N+1: people once, then one query per fact (holidays, leave, leave-type names, records,
 * timesheet hours) for everyone at once.
 */
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { getPlanningSettings } from "./planning.service.js";
import { resolveDayStatus, type AttendanceDayStatus } from "./attendance-day-status.js";
import { isAttendanceOn } from "./attendance-punch.service.js";
import { loadHolidays } from "./attendance-team.service.js";
import { loadApprovedLeave } from "./leave-query.service.js";
import { isLeaveOn } from "./leave.service.js";
import { teamScopeUserIds } from "./team-scope.service.js";
import { assertTeamScope, peopleWhere, presencePct } from "./attendance-team.service.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { localMinuteOf } from "./attendance-analytics.service.js";
import { shiftsForUsersInRange, workWindowLookup, type WorkWindowLookup } from "./attendance-shift.service.js";
import { workspaceBaseOf } from "./attendance-team.service.js";
import { expectedMinutesOn, isLatePunch } from "./attendance-work-window.js";
import { addWorkDay, emptyWorkTotals, workDayOf, workHoursRulesOf, type WorkDay, type WorkHoursRules, type WorkTotals } from "./attendance-work-hours.js";
import {
  groupOf,
  ORG_SELECT,
  orgFactsOf,
  sortForList,
  withTeamFilters,
  type OrgFacts,
  type TeamFilters,
  type TeamListOptions
} from "./attendance-team-filters.service.js";
import { ACTIVE_EMPLOYEE_WHERE } from "./people-visibility.service.js";

export const MAX_GRID_DAYS = 93;
const DAY_MS = 86_400_000;

export interface GridDay {
  status: AttendanceDayStatus;
  holidayName?: string;
  leaveTypeCode?: string;
  leaveTypeName?: string;
  /** Set only for a half day of approved leave on a working day. */
  halfDay?: "FIRST_HALF" | "SECOND_HALF";
  /** Only with `punches: true` (the team calendar): the punch instants of that day, never a location. */
  punchInAt?: string;
  punchOutAt?: string | null;
  /** 7.x, only with `punches`: the punch-out was closed automatically at the shift end (a guess). */
  autoClosed?: boolean;
  /** Only with `punches` while lateness is on: late against that day's window (shift start + grace). */
  late?: boolean;
  /** Only with `punches` while worked hours are on (attendance-work-hours.ts). */
  work?: WorkDay;
}

export interface GridSummary {
  /** Workspace working days in the window that are not a holiday for this person (leave included). */
  workingDays: number;
  holidays: number;
  /** Leave days by type code; a half day counts 0.5. */
  leaveDays: Record<string, number>;
  presentDays: number;
  absentDays: number;
  loggedHours: number;
}

export interface GridPerson {
  userId: string;
  name: string;
  days: Record<string, GridDay>;
  summary: GridSummary;
  /** Team calendar only (`team` option): department, manager and home site, for groups and the CSV. */
  org?: OrgFacts;
  avatarUrl?: string | null;
  /** Only with `punches` while worked hours are on: the window's measured totals (the CSV columns). */
  work?: WorkTotals;
}

/**
 * The Team calendar's read (`?scope=team`): Team Activity's scope (assertTeamScope + peopleWhere,
 * NOT the dashboard's self-plus-reports), narrowed by the filter bar, sorted, grouped and paged.
 * Totals and group subtotals cover every filtered person, not just the page.
 */
export interface TeamGridOptions {
  role: string;
  filters: TeamFilters | null;
  list: TeamListOptions;
  page: number;
  pageSize: number;
}

/** Period figures for a set of people, pooled like the client's rollupTeam (present / elapsed). */
export interface GridTotals {
  people: number;
  present: number;
  late: number | null;
  absent: number;
  leaveDays: number;
  pct: number | null;
}

export interface GridGroupTotal extends GridTotals {
  key: string;
  label: string;
}

export interface TeamGridPage {
  total: number;
  page: number;
  pageSize: number;
  totals: GridTotals;
  groups: GridGroupTotal[] | null;
  /** Per day over every filtered person: present / absent / on approved leave. */
  perDay: Record<string, { present: number; absent: number; leave: number }>;
}

export type DayGridResponse =
  | { enabled: false }
  | {
      enabled: true;
      attendanceEnabled: boolean;
      leaveEnabled: boolean;
      from: string;
      to: string;
      leaveTypes: Array<{ code: string; name: string }>;
      people: GridPerson[];
      /** Only with the `team` option. */
      team?: TeamGridPage;
    };

/** One resolved day as the client sees it, folded into the person's summary. */
function gridDayOf(
  r: ReturnType<typeof resolveDayStatus>,
  leave: { type: string } | null,
  attendanceEnabled: boolean,
  summary: GridSummary,
  usedCodes: Set<string>
): GridDay {
  // Leave on with attendance off: no punch exists to judge, so no ABSENT / PRESENT verdict.
  const noVerdict = !attendanceEnabled && (r.status === "ABSENT" || r.status === "PRESENT");
  const status: AttendanceDayStatus = noVerdict ? "PENDING" : r.status;
  const day: GridDay = { status };
  if (status === "HOLIDAY" && r.holidayName) {
    day.holidayName = r.holidayName;
    summary.holidays += 1;
  }
  if (leave && (status === "LEAVE" || r.leaveHalf)) {
    day.leaveTypeCode = leave.type;
    usedCodes.add(leave.type);
    if (r.leaveHalf) day.halfDay = r.leaveHalf;
    summary.leaveDays[leave.type] = (summary.leaveDays[leave.type] ?? 0) + (r.leaveHalf ? 0.5 : 1);
  }
  // Working days = the calendar's working days minus holidays; leave is taken OUT of them.
  if (status !== "WEEKEND" && status !== "HOLIDAY") summary.workingDays += 1;
  if (status === "PRESENT") summary.presentDays += 1;
  if (status === "ABSENT") summary.absentDays += 1;
  return day;
}

/** Adds the punch instants (only present when the caller asked for them) to a resolved day. */
function withPunch(day: GridDay, times: PunchTimes | undefined): GridDay {
  if (!times) return day;
  const out: GridDay = { ...day, punchInAt: times.in.toISOString(), punchOutAt: times.out ? times.out.toISOString() : null };
  // Only when set, so every other day keeps its exact shape.
  if (times.autoClosed) out.autoClosed = true;
  return out;
}

type PunchTimes = { in: Date; out: Date | null; autoClosed: boolean };

/** Worked hours for one grid day from its punch times (attendance-work-hours.ts does the arithmetic). */
function gridWorkDay(day: GridDay, halfLeave: boolean, times: PunchTimes | undefined, expectedMinutes: number, breakMinutes: number, rules: WorkHoursRules): WorkDay {
  return workDayOf(
    { status: day.status, halfLeave, punchInAt: times?.in ?? null, punchOutAt: times?.out ?? null, autoClosed: Boolean(times?.autoClosed), expectedMinutes, breakMinutes },
    rules
  );
}

/** What one grid read shares across every person's days. */
interface GridCtx {
  keys: readonly string[];
  now: Date;
  workingDays: Parameters<typeof resolveDayStatus>[0]["workingDays"];
  holidayOf: Awaited<ReturnType<typeof loadHolidays>>;
  leaveOf: (userId: string, dateKey: string) => ReturnType<Awaited<ReturnType<typeof loadApprovedLeave>>>;
  windowOf: WorkWindowLookup;
  punched: ReadonlySet<string>;
  punchInOf: ReadonlyMap<string, Date>;
  punchTimes: ReadonlyMap<string, PunchTimes>;
  attendanceEnabled: boolean;
  latenessOn: boolean;
  rules: WorkHoursRules | null;
  usedCodes: Set<string>;
}

/**
 * One person's days: the server's status for each, late against that day's own window (shift start
 * plus grace, else the workspace start), and worked hours while that feature is on. Fills `summary`
 * and `work` in place; returns the days and the person's late-day count.
 */
function gridDaysOf(
  ctx: GridCtx,
  p: { id: string; timezone: string | null; holidayCalendarId: string | null },
  summary: GridSummary,
  work: WorkTotals | null
): { days: Record<string, GridDay>; late: number } {
  const days: Record<string, GridDay> = {};
  let lateDays = 0;
  for (const key of ctx.keys) {
    const leave = ctx.leaveOf(p.id, key);
    const window = ctx.windowOf(p.id, key);
    const r = resolveDayStatus({
      dateKey: key,
      workingDays: ctx.workingDays,
      holiday: ctx.holidayOf(p.holidayCalendarId, key, p.id),
      leave,
      punchedIn: ctx.punched.has(`${p.id}|${key}`),
      now: ctx.now,
      timeZone: p.timezone,
      fallbackZone: serverTimezone,
      shift: window.source === "SHIFT" ? window : null
    });
    const times = ctx.punchTimes.get(`${p.id}|${key}`);
    const day = withPunch(gridDayOf(r, leave, ctx.attendanceEnabled, summary, ctx.usedCodes), times);
    const punchIn = ctx.punchInOf.get(`${p.id}|${key}`);
    const late = ctx.latenessOn && day.status === "PRESENT" && punchIn != null && isLatePunch(localMinuteOf(punchIn, p.timezone), window);
    if (late) lateDays += 1;
    if (ctx.latenessOn && times) day.late = late;
    if (work && ctx.rules) {
      day.work = gridWorkDay(day, Boolean(r.leaveHalf), times, expectedMinutesOn(key, window, p.timezone, serverTimezone), window.breakMinutes, ctx.rules);
      addWorkDay(work, day.work);
    }
    days[key] = day;
  }
  return { days, late: lateDays };
}

function punchTimesOf(records: ReadonlyArray<{ userId: string; workDate: Date; punchInAt?: Date; punchOutAt?: Date | null; autoClosedAt?: Date | null }>) {
  const out = new Map<string, PunchTimes>();
  for (const r of records) {
    if (r.punchInAt) out.set(`${r.userId}|${r.workDate.toISOString().slice(0, 10)}`, { in: r.punchInAt, out: r.punchOutAt ?? null, autoClosed: Boolean(r.autoClosedAt) });
  }
  return out;
}

function dateKeys(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Query-string window, coerced here because validate() discards its parse. */
export function parseGridRange(query: Record<string, unknown>): { from: string; to: string } {
  const from = typeof query.from === "string" ? query.from.slice(0, 10) : "";
  const to = typeof query.to === "string" ? query.to.slice(0, 10) : "";
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (!iso.test(from) || !iso.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) {
    throw new AppError(422, "Send `from` and `to` as YYYY-MM-DD.");
  }
  if (to < from) throw new AppError(422, "`to` must be on or after `from`.");
  if ((Date.parse(to) - Date.parse(from)) / DAY_MS + 1 > MAX_GRID_DAYS) throw new AppError(422, `Ask for at most ${MAX_GRID_DAYS} days at a time.`);
  return { from, to };
}

/** One person's row (without the team calendar's org facts) and their late-day count. */
function gridPersonOf(
  ctx: GridCtx,
  p: { id: string; name: string; timezone: string | null; holidayCalendarId: string | null },
  loggedHours: number
): { person: GridPerson; late: number } {
  const summary: GridSummary = { workingDays: 0, holidays: 0, leaveDays: {}, presentDays: 0, absentDays: 0, loggedHours: 0 };
  const work = ctx.rules ? emptyWorkTotals() : null;
  const { days, late } = gridDaysOf(ctx, p, summary, work);
  summary.loggedHours = Math.round(loggedHours * 100) / 100;
  const person: GridPerson = { userId: p.id, name: p.name, days, summary };
  if (work) person.work = work;
  return { person, late };
}

type GridRecord = { userId: string; workDate: Date; punchInAt?: Date; punchOutAt?: Date | null; autoClosedAt?: Date | null };

/** The live attendance records of these people in the range (no read for nobody). */
async function loadGridRecords(ids: string[], fromDate: Date, toDate: Date): Promise<GridRecord[]> {
  if (!ids.length) return [];
  return prisma.attendanceRecord.findMany({
    where: { userId: { in: ids }, workDate: { gte: fromDate, lte: toDate }, voidedAt: null },
    select: { userId: true, workDate: true, punchInAt: true, punchOutAt: true, autoClosedAt: true }
  });
}

/** Their timesheet hours in the range (the summary's logged hours). */
async function loadGridSheets(ids: string[], fromDate: Date, toDate: Date): Promise<Array<{ userId: string; totalHours: unknown }>> {
  if (!ids.length) return [];
  return prisma.timesheet.findMany({
    where: { userId: { in: ids }, deletedAt: null, workDate: { gte: fromDate, lte: toDate } },
    select: { userId: true, totalHours: true }
  });
}

function hoursByUser(sheets: ReadonlyArray<{ userId: string; totalHours: unknown }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of sheets) out.set(s.userId, (out.get(s.userId) ?? 0) + Number(s.totalHours ?? 0));
  return out;
}

/** Name every leave day the response carries (one read for the codes in use). Returns code → name. */
async function nameLeaveTypes(shown: readonly GridPerson[], usedCodes: ReadonlySet<string>): Promise<Map<string, string>> {
  const types = usedCodes.size
    ? await prisma.leaveType.findMany({ where: { code: { in: [...usedCodes] } }, select: { code: true, name: true } })
    : [];
  const nameOf = new Map(types.map((t) => [t.code, t.name]));
  for (const person of shown) {
    for (const day of Object.values(person.days)) {
      if (day.leaveTypeCode) day.leaveTypeName = nameOf.get(day.leaveTypeCode) ?? day.leaveTypeCode;
    }
  }
  return nameOf;
}

export async function getDayGrid(
  actor: { id: string; permissions: string[] },
  range: { from: string; to: string },
  now: Date = new Date(),
  options: { punches?: boolean; team?: TeamGridOptions } = {}
): Promise<DayGridResponse> {
  // The team calendar's scope check runs first: an employee gets the same 403 as every Team route.
  const teamScope = options.team ? assertTeamScope(options.team.role) : null;
  const [attendanceEnabled, leaveEnabled] = await Promise.all([isAttendanceOn(), isLeaveOn()]);
  if (!attendanceEnabled && !leaveEnabled) return { enabled: false };

  const where = teamScope
    ? withTeamFilters({ ...peopleWhere(teamScope, actor.id), status: "ACTIVE" }, options.team!.filters)
    : { id: await teamScopeUserIds(actor), ...ACTIVE_EMPLOYEE_WHERE };
  const people = await prisma.user.findMany({
    where,
    select: { id: true, name: true, timezone: true, holidayCalendarId: true, avatarUrl: true, managerId: true, weeklyCapacityHours: true, ...ORG_SELECT },
    orderBy: { name: "asc" },
    take: 5000
  });
  const ids = people.map((p) => p.id);
  const { from, to } = range;
  const fromDate = new Date(`${from}T00:00:00Z`);
  const toDate = new Date(`${to}T00:00:00Z`);

  const [planning, settings, shiftOf, holidayOf, leaveOf, records, sheets] = await Promise.all([
    getPlanningSettings(),
    getAttendanceSettings(),
    // The same shift lookup every surface uses: a shift worker's weekly off is not a workspace weekday.
    shiftsForUsersInRange(people.map((p) => ({ id: p.id, managerId: p.managerId ?? null })), from, to),
    loadHolidays(people.map((p) => p.holidayCalendarId), from, to),
    // loadApprovedLeave gates on the toggle only; the plan half is isLeaveOn above.
    leaveEnabled ? loadApprovedLeave(ids, from, to) : Promise.resolve(() => null),
    attendanceEnabled ? loadGridRecords(ids, fromDate, toDate) : Promise.resolve([]),
    loadGridSheets(ids, fromDate, toDate)
  ]);

  const punched = new Set(records.map((r) => `${r.userId}|${r.workDate.toISOString().slice(0, 10)}`));
  // Punch-in instants for lateness, whether or not the caller asked for punch times.
  const punchInOf = new Map([...punchTimesOf(records)].map(([key, t]) => [key, t.in] as const));
  const punchTimes = options.punches ? punchTimesOf(records) : new Map<string, PunchTimes>();
  const hoursBy = hoursByUser(sheets);

  const keys = dateKeys(from, to);
  const usedCodes = new Set<string>();
  const windowOf = workWindowLookup(people.map((p) => ({ id: p.id, managerId: p.managerId ?? null, weeklyCapacityHours: p.weeklyCapacityHours ?? null })), (id, d) => shiftOf.get(id)?.(d) ?? null, workspaceBaseOf(settings, planning));
  const latenessOn = attendanceEnabled && Boolean(settings?.latenessEnabled);
  // Worked hours ride on the punch-time reads only (team calendar, person dialog), never the dashboard.
  const rules = attendanceEnabled && options.punches ? workHoursRulesOf(settings) : null;
  const lateCount = new Map<string, number>();
  const ctx: GridCtx = { keys, now, workingDays: planning.workingDays, holidayOf, leaveOf, windowOf, punched, punchInOf, punchTimes, attendanceEnabled, latenessOn, rules, usedCodes };
  const out: GridPerson[] = people.map((p) => {
    const { person, late } = gridPersonOf(ctx, p, hoursBy.get(p.id) ?? 0);
    if (late > 0) lateCount.set(p.id, late);
    return options.team ? { ...person, org: orgFactsOf(p), avatarUrl: p.avatarUrl ?? null } : person;
  });

  let teamPage: TeamGridPage | undefined;
  let shown = out;
  const lateDaysOf = latenessOn ? (p: GridPerson) => lateCount.get(p.userId) ?? 0 : null;
  if (options.team) ({ teamPage, shown } = pageTeamGrid(out, options.team, keys, lateDaysOf));

  const nameOf = await nameLeaveTypes(shown, usedCodes);

  return {
    enabled: true,
    attendanceEnabled,
    leaveEnabled,
    from,
    to,
    leaveTypes: [...usedCodes].sort().map((code) => ({ code, name: nameOf.get(code) ?? code })),
    people: shown,
    ...(teamPage ? { team: teamPage } : {})
  };
}

/* ------------------------------ team calendar totals ------------------------------ */

/** Sort, group, total and page the team calendar's people. Totals cover every person passed in. Pure. */
function pageTeamGrid(
  out: GridPerson[],
  team: TeamGridOptions,
  keys: readonly string[],
  /** Late days per person (the window rule), or null while lateness is off. */
  lateDaysOf: ((p: GridPerson) => number) | null
): { teamPage: TeamGridPage; shown: GridPerson[] } {
  const sorted = sortForList(out, team.list, { name: (p) => p.name, facts: (p) => p.org! });
  const { page, pageSize, list } = team;
  const lateOf = (p: GridPerson) => lateDaysOf?.(p) ?? 0;
  const withLate = lateDaysOf != null;
  const groups = new Map<string, GridGroupTotal>();
  const totals = emptyTotals(withLate);
  const perDay: TeamGridPage["perDay"] = {};
  for (const key of keys) perDay[key] = { present: 0, absent: 0, leave: 0 };
  for (const p of sorted) {
    const late = lateOf(p);
    addTotals(totals, p, late);
    if (list.group !== "none") {
      const g = groupOf(list.group, p.org!);
      const t = groups.get(g.key) ?? { key: g.key, label: g.label, ...emptyTotals(withLate) };
      addTotals(t, p, late);
      groups.set(g.key, t);
    }
    for (const key of keys) countDay(perDay[key], p.days[key]?.status);
  }
  for (const t of [totals, ...groups.values()]) finishTotals(t);
  return {
    teamPage: { total: sorted.length, page, pageSize, totals, groups: list.group === "none" ? null : [...groups.values()], perDay },
    shown: sorted.slice((page - 1) * pageSize, page * pageSize)
  };
}

function countDay(day: { present: number; absent: number; leave: number }, status: AttendanceDayStatus | undefined) {
  if (status === "PRESENT") day.present += 1;
  else if (status === "ABSENT") day.absent += 1;
  else if (status === "LEAVE") day.leave += 1;
}

type MutableTotals = GridTotals & { elapsed?: number };

function emptyTotals(withLate: boolean): GridTotals {
  return { people: 0, present: 0, late: withLate ? 0 : null, absent: 0, leaveDays: 0, pct: null };
}

function addTotals(t: MutableTotals, p: GridPerson, late: number) {
  t.people += 1;
  t.present += p.summary.presentDays;
  t.absent += p.summary.absentDays;
  t.leaveDays += Object.values(p.summary.leaveDays).reduce((n, v) => n + v, 0);
  if (t.late !== null) t.late += late;
}

function finishTotals(t: MutableTotals) {
  t.pct = presencePct(t.present, t.present + t.absent);
  t.leaveDays = Math.round(t.leaveDays * 10) / 10;
}

