/** The report library, one report, and its file (programme phase 9 D9 to D14). The page, the CSV and AI get the same object. */
import { HR_REPORT_MAX_ROWS, HR_REPORTS, hrReportKeys, type HrInsightCard, type HrInsightDashboard, type HrReportKey, type HrReportLibrary, type HrReportNote, type HrReportOptions, type HrReportRow, type HrReportSourceState, type HrReportView } from "@timesheet/shared";
import { errorCodeOf } from "../../../utils/error-code.js";
import { serverTimezone } from "../../../config/env.js";
import { audit } from "../../audit.service.js";
import { hrInsightsAiOn } from "../../hr-organisation/ai-features.js";
import { ipOf } from "../../hr-organisation/org-shared.js";
import { csvOf, dashboardCsv, dashboardLines, getHrInsightDashboard } from "../dashboard.js";
import { insightToday, logBusy, type InsightViewer } from "../viewer.js";
import { assertReport, reportGrants, type ReportGrant } from "./access.js";
import { checkReportFilters, reportOptions } from "./filters.js";
import { hiringFunnelReport, sourcesReport, timeToFillReport } from "./hiring.js";
import { attritionReport, settlementsReport } from "./leaving.js";
import { headcountReport, joinersLeaversReport } from "./people-reports.js";
import { goalsReviewsReport, ratingsReport } from "./performance.js";
import { recordOpened } from "./opened.js";
import type { ReportBody, ReportBuilder } from "./shape.js";
import { assetsReport, casesReport, expensesReport } from "./support.js";
import { trainingReport } from "./training.js";
import { vacanciesReport } from "./vacancies.js";

const BUILDERS: Record<HrReportKey, ReportBuilder> = {
  HEADCOUNT: headcountReport,
  JOINERS_LEAVERS: joinersLeaversReport,
  VACANCIES: vacanciesReport,
  HIRING_FUNNEL: hiringFunnelReport,
  TIME_TO_FILL: timeToFillReport,
  SOURCES: sourcesReport,
  GOALS_REVIEWS: goalsReviewsReport,
  RATINGS: ratingsReport,
  CASES: casesReport,
  ASSETS: assetsReport,
  EXPENSES: expensesReport,
  TRAINING: trainingReport,
  ATTRITION: attritionReport,
  SETTLEMENTS: settlementsReport
};

/** Only what the caller may open. */
export async function getHrReportLibrary(viewer: InsightViewer): Promise<HrReportLibrary> {
  const grantOf = reportGrants(viewer);
  const [grants, ai] = await Promise.all([Promise.all(hrReportKeys.map(async (key) => ({ key, grant: await grantOf(key) }))), hrInsightsAiOn()]);
  const items = grants.flatMap(({ key, grant }) => (grant === null ? [] : [{ key, moduleOff: grant.moduleOff, source: "READY" as const, ownOnly: grant.ownOnly, canSchedule: true }]));
  return { items, askOn: ai.questions && items.some((i) => HR_REPORTS[i.key].askable), timeZone: serverTimezone };
}

export async function getHrReportOptions(viewer: InsightViewer, key: HrReportKey): Promise<HrReportOptions> {
  await assertReport(viewer, key);
  return reportOptions(viewer, key, insightToday());
}

function notesOf(key: HrReportKey, grant: ReportGrant, body: ReportBody, cut: boolean): HrReportNote[] {
  const own: HrReportNote = key === "CASES" ? "OWN_CASES" : "OWN_JOBS";
  return [...(grant.moduleOff ? ["MODULE_OFF" as const] : []), ...(grant.ownOnly ? [own] : []), ...body.notes, ...(cut ? ["MORE_ROWS" as const] : [])];
}
/** The first rows, and still the total of all of them. */
function firstRows(rows: readonly HrReportRow[]): HrReportRow[] {
  if (rows.length <= HR_REPORT_MAX_ROWS) return [...rows];
  const totals = rows.filter((r) => r.kind === "TOTAL");
  return [...rows.filter((r) => r.kind !== "TOTAL").slice(0, HR_REPORT_MAX_ROWS - totals.length), ...totals];
}

