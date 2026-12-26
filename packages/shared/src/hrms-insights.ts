/**
 * WHAT: the contract of the HR dashboard, the report library, scheduled HR reports and their AI help (programme phase 9).
 * Served under /api/hr/insights. Plan: docs/superpowers/plans/2026-12-26-hrms-insights-roster.md.
 *
 * Reports hold counts, never names of people: a list of people stays on the page that owns it, and a row links there.
 * The pure functions (hrReportPeriodOf, hrHalfYearMonths, hrInsightFactText and others) are used by the server and by the page.
 */
import { z } from "zod";
import { hrStrictObject } from "./hrms-documents.js";
import type { HrOrgPerson } from "./hrms-organisation.js";
import type { HrNamed } from "./hrms-positions.js";
import type { HrPerfSpread } from "./hrms-performance.js";

const id = z.string().min(1).max(191);
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine(isRealDay, "Choose a date.");
/** A query value: a blank one reads as absent. A repeated one (an array) is refused. */
const query = <T extends z.ZodType<string>>(schema: T) => z.preprocess((v) => (v === "" ? undefined : v), schema.optional());

/* ---------- Periods ---------- */

/** Calendar months, quarters and years, in the app's own day. LAST_90_DAYS and LAST_12_MONTHS end today. */
export const hrReportPeriods = ["THIS_MONTH", "LAST_MONTH", "THIS_QUARTER", "LAST_QUARTER", "THIS_YEAR", "LAST_YEAR", "LAST_90_DAYS", "LAST_12_MONTHS", "CUSTOM"] as const;
export type HrReportPeriod = (typeof hrReportPeriods)[number];
export const HR_REPORT_PERIOD_LABELS: Record<HrReportPeriod, string> = {
  THIS_MONTH: "This month",
  LAST_MONTH: "Last month",
  THIS_QUARTER: "This quarter",
  LAST_QUARTER: "Last quarter",
  THIS_YEAR: "This year",
  LAST_YEAR: "Last year",
  LAST_90_DAYS: "Last 90 days",
  LAST_12_MONTHS: "Last 12 months",
  CUSTOM: "Choose dates"
};
/** The longest CUSTOM period, both days counted. */
export const HR_REPORT_MAX_DAYS = 731;

export interface HrDayRange {
  from: string;
  to: string;
}
const keyOf = (year: number, month: number, date: number) => new Date(Date.UTC(year, month, date)).toISOString().slice(0, 10);
const monthsFrom = (year: number, firstMonth: number, months: number): HrDayRange => ({ from: keyOf(year, firstMonth, 1), to: keyOf(year, firstMonth + months, 0) });

/** Pure: whole periods, also when part of one is still to come. `today` is the server's day, never the browser's. */
export function hrReportPeriodOf(period: Exclude<HrReportPeriod, "CUSTOM">, today: string): HrDayRange {
  const [year = 1970, monthNumber = 1, date = 1] = today.split("-").map(Number);
  const month = monthNumber - 1;
  const quarter = month - (month % 3);
  switch (period) {
    case "THIS_MONTH":
      return monthsFrom(year, month, 1);
    case "LAST_MONTH":
      return monthsFrom(year, month - 1, 1);
    case "THIS_QUARTER":
      return monthsFrom(year, quarter, 3);
    case "LAST_QUARTER":
      return monthsFrom(year, quarter - 3, 3);
    case "THIS_YEAR":
      return monthsFrom(year, 0, 12);
    case "LAST_YEAR":
      return monthsFrom(year - 1, 0, 12);
    case "LAST_90_DAYS":
      return { from: keyOf(year, month, date - 89), to: today };
    case "LAST_12_MONTHS":
      // Whole months: the current one and the eleven before it.
      return { from: keyOf(year, month - 11, 1), to: today };
  }
}

