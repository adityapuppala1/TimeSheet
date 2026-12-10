/**
 * Leave coverage warning (7.x): "4 of 10 in Engineering would be off on 18 Dec". Advisory ONLY:
 * nothing here blocks a request or a decision, and nothing is stored.
 *
 * THE GROUP is the person's department (User.department) or their manager's team (everyone with the
 * same manager), per GlobalAttendanceSettings.coverageGroupBy. A group smaller than
 * coverageMinGroupSize is not evaluated: a warning about three people describes individuals.
 *
 * THE MATHS (coverageDays, pure): for each working day of the request, `approvedOff` is the group's
 * other members on APPROVED leave that day and `pendingOff` those with a PENDING request on top (a
 * half day is 0.5). The warning fires when approving would put MORE than the threshold off:
 * approvedOff + this request's own portion, against the percent of the group and/or the absolute
 * number (either one exceeded is enough). `overWithPending` says the same with pending requests
 * counted as approved, a softer heads-up.
 *
 * WHO SEES NAMES: an applicant sees counts only (the Team calendar is closed to employees, so they
 * cannot see who is off today either). An approver sees the names of the people off who are ALSO in
 * their own Team scope (attendance-team.service.ts#peopleWhere): a manager their direct reports, an
 * admin everyone. Counts may include people outside the viewer's scope: a count, never a name.
 */
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { weekdayOfDateKey } from "./attendance-day-status.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { shiftsForUsersInRange } from "./attendance-shift.service.js";
import { assertTeamScope, loadHolidays, peopleWhere, teamScopeFor } from "./attendance-team.service.js";
import { dayPortions, type LeaveHalf } from "./leave-calc.js";
import { COUNTED_PEOPLE } from "./people-visibility.service.js";
import { getPlanningSettings } from "./planning.service.js";

export type CoverageGroupBy = "DEPARTMENT" | "MANAGER";

export interface CoverageConfig {
  thresholdPercent: number | null;
  thresholdPeople: number | null;
  groupBy: CoverageGroupBy;
  minGroupSize: number;
}

/** The settings as the rule needs them, or null while the warning is off (or has no threshold). Pure. */
export function coverageConfigOf(s: Record<string, unknown> | null | undefined): CoverageConfig | null {
  if (!s?.coverageWarningEnabled) return null;
  const pct = s.coverageThresholdPercent == null ? null : Number(s.coverageThresholdPercent);
  const ppl = s.coverageThresholdPeople == null ? null : Number(s.coverageThresholdPeople);
  if (pct == null && ppl == null) return null;
  return { thresholdPercent: pct, thresholdPeople: ppl, groupBy: s.coverageGroupBy === "MANAGER" ? "MANAGER" : "DEPARTMENT", minGroupSize: Math.max(2, Number(s.coverageMinGroupSize ?? 4)) };
}

/** MORE than the share or MORE than the number of people would be off. Pure. */
export function exceedsCoverage(off: number, size: number, cfg: Pick<CoverageConfig, "thresholdPercent" | "thresholdPeople">): boolean {
  if (size <= 0) return false;
  const byShare = cfg.thresholdPercent != null && (off / size) * 100 > cfg.thresholdPercent;
  const byCount = cfg.thresholdPeople != null && off > cfg.thresholdPeople;
  return byShare || byCount;
}

export interface CoverageDay {
  date: string;
  /** This request's own portion that day: 1 or 0.5. */
  portion: number;
  /** Other members on approved leave (half days 0.5). */
  approvedOff: number;
  /** Other members with a pending request, on top of the approved ones. */
  pendingOff: number;
  /** approvedOff + portion: who would be off if this request is approved. */
  wouldBeOff: number;
  size: number;
  over: boolean;
  overWithPending: boolean;
  /** Approvers only: the names behind the counts that are in their own scope. */
  names?: { approved: string[]; pending: string[] };
}

export interface OtherLeave {
  userId: string;
  /** Per date: approved and pending amounts for that person (each 0..1). */
  days: Map<string, { approved: number; pending: number }>;
}

/**
 * Per request day: the counts and the verdicts. `days` are the request's own working days and
 * portions; `others` the group's OTHER members' leave. Pure.
 */
