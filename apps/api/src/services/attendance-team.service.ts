/**
 * Team Activity (V17 A5) — "who is in today, and what did their day look like?"
 *
 * WHO SEES WHOM — the rule every route here applies, and the same shape standup.service.ts and
 * ticketProjectScope already use, so the workspace has one answer to "whose day may I read":
 *   - SUPER_ADMIN and ADMIN: everyone counted as a person (COUNTED_PEOPLE), with an optional
 *     manager filter.
 *   - MANAGER and TEAM_LEAD: their DIRECT reports (User.managerId = them). Not the whole subtree:
 *     the codebase has no "indirect reports" read scope anywhere (team.controller.ts, the stand-up
 *     picker and approvals all stop at direct reports), and attendance is not the place to widen it.
 *   - Everybody else: 403 on the team routes. Their own days are /me/history.
 * The timeline route re-checks the SAME rule for the one id it is asked about, so guessing another
 * person's id answers 403, never their history (IDOR).
 *
 * LOCATION PRIVACY: no route here returns a coordinate, to anyone. The team list carries a coarse
 * label only — "Location shared" when the punch carried a fix, "Network only" when it carried an IP
 * and nothing else, "Not captured" otherwise. Reverse geocoding would mean sending employees' GPS
 * to a third party, and a manager deciding "was this person in?" needs to know evidence exists, not
 * where someone's kitchen is. Raw coordinates stay in AttendanceRecord for the admin evidence path
 * that a later privacy setting may open; none exists yet, so none is served.
 *
 * NO N+1: the list loads its people once, then one query per FACT (records, holidays, timesheets,
 * reasons, reminder notifications) for every person at once, then joins in memory. The query count
 * is the same for 3 people and 3,000 (tests/unit/attendance-team.test.ts counts the calls).
 */
