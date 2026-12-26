/** A report's filters (programme phase 9 D9): the choices the caller has, and a request checked against them. Unknown and not allowed look the same. */
import {
  HR_REPORTS,
  hrHalfYearMonths,
  hrLastFullHalf,
  hrReportFiltersSchema,
  hrReportPeriodOf,
  hrReportUnknownFilters,
  type HrDayRange,
  type HrNamed,
  type HrReportFilterKey,
  type HrReportFilters,
  type HrReportKey,
  type HrReportOptions
} from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { contactHrJobs } from "../../hr-hiring/access.js";
import { filterRefused, rangeText, readsHr, type InsightViewer } from "../viewer.js";
import { EMPLOYMENT_TYPES } from "./people-reports.js";

const HALVES_SHOWN = 10;
const NAMED = { id: true, name: true } as const;

/** Newest first. */
function lastHalves(today: string): string[] {
  const out = [hrLastFullHalf(today)];
  while (out.length < HALVES_SHOWN) {
    const [last] = out.slice(-1);
    const year = Number(last.slice(0, 4));
    out.push(last.endsWith("H2") ? `${year}-H1` : `${year - 1}-H2`);
  }
  return out;
}

async function departmentsFor(viewer: InsightViewer): Promise<HrNamed[]> {
  // A recruiter chooses among the departments of their own jobs.
  const where = readsHr(viewer) ? {} : { id: { in: (await prisma.hrJob.findMany({ where: contactHrJobs(viewer), distinct: ["departmentId"], select: { departmentId: true } })).map((j) => j.departmentId) } };
  return prisma.hrDepartment.findMany({ where, orderBy: { name: "asc" }, select: NAMED });
}
async function jobsFor(viewer: InsightViewer): Promise<HrNamed[]> {
  const jobs = await prisma.hrJob.findMany({ where: contactHrJobs(viewer), orderBy: [{ createdAt: "desc" }, { id: "asc" }], select: { id: true, code: true, title: true } });
  return jobs.map((j) => ({ id: j.id, name: `${j.code} ${j.title}` }));
}
const cyclesFor = (key: HrReportKey) =>
  prisma.hrPerfCycle.findMany({ where: { status: key === "RATINGS" ? "CLOSED" : { in: ["OPEN", "CLOSED"] } }, orderBy: [{ periodStart: "desc" }, { createdAt: "desc" }, { id: "asc" }], select: NAMED });

/** The route has checked the report. */
export async function reportOptions(viewer: InsightViewer, key: HrReportKey, today: string): Promise<HrReportOptions> {
  const has = (filter: HrReportFilterKey) => HR_REPORTS[key].filters.includes(filter);
  const [departments, sites, jobs, cycles] = await Promise.all([
    has("departmentId") ? departmentsFor(viewer) : [],
    has("siteId") ? prisma.attendanceSite.findMany({ orderBy: { name: "asc" }, select: NAMED }) : [],
    has("jobId") ? jobsFor(viewer) : [],
    has("cycleId") ? cyclesFor(key) : []
  ]);
  return { departments, sites, jobs, cycles, halves: has("half") ? lastHalves(today) : [] };
}

export interface CheckedFilters {
  filters: HrReportFilters;
  range: HrDayRange;
  department: HrNamed | null;
  periodText: string | null;
}

/** `query`: a query string's values or a stored object. The answer holds what is really used, defaults filled in. */
export async function checkReportFilters(viewer: InsightViewer, key: HrReportKey, query: unknown, today: string): Promise<CheckedFilters> {
  const report = HR_REPORTS[key];
  const given = hrReportFiltersSchema.parse(query);
  const [unknown] = hrReportUnknownFilters(key, given);
  if (unknown !== undefined) throw filterRefused(unknown as HrReportFilterKey);
  const filters: HrReportFilters = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
  const [firstBy] = report.by;
  if (firstBy !== undefined) filters.by ??= firstBy;
  if (report.filters.includes("period")) filters.period ??= "LAST_12_MONTHS";
  if (report.filters.includes("half")) filters.half ??= hrLastFullHalf(today);
  if (filters.employmentType !== undefined && !Object.hasOwn(EMPLOYMENT_TYPES, filters.employmentType)) throw filterRefused("employmentType");

  const { departmentId, siteId, jobId, cycleId, half } = filters;
  const needsOptions = [departmentId, siteId, jobId, half].some((v) => v !== undefined) || report.filters.includes("cycleId");
  const options = needsOptions ? await reportOptions(viewer, key, today) : null;
  const chosen = (field: HrReportFilterKey, id: string | undefined, all: readonly HrNamed[] = []): HrNamed | null => {
    if (id === undefined) return null;
    const found = all.find((o) => o.id === id);
    if (!found) throw filterRefused(field);
    return found;
  };
  const department = chosen("departmentId", departmentId, options?.departments);
  chosen("siteId", siteId, options?.sites);
  chosen("jobId", jobId, options?.jobs);
  chosen("cycleId", cycleId, options?.cycles);
  if (half !== undefined && !options?.halves.includes(half)) throw filterRefused("half");
  if (report.filters.includes("cycleId") && options?.cycles[0]) filters.cycleId ??= options.cycles[0].id;

  const range = rangeOf(filters, today);
  return { filters, range, department, periodText: periodTextOf(filters, range) };
}

function rangeOf({ period = "LAST_12_MONTHS", from = "", to = "" }: HrReportFilters, today: string): HrDayRange {
  return period === "CUSTOM" ? { from, to } : hrReportPeriodOf(period, today);
}
function periodTextOf({ period, half }: HrReportFilters, range: HrDayRange): string | null {
  if (period !== undefined) return rangeText(range.from, range.to);
  if (half === undefined) return null;
  const months = hrHalfYearMonths(half);
  const end = new Date(Date.UTC(Number(months.to.slice(0, 4)), Number(months.to.slice(5, 7)), 0)).toISOString().slice(0, 10);
  return rangeText(`${months.from}-01`, end);
}