export function coverageDays(days: ReadonlyArray<{ date: string; portion: number }>, others: ReadonlyArray<OtherLeave>, size: number, cfg: Pick<CoverageConfig, "thresholdPercent" | "thresholdPeople">, nameOf?: (userId: string) => string | null): CoverageDay[] {
  return days.map(({ date, portion }) => {
    let approvedOff = 0;
    let pendingOff = 0;
    const approvedNames: string[] = [];
    const pendingNames: string[] = [];
    for (const o of others) {
      const d = o.days.get(date);
      if (!d) continue;
      const a = Math.min(1, d.approved);
      const p = Math.min(1 - a, d.pending);
      approvedOff += a;
      pendingOff += p;
      const name = nameOf?.(o.userId);
      if (name && a > 0) approvedNames.push(name);
      else if (name && p > 0) pendingNames.push(name);
    }
    const wouldBeOff = approvedOff + portion;
    return {
      date,
      portion,
      approvedOff,
      pendingOff,
      wouldBeOff,
      size,
      over: exceedsCoverage(wouldBeOff, size, cfg),
      overWithPending: exceedsCoverage(wouldBeOff + pendingOff, size, cfg),
      ...(nameOf ? { names: { approved: approvedNames.sort((x, y) => x.localeCompare(y)), pending: pendingNames.sort((x, y) => x.localeCompare(y)) } } : {})
    };
  });
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const shortDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** "4 of 10 in Engineering would be off on 18 Dec" (+ "and 2 more days"), or null when nothing is over. Pure. */
export function coverageSentence(days: readonly CoverageDay[], groupLabel: string): string | null {
  const over = days.filter((d) => d.over);
  if (over.length === 0) return null;
  const worst = [...over].sort((a, b) => b.wouldBeOff / b.size - a.wouldBeOff / a.size || a.date.localeCompare(b.date))[0];
  const extra = over.length - 1;
  const dayWord = extra === 1 ? "day" : "days";
  const more = extra > 0 ? ` (and ${extra} more ${dayWord})` : "";
  return `${fmt(worst.wouldBeOff)} of ${worst.size} in ${groupLabel} would be off on ${shortDate(worst.date)}${more}`;
}

/* ------------------------------------------------------------------ *
 * Loading
 * ------------------------------------------------------------------ */

export interface CoverageRequest {
  /** Present for a saved request (excluded from "others"). */
  id?: string;
  userId: string;
  startDate: string;
  endDate: string;
  startHalf: LeaveHalf;
  endHalf: LeaveHalf;
}

export interface CoverageResult {
  /** False when the group could not be judged (no group, or below the minimum size). */
  evaluated: boolean;
  reason?: "NO_GROUP" | "GROUP_TOO_SMALL";
  group: { kind: CoverageGroupBy; label: string; size: number } | null;
  threshold: { percent: number | null; people: number | null };
  days: CoverageDay[];
  /** The warning, in words; null when no day is over. */
  message: string | null;
}

type Subject = { id: string; name: string; department: string | null; managerId: string | null; holidayCalendarId: string | null; timezone: string | null };
type Member = { id: string; name: string; department: string | null; managerId: string | null };

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const toKey = (d: Date) => d.toISOString().slice(0, 10);

function groupKeyOf(p: { department: string | null; managerId: string | null }, by: CoverageGroupBy): string | null {
  if (by === "DEPARTMENT") return norm(p.department) || null;
  return p.managerId ?? null;
}

/** The group members of every subject, one query. */
async function membersOf(subjects: readonly Subject[], by: CoverageGroupBy): Promise<Member[]> {
  const select = { id: true, name: true, department: true, managerId: true } as const;
  const base = { ...COUNTED_PEOPLE, status: "ACTIVE" } as const;
  if (by === "DEPARTMENT") {
    const departments = [...new Set(subjects.map((s) => s.department?.trim()).filter((d): d is string => Boolean(d)))];
    if (departments.length === 0) return [];
    return prisma.user.findMany({ where: { ...base, department: { in: departments } }, select, take: 20000 });
  }
  const managers = [...new Set(subjects.map((s) => s.managerId).filter((m): m is string => Boolean(m)))];
  if (managers.length === 0) return [];
  return prisma.user.findMany({ where: { ...base, managerId: { in: managers } }, select, take: 20000 });
}

/** Approved and pending leave per member and day over [from, to], one query. */
async function leaveByMember(memberIds: readonly string[], from: string, to: string, excludeIds: ReadonlySet<string>): Promise<Map<string, OtherLeave>> {
  const out = new Map<string, OtherLeave>();
  if (memberIds.length === 0) return out;
  const rows = await prisma.leaveRequest.findMany({
    where: { userId: { in: [...memberIds] }, status: { in: ["APPROVED", "PENDING"] }, startDate: { lte: new Date(`${to}T00:00:00Z`) }, endDate: { gte: new Date(`${from}T00:00:00Z`) } },
    select: { id: true, userId: true, status: true, startDate: true, endDate: true, startHalf: true, endHalf: true }
  });
  for (const r of rows) {
    if (excludeIds.has(r.id)) continue;
    const entry = out.get(r.userId) ?? { userId: r.userId, days: new Map() };
    addLeaveDays(entry, r, from, to);
    out.set(r.userId, entry);
  }
  return out;
}

/** One request's days within [from, to] into a member's approved / pending amounts (each capped at 1). */
function addLeaveDays(entry: OtherLeave, r: { status: string; startDate: Date; endDate: Date; startHalf: LeaveHalf; endHalf: LeaveHalf }, from: string, to: string): void {
  for (const [date, half] of dayPortions({ startDate: toKey(r.startDate), endDate: toKey(r.endDate), startHalf: r.startHalf, endHalf: r.endHalf })) {
    if (date < from || date > to) continue;
    const amount = half === "FULL" ? 1 : 0.5;
    const cur = entry.days.get(date) ?? { approved: 0, pending: 0 };
    if (r.status === "APPROVED") cur.approved = Math.min(1, cur.approved + amount);
    else cur.pending = Math.min(1, cur.pending + amount);
    entry.days.set(date, cur);
  }
}

async function managerNames(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } });
  return new Map(rows.map((r) => [r.id, r.name]));
}