/** "2026-H1" or "2026-H2": the twelve months that end with this half year. The only periods of the attrition report. */
export const hrHalfYearSchema = z.string().regex(/^20\d{2}-H[12]$/, "Choose a half year.");
/** Pure: the newest half year that is over on `today`. */
export function hrLastFullHalf(today: string): string {
  const year = Number(today.slice(0, 4));
  return today.slice(5, 7) > "06" ? `${year}-H1` : `${year - 1}-H2`;
}
/** Pure: "2026-H1" is "2025-07" to "2026-06". `to` is what the exit numbers of phase 8 ask for. */
export function hrHalfYearMonths(half: string): { from: string; to: string } {
  const year = Number(half.slice(0, 4));
  return half.endsWith("H1") ? { from: `${year - 1}-07`, to: `${year}-06` } : { from: `${year}-01`, to: `${year}-12` };
}

/* ---------- The report library ---------- */

export const hrReportKeys = [
  "HEADCOUNT",
  "JOINERS_LEAVERS",
  "VACANCIES",
  "HIRING_FUNNEL",
  "TIME_TO_FILL",
  "SOURCES",
  "GOALS_REVIEWS",
  "RATINGS",
  "CASES",
  "ASSETS",
  "EXPENSES",
  "TRAINING",
  "ATTRITION",
  "SETTLEMENTS"
] as const;
export type HrReportKey = (typeof hrReportKeys)[number];

export const hrReportGroups = ["PEOPLE", "HIRING", "PERFORMANCE", "SERVICES", "LEAVING"] as const;
export type HrReportGroup = (typeof hrReportGroups)[number];
export const HR_REPORT_GROUP_LABELS: Record<HrReportGroup, string> = { PEOPLE: "People", HIRING: "Hiring", PERFORMANCE: "Performance", SERVICES: "Services", LEAVING: "Leaving" };

export const hrReportFilterKeys = ["period", "departmentId", "siteId", "employmentType", "jobId", "cycleId", "half"] as const;
export type HrReportFilterKey = (typeof hrReportFilterKeys)[number];

export const hrReportBreakdowns = ["MONTH", "DEPARTMENT", "SITE", "EMPLOYMENT_TYPE", "JOB", "CATEGORY", "PROJECT", "REASON", "COURSE"] as const;
export type HrReportBreakdown = (typeof hrReportBreakdowns)[number];
export const HR_REPORT_BREAKDOWN_LABELS: Record<HrReportBreakdown, string> = {
  MONTH: "Month",
  DEPARTMENT: "Department",
  SITE: "Site",
  EMPLOYMENT_TYPE: "Employment type",
  JOB: "Job",
  CATEGORY: "Category",
  PROJECT: "Project",
  REASON: "Reason",
  COURSE: "Course"
};

