/**
 * Pure rules for Waiting for me (/app/my-approvals): who may call which inbox, how waiting time reads, the filter tabs and
 * which requests can be approved together. The page only lists what existing reads return and calls existing decision routes.
 */
import type { QueryKey } from "@tanstack/react-query";
import { permissions } from "@timesheet/shared";
import { TEAM_VIEW_ROLES } from "./attendance-team";

export type ApprovalType = "timesheet" | "leave" | "compoff" | "correction" | "overtime" | "wfh" | "hr" | "requisition" | "position" | "offer" | "expense" | "goals" | "change" | "flow" | "signoff" | "interview" | "review" | "task";

export const APPROVAL_TYPE_LABELS: Record<ApprovalType, string> = {
  timesheet: "Timesheet",
  leave: "Leave",
  compoff: "Comp-off",
  correction: "Correction",
  overtime: "Overtime",
  wfh: "Work from home",
  hr: "HR change",
  requisition: "Hiring",
  position: "Position",
  offer: "Offer",
  expense: "Expense",
  goals: "Goal sheet",
  change: "Change",
  flow: "Workflow",
  signoff: "Ticket sign-off",
  interview: "Interview feedback",
  review: "Reviews and goals",
  task: "HR task"
};

export interface ApproverIdentity {
  role: string;
  permissions: readonly string[];
}

/** Which kinds of inbox this person may call at all, before module switches are considered. */
export function approverSources(user: ApproverIdentity | null | undefined): { timesheets: boolean; team: boolean; hr: boolean } {
  const held = user?.permissions ?? [];
  return {
    timesheets: held.includes(permissions.TIMESHEETS_APPROVE),
    team: TEAM_VIEW_ROLES.has(user?.role ?? ""),
    hr: held.includes(permissions.HR_APPROVE) && held.includes(permissions.HR_VIEW)
  };
}

export function servesApprovals(user: ApproverIdentity | null | undefined): boolean {
  const s = approverSources(user);
  return s.timesheets || s.team || s.hr;
}

export function waitingLabel(since: string | null | undefined, now: Date): string {
  const at = since ? new Date(since).getTime() : Number.NaN;
  if (Number.isNaN(at)) return "-";
  const days = Math.floor((now.getTime() - at) / 86_400_000);
  if (days <= 0) return "Today";
  return days === 1 ? "1 day" : `${days} days`;
}

export interface ApprovalTab {
  value: "all" | ApprovalType;
  label: string;
  count: number;
}

/** "All" plus one tab per source this person has, in a fixed order. */
export function approvalFilterTabs(sources: ReadonlyArray<{ type: ApprovalType; count: number }>): ApprovalTab[] {
  return [
    { value: "all", label: "All", count: sources.reduce((n, s) => n + s.count, 0) },
    ...sources.map((s) => ({ value: s.type, label: APPROVAL_TYPE_LABELS[s.type], count: s.count }))
  ];
}

/** A tab with nothing in it is left out, unless it is the chosen one or its list is loading or failed. */
export function visibleTabs(tabs: ApprovalTab[], chosen: string, sources: ReadonlyArray<{ type: ApprovalType; loading: boolean; error: unknown }>): ApprovalTab[] {
  return tabs.filter((t) => t.value === "all" || t.value === chosen || t.count > 0 || sources.some((s) => s.type === t.value && (s.loading || s.error)));
}

export interface ApprovalRow {
  key: string;
  type: ApprovalType;
  name: string;
  avatarUrl?: string | null;
  subject: string;
  since: string | null | undefined;
  details: Array<string | null | undefined | false>;
  /** What in `details` is worth a second look; a phone marks the row with it. */
  flags?: Array<string | null | undefined | false>;
  /** The checks behind `flags` did not answer, so no flags does not mean nothing to look at. */
  flagsUnknown?: boolean;
  /** Absent when this person has no page to open it on. */
  open?: string;
  approve?: () => void;
  reject?: () => void;
  /** Set only where approving is one call with nothing to read or answer first: these can be approved together. */
  batch?: ApprovalDecision;
  /** Something to do rather than to decide: the row only opens its page. */
  todo?: boolean;
}

export interface ApprovalSource {
  type: ApprovalType;
  rows: ApprovalRow[];
  total: number;
  loading: boolean;
  error: unknown;
  retry: () => void;
  /** Where the rest are, when the inbox holds more than this page lists. */
  moreAt: string;
  /** Said instead of "Showing x of y", where no page lists the rest. */
  moreNote?: string;
  todo?: boolean;
}

/** A decision made from a row, on an existing route. `refresh` lists the caches that screen's own inbox refreshes. */
export interface ApprovalDecision {
  what: string;
  run: (decision: "APPROVE" | "REJECT", note?: string) => Promise<unknown>;
  refresh: QueryKey[];
  /** The route takes no reason and starts things at once: asked first instead (an approval on a phone only), and no reason. */
  confirm?: { approve: string; reject: string };
}

/** Never a row with something worth a second look, or whose checks did not answer. */
export function selectable(row: ApprovalRow): boolean {
  return Boolean(row.batch && !row.flagsUnknown && !(row.flags ?? []).some(Boolean));
}

/** How a list is read. The menu only shows a number (`badge`), so it asks far less often than a page that draws the rows; a
 *  decision invalidates the list, which asks again at once either way. */
export const listRead = (badge: boolean) => ({ staleTime: badge ? 5 * 60_000 : 30_000, retry: false }) as const;

/** The menu's number of ticket sign-offs: the list's own total once a page has fetched it, unless the daily brief is newer. */
export function signOffCount(list: { total: number | undefined; at: number }, brief: { count: number | undefined; at: number }): number {
  const fromList = list.total !== undefined && list.at >= brief.at;
  return (fromList ? list.total : brief.count) ?? 0;
}

/** A source that answers 403 is not this person's: that is no failure, and nothing waits there. */
export function refused(error: unknown): boolean {
  return (error as { response?: { status?: number } } | null)?.response?.status === 403;
}