/**
 * Coverage for several requests at once (the approver's inbox page, or one applicant preview). Five
 * queries whatever the number of requests. `viewer` decides names: null = counts only (the applicant
 * and the in-app line); otherwise the names of the people off who are in the viewer's Team scope.
 */
export async function coverageForRequests(requests: readonly CoverageRequest[], viewer: { id: string; role: string } | null): Promise<Map<string, CoverageResult> | null> {
  const cfg = coverageConfigOf(await getAttendanceSettings());
  if (!cfg) return null;
  const out = new Map<string, CoverageResult>();
  if (requests.length === 0) return out;
  const subjectIds = [...new Set(requests.map((r) => r.userId))];
  const subjects = await prisma.user.findMany({ where: { id: { in: subjectIds } }, select: { id: true, name: true, department: true, managerId: true, holidayCalendarId: true, timezone: true } });
  const subjectOf = new Map(subjects.map((s) => [s.id, s]));
  const from = requests.reduce((m, r) => (r.startDate < m ? r.startDate : m), requests[0].startDate);
  const to = requests.reduce((m, r) => (r.endDate > m ? r.endDate : m), requests[0].endDate);
  const [planning, members, holidayOf, shiftOf] = await Promise.all([
    getPlanningSettings(),
    membersOf(subjects, cfg.groupBy),
    loadHolidays(subjects.map((s) => s.holidayCalendarId), from, to),
    shiftsForUsersInRange(subjects, from, to)
  ]);
  const membersByGroup = new Map<string, Member[]>();
  for (const m of members) {
    const key = groupKeyOf(m, cfg.groupBy);
    if (!key) continue;
    membersByGroup.set(key, [...(membersByGroup.get(key) ?? []), m]);
  }
  const excluded = new Set(requests.map((r) => r.id).filter((id): id is string => Boolean(id)));
  const leaveOf = await leaveByMember(members.map((m) => m.id), from, to, excluded);
  const names = cfg.groupBy === "MANAGER" ? await managerNames([...new Set(subjects.map((s) => s.managerId).filter((m): m is string => Boolean(m)))]) : new Map<string, string>();
  const scope = viewer ? teamScopeFor(viewer.role) : null;
  const visible = (m: Member) => Boolean(viewer && scope && (scope.unrestricted || m.managerId === viewer.id));
  const threshold = { percent: cfg.thresholdPercent, people: cfg.thresholdPeople };

  requests.forEach((r, index) => {
    const key = r.id ?? `request-${index}`;
    const subject = subjectOf.get(r.userId);
    const groupKey = subject ? groupKeyOf(subject, cfg.groupBy) : null;
    if (!subject || !groupKey) {
      out.set(key, { evaluated: false, reason: "NO_GROUP", group: null, threshold, days: [], message: null });
      return;
    }
    const group = (membersByGroup.get(groupKey) ?? []).filter((m) => m.id !== subject.id);
    const size = group.length + 1;
    const label = cfg.groupBy === "DEPARTMENT" ? (subject.department ?? "").trim() : `${names.get(subject.managerId!) ?? "Your manager"}'s team`;
    if (size < cfg.minGroupSize) {
      out.set(key, { evaluated: false, reason: "GROUP_TOO_SMALL", group: null, threshold, days: [], message: null });
      return;
    }
    const days: Array<{ date: string; portion: number }> = [];
    for (const [date, half] of dayPortions({ startDate: r.startDate, endDate: r.endDate, startHalf: r.startHalf, endHalf: r.endHalf })) {
      const shift = shiftOf.get(subject.id)?.(date) ?? null;
      const workingDays = shift ? shift.workingDays : planning.workingDays;
      if (!workingDays.includes(weekdayOfDateKey(date))) continue;
      if (holidayOf(subject.holidayCalendarId, date, subject.id)) continue;
      days.push({ date, portion: half === "FULL" ? 1 : 0.5 });
    }
    const others = group.map((m) => leaveOf.get(m.id)).filter((o): o is OtherLeave => Boolean(o));
    const nameOf = viewer ? (id: string) => {
      const m = group.find((x) => x.id === id);
      return m && visible(m) ? m.name : null;
    } : undefined;
    const result = coverageDays(days, others, size, cfg, nameOf);
    out.set(key, { evaluated: true, group: { kind: cfg.groupBy, label, size }, threshold, days: result, message: coverageSentence(result, label) });
  });
  return out;
}