export interface HrReportDefinition {
  label: string;
  description: string;
  group: HrReportGroup;
  /** Allowed filters. Any other one is 422 HR_REPORT_FILTER. */
  filters: readonly HrReportFilterKey[];
  /** The first is the default. Empty: the report has one fixed shape. */
  by: readonly HrReportBreakdown[];
  /** Small groups are hidden by the service that owns the data, periods are fixed, one breakdown at a time and no combined filters. */
  sensitive: boolean;
  /** AI may answer questions about it (counts only). */
  askable: boolean;
}
export const HR_REPORTS: Record<HrReportKey, HrReportDefinition> = {
  HEADCOUNT: {
    label: "Headcount",
    description: "How many people work here, month by month or by group.",
    group: "PEOPLE",
    filters: ["period", "departmentId", "siteId", "employmentType"],
    by: ["MONTH", "DEPARTMENT", "SITE", "EMPLOYMENT_TYPE"],
    sensitive: false,
    askable: true
  },
  JOINERS_LEAVERS: {
    label: "Joiners and leavers",
    description: "How many people joined and left.",
    group: "PEOPLE",
    filters: ["period", "departmentId", "siteId"],
    by: ["MONTH", "DEPARTMENT", "SITE"],
    sensitive: false,
    askable: true
  },
  VACANCIES: {
    label: "Vacancies",
    description: "Approved, filled and empty positions, and how long they have been empty.",
    group: "PEOPLE",
    filters: ["departmentId"],
    by: ["DEPARTMENT"],
    sensitive: false,
    askable: true
  },
  HIRING_FUNNEL: {
    label: "Hiring funnel",
    description: "How many candidates reached each stage.",
    group: "HIRING",
    filters: ["period", "departmentId", "jobId"],
    by: [],
    sensitive: false,
    askable: true
  },
  TIME_TO_FILL: {
    label: "Time to fill",
    description: "Days from opening a job to hiring for it.",
    group: "HIRING",
    filters: ["period", "departmentId"],
    by: ["JOB", "DEPARTMENT"],
    sensitive: false,
    askable: true
  },
  SOURCES: {
    label: "Source results",
    description: "Where candidates came from, and how many were hired.",
    group: "HIRING",
    filters: ["period", "departmentId", "jobId"],
    by: [],
    sensitive: false,
    askable: true
  },
  GOALS_REVIEWS: {
    label: "Goals and reviews done",
    description: "How far a review cycle is, step by step.",
    group: "PERFORMANCE",
    filters: ["cycleId"],
    by: ["DEPARTMENT"],
    sensitive: false,
    askable: true
  },
  RATINGS: {
    label: "Rating spread",
    description: "How ratings are spread in a finished cycle.",
    group: "PERFORMANCE",
    filters: ["cycleId"],
    by: ["DEPARTMENT"],
    sensitive: true,
    askable: false
  },
  CASES: {
    label: "HR cases",
    description: "Cases raised, open and past their target time.",
    group: "SERVICES",
    filters: ["period"],
    by: ["CATEGORY", "MONTH"],
    sensitive: false,
    askable: false
  },
  ASSETS: {
    label: "Assets",
    description: "What is in stock, given out, in repair and not returned.",
    group: "SERVICES",
    filters: ["siteId"],
    by: ["CATEGORY", "SITE"],
    sensitive: false,
    askable: true
  },
  EXPENSES: {
    label: "Expenses",
    description: "Approved and paid expenses, each currency on its own.",
    group: "SERVICES",
    filters: ["period"],
    by: ["CATEGORY", "PROJECT", "DEPARTMENT"],
    sensitive: false,
    askable: false
  },
  TRAINING: {
    label: "Training",
    description: "Courses open, overdue, done and ended, for the people who work here now.",
    group: "PEOPLE",
    filters: ["departmentId"],
    by: ["COURSE", "DEPARTMENT"],
    sensitive: false,
    askable: false
  },
  ATTRITION: {
    label: "Attrition",
    description: "The share of people who left in twelve months, and why.",
    group: "LEAVING",
    filters: ["half"],
    by: ["DEPARTMENT", "REASON"],
    sensitive: true,
    askable: false
  },
  SETTLEMENTS: {
    label: "Final settlements on time",
    description: "How many final settlements were finished by their due date.",
    group: "LEAVING",
    filters: ["period"],
    by: ["MONTH"],
    sensitive: false,
    askable: true
  }
};

/**
 * The filters as they are stored with a delivery and sent in the body of a question. In a URL the same names are used.
 * Missing: `period` LAST_12_MONTHS, `half` the last full one, `cycleId` the newest one the caller may read, `by` the report's first.
 */
const filterShape = {
  period: query(z.enum(hrReportPeriods, "Choose a period.")),
  from: query(day),
  to: query(day),
  departmentId: query(id),
  siteId: query(id),
  employmentType: query(z.string().min(1).max(40)),
  jobId: query(id),
  cycleId: query(id),
  half: query(hrHalfYearSchema),
  by: query(z.enum(hrReportBreakdowns, "Choose how to group it."))
};
const daysOf = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000) + 1;
export const hrReportFiltersSchema = hrStrictObject(filterShape)
  .refine((f) => (f.period === "CUSTOM" ? Boolean(f.from && f.to) : !f.from && !f.to), { path: ["period"], message: "Choose both dates, or a period." })
  .refine((f) => !f.from || !f.to || f.to >= f.from, { path: ["to"], message: "The end is before the start." })
  .refine((f) => !f.from || !f.to || daysOf(f.from, f.to) <= HR_REPORT_MAX_DAYS, { path: ["to"], message: "Choose two years or less." });
