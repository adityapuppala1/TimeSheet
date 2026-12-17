/** Pure display helpers for the HR policy screens (work from home, probation). */
import type { ProbationState, WfhStatus } from "../services/hr-api";

export const WFH_STATUS_TEXT: Record<WfhStatus, string> = { PENDING: "Waiting for approval", APPROVED: "Approved", REJECTED: "Rejected", CANCELLED: "Cancelled" };
export const WFH_STATUS_TONE: Record<WfhStatus, "warning" | "success" | "destructive" | "muted"> = { PENDING: "warning", APPROVED: "success", REJECTED: "destructive", CANCELLED: "muted" };

export const PROBATION_TEXT: Record<ProbationState, string> = { CONFIRMED: "Confirmed", ON_PROBATION: "On probation", DUE: "Due for review", OVERDUE: "Overdue", UNKNOWN: "Not tracked" };
export const PROBATION_TONE: Record<ProbationState, "warning" | "success" | "destructive" | "info" | "muted"> = { CONFIRMED: "success", ON_PROBATION: "info", DUE: "warning", OVERDUE: "destructive", UNKNOWN: "muted" };

/** "2026-Q4" for a date key. */
export function quarterKey(date: string): string {
  const m = Number(date.slice(5, 7));
  return `${date.slice(0, 4)}-Q${Math.floor((m - 1) / 3) + 1}`;
}

/** The current quarter and the three before it, newest first. */
export function recentQuarters(today: string, count = 4): string[] {
  let year = Number(today.slice(0, 4));
  let q = Number(quarterKey(today).slice(-1));
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(`${year}-Q${q}`);
    q -= 1;
    if (q === 0) {
      q = 4;
      year -= 1;
    }
  }
  return out;
}

/** "2 of 6 days used, 1 pending" (pure). */
export function quotaLine(q: { quota: number; approved: number; pending: number }): string {
  const pending = q.pending > 0 ? `, ${q.pending} pending` : "";
  return `${q.approved} of ${q.quota} ${q.quota === 1 ? "day" : "days"} used${pending}`;
}

/** Whether a person may cancel their own request: pending, or approved and not yet started. */
export function wfhCancellable(r: { status: WfhStatus; startDate: string }, today: string): boolean {
  return r.status === "PENDING" || (r.status === "APPROVED" && r.startDate > today);
}

/** "3 Dec to 5 Dec · 3 days" (pure). */
export function wfhRangeLine(r: { startDate: string; endDate: string; days: number }): string {
  const fmt = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const span = r.startDate === r.endDate ? fmt(r.startDate) : `${fmt(r.startDate)} to ${fmt(r.endDate)}`;
  return `${span} · ${r.days} ${r.days === 1 ? "day" : "days"}`;
}
