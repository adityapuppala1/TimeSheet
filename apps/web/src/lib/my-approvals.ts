/**
 * Pure rules for My approvals (/app/my-approvals): who the page serves, how waiting time reads and the filter tabs.
 * The page only lists what the existing inboxes return and calls their existing decision routes.
 */
import type { QueryKey } from "@tanstack/react-query";
import { permissions } from "@timesheet/shared";
import { TEAM_VIEW_ROLES } from "./attendance-team";

export type ApprovalType = "timesheet" | "leave" | "compoff" | "correction" | "overtime" | "wfh" | "hr" | "requisition" | "position" | "offer" | "expense" | "goals" | "change";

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
  change: "Change"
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
}

/** A decision made from a row, on an existing route. `refresh` lists the caches that screen's own inbox refreshes. */
export interface ApprovalDecision {
  what: string;
  run: (decision: "APPROVE" | "REJECT", note?: string) => Promise<unknown>;
  refresh: QueryKey[];
}