export type HrReportFilters = z.infer<typeof hrReportFiltersSchema>;

/** Pure: which given filters this report does not take. The page never sends them; the server refuses them. */
export function hrReportUnknownFilters(key: HrReportKey, filters: HrReportFilters): string[] {
  const report = HR_REPORTS[key];
  const names = Object.keys(filters).filter((k) => filters[k as keyof HrReportFilters] !== undefined);
  return names.filter((name) => {
    if (name === "by") return !report.by.some((b) => b === filters.by);
    const filter = name === "from" || name === "to" ? "period" : name;
    return !report.filters.some((f) => f === filter);
  });
}

export const hrReportSourceStates = ["READY", "PARTIAL", "MISSING"] as const;
/** READY. PARTIAL: some columns have no source yet, and say so. MISSING: nothing to show yet. */
export type HrReportSourceState = (typeof hrReportSourceStates)[number];

export interface HrReportListItem {
  key: HrReportKey;
  /** The module is switched off: old data can still be read. */
  moduleOff: boolean;
  source: HrReportSourceState;
  /** Only for jobs the caller works on, or cases of their desk: said in one line above the report. */
  ownOnly: boolean;
  canSchedule: boolean;
}
/** GET /reports: only what the caller may open. */
export interface HrReportLibrary {
  items: HrReportListItem[];
  /** AI may answer questions here: switched on, set up, and the caller may use it. */
  askOn: boolean;
  /** The workspace's time zone, such as "Asia/Kolkata": the `hour` of a delivery is in it. */
  timeZone?: string;
}
/** GET /reports/:key/options: the choices of this report's filters, only those the caller may use. */
export interface HrReportOptions {
  departments: HrNamed[];
  sites: HrNamed[];
  jobs: HrNamed[];
  cycles: HrNamed[];
  /** Newest first, at most 10. */
  halves: string[];
}

export const hrReportColumnKinds = ["TEXT", "NUMBER", "PERCENT", "DAYS", "MONEY", "DAY"] as const;
/** NUMBER whole. PERCENT and DAYS at most one decimal. MONEY a decimal string, its currency in a column of its own. DAY yyyy-mm-dd. */
export type HrReportColumnKind = (typeof hrReportColumnKinds)[number];
export interface HrReportColumn {
  key: string;
  label: string;
  kind: HrReportColumnKind;
}
export const hrReportRowKinds = ["ROW", "OTHERS", "TOTAL"] as const;
export interface HrReportRow {
  kind: (typeof hrReportRowKinds)[number];
  /** One per column. null: no value, printed as "-". */
  cells: Array<string | number | null>;
  /** The page with the list behind this row, or null. Always a path of this app. */
  link: string | null;
}
export const hrReportNotes = ["CURRENT_DEPARTMENT", "NO_JOIN_DATE", "SMALL_GROUPS", "TOO_FEW", "OWN_JOBS", "OWN_CASES", "ANONYMOUS_ROUND", "MODULE_OFF", "SOURCE_PARTIAL", "SOURCE_MISSING", "MORE_ROWS"] as const;
export type HrReportNote = (typeof hrReportNotes)[number];
export const HR_REPORT_NOTE_LABELS: Record<HrReportNote, string> = {
  CURRENT_DEPARTMENT: "People are counted in the department and site they are in today, also for past months.",
  NO_JOIN_DATE: "Some people have no joining date. They count today, but not in past months.",
  SMALL_GROUPS: "Groups of fewer than five people are shown together, so nobody can be recognised.",
  TOO_FEW: "There are fewer than five people here, so nothing is shown.",
  OWN_JOBS: "This covers only the jobs you work on.",
  OWN_CASES: "This covers only the cases you handle.",
  ANONYMOUS_ROUND: "Colleague feedback is anonymous in this cycle, so it is not counted here.",
  MODULE_OFF: "This part is switched off. The report shows what was saved before.",
  SOURCE_PARTIAL: "Some figures are not available yet.",
  SOURCE_MISSING: "The figures for this report are not available yet.",
  MORE_ROWS: "Only the first rows are shown. Choose a shorter period or a filter to see the rest."
};
export const HR_REPORT_MAX_ROWS = 500;

