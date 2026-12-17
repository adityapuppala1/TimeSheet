/**
 * Leave liability, balance forecast and the year-end carry-forward / lapse report (7.x).
 *
 * READ-ONLY. This module reads the leave ledger, requests and policies and NEVER writes a ledger row,
 * never changes a request, and never touches how the year-end rollover runs (workers/
 * leave-accrual.worker.ts stays the only writer of CARRY / EXPIRY). Its only writes are the notice
 * claims (AttendanceInsightDismissal, the house claim table) and the notices themselves
 * (tests/unit/leave-liability.test.ts proves no code path here writes the ledger).
 *
 * THE GATE: leave on (leaveEnabled AND the plan, leave.service.ts#isLeaveOn) AND
 * GlobalAttendanceSettings.leaveLiabilityEnabled (OFF by default). Off, every read answers
 * `{ enabled: false }` and the sweep sends nothing.
 *
 * WHO SEES WHAT (decided here, server-side):
 *   - the person: their own forecast only (GET /leave/me/lapse-forecast);
 *   - MANAGER / TEAM_LEAD: their direct reports (attendance-team.service.ts#peopleWhere);
 *   - ADMIN / SUPER_ADMIN: everyone; the CSV export is theirs only, and audited;
 *   - every pooled figure (totals by type, department, manager, location) is suppressed below the
 *     workspace's minGroupSize, like every other group figure in analytics.
 *
 * DAYS ONLY: the product stores no salary or daily rate, so no money value is produced.
 *
 * EXIT ENCASHMENT (HR policies, reporting only): when the plan has hrPoliciesEnabled and the workspace
 * sets exitEncashmentMaxDays, the leave types marked encashableOnExit show how many of today's
 * available days would be paid out on leaving, capped per person (leave-calc.ts#encashableSplit).
 * Nothing is paid or debited here; people with a last working day are listed as leavers.
 *
 * The arithmetic lives in leave-forecast.ts (pure), built on the ledger/accrual/rollover primitives in
 * leave-calc.ts that the balance screen and the year-end run already use.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { zonedParts } from "../utils/recipient-time.js";
import { CSV_EOL, UTF8_BOM, csvCell } from "../utils/csv.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { todayKeyFor } from "./attendance-day-status.js";
import { groupOf, orgFactsOf, withTeamFilters, ORG_SELECT, type TeamFilters } from "./attendance-team-filters.service.js";
import { loadHolidays, peopleWhere, teamScopeFor } from "./attendance-team.service.js";
import { isPlanningCapabilityAllowed } from "./plan-limits.service.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { accrualJoinKey, encashableSplit, inPolicyScope, leaveYearBounds, leaveYearOf, ledgerFactsOf, emptyBalanceFacts, addDaysKey } from "./leave-calc.js";
import {
  dayCount,
  daysUntil,
  dueLeadTime,
  figuresOf,
  forecastType,
  groupTotals,
  lapseText,
  lastDayToStart,
  leadTimesOf,
  longDate,
  typeTotals,
  type ForecastTypeRules,
  type GroupTotal,
  type LiabilityFigures,
  type TypeForecast,
  type TypeTotal
} from "./leave-forecast.js";
import { isLeaveOn } from "./leave.service.js";
import { leaveLapseDigestRows, templates } from "./mail-templates.js";
import { dispatchNotification } from "./notify.service.js";
import { lockedMonthsAmong } from "./payroll-month-guard.service.js";
import { COUNTED_PEOPLE } from "./people-visibility.service.js";
import { getPlanningSettings } from "./planning.service.js";

const ADMIN_ROLES = new Set(["SUPER_ADMIN", "ADMIN"]);
/** The admins' year-end summary goes out this many days before the leave year ends. */
export const ADMIN_SUMMARY_DAYS = 14;
/** Notices go out from this local hour, in each recipient's own timezone (once: they are claimed). */
export const LAPSE_NOTICE_HOUR = 9;
/** People per batch in the sweep: bounds memory on a big workspace. */
const SWEEP_BATCH = 400;
const LINK_APPLY = "/app/attendance/leave";
const LINK_TEAM = "/app/attendance/team?view=insights";
export const LAPSE_CLAIMS = { employee: "leave-lapse:employee", manager: "leave-lapse:manager", admin: "leave-lapse:admin" } as const;

/** Stated wherever the figures are shown. */
export const LIABILITY_NOTES = [
  "A forecast in days. The product stores no salary or daily rate, so no money value is shown.",
  "Carry-forward and lapse follow each leave type's carry-forward limit, the same rule the year-end run applies. Nothing here changes a balance.",
  "Carried-forward days have no expiry date inside the new leave year: the product has no such rule.",
  "Exit encashment is not set up, so no encashable figure is shown.",
  "Pending requests are counted as taken; approved future leave is already off the balance.",
  "Totals count paid leave types only and are hidden for groups smaller than the workspace's minimum group size."
] as const;