import { punchedOnLeave } from "./attendance-leave-guards.service.js";
import { hasScope, pickScopedCalendar } from "./leave-calc.js";
import type { AttendanceSourceKind, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { COUNTED_PEOPLE } from "./people-visibility.service.js";
import { getPlanningSettings } from "./planning.service.js";
import { resolveDayStatus, type AttendanceDayStatus } from "./attendance-day-status.js";
import { shiftsForUsers, shiftsForUsersInRange, workWindowLookup, type ResolvedShift } from "./attendance-shift.service.js";
import { expectedMinutesOn, isLatePunch, type WorkspaceBase, type WorkWindow } from "./attendance-work-window.js";
import { workDayOf, workHoursRulesOf, workTotals, workWeeks, type WorkDay, type WorkHoursRules } from "./attendance-work-hours.js";
import { findLeaveInRange } from "./attendance-punch.service.js";
import { halfLabel } from "./leave-calc.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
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

const UNRESTRICTED_ROLES = new Set(["SUPER_ADMIN", "ADMIN"]);
const MANAGING_ROLES = new Set(["MANAGER", "TEAM_LEAD"]);

const SOURCE_LABELS: Record<AttendanceSourceKind, string> = {
  WEB: "Web",
  API: "API",
  WEBHOOK: "Integration",
  MCP: "AI assistant",
  CSV: "Import",
  REGULARIZATION: "Correction",
  KIOSK: "Kiosk"
};

/** The audit actions that mean "this person signed in". Written by auth.service.ts. */
export const LOGIN_ACTIONS = ["auth.login_succeeded", "auth.sso_login"] as const;
/** Timesheet audit actions shown on the timeline (create = draft/submitted, then edits). */
const TIMESHEET_ACTIONS = ["timesheet.draft", "timesheet.submitted", "timesheet.updated"] as const;

const DAY_MS = 86_400_000;
/** A zone can be up to 14h either side of UTC, so a local day's instants live in this UTC window. */
const ZONE_SLACK_MS = 14 * 3_600_000;
export const MAX_TIMELINE_DAYS = 31;
export const MAX_HISTORY_DAYS = 93;

export interface TeamScope {
  unrestricted: boolean;
}

/** Whether `role` may open Team Activity at all. Pure. */
export function teamScopeFor(role: string): TeamScope | null {
  if (UNRESTRICTED_ROLES.has(role)) return { unrestricted: true };
  if (MANAGING_ROLES.has(role)) return { unrestricted: false };
  return null;
}

export function assertTeamScope(role: string): TeamScope {
  const scope = teamScopeFor(role);
  if (!scope) throw new AppError(403, "Team attendance is available to managers, team leads and admins.");
  return scope;
}

/** The people `actorId` may see, as a Prisma filter. */
export function peopleWhere(scope: TeamScope, actorId: string, managerFilter?: string | null): Prisma.UserWhereInput {
  if (scope.unrestricted) return { ...COUNTED_PEOPLE, ...(managerFilter ? { managerId: managerFilter } : {}) };
  return { ...COUNTED_PEOPLE, managerId: actorId };
}

/** 7.0.0: a matched work site ("At Head office" / "Outside work sites") is said instead, when there is one. */
export type LocationLabel = "Location shared" | "Network only" | "Not captured" | (string & {});

/** The coarse label a manager sees instead of a coordinate. Pure. */
export function locationLabel(record: { lat: unknown; lng: unknown; ip: string | null; siteLabel?: string | null }): LocationLabel {
  if (record.siteLabel) return record.siteLabel;
  if (record.lat != null && record.lng != null) return "Location shared";
  if (record.ip) return "Network only";
  return "Not captured";
}

export type FaceResult = "PASSED" | "FLAGGED" | "NONE";

export function faceResult(record: { faceAttemptId: string | null; flagged: boolean }): FaceResult {
  if (record.flagged) return "FLAGGED";
  return record.faceAttemptId ? "PASSED" : "NONE";
}

export type TimesheetDayState = "SUBMITTED" | "DRAFT" | "NONE";

/** One day's entries folded to a single state: anything past draft counts as submitted. Pure. */
export function timesheetDayState(statuses: readonly string[]): TimesheetDayState {
  if (statuses.length === 0) return "NONE";
  return statuses.some((s) => s !== "DRAFT") ? "SUBMITTED" : "DRAFT";
}

function dayStart(dateKey: string): Date {
  return new Date(`${dateKey}T00:00:00Z`);
}

function addDays(dateKey: string, days: number): string {
  return new Date(dayStart(dateKey).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * 7.0.0 scoped calendars: for people WITHOUT their own calendar, the scoped calendar that matches
 * their employment type / site (leave-calc.ts#pickScopedCalendar). Null when no calendar is scoped —
 * the common case, one query and nothing else.
 */
async function scopedCalendarsByUser(): Promise<Map<string, string> | null> {
  const calendars = (await prisma.holidayCalendar.findMany({ select: { id: true, name: true, scopeEmploymentTypes: true, scopeSiteIds: true } })).filter(hasScope);
  if (calendars.length === 0) return null;
  const people = await prisma.user.findMany({
    where: { holidayCalendarId: null, OR: [{ siteId: { not: null } }, { employmentType: { not: null } }] },
    select: { id: true, siteId: true, employmentType: true }
  });
  const out = new Map<string, string>();
  for (const p of people) {
    const c = pickScopedCalendar(calendars, p);
    if (c) out.set(p.id, c.id);
  }
  return out;
}

/**
 * The calendar that decides one person's days off. PRECEDENCE (7.0.0): their own calendar
 * (User.holidayCalendarId), then a scoped calendar matching their site / employment type, then the
 * workspace default. Null when there is no calendar at all.
 */
export async function effectiveCalendarId(holidayCalendarId: string | null, userId?: string | null): Promise<string | null> {
  if (holidayCalendarId) return holidayCalendarId;
  if (userId) {
    const scoped = await scopedCalendarsByUser();
    const id = scoped?.get(userId);
    if (id) return id;
  }
  return (await prisma.holidayCalendar.findFirst({ where: { isDefault: true }, select: { id: true } }))?.id ?? null;
}

/**
 * Holidays for a set of calendars over a date range, keyed `calendarId|dateKey`.
 *
 * 7.0.0 OPTIONAL HOLIDAYS: an optional holiday is a holiday only for a person who opted into it
 * (HolidayOptIn). Pass that person's id as the third argument; without it — or without an opt-in —
 * an optional holiday is a working day. Mandatory holidays are unchanged.
 *
 * 7.0.0 CALENDAR PRECEDENCE: a null calendar id means "no calendar of their own"; with the person's
 * id, a scoped calendar matching them wins over the default (effectiveCalendarId's rule).
 */
export async function loadHolidays(calendarIds: Array<string | null>, from: string, to: string) {
  const unassigned = calendarIds.some((id) => !id);
  const [defaultId, scoped] = unassigned
    ? await Promise.all([
        prisma.holidayCalendar.findFirst({ where: { isDefault: true }, select: { id: true } }).then((c) => c?.id ?? null),
        scopedCalendarsByUser()
      ])
    : [null, null];
  const ids = [
    ...new Set([...calendarIds.map((id) => id ?? defaultId), ...(scoped ? scoped.values() : [])].filter((id): id is string => Boolean(id)))
  ];
  const rows = ids.length
    ? await prisma.holiday.findMany({
        where: { calendarId: { in: ids }, date: { gte: dayStart(from), lte: dayStart(to) } },
        select: { id: true, calendarId: true, date: true, name: true, isOptional: true }
      })
    : [];
  const optionalIds = rows.filter((h) => h.isOptional).map((h) => h.id);
  const optIns = optionalIds.length
    ? await prisma.holidayOptIn.findMany({ where: { holidayId: { in: optionalIds } }, select: { userId: true, holidayId: true } })
    : [];
  const optedIn = new Set(optIns.map((o) => `${o.userId}|${o.holidayId}`));
  const map = new Map(rows.map((h) => [`${h.calendarId}|${h.date.toISOString().slice(0, 10)}`, h]));
  return (calendarId: string | null, dateKey: string, userId?: string) => {
    const cal = calendarId ?? (userId ? scoped?.get(userId) : undefined) ?? defaultId;
    const h = map.get(`${cal}|${dateKey}`);
    if (!h) return null;
    if (h.isOptional && !(userId && optedIn.has(`${userId}|${h.id}`))) return null;
    return { name: h.name };
  };
}

export interface TeamTodayQuery {
  date: string;
  search?: string;
  status?: AttendanceDayStatus;
  source?: AttendanceSourceKind;
  /** Only people counted late (the Late tile). Needs lateness on; otherwise matches nobody. */
  lateOnly?: boolean;
  managerId?: string | null;
  page: number;
  pageSize: number;
  /** Department / manager / site filters: ANDed onto the scope, so they only narrow it. */
  filters?: TeamFilters | null;
  /** Sort and group (default: name ascending, no groups). */
  list?: TeamListOptions;
}

/** One group header's subtotal, over every filtered person in the group (not just the page). */
export interface TeamGroupTotal {
  key: string;
  label: string;
  /** People in the group after every filter, status tile included: what the list shows. */
  people: number;
  present: number;
  late: number | null;
  absent: number;
  leave: number;
  /** Present over those who owed the day (present + absent + pending), null when nobody did. */
  pct: number | null;
}

export interface TeamTodayRow {
  user: { id: string; name: string; email: string; avatarUrl: string | null; title: string } & OrgFacts;
  status: AttendanceDayStatus;
  holidayName: string | null;
  /** Approved leave on the day (Phase B): the type code and FULL or the half taken. */
  leave: { type: string; half: "FULL" | "FIRST_HALF" | "SECOND_HALF" } | null;
  punch: {
    punchInAt: string;
    punchOutAt: string | null;
    /** 7.x: the punch-out was closed automatically at the shift end (attendance-punch-out.service.ts). */
    autoClosed: boolean;
    source: AttendanceSourceKind;
    sourceLabel: string;
    location: LocationLabel;
    face: FaceResult;
  } | null;
  timesheet: { state: TimesheetDayState; hours: number };
  missedReason: { code: string; note: string | null } | null;
  reminderSent: boolean;
  /** Punch/leave guard: punched in on a day of FULL approved leave (the status stays LEAVE). */
  punchedOnLeave: boolean;
  /** Late against the person's own window (shift start + grace). Only while lateness is on. */
  late?: boolean;
  /** Worked hours from punches (attendance-work-hours.ts). Only while that feature is on. */
  work?: WorkDay;
}

export type StatusSummary = Record<AttendanceDayStatus, number>;

function emptySummary(): StatusSummary {
  return { PRESENT: 0, PENDING: 0, ABSENT: 0, HOLIDAY: 0, WEEKEND: 0, LEAVE: 0 };
}

/**
 * PRESENT rows whose punch-in is more than the grace after the expected start, in the person's own
 * zone (attendance-work-window.ts#isLatePunch; a night shift's after-midnight punch counts from its
 * evening start). `graceOf` omitted = 0, the rule before shifts had a grace. Pure.
 */
export function countLate(
  localMinuteOf: (instant: Date, zone: string | null) => number,
  rows: ReadonlyArray<Pick<TeamTodayRow, "status" | "punch" | "user">>,
  zoneOf: ReadonlyMap<string, string | null>,
  expectedStartMinute: number | ((userId: string) => number),
  graceOf: (userId: string) => number = () => 0
): number {
  const startOf = typeof expectedStartMinute === "number" ? () => expectedStartMinute : expectedStartMinute;
  let n = 0;
  for (const r of rows) {
    if (r.status !== "PRESENT" || !r.punch) continue;
    const minute = localMinuteOf(new Date(r.punch.punchInAt), zoneOf.get(r.user.id) ?? null);
    if (isLatePunch(minute, { startMinute: startOf(r.user.id), graceMinutes: graceOf(r.user.id) })) n += 1;
  }
  return n;
}

export async function getTeamDay(actor: { id: string; role: string }, query: TeamTodayQuery, now: Date = new Date()) {
  const scope = assertTeamScope(actor.role);
  const base = peopleWhere(scope, actor.id, query.managerId);
  const term = query.search?.trim();
  if (term) base.OR = [{ name: { contains: term } }, { email: { contains: term } }];
  const where = withTeamFilters(base, query.filters);

  const people = await prisma.user.findMany({
    where,
    select: {
      id: true,
      name: true,
      email: true,
      avatarUrl: true,
      timezone: true,
      holidayCalendarId: true,
      managerId: true,
      weeklyCapacityHours: true,
      role: { select: { name: true } },
      ...ORG_SELECT
    },
    orderBy: { name: "asc" },
    take: 5000
  });
  const ids = people.map((p) => p.id);
  const workDate = dayStart(query.date);
  const windowFrom = new Date(workDate.getTime() - ZONE_SLACK_MS);
  const windowTo = new Date(workDate.getTime() + DAY_MS + ZONE_SLACK_MS);

  const [planning, holidayOf, leaveOf, records, sheets, reasons, reminders] = ids.length
    ? await Promise.all([
        getPlanningSettings(),
        loadHolidays(people.map((p) => p.holidayCalendarId), query.date, query.date),
        findLeaveInRange(ids, query.date, query.date),
        prisma.attendanceRecord.findMany({
          where: { userId: { in: ids }, workDate, voidedAt: null },
          select: { userId: true, punchInAt: true, punchOutAt: true, autoClosedAt: true, source: true, lat: true, lng: true, ip: true, faceAttemptId: true, flagged: true, siteLabel: true, sourceRef: { select: { name: true } } }
        }),
        prisma.timesheet.findMany({ where: { userId: { in: ids }, workDate }, select: { userId: true, status: true, totalHours: true } }),
        prisma.missedDayReason.findMany({ where: { userId: { in: ids }, workDate }, select: { userId: true, reasonCode: true, note: true } }),
        prisma.notification.findMany({
          where: { userId: { in: ids }, category: "reminder.punch_in", createdAt: { gte: windowFrom, lt: windowTo } },
          select: { userId: true, body: true }
        })
      ])
    : [null, null, null, [], [], [], []];

  // 7.0.0: each person's shift on this work date (missing = the workspace day).
  const shiftOf = ids.length ? await shiftsForUsers(people, query.date) : new Map<string, ResolvedShift>();
  const settings = ids.length ? await getAttendanceSettings() : null;
  // Each person's working window today (shift, else the workspace day): lateness and worked hours.
  const windowOf = workWindowLookup(people, (id) => shiftOf.get(id) ?? null, workspaceBaseOf(settings, planning ?? { defaultWeeklyCapacityHours: 40, workingDays: [1, 2, 3, 4, 5] }));
  const rules = workHoursRulesOf(settings);
  const { localMinuteOf } = await import("./attendance-analytics.service.js");
  const recordBy = new Map(records.map((r) => [r.userId, r]));
  const reasonBy = new Map(reasons.map((r) => [r.userId, r]));
  // The reminder names its own date in the body (daily-reminder.worker.ts), which is what ties a
  // notification to THIS local day rather than the neighbouring one inside the UTC slack window.
  const remindedIds = new Set(reminders.filter((n) => n.body.includes(query.date)).map((n) => n.userId));
  const sheetsBy = new Map<string, { statuses: string[]; hours: number }>();
  for (const s of sheets) {
    const entry = sheetsBy.get(s.userId) ?? { statuses: [], hours: 0 };
    entry.statuses.push(s.status);
    entry.hours += Number(s.totalHours);
    sheetsBy.set(s.userId, entry);
  }

  const all: TeamTodayRow[] = people.map((p) => {
    const record = recordBy.get(p.id);
    const day = resolveDayStatus({
      dateKey: query.date,
      workingDays: planning?.workingDays ?? [1, 2, 3, 4, 5],
      holiday: holidayOf ? holidayOf(p.holidayCalendarId, query.date, p.id) : null,
      leave: leaveOf ? leaveOf(p.id, query.date) : null,
      punchedIn: Boolean(record),
      now,
      timeZone: p.timezone,
      fallbackZone: serverTimezone,
      shift: shiftOf.get(p.id) ?? null
    });
    const sheet = sheetsBy.get(p.id);
    const reason = reasonBy.get(p.id);
    const leave = leaveOf ? leaveOf(p.id, query.date) : null;
    const window = windowOf(p.id, query.date);
    const work = rules
      ? workDayOf(
          {
            status: day.status,
            halfLeave: Boolean(day.leaveHalf),
            punchInAt: record?.punchInAt ?? null,
            punchOutAt: record?.punchOutAt ?? null,
            autoClosed: Boolean(record?.autoClosedAt),
            expectedMinutes: expectedMinutesOn(query.date, window, p.timezone, serverTimezone),
            breakMinutes: window.breakMinutes
          },
          rules
        )
      : null;
    return {
      ...(settings?.latenessEnabled
        ? { late: day.status === "PRESENT" && record ? isLatePunch(localMinuteOf(record.punchInAt, p.timezone), window) : false }
        : {}),
      ...(work ? { work } : {}),
      user: { id: p.id, name: p.name, email: p.email, avatarUrl: p.avatarUrl, title: p.role.name, ...orgFactsOf(p) },
      status: day.status,
      holidayName: day.holidayName,
      leave: leave ? { type: leave.type, half: leave.half ?? "FULL" } : null,
      punch: record
        ? {
            punchInAt: record.punchInAt.toISOString(),
            punchOutAt: record.punchOutAt?.toISOString() ?? null,
            autoClosed: Boolean(record.autoClosedAt),
            source: record.source,
            sourceLabel: record.sourceRef?.name ?? SOURCE_LABELS[record.source],
            location: locationLabel(record),
            face: faceResult(record)
          }
        : null,
      timesheet: { state: timesheetDayState(sheet?.statuses ?? []), hours: Math.round((sheet?.hours ?? 0) * 100) / 100 },
      missedReason: reason ? { code: reason.reasonCode, note: reason.note } : null,
      reminderSent: remindedIds.has(p.id),
      punchedOnLeave: punchedOnLeave(leave, Boolean(record))
    };
  });

  // The summary counts the whole visible team for the day, before the status/source filter — the
  // chips are how someone picks a filter, so they must not shrink to the one they picked.
  const summary = emptySummary();
  for (const row of all) summary[row.status] += 1;
  // Late is counted here over EVERYONE in scope (not just the page the client holds), in each
  // person's own zone, and only when an admin switched lateness on. Like the board it respects the
  // source filter (not the status one), so the tile equals what clicking it shows.
  const lateRows = query.source ? all.filter((row) => row.punch?.source === query.source) : all;
  let late: number | null = null;
  let lateIds: Set<string> | null = null;
  if (settings?.latenessEnabled) {
    // Each row's `late` is the window rule (shift start + grace), so the tile, the filter and the row agree.
    lateIds = new Set(lateRows.filter((r) => r.late).map((r) => r.user.id));
    late = lateIds.size;
  }

  // query.late: the Late tile as a filter, decided here with the same rule as the count above.
  const filtered = all.filter(
    (row) =>
      (!query.status || row.status === query.status) &&
      (!query.source || row.punch?.source === query.source) &&
      (!query.lateOnly || Boolean(lateIds?.has(row.user.id)))
  );
  const list = query.list ?? { sort: "name", dir: "asc", group: "none" };
  const sorted = sortForList(filtered, list, {
    name: (r) => r.user.name,
    facts: (r) => r.user,
    punch: (r) => r.punch?.punchInAt ?? null,
    status: (r) => r.status
  });
  const start = (query.page - 1) * query.pageSize;
  return {
    date: query.date,
    summary,
    late,
    // 7.x: punch-outs closed automatically on this day, over everyone in scope (like the summary).
    autoClosed: all.filter((row) => row.punch?.autoClosed).length,
    total: sorted.length,
    page: query.page,
    pageSize: query.pageSize,
    groups: list.group === "none" ? null : groupTotals(list, sorted, lateRows, lateIds),
    rows: sorted.slice(start, start + query.pageSize)
  };
}

/** Present over those who owed the day. Pure. */
export function presencePct(present: number, owed: number): number | null {
  return owed > 0 ? Math.round((present / owed) * 100) : null;
}

/**
 * Group subtotals in list order. `people` counts what the list shows (every filter applied); the
 * day figures count the group as the tiles do (source filter, not the status tile), so a header and
 * the tiles agree when nothing but a group is picked. Pure.
 */
export function groupTotals(
  list: TeamListOptions,
  shown: readonly TeamTodayRow[],
  base: readonly TeamTodayRow[],
  lateIds: ReadonlySet<string> | null
): TeamGroupTotal[] {
  const out = new Map<string, TeamGroupTotal>();
  const entry = (row: TeamTodayRow) => {
    const g = groupOf(list.group, row.user);
    let t = out.get(g.key);
    if (!t) {
      t = { key: g.key, label: g.label, people: 0, present: 0, late: lateIds ? 0 : null, absent: 0, leave: 0, pct: null };
      out.set(g.key, t);
    }
    return t;
  };
  for (const row of shown) entry(row).people += 1;
  const owed = new Map<string, number>();
  for (const row of base) {
    const t = entry(row);
    if (row.status === "PRESENT") t.present += 1;
    if (row.status === "ABSENT") t.absent += 1;
    if (row.status === "LEAVE") t.leave += 1;
    if (t.late !== null && lateIds?.has(row.user.id)) t.late += 1;
    if (row.status === "PRESENT" || row.status === "ABSENT" || row.status === "PENDING") owed.set(t.key, (owed.get(t.key) ?? 0) + 1);
  }
  for (const t of out.values()) t.pct = presencePct(t.present, owed.get(t.key) ?? 0);
  // Groups the list does not show (the status tile emptied them) are dropped: no empty headers.
  return [...out.values()].filter((t) => t.people > 0);
}

/** 403 when the person is not someone `actor` may see — and the SAME 403 when they do not exist,
 *  so probing ids reveals nothing about which ids are real. */
async function assertMaySee(actor: { id: string; role: string }, userId: string) {
  const scope = assertTeamScope(actor.role);
  const person = await prisma.user.findFirst({
    where: { id: userId, ...peopleWhere(scope, actor.id) },
    select: { id: true, name: true, email: true, timezone: true, holidayCalendarId: true }
  });
  if (!person) throw new AppError(403, "You can only view the attendance of people who report to you.");
  return person;
}

export type TimelineKind = "LOGIN" | "PUNCH_IN" | "TIMESHEET_CREATED" | "TIMESHEET_SUBMITTED" | "TIMESHEET_UPDATED" | "MISSED_REASON" | "REMINDER_EMAIL" | "LEAVE";

export interface TimelineEvent {
  kind: TimelineKind;
  at: string;
  label: string;
  detail: string | null;
}

/** Oldest first; ties keep their source order so a punch never jumps ahead of the login before it. */
export function mergeTimeline(events: TimelineEvent[]): TimelineEvent[] {
  return events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.at.localeCompare(b.e.at) || a.i - b.i)
    .map(({ e }) => e);
}

function timesheetKind(action: string): TimelineKind {
  if (action === "timesheet.submitted") return "TIMESHEET_SUBMITTED";
  if (action === "timesheet.updated") return "TIMESHEET_UPDATED";
  return "TIMESHEET_CREATED";
}

const TIMESHEET_LABELS: Record<string, string> = {
  TIMESHEET_CREATED: "Timesheet entry created",
  TIMESHEET_SUBMITTED: "Timesheet entry submitted",
  TIMESHEET_UPDATED: "Timesheet entry updated"
};

export async function getPersonTimeline(actor: { id: string; role: string }, userId: string, from: string, to: string) {
  const person = await assertMaySee(actor, userId);
  const fromAt = new Date(dayStart(from).getTime() - ZONE_SLACK_MS);
  const toAt = new Date(dayStart(to).getTime() + DAY_MS + ZONE_SLACK_MS);

  const [logins, records, sheetAudits, reasons, emails, leaveOf] = await Promise.all([
    prisma.auditLog.findMany({
      where: { actorId: userId, action: { in: [...LOGIN_ACTIONS] }, createdAt: { gte: fromAt, lt: toAt } },
      select: { action: true, createdAt: true },
      orderBy: { createdAt: "asc" },
      take: 500
    }),
    prisma.attendanceRecord.findMany({
      where: { userId, workDate: { gte: dayStart(from), lte: dayStart(to) }, voidedAt: null },
      select: { punchInAt: true, source: true, sourceRef: { select: { name: true } } }
    }),
    prisma.auditLog.findMany({
      where: { actorId: userId, entity: "Timesheet", action: { in: [...TIMESHEET_ACTIONS] }, createdAt: { gte: fromAt, lt: toAt } },
      select: { action: true, createdAt: true },
      orderBy: { createdAt: "asc" },
      take: 1000
    }),
    prisma.missedDayReason.findMany({
      where: { userId, workDate: { gte: dayStart(from), lte: dayStart(to) } },
      select: { workDate: true, reasonCode: true, createdAt: true }
    }),
    prisma.emailLog.findMany({
      where: { to: person.email, template: { startsWith: "reminder." }, createdAt: { gte: fromAt, lt: toAt } },
      select: { template: true, subject: true, status: true, createdAt: true },
      take: 200
    }),
    findLeaveInRange([userId], from, to)
  ]);
  const leaveEvents: TimelineEvent[] = [];
  for (let key = from; key <= to; key = addDays(key, 1)) {
    const leave = leaveOf(userId, key);
    if (!leave) continue;
    const half = leave.half && leave.half !== "FULL" ? `, ${halfLabel(leave.half)}` : "";
    // Pinned to the start of the day: leave is a property of the day, not of a moment in it.
    leaveEvents.push({ kind: "LEAVE", at: `${key}T00:00:00.000Z`, label: "On leave", detail: `${leave.type}${half}` });
  }

  const events: TimelineEvent[] = [
    ...logins.map((l) => ({
      kind: "LOGIN" as const,
      at: l.createdAt.toISOString(),
      label: "Signed in",
      detail: l.action === "auth.sso_login" ? "Single sign-on" : "Password"
    })),
    ...records.map((r) => ({
      kind: "PUNCH_IN" as const,
      at: r.punchInAt.toISOString(),
      label: "Punched in",
      detail: r.sourceRef?.name ?? SOURCE_LABELS[r.source]
    })),
    ...sheetAudits.map((a) => {
      const kind = timesheetKind(a.action);
      return { kind, at: a.createdAt.toISOString(), label: TIMESHEET_LABELS[kind], detail: null };
    }),
    ...reasons.map((r) => ({
      kind: "MISSED_REASON" as const,
      at: r.createdAt.toISOString(),
      label: "Missed-day reason given",
      detail: `${r.reasonCode} for ${r.workDate.toISOString().slice(0, 10)}`
    })),
    ...emails.map((e) => ({
      kind: "REMINDER_EMAIL" as const,
      at: e.createdAt.toISOString(),
      label: "Reminder email",
      detail: `${e.subject} (${e.status.toLowerCase()})`
    })),
    ...leaveEvents
  ];

  return {
    user: { id: person.id, name: person.name, timezone: person.timezone },
    from,
    to,
    events: mergeTimeline(events)
  };
}

/**
 * The caller's own days, oldest first, each judged by the shared resolver against their working
 * window that day (their shift, else the workspace day). `late` rides along while lateness is on,
 * worked hours (`work`, `workHours`) while that feature is on; off, neither key exists.
 */
export async function getMyHistory(userId: string, from: string, to: string, now: Date = new Date()) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, managerId: true, timezone: true, holidayCalendarId: true, weeklyCapacityHours: true } });
  if (!user) throw new AppError(404, "User not found");
  const person = { id: userId, managerId: user.managerId ?? null, weeklyCapacityHours: user.weeklyCapacityHours ?? null };
  const [planning, settings, shiftOf, holidayOf, leaveOf, records, sheets, reasons] = await Promise.all([
    getPlanningSettings(),
    getAttendanceSettings(),
    shiftsForUsersInRange([person], from, to),
    loadHolidays([user.holidayCalendarId], from, to),
    findLeaveInRange([userId], from, to),
    prisma.attendanceRecord.findMany({
      where: { userId, workDate: { gte: dayStart(from), lte: dayStart(to) } },
      select: {
        workDate: true,
        punchInAt: true,
        punchOutAt: true,
        autoClosedAt: true,
        source: true,
        flagged: true,
        faceAttemptId: true,
        siteLabel: true,
        voidedAt: true,
        voidedById: true,
        voidReason: true,
        sourceRef: { select: { name: true } }
      }
    }),
    prisma.timesheet.findMany({ where: { userId, workDate: { gte: dayStart(from), lte: dayStart(to) } }, select: { workDate: true, totalHours: true } }),
    // The reason CODE only, and only the person's own: notes stay with the person and their approver.
    prisma.missedDayReason.findMany({ where: { userId, workDate: { gte: dayStart(from), lte: dayStart(to) } }, select: { workDate: true, reasonCode: true } })
  ]);
  const hoursBy = new Map<string, number>();
  for (const t of sheets) hoursBy.set(t.workDate.toISOString().slice(0, 10), (hoursBy.get(t.workDate.toISOString().slice(0, 10)) ?? 0) + Number(t.totalHours));
  const reasonBy = new Map(reasons.map((r) => [r.workDate.toISOString().slice(0, 10), r.reasonCode]));
  // A revoked punch counts as "not punched"; the person sees who revoked it, when and why.
  const recordBy = new Map(records.filter((r) => !r.voidedAt).map((r) => [r.workDate.toISOString().slice(0, 10), r]));
  const voided = records.filter((r) => r.voidedAt);
  const voiderIds = [...new Set(voided.map((r) => r.voidedById).filter((id): id is string => Boolean(id)))];
  const voiders = voiderIds.length ? await prisma.user.findMany({ where: { id: { in: voiderIds } }, select: { id: true, name: true } }) : [];
  const voiderName = new Map(voiders.map((u) => [u.id, u.name]));
  const revokedBy = new Map(
    voided.map((r) => [
      r.workDate.toISOString().slice(0, 10),
      { at: r.voidedAt!.toISOString(), byName: (r.voidedById && voiderName.get(r.voidedById)) ?? "An administrator", reason: r.voidReason ?? "" }
    ])
  );
  const windowOf = workWindowLookup([person], (id, d) => shiftOf.get(id)?.(d) ?? null, workspaceBaseOf(settings, planning));
  const rules = workHoursRulesOf(settings);
  const minuteOf = settings?.latenessEnabled ? (await import("./attendance-analytics.service.js")).localMinuteOf : null;
  const days = [];
  for (let key = from; key <= to; key = addDays(key, 1)) {
    const record = recordBy.get(key);
    const window = windowOf(userId, key);
    const day = resolveDayStatus({
      dateKey: key,
      workingDays: planning.workingDays,
      holiday: holidayOf(user.holidayCalendarId, key, userId),
      leave: leaveOf(userId, key),
      punchedIn: Boolean(record),
      now,
      timeZone: user.timezone,
      fallbackZone: serverTimezone,
      shift: window.source === "SHIFT" ? window : null
    });
    days.push({
      ...historyDayExtras(key, day, record, window, user.timezone, minuteOf, rules),
      date: key,
      status: day.status,
      holidayName: day.holidayName,
      punchInAt: record?.punchInAt.toISOString() ?? null,
      punchOutAt: record?.punchOutAt?.toISOString() ?? null,
      /** 7.x: the punch-out was closed automatically at the shift end; its hours are a guess. */
      autoClosed: Boolean(record?.autoClosedAt),
      sourceLabel: record ? (record.sourceRef?.name ?? SOURCE_LABELS[record.source]) : null,
      face: record ? faceResult(record) : null,
      // 7.0.0: the matched work site, never a coordinate.
      siteLabel: record?.siteLabel ?? null,
      isWorkingDay: day.isWorkingDay,
      leave: leaveOf(userId, key),
      hours: hoursBy.get(key) ?? null,
      reasonCode: reasonBy.get(key) ?? null,
      revoked: revokedBy.get(key) ?? null
    });
  }
  if (!rules) return { from, to, days };
  const measured = days.flatMap((d) => (d.work ? [{ date: d.date, work: d.work }] : []));
  return { from, to, days, workHours: { rules, totals: workTotals(measured.map((d) => d.work)), weeks: workWeeks(measured) } };
}

