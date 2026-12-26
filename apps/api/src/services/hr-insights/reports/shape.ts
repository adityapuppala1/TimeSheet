/** What a report builder gets and gives back (programme phase 9 D9). The page, the CSV and AI print the same object. */
import type { HrDayRange, HrNamed, HrReportBreakdown, HrReportChart, HrReportColumn, HrReportColumnKind, HrReportFilters, HrReportNote, HrReportRow, HrReportView } from "@timesheet/shared";
import type { InsightViewer } from "../viewer.js";

export interface ReportInput {
  viewer: InsightViewer;
  /** Checked, defaults filled in. */
  filters: HrReportFilters;
  by: HrReportBreakdown | undefined;
  /** For a report with a period. */
  range: HrDayRange;
  today: string;
  /** Chosen in a filter. */
  department: HrNamed | null;
}
export interface ReportBody {
  notes: HrReportNote[];
  summary: HrReportView["summary"];
  chart: HrReportChart | null;
  columns: HrReportColumn[];
  rows: HrReportRow[];
}
export type ReportBuilder = (input: ReportInput) => Promise<ReportBody>;

export const column = (key: string, label: string, kind: HrReportColumnKind = "NUMBER"): HrReportColumn => ({ key, label, kind });
export const rowOf = (cells: HrReportRow["cells"], link: string | null = null): HrReportRow => ({ kind: "ROW", cells, link });
export const totalOf = (cells: HrReportRow["cells"]): HrReportRow => ({ kind: "TOTAL", cells, link: null });
export const figure = (label: string, value: string | number | null, kind: HrReportColumnKind = "NUMBER", hint?: string): HrReportView["summary"][number] => ({ label, value, kind, ...(hint === undefined ? {} : { hint }) });
export const bars = (labelColumn: string, ...valueColumns: string[]): HrReportChart => ({ kind: "BARS", labelColumn, valueColumns });
export const line = (labelColumn: string, ...valueColumns: string[]): HrReportChart => ({ kind: "LINE", labelColumn, valueColumns });

export const sumOf = <T>(all: readonly T[], of: (item: T) => number): number => all.reduce((sum, item) => sum + of(item), 0);
/** At most one decimal, null without anything to divide by. */
export const percentOf = (part: number, whole: number): number | null => (whole === 0 ? null : Math.round((part / whole) * 1000) / 10);
export const averageOf = (values: readonly number[]): number | null => (values.length === 0 ? null : Math.round((sumOf(values, (v) => v) / values.length) * 10) / 10);

export function groupBy<T>(all: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of all) {
    const key = keyOf(item);
    const group = out.get(key);
    if (group) group.push(item);
    else out.set(key, [item]);
  }
  return out;
}
export const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
