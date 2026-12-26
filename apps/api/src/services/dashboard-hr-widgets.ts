/**
 * HR report tiles on custom dashboards (docs/superpowers/plans/2026-12-26-hrms-access-and-gaps.md part F item 1). A tile IS the HR
 * report, built by the report's own service, so its small groups stay hidden and its numbers are the ones of the report page.
 *
 * WHO SEES WHAT: every tile is built as the person who looks, whoever made the dashboard, and only when they may open that report. An
 * agent account sees none. A sensitive report on a dashboard is an opening of that report: recorded, or not shown.
 *
 * NEVER BY EMAIL: recipients are plain addresses, and the email log is open to people without HR access. The mail says where to look.
 */
import { HR_REPORTS, hrReportKeys, type HrReportKey, type HrReportView } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { reportGrants } from "./hr-insights/reports/access.js";
import { openHrReport } from "./hr-insights/reports/reports.service.js";
import { inTurns, type InsightViewer } from "./hr-insights/viewer.js";
import { HR_ORG_PERSON_WHERE } from "./hr-organisation/org-shared.js";
import { hasModule } from "./module-access.service.js";

export type HrWidgetType = `HR_${HrReportKey}`;
export const HR_WIDGET_TYPES = hrReportKeys.map((key): HrWidgetType => `HR_${key}`);

export const HR_TILE_NOT_ALLOWED = "You do not have access to these figures.";
export const HR_TILE_NOT_MAILED = "HR figures are not sent by email. Open the dashboard to see what you have access to.";

const MODULE = "hr_insights.reports";
/** Rows of a report on a tile; the rest are on the report's page. */
const TILE_ROWS = 60;
/** One dashboard holds up to 24 tiles, and one report is up to a dozen queries. */
const AT_ONCE = 2;

export const isHrWidget = (type: string): type is HrWidgetType => HR_WIDGET_TYPES.some((t) => t === type);
const keyOf = (type: HrWidgetType) => type.slice(3) as HrReportKey;

const mayUseReports = async (viewer: InsightViewer): Promise<boolean> =>
  hasModule(viewer, MODULE) && (await prisma.user.count({ where: { ...HR_ORG_PERSON_WHERE, id: viewer.id } })) > 0;

export interface HrWidgetDescriptor {
  type: HrWidgetType;
  label: string;
  shape: "REPORT";
  description: string;
}
export const HR_WIDGET_CATALOGUE: HrWidgetDescriptor[] = hrReportKeys.map((key) => ({ type: `HR_${key}`, label: `HR: ${HR_REPORTS[key].label}`, shape: "REPORT", description: HR_REPORTS[key].description }));

/** The tiles this person may put on a dashboard: reports they may open, of modules that are on. */
export async function hrWidgetsFor(viewer: InsightViewer): Promise<HrWidgetDescriptor[]> {
  if (!(await mayUseReports(viewer))) return [];
  const grantOf = reportGrants(viewer);
  const grants = await Promise.all(hrReportKeys.map(async (key) => ({ key, grant: await grantOf(key) })));
  const open = new Set(grants.flatMap(({ key, grant }) => (grant && !grant.moduleOff ? [key] : [])));
  return HR_WIDGET_CATALOGUE.filter((w) => open.has(keyOf(w.type)));
}

export interface HrTile {
  report?: HrReportView;
  unavailable?: string;
}

/** One resolver for a whole dashboard: who looks is asked once. `viewer` null: a mail. */
export function hrTileResolver(viewer: InsightViewer | null): (type: HrWidgetType) => Promise<HrTile> {
  if (!viewer) return async () => ({ unavailable: HR_TILE_NOT_MAILED });
  const turn = inTurns(AT_ONCE);
  const grantOf = reportGrants(viewer);
  let allowed: Promise<boolean> | undefined;
  return async (type) => {
    allowed ??= mayUseReports(viewer);
    const key = keyOf(type);
    if (!(await allowed) || !(await grantOf(key))) return { unavailable: HR_TILE_NOT_ALLOWED };
    const report = await turn(() => openHrReport(viewer, key, {}));
    return { report: { ...report, rows: report.rows.slice(0, TILE_ROWS) } };
  };
}