/**
 * A history day's optional keys: `late` against THAT day's window (shift start + grace) only while
 * lateness is on (`minuteOf` set), `work` only while worked hours are on (`rules` set).
 */
function historyDayExtras(
  key: string,
  day: Pick<ReturnType<typeof resolveDayStatus>, "status" | "leaveHalf">,
  record: { punchInAt: Date; punchOutAt: Date | null; autoClosedAt: Date | null } | undefined,
  window: WorkWindow,
  timeZone: string | null,
  minuteOf: ((at: Date, tz: string | null) => number) | null,
  rules: WorkHoursRules | null
): { late?: boolean; work?: WorkDay } {
  const out: { late?: boolean; work?: WorkDay } = {};
  if (minuteOf) out.late = day.status === "PRESENT" && record != null && isLatePunch(minuteOf(record.punchInAt, timeZone), window);
  if (rules) {
    out.work = workDayOf(
      {
        status: day.status,
        halfLeave: Boolean(day.leaveHalf),
        punchInAt: record?.punchInAt ?? null,
        punchOutAt: record?.punchOutAt ?? null,
        autoClosed: Boolean(record?.autoClosedAt),
        expectedMinutes: expectedMinutesOn(key, window, timeZone, serverTimezone),
        breakMinutes: window.breakMinutes
      },
      rules
    );
  }
  return out;
}

/** The workspace half of the window resolver, from the two settings rows every loader already has. */
export function workspaceBaseOf(
  settings: { expectedStartMinute?: number | null } | null | undefined,
  planning: { defaultWeeklyCapacityHours: number; workingDays: readonly number[] }
): WorkspaceBase {
  return { expectedStartMinute: settings?.expectedStartMinute ?? 600, defaultWeeklyCapacityHours: planning.defaultWeeklyCapacityHours, workingDays: planning.workingDays };
}

/** Days between two keys, inclusive. Pure. */
export function spanDays(from: string, to: string): number {
  return Math.round((dayStart(to).getTime() - dayStart(from).getTime()) / DAY_MS) + 1;
}