/** The notes for this configuration: with exit encashment set, its own note replaces "not set up". */
export function liabilityNotesFor(cfg: Pick<LiabilityConfig, "encashCap">): readonly string[] {
  if (cfg.encashCap == null) return LIABILITY_NOTES;
  return LIABILITY_NOTES.map((n) =>
    n.startsWith("Exit encashment")
      ? `Encashable: on leaving, up to ${cfg.encashCap} days of the leave types marked encashable are paid out. The figure is today's available balance up to that cap, a forecast in days; nothing is paid or debited by this report.`
      : n
  );
}

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;

/* ------------------------------------------------------------------ *
 * Configuration
 * ------------------------------------------------------------------ */

type Settings = NonNullable<Awaited<ReturnType<typeof getAttendanceSettings>>>;

export interface LiabilityConfig {
  startMonth: number;
  /** Notice lead times in days, largest first ([60, 30] by default). */
  leads: number[];
  minGroupSize: number;
  /** Exit encashment cap in days, or null when it is not set up (or the plan lacks HR policies). */
  encashCap?: number | null;
  /** The plan includes HR policies: only then are last working days (leavers) shown. Set by loadConfig. */
  hrPolicies?: boolean;
}

/** The settings as the report needs them, or null while the feature is off. Pure. */
export function liabilityConfigOf(s: Partial<Settings> | null | undefined): LiabilityConfig | null {
  if (!s?.leaveLiabilityEnabled) return null;
  return {
    startMonth: Number(s.leaveYearStartMonth ?? 1),
    leads: leadTimesOf(s.leaveLapseNoticeFirstDays ?? 60, s.leaveLapseNoticeSecondDays === undefined ? 30 : s.leaveLapseNoticeSecondDays),
    minGroupSize: Math.max(3, Number(s.minGroupSize ?? 5)),
    encashCap: s.exitEncashmentMaxDays == null ? null : Number(s.exitEncashmentMaxDays)
  };
}

async function loadConfig(): Promise<LiabilityConfig | null> {
  const cfg = liabilityConfigOf(await getAttendanceSettings());
  if (!cfg || !(await isLeaveOn())) return null;
  cfg.hrPolicies = await isPlanningCapabilityAllowed(requireTenantContext().orgId, "hrPoliciesEnabled");
  if (!cfg.hrPolicies) cfg.encashCap = null;
  return cfg;
}

/* ------------------------------------------------------------------ *
 * Loading (batched: one query per fact for everybody, never one per person)
 * ------------------------------------------------------------------ */

const PERSON_SELECT = {
  id: true,
  name: true,
  timezone: true,
  createdAt: true,
  joinDate: true,
  employmentType: true,
  siteId: true,
  // 7.6: gender-restricted types (maternity, paternity) are out of scope for everyone else.
  gender: true,
  managerId: true,
  holidayCalendarId: true,
  department: true,
  lastWorkingDate: true,
  manager: ORG_SELECT.manager,
  site: ORG_SELECT.site
} as const;

export interface LiabilityPerson {
  id: string;
  name: string;
  timezone: string | null;
  createdAt: Date;
  joinDate?: Date | null;
  employmentType?: string | null;
  siteId?: string | null;
  gender?: string | null;
  managerId?: string | null;
  holidayCalendarId?: string | null;
  department?: string | null;
  lastWorkingDate?: Date | null;
  manager?: { id: string; name: string } | null;
  site?: { id: string; name: string } | null;
}

export interface TypeForecastOut extends Omit<TypeForecast, "monthly"> {
  /** Last day to START leave and still use this type's lapsing days (null when nothing lapses). */
  lastDayToStart: string | null;
  /** Comp-off credits of this type that expire on a date before or at the year end, if unused. */
  expiringCredits: Array<{ date: string; days: number }>;
  /** Days paid out if the person left today (exit encashment); null when the type is not encashable or it is not set up. */
  encashable: number | null;
  monthly?: TypeForecast["monthly"];
}

export interface PersonForecast {
  userId: string;
  name: string;
  department: string | null;
  manager: { id: string; name: string } | null;
  site: { id: string; name: string } | null;
  asOf: string;
  today: string;
  leaveYear: number;
  yearEnd: string;
  types: TypeForecastOut[];
  totalLapse: number;
  /** Last day to start leave and use ALL the lapsing days of every type (each needs its own day). */
  lastDayToStart: string | null;
  /** Total exit encashment in days (null when not set up). */
  encashable: number | null;
  /** The person's last working day (YYYY-MM-DD) when one is recorded. */
  lastWorkingDate: string | null;
}

type TypeRow = { id: string; code: string; name: string; annualQuota: unknown; accrual: string; carryForwardMax: unknown; allowNegative: boolean; isPaid: boolean; encashableOnExit?: boolean; grantedPerEvent?: boolean; scopeEmploymentTypes: unknown; scopeSiteIds: unknown; scopeGenders?: unknown };

function rulesOf(t: TypeRow): ForecastTypeRules {
  return {
    id: t.id,
    code: t.code,
    name: t.name,
    annualQuota: Number(t.annualQuota ?? 0),
    accrual: t.accrual === "MONTHLY_PRORATA" ? "MONTHLY_PRORATA" : "YEARLY_UPFRONT",
    carryForwardMax: Number(t.carryForwardMax ?? 0),
    allowNegative: Boolean(t.allowNegative),
    isPaid: t.isPaid !== false
  };
}