export const hrReportChartKinds = ["BARS", "LINE"] as const;
export interface HrReportChart {
  kind: (typeof hrReportChartKinds)[number];
  /** The column with the name of each point, and one to three number columns, drawn from the same rows (never TOTAL). */
  labelColumn: string;
  valueColumns: string[];
}

/** GET /reports/:key. The CSV holds the same columns and rows. */
export interface HrReportView {
  key: HrReportKey;
  /** What was really used, defaults filled in. */
  filters: HrReportFilters;
  /** Ready to print: "1 January to 31 December 2026". */
  periodText: string | null;
  /** The server's day and moment. */
  day: string;
  generatedAt: string;
  source: HrReportSourceState;
  notes: HrReportNote[];
  /** At most 4. */
  summary: Array<{ label: string; value: string | number | null; kind: HrReportColumnKind; hint?: string }>;
  chart: HrReportChart | null;
  columns: HrReportColumn[];
  rows: HrReportRow[];
  can: { csv: boolean; schedule: boolean; ask: boolean };
}

/* ---------- Scheduled mail (rows of the existing ReportSubscription) ---------- */

export const HR_DELIVERY_MAX_PEOPLE = 20;
export const HR_DELIVERY_MAX_PER_PERSON = 20;
export const hrDeliveryCadences = ["DAILY", "WEEKLY", "MONTHLY"] as const;
export type HrDeliveryCadence = (typeof hrDeliveryCadences)[number];
export const hrDeliveryInputSchema = z
  .strictObject({
    report: z.enum(hrReportKeys, "Choose a report."),
    filters: hrReportFiltersSchema,
    cadence: z.enum(hrDeliveryCadences, "Choose how often."),
    /** 0 = Sunday. Only for WEEKLY, else null. */
    dayOfWeek: z.number().int().min(0).max(6).nullable(),
    /** Only for MONTHLY, else null. */
    dayOfMonth: z.number().int().min(1).max(28).nullable(),
    /** The hour in the workspace's own time zone. The server uses it alone when it is given. */
    hour: z.number().int().min(0).max(23).optional(),
    /** Only without `hour`: read as an hour in UTC and turned into the workspace's. */
    hourUtc: z.number().int().min(0).max(23).optional(),
    /** People of this workspace who may open the report themselves. The caller may be one of them. */
    personIds: z.array(id).min(1, "Choose who gets it.").max(HR_DELIVERY_MAX_PEOPLE, `Choose ${HR_DELIVERY_MAX_PEOPLE} people or fewer.`).refine((all) => new Set(all).size === all.length, "Choose each person once.")
  })
  .refine((d) => d.hour !== undefined || d.hourUtc !== undefined, { path: ["hour"], message: "Choose the time." })
  .refine((d) => (d.dayOfWeek !== null) === (d.cadence === "WEEKLY"), { path: ["dayOfWeek"], message: "Choose the day of the week." })
  .refine((d) => (d.dayOfMonth !== null) === (d.cadence === "MONTHLY"), { path: ["dayOfMonth"], message: "Choose the day of the month." })
  // A mail that comes back every week cannot be about fixed dates.
  .refine((d) => d.filters.period !== "CUSTOM", { path: ["filters", "period"], message: "Choose a period that moves with the date." });