/** Checks the caller and the filters, then builds it. Records nothing. */
export async function buildHrReport(viewer: InsightViewer, key: HrReportKey, query: unknown): Promise<HrReportView> {
  const grant = await assertReport(viewer, key);
  const today = insightToday();
  const checked = await checkReportFilters(viewer, key, query, today);
  const [body, ai] = await Promise.all([BUILDERS[key]({ viewer, filters: checked.filters, by: checked.filters.by, range: checked.range, today, department: checked.department }), hrInsightsAiOn()]);
  const source: HrReportSourceState = body.notes.includes("SOURCE_MISSING") ? "MISSING" : "READY";
  return {
    key,
    filters: checked.filters,
    periodText: checked.periodText,
    day: today,
    generatedAt: new Date().toISOString(),
    source,
    notes: notesOf(key, grant, body, body.rows.length > HR_REPORT_MAX_ROWS),
    summary: body.summary,
    chart: body.chart,
    columns: body.columns,
    rows: firstRows(body.rows),
    can: { csv: true, schedule: true, ask: HR_REPORTS[key].askable && ai.questions }
  };
}

export async function openHrReport(viewer: InsightViewer, key: HrReportKey, query: unknown): Promise<HrReportView> {
  const view = await buildHrReport(viewer, key, query);
  if (HR_REPORTS[key].sensitive) await recordOpened(viewer, key, view.day);
  return view;
}

/**
 * The page of the dashboard. The figures of a sensitive report on it are an opening of that report: the same row, once a day. A card whose
 * row cannot be written is not shown, and the others are.
 */
export async function openHrInsightDashboard(viewer: InsightViewer, query: unknown): Promise<HrInsightDashboard> {
  const dashboard = await getHrInsightDashboard(viewer, query);
  const opened = async <T>(card: HrInsightCard<T> | null, key: HrReportKey): Promise<HrInsightCard<T> | null> => {
    if (card?.state !== "READY") return card;
    return recordOpened(viewer, key, dashboard.day).then(
      () => card,
      () => ({ state: "FAILED" as const })
    );
  };
  return { ...dashboard, attrition: await opened(dashboard.attrition, "ATTRITION"), ratings: await opened(dashboard.ratings, "RATINGS") };
}

export interface HrReportFile {
  bytes: Buffer;
  name: string;
}
/** No row, no file. Filter names only, never what was chosen. */
async function recordDownload(viewer: InsightViewer, report: string, filters: readonly string[], rows: number): Promise<void> {
  await audit(viewer.id, "hr.report_downloaded", "HrReport", report, { report, filters: [...filters], rows }, ipOf(viewer)).catch((error: unknown) => {
    console.error(`[hr-insights] a download could not be recorded: ${errorCodeOf(error)}`);
    throw logBusy();
  });
}
export const reportCsv = (view: HrReportView): string => csvOf([view.columns.map((c) => c.label), ...view.rows.map((r) => r.cells)]);

export async function downloadHrReport(viewer: InsightViewer, key: HrReportKey, query: unknown): Promise<HrReportFile> {
  const view = await buildHrReport(viewer, key, query);
  await recordDownload(viewer, key, Object.keys(view.filters), view.rows.length);
  return { bytes: Buffer.from(reportCsv(view), "utf8"), name: `${key.toLowerCase().replaceAll("_", "-")}-${view.day}.csv` };
}

/** The route has checked hr:view. */
export async function downloadHrDashboard(viewer: InsightViewer, query: unknown): Promise<HrReportFile> {
  const dashboard = await getHrInsightDashboard(viewer, query);
  await recordDownload(viewer, "DASHBOARD", ["period"], dashboardLines(dashboard).length);
  return { bytes: Buffer.from(dashboardCsv(dashboard), "utf8"), name: `hr-dashboard-${dashboard.day}.csv` };
}
