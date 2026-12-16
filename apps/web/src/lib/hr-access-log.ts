/** Plan 8 Task 3 helpers for People > Data access log (pure). Times show in the viewer's zone; days come from the server. */
import { format } from "date-fns";
import { HR_ACCESS_LOG_CATEGORIES, HR_ACCESS_LOG_CATEGORY_LABELS, type HrAccessLogRow } from "@timesheet/shared";
import type { HrAccessLogFilters } from "../services/hr-api";
import { HR_RATE_LIMIT_UNAVAILABLE_MESSAGE, isRateLimitUnavailable } from "./hr-rate-limit";

export const ACCESS_LOG_PAGE_DESCRIPTION = "Who revealed, opened or exported people's personal data, and when. Only HR admins see this page, and every visit is recorded here too.";
export const ACCESS_LOG_FOOTNOTE = "The log shows reveals of masked fields, opened HR documents, opened person, candidate and exit records (logged once an hour for each person you open) and every HR data or payroll download. The directory list is not logged. Rows are kept for the number of years set in HR settings.";
export const ACCESS_LOG_TABLE_CAPTION = "Personal data access, newest first";
export const ACCESS_LOG_LOAD_ERROR = "We couldn't load the data access log.";
export const ACCESS_LOG_EMPTY = "Nobody opened personal data in these dates.";

export const NO_FILTERS: HrAccessLogFilters = { from: "", to: "", actorId: "", subjectUserId: "", category: "", includeOwn: false };

export const KIND_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "All kinds" },
  ...HR_ACCESS_LOG_CATEGORIES.map((c) => ({ value: c, label: HR_ACCESS_LOG_CATEGORY_LABELS[c] }))
];

/** How many filters differ from the defaults (the Filters button's count). */
export function activeFilterCount(f: HrAccessLogFilters): number {
  return [f.from !== "" || f.to !== "", f.actorId !== "", f.subjectUserId !== "", f.category !== "", f.includeOwn].filter(Boolean).length;
}

/** "5 Jan 2027, 14:05" in the viewer's zone. */
export function accessLogWhen(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "Unknown time" : format(d, "d MMM yyyy, HH:mm");
}

/** "14 Feb 2027" for a server day (UTC calendar day, no clock). */
export function accessLogDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  return format(new Date(y, m - 1, d), "d MMM yyyy");
}

/** The Whose data text (a name's link is the caller's job). */
export function subjectText(s: HrAccessLogRow["subject"]): string {
  if (s.kind === "person") return s.name;
  if (s.kind === "candidate") return s.name === "Former candidate" ? s.name : `Candidate: ${s.name}`;
  if (s.kind === "workspace") {
    if (s.rows === null) return "Whole workspace";
    const unit = s.rows === 1 ? "person" : "people";
    return `Whole workspace · ${s.rows} ${unit}`;
  }
  return "Not applicable";
}

/** A coded 4xx shows the server's own sentence (422 range, 429 limit, 403); anything else gets the fallback. */
export function accessLogError(error: unknown, fallback: string): string {
  if (isRateLimitUnavailable(error)) return HR_RATE_LIMIT_UNAVAILABLE_MESSAGE;
  const r = (error as { response?: { status?: number; data?: { message?: unknown } } } | null)?.response;
  const text = typeof r?.data?.message === "string" && r.data.message.trim() !== "" ? r.data.message : null;
  if (r?.status === 403) return "Only HR admins can see the data access log.";
  if (text !== null && typeof r?.status === "number" && r.status >= 400 && r.status < 500) return text;
  return fallback;
}
