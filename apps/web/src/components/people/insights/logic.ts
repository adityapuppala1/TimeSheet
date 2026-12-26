/** Pure rules of the insights screens: filters kept in the address, and how values, days and schedules read. */
import {
  HR_REPORTS,
  hrReportFiltersSchema,
  type HrDeliveryCadence,
  type HrReportColumnKind,
  type HrReportFilters,
  type HrReportKey
} from "@timesheet/shared";

/** The filters this report takes, read from the address. Anything it does not take, or a bad value, is dropped. */
export function filtersFromParams(key: HrReportKey, params: URLSearchParams): Record<string, string> {
  const report = HR_REPORTS[key];
  const names = [...report.filters, ...(report.filters.includes("period") ? ["from", "to"] : []), ...(report.by.length > 0 ? ["by"] : [])];
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = params.get(name);
    if (value) out[name] = value;
  }
  if (out.by && !report.by.some((b) => b === out.by)) delete out.by;
  if (out.period !== "CUSTOM") {
    delete out.from;
    delete out.to;
  }
  return out;
}

/** CUSTOM without both dates cannot be asked yet. */
export const filtersComplete = (filters: Record<string, string>): boolean => hrReportFiltersSchema.safeParse(filters).success;

/** The parsed form, for a delivery or a question. Null when the filters are not a whole request. */
export function parsedFilters(filters: Record<string, string>): HrReportFilters | null {
  const parsed = hrReportFiltersSchema.safeParse(filters);
  return parsed.success ? parsed.data : null;
}

/** The address after one filter changed. The Chart and Table choice stays. */
export function withFilter(params: URLSearchParams, name: string, value: string): URLSearchParams {
  const next = new URLSearchParams(params);
  if (value) next.set(name, value);
  else next.delete(name);
  if (name === "period" && value !== "CUSTOM") {
    next.delete("from");
    next.delete("to");
  }
  return next;
}

const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const format = (day: string, options: Intl.DateTimeFormatOptions) => utc(day).toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
/** "22 Dec" */
export const shortDay = (day: string) => format(day, { day: "numeric", month: "short" });
/** "22 December" */
export const longDay = (day: string) => format(day, { day: "numeric", month: "long" });
/** "December" from "2026-12-22". */
export const monthName = (day: string) => format(day, { month: "long" });

/** "December 2026" from "2026-12". */
export const monthLabel = (month: string) => format(`${month}-01`, { month: "long", year: "numeric" });
/** "Dec 26" from "2026-12", for the axis of a small chart. */
export const monthTick = (month: string) => format(`${month}-01`, { month: "short", year: "2-digit" });

/** 83 is "8.3%". */
export const tenths = (value: number | null): string => (value === null ? "-" : `${(value / 10).toFixed(1)}%`);

const oneDecimal = (n: number) => (Math.round(n * 10) / 10).toLocaleString("en-US");
const BY_KIND: Record<HrReportColumnKind, (v: string | number) => string> = {
  TEXT: (v) => String(v),
  NUMBER: (v) => (typeof v === "number" ? v.toLocaleString("en-US") : v),
  PERCENT: (v) => (typeof v === "number" ? `${oneDecimal(v)}%` : v),
  DAYS: (v) => (typeof v === "number" ? oneDecimal(v) : v),
  MONEY: (v) => String(v),
  DAY: (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? format(String(v), { day: "numeric", month: "short", year: "numeric" }) : String(v))
};
export const cellText = (value: string | number | null, kind: HrReportColumnKind): string => (value === null ? "-" : BY_KIND[kind](value));

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The workspace's own hour, with the name of its zone. */
export function cadenceText(d: { cadence: HrDeliveryCadence; dayOfWeek: number | null; dayOfMonth: number | null; hourUtc: number; hour?: number; timeZone?: string }): string {
  const local = d.hour !== undefined && d.timeZone !== undefined;
  const zone = local ? `(${d.timeZone})` : "UTC";
  const at = `${String(local ? d.hour : d.hourUtc).padStart(2, "0")}:00 ${zone}`;
  if (d.cadence === "DAILY") return `Daily, ${at}`;
  if (d.cadence === "WEEKLY") return `Weekly on ${WEEKDAYS[d.dayOfWeek ?? 1]}, ${at}`;
  return `Monthly on day ${d.dayOfMonth ?? 1}, ${at}`;
}

/** A saved file from a blob answer. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