export type HrDeliveryInput = z.infer<typeof hrDeliveryInputSchema>;
export const hrDeliveryPauseSchema = z.strictObject({ active: z.boolean() });

export const hrDeliveryProblems = ["OWNER_LOST_ACCESS", "NOBODY_LEFT", "MAIL_FAILED"] as const;
export type HrDeliveryProblem = (typeof hrDeliveryProblems)[number];
export const HR_DELIVERY_PROBLEM_LABELS: Record<HrDeliveryProblem, string> = {
  OWNER_LOST_ACCESS: "Stopped: you can no longer open this report.",
  NOBODY_LEFT: "Not sent: nobody on the list can open this report now.",
  MAIL_FAILED: "The last mail could not be sent. We try again next time."
};
export interface HrDelivery {
  id: string;
  report: HrReportKey;
  filters: HrReportFilters;
  cadence: HrDeliveryCadence;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  /** The same moment in UTC, today. Show `hour` with `timeZone`. */
  hourUtc: number;
  /** In `timeZone`, the workspace's. The days of the week and month are that zone's too. */
  hour?: number;
  timeZone?: string;
  /** `mayOpen` is checked now: somebody who may not open the report gets no mail. */
  people: Array<{ id: string; name: string; mayOpen: boolean }>;
  active: boolean;
  lastSentAt: string | null;
  problem: HrDeliveryProblem | null;
}

/** GET /deliveries/people. */
export interface HrDeliveryPeople {
  items: HrOrgPerson[];
  /** Not everybody is in the list: search for a name. */
  more: boolean;
}

/* ---------- Facts: the counts behind "Needs attention", the brief and reminders ---------- */

export const hrInsightFactCodes = [
  "OFFERS_EXPIRING",
  "FEEDBACK_OVERDUE",
  "JOINING_TASKS_OVERDUE",
  "DOCUMENTS_TO_CHECK",
  "PROBATION_DUE",
  "MANAGER_REVIEWS_OPEN",
  "CASES_LATE",
  "SETTLEMENTS_DUE",
  "ASSETS_NOT_RETURNED",
  "POSITIONS_VACANT",
  "REQUISITIONS_TO_OPEN"
] as const;
export type HrInsightFactCode = (typeof hrInsightFactCodes)[number];
export interface HrInsightFact {
  code: HrInsightFactCode;
  /** Never 0: a fact with nothing to do is left out. */
  count: number;
  /** The nearest due date, or null. */
  due: string | null;
  /** The list behind it, a path of this app. */
  link: string;
  /** The caller may send a reminder to the people who have to act. */
  canRemind: boolean;
}
export const HR_INSIGHT_FACTS: Record<HrInsightFactCode, { one: string; many: string; source: string; remind: boolean }> = {
  OFFERS_EXPIRING: { one: "offer expires soon", many: "offers expire soon", source: "Offers", remind: true },
  FEEDBACK_OVERDUE: { one: "interview feedback form is late", many: "interview feedback forms are late", source: "Interviews", remind: true },
  JOINING_TASKS_OVERDUE: { one: "joining task is overdue", many: "joining tasks are overdue", source: "Onboarding", remind: true },
  DOCUMENTS_TO_CHECK: { one: "document is waiting to be checked", many: "documents are waiting to be checked", source: "Documents", remind: false },
  PROBATION_DUE: { one: "probation decision is due", many: "probation decisions are due", source: "Probation", remind: true },
  MANAGER_REVIEWS_OPEN: { one: "manager review is still open", many: "manager reviews are still open", source: "Performance", remind: true },
  CASES_LATE: { one: "HR case is past its target time", many: "HR cases are past their target time", source: "HR help", remind: false },
  SETTLEMENTS_DUE: { one: "final settlement is due", many: "final settlements are due", source: "Exits", remind: false },
  ASSETS_NOT_RETURNED: { one: "asset was not returned", many: "assets were not returned", source: "Assets", remind: false },
  POSITIONS_VACANT: { one: "approved position is empty", many: "approved positions are empty", source: "Positions", remind: false },
  REQUISITIONS_TO_OPEN: { one: "approved request has no job yet", many: "approved requests have no job yet", source: "Requisitions", remind: false }
};
/** Pure: "4 joining tasks are overdue". The page adds the due date in its own date format. */
export function hrInsightFactText(fact: Pick<HrInsightFact, "code" | "count">): string {
  const words = HR_INSIGHT_FACTS[fact.code];
  return `${fact.count} ${fact.count === 1 ? words.one : words.many}`;
}

