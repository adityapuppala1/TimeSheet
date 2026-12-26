/** What the insight services share (programme phase 9): the caller, the day, the refusals, and one read used twice. */
import { permissions, type HrReportFilterKey } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import type { HrActor } from "../hr-change/registry.js";
import { may } from "../hr-approval-requests/views.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";

export type InsightViewer = HrActor;
/** The workspace's day, "YYYY-MM-DD". */
export const insightToday = hrChecklistToday;

export const readsHr = (viewer: Pick<InsightViewer, "permissions">) => may(viewer, permissions.HR_VIEW);
/** Trend, attrition and rating spread on the dashboard. */
export const leadsHr = (viewer: Pick<InsightViewer, "permissions">) => readsHr(viewer) && may(viewer, permissions.HR_CONFIG);
export const managesHr = (viewer: Pick<InsightViewer, "permissions">) => readsHr(viewer) && may(viewer, permissions.HR_MANAGE);

/** Not allowed and unknown look the same. */
export const reportNotFound = () => new AppError(404, "This report was not found.", { code: "HR_REPORT_NOT_FOUND" });
export const pageNotFound = () => new AppError(404, "This page was not found.", { code: "HR_NOT_FOUND" });
export const filterRefused = (field: HrReportFilterKey | "from" | "to" | "by", message = "Choose another filter for this report.") => new AppError(422, message, { code: "HR_REPORT_FILTER", details: { field } });
export const logBusy = (message = "The download could not be recorded, so no file was made. Try again.") => new AppError(503, message, { code: "HR_LOG_BUSY" });

/** One read, asked for by several cards. */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let promise: Promise<T> | undefined;
  return () => (promise ??= load());
}

/** At most `atOnce` of the works given to it run at the same time, the others wait in line: one page must not take every connection of the pool. */
export function inTurns(atOnce: number): <T>(work: () => Promise<T>) => Promise<T> {
  let free = atOnce;
  const waiting: Array<() => void> = [];
  return async (work) => {
    if (free > 0) free -= 1;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}

const WITHOUT_YEAR: Intl.DateTimeFormatOptions = { timeZone: "UTC", day: "numeric", month: "long" };
const LONG: Intl.DateTimeFormatOptions = { ...WITHOUT_YEAR, year: "numeric" };
const show = (day: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", options).format(new Date(`${day}T00:00:00.000Z`));
/** "1 January to 31 December 2026". */
export function rangeText(from: string, to: string): string {
  return `${show(from, from.slice(0, 4) === to.slice(0, 4) ? WITHOUT_YEAR : LONG)} to ${show(to, LONG)}`;
}
/** "26 December". */
export const dayText = (day: string): string => show(day, WITHOUT_YEAR);
/** "December 2026" from "2026-12". */
export const monthText = (month: string): string => show(`${month}-01`, { timeZone: "UTC", month: "long", year: "numeric" });

/** The moment a workspace day starts, as the hiring and case numbers take it. */
export function startOfDay(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}
export const startOfNextDay = (day: string): Date => {
  const at = startOfDay(day);
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1);
};