/** The applicant's own preview: counts only, never a name. Null while the warning is off. */
export async function coverageForApplicant(userId: string, span: Omit<CoverageRequest, "userId" | "id">): Promise<CoverageResult | null> {
  const results = await coverageForRequests([{ ...span, userId }], null);
  if (!results) return null;
  const r = results.get("request-0")!;
  return { ...r, days: r.days.map(({ names: _names, ...d }) => d) };
}

/* ------------------------------------------------------------------ *
 * Team calendar: the days a group in my scope is over the threshold
 * ------------------------------------------------------------------ */

export interface CalendarCoverageDay {
  date: string;
  groups: Array<{ label: string; size: number; approvedOff: number; pendingOff: number; over: boolean; overWithPending: boolean }>;
}

/**
 * For the Team calendar: every group that has someone in the caller's Team scope, per working day of
 * [from, to], when approved leave already puts it OVER the threshold (`over`) or would with the
 * pending requests approved (`overWithPending`). Counts only: the calendar itself shows the names
 * the caller may see. Groups below the minimum size are left out.
 */
export async function teamCalendarCoverage(actor: { id: string; role: string }, from: string, to: string): Promise<{ enabled: boolean; days: CalendarCoverageDay[] }> {
  const scope = assertTeamScope(actor.role);
  const cfg = coverageConfigOf(await getAttendanceSettings());
  if (!cfg) return { enabled: false, days: [] };
  if (to < from) throw new AppError(422, "`to` must be on or after `from`.");
  const mine = await prisma.user.findMany({ where: { ...peopleWhere(scope, actor.id), status: "ACTIVE" }, select: { id: true, name: true, department: true, managerId: true, holidayCalendarId: true, timezone: true }, take: 5000 });
  const [planning, members] = await Promise.all([getPlanningSettings(), membersOf(mine, cfg.groupBy)]);
  const groups = new Map<string, Member[]>();
  for (const m of members) {
    const key = groupKeyOf(m, cfg.groupBy);
    if (key) groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const leaveOf = await leaveByMember(members.map((m) => m.id), from, to, new Set());
  const names = cfg.groupBy === "MANAGER" ? await managerNames([...groups.keys()]) : new Map<string, string>();
  const labelOf = (key: string, list: Member[]) => (cfg.groupBy === "DEPARTMENT" ? (list[0].department ?? "").trim() : `${names.get(key) ?? "A manager"}'s team`);
  // Only groups big enough to judge, each with its label and its members' leave.
  const judged = [...groups]
    .filter(([, list]) => list.length >= cfg.minGroupSize)
    .map(([key, list]) => ({ label: labelOf(key, list), size: list.length, leave: list.map((m) => leaveOf.get(m.id)).filter((o): o is OtherLeave => Boolean(o)) }));
  const days: CalendarCoverageDay[] = [];
  for (let date = from; date <= to; date = new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10)) {
    if (!planning.workingDays.includes(weekdayOfDateKey(date))) continue;
    const row = groupsOverOn(date, judged, cfg);
    if (row.groups.length) days.push(row);
  }
  return { enabled: true, days };
}

/** The groups over the threshold (or over with pending requests) on one day. Pure. */
function groupsOverOn(date: string, judged: ReadonlyArray<{ label: string; size: number; leave: OtherLeave[] }>, cfg: Pick<CoverageConfig, "thresholdPercent" | "thresholdPeople">): CalendarCoverageDay {
  const row: CalendarCoverageDay = { date, groups: [] };
  for (const g of judged) {
    const [d] = coverageDays([{ date, portion: 0 }], g.leave, g.size, cfg);
    if (d.over || d.overWithPending) row.groups.push({ label: g.label, size: g.size, approvedOff: d.approvedOff, pendingOff: d.pendingOff, over: d.over, overWithPending: d.overWithPending });
  }
  return row;
}