/* ---------- The HR dashboard ---------- */

export const hrDashboardPeriods = ["THIS_MONTH", "THIS_QUARTER", "THIS_YEAR"] as const;
export type HrDashboardPeriod = (typeof hrDashboardPeriods)[number];
/** Missing: THIS_MONTH. */
export const hrDashboardQuerySchema = z.strictObject({ period: query(z.enum(hrDashboardPeriods, "Choose a period.")) });

export const hrCardStates = ["READY", "OFF", "MISSING", "FAILED"] as const;
/**
 * One card. OFF: its module is off and nothing was ever saved. MISSING: its source does not exist yet. FAILED: only this card could not
 * be loaded ("Try again"). The whole card is null when the caller may not see it; the page then leaves the place out and says nothing.
 */
export type HrInsightCard<T> = { state: "READY"; data: T } | { state: "OFF" | "MISSING" | "FAILED" };

export interface HrInsightDashboard {
  day: string;
  generatedAt: string;
  period: HrDayRange & { key: HrDashboardPeriod; label: string };
  headcount: HrInsightCard<{ people: number; /** null without the positions module. */ approved: number | null }> | null;
  joiners: HrInsightCard<{ joined: number; stillToJoin: number }> | null;
  leavers: HrInsightCard<{ left: number; stillToLeave: number; /** Overdue ones too. null: the source is missing. */ settlementsDueIn7Days: number | null }> | null;
  vacancies: HrInsightCard<{ vacant: number; openJobs: number | null }> | null;
  /** Largest first, at most 8, the rest in `more`. */
  positions: HrInsightCard<{ departments: Array<{ id: string; name: string; approved: number; filled: number }>; more: number }> | null;
  /** The last 90 days, as on the hiring dashboard. */
  funnel: HrInsightCard<{ stages: Array<{ label: string; count: number }> }> | null;
  /** Same facts as the brief, all of them, the nearest due date first. */
  attention: HrInsightFact[];
  /** Facts that could not be loaded now. */
  attentionFailed: HrInsightFactCode[];
  performance: HrInsightCard<{
    cycle: HrNamed;
    /** null in an anonymous round, or before manager reviews start. */
    managerReviews: { done: number; total: number } | null;
    steps: Array<{ label: string; day: string | null; state: "DONE" | "NOW" | "NEXT" }>;
  }> | null;
  /** hr:config: month ends, the last 12. */
  trend: HrInsightCard<{ months: Array<{ month: string; people: number; joined: number; left: number }> }> | null;
  /** hr:config: the twelve months to the last full half year, and those a year earlier. In tenths, as phase 8 gives it: 83 is 8.3%. */
  attrition: HrInsightCard<{ half: string; rateTenths: number | null; yearBeforeTenths: number | null }> | null;
  /** hr:config: the newest closed cycle, exactly as the performance page shows it. */
  ratings: HrInsightCard<{ cycle: HrNamed; spread: HrPerfSpread }> | null;
  can: { csv: boolean; reports: boolean; brief: boolean; ask: boolean; remind: boolean };
}

/* ---------- Personal cards ---------- */