/** Each person's as-of date and leave year: their own today unless a date was chosen. */
function framesOf(people: readonly LiabilityPerson[], startMonth: number, now: Date, asOf?: string) {
  return new Map(
    people.map((p) => {
      const today = todayKeyFor(now, p.timezone, serverTimezone);
      const at = asOf ?? today;
      const leaveYear = leaveYearOf(at, startMonth);
      return [p.id, { today, asOf: at, leaveYear, yearEnd: leaveYearBounds(leaveYear, startMonth).to }];
    })
  );
}

/**
 * Everyone's forecast, every in-scope type. `monthly` adds the month-by-month table (one person's
 * dialog; left out of lists to keep them small).
 */
export async function computeForecasts(
  people: readonly LiabilityPerson[],
  cfg: LiabilityConfig,
  opts: { now?: Date; asOf?: string; monthly?: boolean } = {}
): Promise<Map<string, PersonForecast>> {
  const out = new Map<string, PersonForecast>();
  if (people.length === 0) return out;
  const now = opts.now ?? new Date();
  const frames = framesOf(people, cfg.startMonth, now, opts.asOf);
  const ids = people.map((p) => p.id);
  const years = [...new Set([...frames.values()].map((f) => f.leaveYear))];
  const [types, ledger, requests, credits, planning] = await Promise.all([
    // 7.6: per-event types (maternity, bereavement) are not an annual allowance: nothing of them
    // "lapses" and they are no liability, so they never enter the forecast.
    prisma.leaveType.findMany({ where: { enabled: true, grantedPerEvent: false }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }) as Promise<TypeRow[]>,
    prisma.leaveBalanceLedger.groupBy({ by: ["userId", "leaveTypeId", "leaveYear", "kind"], where: { userId: { in: ids }, leaveYear: { in: years } }, _sum: { delta: true } }),
    prisma.leaveRequest.findMany({
      where: { userId: { in: ids }, leaveYear: { in: years }, status: { in: ["PENDING", "APPROVED"] } },
      select: { userId: true, leaveTypeId: true, leaveYear: true, status: true, startDate: true, days: true },
      take: 200_000
    }),
    prisma.compOffRequest.findMany({
      where: { userId: { in: ids }, status: "APPROVED", expiredAt: null, expiresOn: { not: null } },
      select: { userId: true, leaveTypeId: true, days: true, expiresOn: true },
      take: 50_000
    }),
    getPlanningSettings()
  ]);
  const ends = [...frames.values()].map((f) => f.yearEnd).sort();
  const holidayOf = await loadHolidays(
    [...new Set(people.map((p) => p.holidayCalendarId ?? null))],
    addDaysKey(ends[0], -400),
    ends.at(-1)!
  );

  const ledgerBy = new Map<string, Array<{ leaveTypeId: string; kind: string; sum: number }>>();
  for (const g of ledger) {
    const k = `${g.userId}|${g.leaveYear}`;
    const list = ledgerBy.get(k) ?? [];
    list.push({ leaveTypeId: g.leaveTypeId, kind: g.kind, sum: Number(g._sum.delta ?? 0) });
    ledgerBy.set(k, list);
  }

  for (const p of people) {
    const f = frames.get(p.id)!;
    const facts = ledgerFactsOf(ledgerBy.get(`${p.id}|${f.leaveYear}`) ?? []);
    const mine = requests.filter((r) => r.userId === p.id && r.leaveYear === f.leaveYear);
    const working = (d: string) => planning.workingDays.includes(new Date(`${d}T12:00:00Z`).getUTCDay()) && !holidayOf(p.holidayCalendarId ?? null, d, p.id);
    const typeRows: TypeForecastOut[] = types
      .filter((t) => inPolicyScope(t, { employmentType: p.employmentType ?? null, siteId: p.siteId ?? null, gender: p.gender ?? null }))
      .map((t) => {
        const ofType = mine.filter((r) => r.leaveTypeId === t.id);
        const sum = (rows: typeof ofType) => rows.reduce((s, r) => s + Number(r.days), 0);
        const typeFacts = facts.get(t.id) ?? emptyBalanceFacts();
        const fc = forecastType({
          type: rulesOf(t),
          facts: typeFacts,
          leaveYear: f.leaveYear,
          startMonth: cfg.startMonth,
          asOf: f.asOf,
          today: f.today,
          joinedKey: accrualJoinKey(p, typeFacts.accrued),
          pendingDays: sum(ofType.filter((r) => r.status === "PENDING")),
          scheduledDays: sum(ofType.filter((r) => r.status === "APPROVED" && toKey(r.startDate) > f.asOf))
        });
        const expiring = credits
          .filter((c) => c.userId === p.id && c.leaveTypeId === t.id && c.expiresOn && toKey(c.expiresOn) > f.asOf && toKey(c.expiresOn) <= f.yearEnd)
          .map((c) => ({ date: toKey(c.expiresOn!), days: Number(c.days) }))
          .sort((a, b) => a.date.localeCompare(b.date));
        const { monthly, ...rest } = fc;
        return { ...rest, ...(opts.monthly ? { monthly } : {}), lastDayToStart: lastDayToStart(fc.lapse, fc.yearEnd, working), expiringCredits: expiring, encashable: null };
      });
    const encashOn = cfg.encashCap != null;
    if (encashOn) {
      const encashTypes = new Set(types.filter((t) => t.encashableOnExit && t.isPaid !== false).map((t) => t.id));
      const split = encashableSplit(typeRows.map((t) => ({ available: t.available, encashable: encashTypes.has(t.leaveTypeId) })), cfg.encashCap!);
      typeRows.forEach((t, i) => (t.encashable = split[i]));
    }
    const totalLapse = r2(typeRows.reduce((s, t) => s + t.lapse, 0));
    const facts0 = orgFactsOf(p);
    out.set(p.id, {
      userId: p.id,
      name: p.name,
      department: facts0.department,
      manager: facts0.manager,
      site: facts0.site,
      asOf: f.asOf,
      today: f.today,
      leaveYear: f.leaveYear,
      yearEnd: f.yearEnd,
      types: typeRows,
      totalLapse,
      lastDayToStart: lastDayToStart(totalLapse, f.yearEnd, working),
      encashable: encashOn ? r2(typeRows.reduce((s, t) => s + (t.encashable ?? 0), 0)) : null,
      lastWorkingDate: cfg.hrPolicies && p.lastWorkingDate ? toKey(p.lastWorkingDate) : null
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Reads
 * ------------------------------------------------------------------ */

const OFF = { enabled: false as const };

/** The person's own "by the year end: X carry forward, Y lapse" per type. Never anyone else's. */
export async function getMyLapseForecast(userId: string, now: Date = new Date()) {
  const cfg = await loadConfig();
  if (!cfg) return OFF;
  const person = await prisma.user.findFirst({ where: { id: userId, ...COUNTED_PEOPLE }, select: PERSON_SELECT });
  if (!person) throw new AppError(404, "User not found");
  const fc = (await computeForecasts([person as LiabilityPerson], cfg, { now })).get(person.id)!;
  return {
    enabled: true as const,
    leaveYear: fc.leaveYear,
    yearEnd: fc.yearEnd,
    totalLapse: fc.totalLapse,
    lastDayToStart: fc.lastDayToStart,
    types: fc.types.map((t) => ({
      leaveTypeId: t.leaveTypeId,
      code: t.code,
      name: t.name,
      available: t.available,
      projectedYearEnd: t.projectedYearEnd,
      carryForward: t.carryForward,
      lapse: t.lapse,
      carryRule: t.carryRule,
      debt: t.debt,
      lastDayToStart: t.lastDayToStart,
      expiringCredits: t.expiringCredits
    }))
  };
}

export const asOfPattern = /^\d{4}-\d{2}-\d{2}$/;

/** A chosen as-of date, validated: a real day, at most 3 years either side of today. */
export function parseAsOf(raw: unknown, now: Date = new Date()): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string" || !asOfPattern.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) || toKey(new Date(`${raw}T00:00:00Z`)) !== raw) {
    throw new AppError(422, "asOf must be a date (YYYY-MM-DD).");
  }
  const today = toKey(now);
  if (Math.abs(daysUntil(today, raw)) > 3 * 366) throw new AppError(422, "Pick an as-of date within three years of today.");
  return raw;
}

export interface LiabilityReport {
  enabled: true;
  asOf: string | null;
  minGroupSize: number;
  /** The as-of month is locked for payroll: the report is still a live forecast (labelled). */
  payrollMonthLocked: boolean;
  notes: readonly string[];
  people: Array<Omit<PersonForecast, "types"> & { types: TypeForecastOut[] }>;
  atRisk: Array<{ userId: string; name: string; department: string | null; totalLapse: number; lastDayToStart: string | null; yearEnd: string; types: Array<{ code: string; name: string; lapse: number }> }>;
  /** Exit encashment cap in days, or null when it is not set up. */
  encashCap: number | null;
  /** People with a last working day on or after 30 days ago, soonest first, with their encashable days. */
  leavers: Array<{ userId: string; name: string; department: string | null; lastWorkingDate: string; encashable: number | null }>;
  totals: (LiabilityFigures & { suppressed: false }) | { suppressed: true };
  byType: TypeTotal[];
  byDepartment: GroupTotal[];
  byManager: GroupTotal[];
  byLocation: GroupTotal[];
}

function scopeOrThrow(role: string) {
  const scope = teamScopeFor(role);
  if (!scope) throw new AppError(403, "The leave liability report is for managers and admins.");
  return scope;
}

/**
 * The caller's scope (narrowed by the Team filter bar): one row per person, the at-risk list and the
 * pooled totals (null below minGroupSize). Managers: direct reports; admins: everyone.
 */
export async function getLiabilityReport(
  actor: { id: string; role: string },
  filters: TeamFilters | null,
  opts: { asOf?: string; now?: Date } = {}
): Promise<LiabilityReport | typeof OFF> {
  const scope = scopeOrThrow(actor.role);
  const cfg = await loadConfig();
  if (!cfg) return OFF;
  const people = (await prisma.user.findMany({
    where: withTeamFilters({ ...peopleWhere(scope, actor.id), status: "ACTIVE" }, filters),
    select: PERSON_SELECT,
    orderBy: { name: "asc" },
    take: 5000
  })) as LiabilityPerson[];
  const forecasts = [...(await computeForecasts(people, cfg, { now: opts.now, asOf: opts.asOf })).values()];
  const lockMonth = (opts.asOf ?? todayKeyFor(opts.now ?? new Date(), null, serverTimezone)).slice(0, 7);
  const locked = (await lockedMonthsAmong([lockMonth])).has(lockMonth);
  const min = cfg.minGroupSize;
  const all = figuresOf(forecasts.map((p) => ({ userId: p.userId, types: p.types })));
  return {
    enabled: true,
    asOf: opts.asOf ?? null,
    minGroupSize: min,
    payrollMonthLocked: locked,
    notes: liabilityNotesFor(cfg),
    people: forecasts,
    encashCap: cfg.encashCap ?? null,
    leavers: leaversOf(forecasts),
    atRisk: forecasts
      .filter((p) => p.totalLapse > 0)
      .sort((a, b) => b.totalLapse - a.totalLapse || a.name.localeCompare(b.name))
      .map((p) => ({
        userId: p.userId,
        name: p.name,
        department: p.department,
        totalLapse: p.totalLapse,
        lastDayToStart: p.lastDayToStart,
        yearEnd: p.yearEnd,
        types: p.types.filter((t) => t.lapse > 0).map((t) => ({ code: t.code, name: t.name, lapse: t.lapse }))
      })),
    totals: forecasts.length >= min ? { ...all, suppressed: false } : { suppressed: true },
    byType: typeTotals(forecasts, min),
    byDepartment: groupTotals(forecasts, (p) => groupOf("department", { department: p.department, manager: p.manager, site: p.site }), min),
    byManager: groupTotals(forecasts, (p) => groupOf("manager", { department: p.department, manager: p.manager, site: p.site }), min),
    byLocation: groupTotals(forecasts, (p) => groupOf("site", { department: p.department, manager: p.manager, site: p.site }), min)
  };
}

/** Recent and upcoming leavers (last working day within the past 30 days or later), soonest first. Pure. */
export function leaversOf(people: readonly PersonForecast[]): LiabilityReport["leavers"] {
  return people
    .filter((p) => p.lastWorkingDate && p.lastWorkingDate >= addDaysKey(p.today, -30))
    .sort((a, b) => a.lastWorkingDate!.localeCompare(b.lastWorkingDate!) || a.name.localeCompare(b.name))
    .map((p) => ({ userId: p.userId, name: p.name, department: p.department, lastWorkingDate: p.lastWorkingDate!, encashable: p.encashable }));
}

/**
 * One person's forecast with the month-by-month table. The person themselves; a manager for a direct
 * report; an admin for anyone. Anyone else: 403, so guessing an id never answers a balance (IDOR).
 */
export async function getPersonForecast(actor: { id: string; role: string }, targetId: string, opts: { asOf?: string; now?: Date } = {}) {
  const cfg = await loadConfig();
  if (!cfg) return OFF;
  let where: Prisma.UserWhereInput;
  if (actor.id === targetId) where = { id: targetId, ...COUNTED_PEOPLE };
  else where = { AND: [peopleWhere(scopeOrThrow(actor.role), actor.id), { id: targetId }] };
  const person = await prisma.user.findFirst({ where, select: PERSON_SELECT });
  if (!person) throw new AppError(403, "You can only see the leave forecast of people who report to you.");
  const fc = (await computeForecasts([person as LiabilityPerson], cfg, { now: opts.now, asOf: opts.asOf, monthly: true })).get(person.id)!;
  return { enabled: true as const, notes: liabilityNotesFor(cfg), person: fc };
}

/* ------------------------------------------------------------------ *
 * CSV export (admins only; the controller audits it)
 * ------------------------------------------------------------------ */

export function assertLiabilityExportRole(actor: { role: string }): void {
  if (!ADMIN_ROLES.has(actor.role)) throw new AppError(403, "Only an administrator can export the leave liability report.");
}

const CSV_HEAD = [
  "Employee", "Department", "Manager", "Location", "Leave type", "Paid", "Leave year", "As of", "Year end",
  "Opening (carried in)", "Accrued to date", "Taken", "Scheduled (approved, future)", "Adjusted", "Pending", "Balance", "Available",
  "Projected accrual", "Projected year-end", "Carry-forward rule", "Will carry forward", "Will lapse", "Last day to start leave",
  "Comp-off credits expiring", "Carried days expire", "Encashable", "Last working day"
];

function encashText(t: TypeForecastOut, encashOn: boolean): string | number {
  if (!encashOn) return "No rule (no encashment)";
  return t.encashable == null ? "Not encashable" : t.encashable;
}

function ruleText(t: TypeForecastOut): string {
  return t.carryRule.kind === "CAP" ? `Up to ${t.carryRule.max} days carry` : "Nothing carries";
}

/** Formula-injection-safe CSV of the per-person report (utils/csv.ts#csvCell on every cell). Pure. */
export function liabilityCsv(report: Pick<LiabilityReport, "people" | "payrollMonthLocked" | "notes"> & { encashCap?: number | null }): string {
  const lines = [CSV_HEAD.map(csvCell).join(",")];
  const encashOn = report.encashCap != null;
  for (const p of report.people) {
    for (const t of p.types) {
      lines.push(
        [
          p.name, p.department ?? "", p.manager?.name ?? "", p.site?.name ?? "", t.name, t.isPaid ? "Yes" : "No", t.leaveYear, p.asOf, t.yearEnd,
          t.opening, t.accruedToDate, t.taken, t.scheduled, t.adjusted, t.pending, t.balance, t.available,
          t.projectedAccrual, t.projectedYearEnd, ruleText(t), t.carryForward, t.lapse, t.lastDayToStart ?? "",
          t.expiringCredits.map((c) => `${c.days} on ${c.date}`).join("; "), "No rule", encashText(t, encashOn), p.lastWorkingDate ?? ""
        ]
          .map(csvCell)
          .join(",")
      );
    }
  }
  lines.push("", csvCell("Notes"));
  if (report.payrollMonthLocked) lines.push(csvCell("The as-of month is locked for payroll. This report is a live forecast, computed now, not the locked payroll snapshot."));
  for (const n of report.notes) lines.push(csvCell(n));
  return UTF8_BOM + lines.join(CSV_EOL) + CSV_EOL;
}

/* ------------------------------------------------------------------ *
 * Notices: the person (lead times), their manager (one digest), the admins (14 days before)
 * ------------------------------------------------------------------ */

/** Claimed BEFORE the dispatch: whichever sweep wins sends, every other one stays silent. */
async function claim(userId: string, insightId: string, period: string): Promise<boolean> {
  // skipDuplicates, not create + catch P2002: "already claimed" is the normal answer on every tick, and Prisma logs a
  // thrown unique violation as an error before any catch runs. The unique key still decides the race.
  const { count } = await prisma.attendanceInsightDismissal.createMany({ data: [{ userId, insightId, period }], skipDuplicates: true });
  return count === 1;
}

async function claimedAmong(insightId: string, keys: ReadonlyArray<{ userId: string; period: string }>): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await prisma.attendanceInsightDismissal.findMany({
    where: { insightId, userId: { in: [...new Set(keys.map((k) => k.userId))] }, period: { in: [...new Set(keys.map((k) => k.period))] } },
    select: { userId: true, period: true }
  });
  return new Set(rows.map((r) => `${r.userId}|${r.period}`));
}

export interface LapseSweepResult {
  employees: number;
  managers: number;
  admins: number;
}

type SweepPerson = LiabilityPerson & { role?: { name: string } | null };

/** The person's local frame for the sweep: due only in their notice hour. */
function sweepFrame(p: { timezone: string | null }, now: Date, startMonth: number) {
  const parts = zonedParts(now, p.timezone, serverTimezone);
  const leaveYear = leaveYearOf(parts.dateKey, startMonth);
  const yearEnd = leaveYearBounds(leaveYear, startMonth).to;
  return { hour: parts.hour, today: parts.dateKey, leaveYear, yearEnd, daysLeft: daysUntil(parts.dateKey, yearEnd) };
}

async function notifyEmployee(fc: PersonForecast, lead: number): Promise<void> {
  const lapsing = fc.types.filter((t) => t.lapse > 0);
  const text = lapseText(lapsing);
  const date = longDate(fc.yearEnd);
  const lastLine = fc.lastDayToStart && fc.lastDayToStart >= fc.today ? `To use them all, start leave by ${longDate(fc.lastDayToStart)}.` : "There are fewer working days left than days that will lapse.";
  const title = lapsing.length === 1 ? `You have ${dayCount(lapsing[0].lapse)} of ${lapsing[0].name} that will lapse on ${date}` : `You have ${dayCount(fc.totalLapse)} of leave that will lapse on ${date}`;
  const body = `${text} will lapse on ${date} if not used. ${lastLine}`;
  await dispatchNotification({
    userId: fc.userId,
    category: "leave.lapse_warning",
    title,
    body,
    link: LINK_APPLY,
    metadata: { leaveYear: fc.leaveYear, leadDays: lead, lapse: fc.totalLapse },
    email: {
      templateKey: "leave.lapse_warning",
      vars: { name: fc.name, lapseDays: fc.totalLapse, lapseText: text, lapseDate: date, lastDateText: lastLine },
      fallback: { subject: `${fc.totalLapse} day(s) of your leave will lapse on ${date}`, html: templates.leaveLapseWarning({ name: fc.name, lapseDays: fc.totalLapse, lapseText: text, lapseDate: date, lastDateText: lastLine }) },
      text: `${title}\n\n${body}\n\nApply for leave: {{appUrl}}${LINK_APPLY}\n`
    }
  });
}

/** Employees whose notice hour it is and a lead time is due: claim, then tell them. */
async function sweepEmployees(batch: readonly SweepPerson[], cfg: LiabilityConfig, now: Date): Promise<number> {
  const due: Array<{ p: SweepPerson; lead: number; period: string }> = [];
  for (const p of batch) {
    const f = sweepFrame(p, now, cfg.startMonth);
    if (f.hour !== LAPSE_NOTICE_HOUR) continue;
    const lead = dueLeadTime(f.daysLeft, cfg.leads);
    if (lead !== null) due.push({ p, lead, period: `${f.leaveYear}:${lead}` });
  }
  const claimed = await claimedAmong(LAPSE_CLAIMS.employee, due.map((d) => ({ userId: d.p.id, period: d.period })));
  const open = due.filter((d) => !claimed.has(`${d.p.id}|${d.period}`));
  if (open.length === 0) return 0;
  const forecasts = await computeForecasts(open.map((d) => d.p), cfg, { now });
  let sent = 0;
  for (const d of open) {
    const fc = forecasts.get(d.p.id);
    // Nothing lapses: nothing to say, and nothing claimed (a later lead time may still apply).
    if (!fc || fc.totalLapse <= 0) continue;
    if (!(await claim(d.p.id, LAPSE_CLAIMS.employee, d.period))) continue;
    try {
      await notifyEmployee(fc, d.lead);
      sent += 1;
    } catch (error) {
      console.error("[leave.lapse_warning] notice failed:", (error as Error).message);
    }
  }
  return sent;
}

/** One plain-text line of the manager digest. */
function digestTextLine(r: { name: string; detail: string; days: number }): string {
  return `${r.name}: ${dayCount(r.days)} (${r.detail})`;
}

async function notifyManager(manager: { id: string; name: string }, rows: readonly PersonForecast[], yearEnd: string): Promise<void> {
  const date = longDate(yearEnd);
  const list = rows.map((r) => ({ name: r.name, detail: r.types.filter((t) => t.lapse > 0).map((t) => t.name).join(", "), days: r.totalLapse }));
  const title = `${rows.length} ${rows.length === 1 ? "person" : "people"} in your team have leave that will lapse on ${date}`;
  const body = list.slice(0, 10).map((r) => `${r.name}: ${dayCount(r.days)}`).join("; ") + (list.length > 10 ? `; and ${list.length - 10} more` : "");
  await dispatchNotification({
    userId: manager.id,
    category: "leave.lapse_digest",
    title,
    body,
    link: LINK_TEAM,
    metadata: { people: rows.length, days: r2(rows.reduce((s, r) => s + r.totalLapse, 0)) },
    email: {
      templateKey: "leave.lapse_digest",
      vars: { name: manager.name, peopleCount: rows.length, lapseDate: date, rowsHtml: leaveLapseDigestRows(list) },
      fallback: { subject: `${rows.length} people in your team have leave that will lapse`, html: templates.leaveLapseDigest({ name: manager.name, peopleCount: rows.length, lapseDate: date, rowsHtml: leaveLapseDigestRows(list) }) },
      text: `${title}\n\n${list.map(digestTextLine).join("\n")}\n\n{{appUrl}}${LINK_TEAM}\n`
    }
  });
}

/** Managers in their notice hour inside the first lead time: one digest per leave year. */
async function sweepManagers(cfg: LiabilityConfig, now: Date): Promise<number> {
  const first = cfg.leads[0];
  if (!first) return 0;
  const managerIds = (await prisma.user.findMany({ where: { ...COUNTED_PEOPLE, status: "ACTIVE", managerId: { not: null } }, select: { managerId: true }, distinct: ["managerId"], take: 20_000 }))
    .map((r) => r.managerId)
    .filter((id): id is string => Boolean(id));
  if (managerIds.length === 0) return 0;
  const managers = await prisma.user.findMany({ where: { ...COUNTED_PEOPLE, status: "ACTIVE", id: { in: managerIds } }, select: { id: true, name: true, timezone: true } });
  const due = managers
    .map((m) => ({ m, f: sweepFrame(m, now, cfg.startMonth) }))
    .filter(({ f }) => f.hour === LAPSE_NOTICE_HOUR && f.daysLeft >= 0 && f.daysLeft <= first);
  const claimed = await claimedAmong(LAPSE_CLAIMS.manager, due.map(({ m, f }) => ({ userId: m.id, period: String(f.leaveYear) })));
  let sent = 0;
  for (const { m, f } of due) {
    if (claimed.has(`${m.id}|${f.leaveYear}`)) continue;
    const reports = (await prisma.user.findMany({ where: { ...COUNTED_PEOPLE, status: "ACTIVE", managerId: m.id }, select: PERSON_SELECT, take: 2000 })) as LiabilityPerson[];
    const atRisk = [...(await computeForecasts(reports, cfg, { now })).values()].filter((r) => r.totalLapse > 0).sort((a, b) => b.totalLapse - a.totalLapse);
    if (atRisk.length === 0) continue;
    if (!(await claim(m.id, LAPSE_CLAIMS.manager, String(f.leaveYear)))) continue;
    try {
      await notifyManager(m, atRisk, f.yearEnd);
      sent += 1;
    } catch (error) {
      console.error("[leave.lapse_digest] digest failed:", (error as Error).message);
    }
  }
  return sent;
}

/** "Privilege leave 30 days, Casual leave 8.5 days." over the workspace, or a pointer when too few. Pure. */
export function byTypeLine(totals: readonly TypeTotal[]): string {
  const shown = totals.filter((t) => !t.suppressed && (t.lapse ?? 0) > 0).map((t) => `${t.name} ${dayCount(t.lapse ?? 0)}`);
  return shown.length ? `${shown.join(", ")}.` : "Open the report for the breakdown by leave type.";
}

/** Admins in their notice hour, 14 days or fewer before the year end: one summary per leave year. */
async function sweepAdmins(cfg: LiabilityConfig, now: Date): Promise<number> {
  const admins = await prisma.user.findMany({
    where: { ...COUNTED_PEOPLE, status: "ACTIVE", role: { name: { in: ["SUPER_ADMIN", "ADMIN"] as never } } },
    select: { id: true, name: true, timezone: true },
    take: 200
  });
  const due = admins.map((a) => ({ a, f: sweepFrame(a, now, cfg.startMonth) })).filter(({ f }) => f.hour === LAPSE_NOTICE_HOUR && f.daysLeft >= 0 && f.daysLeft <= ADMIN_SUMMARY_DAYS);
  const claimed = await claimedAmong(LAPSE_CLAIMS.admin, due.map(({ a, f }) => ({ userId: a.id, period: String(f.leaveYear) })));
  const open = due.filter(({ a, f }) => !claimed.has(`${a.id}|${f.leaveYear}`));
  if (open.length === 0) return 0;
  const people = (await prisma.user.findMany({ where: { ...COUNTED_PEOPLE, status: "ACTIVE" }, select: PERSON_SELECT, take: 50_000 })) as LiabilityPerson[];
  const forecasts = [...(await computeForecasts(people, cfg, { now })).values()];
  const lapsing = forecasts.filter((p) => p.totalLapse > 0);
  if (lapsing.length === 0) return 0;
  const pooled = forecasts.length >= cfg.minGroupSize;
  const total = r2(lapsing.reduce((s, p) => s + p.totalLapse, 0));
  const typeLine = pooled ? byTypeLine(typeTotals(forecasts, cfg.minGroupSize)) : "Open the report for the breakdown by leave type.";
  let sent = 0;
  for (const { a, f } of open) {
    if (!(await claim(a.id, LAPSE_CLAIMS.admin, String(f.leaveYear)))) continue;
    const date = longDate(f.yearEnd);
    const title = `The leave year ends on ${date}: ${dayCount(total)} will lapse`;
    const body = `${lapsing.length} ${lapsing.length === 1 ? "person has" : "people have"} leave that will lapse if not used. ${typeLine}`;
    try {
      await dispatchNotification({
        userId: a.id,
        category: "leave.lapse_summary",
        title,
        body,
        link: LINK_TEAM,
        metadata: { leaveYear: f.leaveYear, people: lapsing.length, days: total },
        email: {
          templateKey: "leave.lapse_summary",
          vars: { name: a.name, peopleCount: lapsing.length, totalDays: total, lapseDate: date, byTypeText: typeLine },
          fallback: { subject: title, html: templates.leaveLapseSummary({ name: a.name, peopleCount: lapsing.length, totalDays: total, lapseDate: date, byTypeText: typeLine }) },
          text: `${title}\n\n${body}\n\n{{appUrl}}${LINK_TEAM}\n`
        }
      });
      sent += 1;
    } catch (error) {
      console.error("[leave.lapse_summary] summary failed:", (error as Error).message);
    }
  }
  return sent;
}

/**
 * The hourly sweep (workers/daily-reminder.worker.ts). A no-op unless leave and the liability report
 * are on. Each recipient is considered only in their own LAPSE_NOTICE_HOUR, and every notice is
 * claimed first (AttendanceInsightDismissal), so worker re-runs and a second instance never repeat
 * one. Writes no ledger row.
 */
export async function runLeaveLapseNotices(now: Date = new Date()): Promise<LapseSweepResult> {
  const result: LapseSweepResult = { employees: 0, managers: 0, admins: 0 };
  const cfg = await loadConfig();
  if (!cfg) return result;
  let cursor: string | undefined;
  for (;;) {
    const batch = (await prisma.user.findMany({
      where: { ...COUNTED_PEOPLE, status: "ACTIVE", ...(cursor ? { id: { gt: cursor } } : {}) },
      select: PERSON_SELECT,
      orderBy: { id: "asc" },
      take: SWEEP_BATCH
    })) as SweepPerson[];
    if (batch.length === 0) break;
    cursor = batch.at(-1)!.id;
    result.employees += await sweepEmployees(batch, cfg, now);
    if (batch.length < SWEEP_BATCH) break;
  }
  result.managers = await sweepManagers(cfg, now);
  result.admins = await sweepAdmins(cfg, now);
  return result;
}