export const hrPersonalCodes = ["POLICIES", "GOALS", "REQUESTS", "AWAY_TODAY", "GOAL_SHEETS", "TEAM_REVIEWS", "PROBATION", "OPEN_POSITIONS"] as const;
export type HrPersonalCode = (typeof hrPersonalCodes)[number];
export const HR_PERSONAL_LABELS: Record<HrPersonalCode, string> = {
  POLICIES: "Policies to accept",
  GOALS: "My goals",
  REQUESTS: "My open requests",
  AWAY_TODAY: "Away today",
  GOAL_SHEETS: "Goal sheets to approve",
  TEAM_REVIEWS: "Reviews to write",
  PROBATION: "Probation decisions due",
  OPEN_POSITIONS: "Open positions"
};
export interface HrPersonalItem {
  code: HrPersonalCode;
  count: number;
  due: string | null;
  link: string;
}
/** GET /me (POLICIES, GOALS, REQUESTS) and GET /my-team (the rest; 404 for somebody nobody reports to). Items with a count of 0 stay in. */
export interface HrPersonalCards {
  day: string;
  items: HrPersonalItem[];
  /** Only in GET /me and only while leave is on. Days as text: "12.5". */
  leave: Array<{ type: string; days: string }>;
}

/** GET /my-jobs: open jobs the caller works on, the nearest "hire by" first, at most 20. Shown on the existing hiring dashboard. */
export interface HrMyJobs {
  items: Array<{ id: string; code: string; title: string; activeCandidates: number; /** Longer in a stage than it should take. */ waiting: number; nextInterviewAt: string | null; hireBy: string | null; openings: number; hired: number }>;
  more: number;
}

/* ---------- AI (each behind its own switch: HR_BRIEFING, REPORT_QUESTIONS) ---------- */

/** POST /brief and POST /brief/reminders. The server reads the facts itself; the page sends no figure. */
export const hrBriefInputSchema = z.strictObject({ period: z.enum(hrDashboardPeriods) });
export interface HrBrief {
  /** At most 3. Every point is about one fact of this page. */
  points: Array<{ code: HrInsightFactCode; text: string; link: string }>;
  writtenAt: string;
}
export const HR_BRIEF_NOTE = "Written from the counts and due dates on this page. Check the linked lists before acting.";

export const HR_REMINDER_MAX = 600;
/** Drafts only: nothing is sent and nothing is stored. */
export interface HrReminderDrafts {
  items: Array<{ code: HrInsightFactCode; text: string; /** How many people would get it now. */ people: number }>;
}
/** POST /reminders: a person sends one text, theirs or an edited draft. The server finds who has to act. */
export const hrReminderInputSchema = z.strictObject({
  code: z.enum(hrInsightFactCodes),
  text: z.string().trim().min(1, "Write the reminder.").max(HR_REMINDER_MAX, `Keep this to ${HR_REMINDER_MAX} characters or fewer.`)
});
export type HrReminderInput = z.infer<typeof hrReminderInputSchema>;
export interface HrReminderResult {
  people: number;
}

/** POST /ask. `about` is what the page shows now; the server loads it again for the caller. */
export const hrAskInputSchema = z
  .strictObject({
    about: z.enum(["DASHBOARD", ...hrReportKeys]),
    period: z.enum(hrDashboardPeriods).optional(),
    filters: hrReportFiltersSchema.optional(),
    question: z.string().trim().min(3, "Write a question.").max(300, "Keep the question to 300 characters or fewer.")
  })
  .refine((a) => (a.about === "DASHBOARD" ? a.filters === undefined : a.period === undefined), { path: ["about"], message: "Ask about the page you are on." });
export type HrAskInput = z.infer<typeof hrAskInputSchema>;
export interface HrAskAnswer {
  /** false: the figures do not answer it. `answer` then says so, and `sources` is empty. */
  found: boolean;
  answer: string;
  sources: Array<{ label: string; link: string | null }>;
}
export const HR_ASK_NOTE = "AI sees only the figures on this page. It can be wrong, so check the source.";
