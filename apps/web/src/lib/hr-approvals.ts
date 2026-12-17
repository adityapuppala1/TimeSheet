/** Pure helpers for the HR approvals inbox (plan 1b Task 9). The S2 rules are never re-implemented here: the server says who may decide. */
import type { HrApprovalScope, HrApprovalsList, HrChangeStatus } from "@timesheet/shared";

export const HR_CHANGE_STATUS_TEXT: Record<HrChangeStatus, string> = {
  PENDING: "Waiting for approval",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired"
};

export const HR_CHANGE_STATUS_TONE: Record<HrChangeStatus, "warning" | "success" | "destructive" | "muted"> = {
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "destructive",
  CANCELLED: "muted",
  EXPIRED: "muted"
};

/** Shown under every reason and note field: reasons and notes are stored and listed in clear. */
export const HR_REASON_HELP = "Don't type the new value here; it is shown to everyone who can see requests.";
export const HR_KEYS_WARNING = "HR encryption keys are not set on this server, so values can't be shown or approved. Ask whoever runs TimeSphere to set HR_DATA_KEYS.";

export const REJECT_NOTE_MIN = 3;
export const NOTE_MAX = 500;

export function isValidRejectNote(note: string): boolean {
  const n = note.trim().length;
  return n >= REJECT_NOTE_MIN && n <= NOTE_MAX;
}

const DAY_MS = 86_400_000;

export function expiryLabel(expiresAt: string, now: Date): string {
  const left = new Date(expiresAt).getTime() - now.getTime();
  if (left <= 0) return "Expired";
  const days = Math.floor(left / DAY_MS);
  if (days === 0) return "Expires today";
  return days === 1 ? "Expires in 1 day" : `Expires in ${days} days`;
}

export function approvalTabs(counts: HrApprovalsList["counts"] | undefined, canApprove: boolean): Array<{ scope: HrApprovalScope; label: string; count: number | null }> {
  const tabs: Array<{ scope: HrApprovalScope; label: string; count: number | null }> = [];
  if (canApprove) tabs.push({ scope: "waiting", label: "Waiting for me", count: counts?.waiting ?? null });
  tabs.push({ scope: "pending", label: "All pending", count: counts?.pending ?? null });
  tabs.push({ scope: "mine", label: "My requests", count: counts?.mine ?? null });
  tabs.push({ scope: "decided", label: "Decided", count: null });
  return tabs;
}

export const HR_EMPTY_TEXT: Record<HrApprovalScope, string> = {
  waiting: "Nothing is waiting for you.",
  pending: "No HR changes are waiting for approval.",
  mine: "You haven't asked for any HR changes.",
  decided: "No decided HR changes yet."
};

/** The request changed under the person (decided, expired, edited, gone): show the message and reload the list. */
export const HR_APPROVAL_ERROR_REFRESH = new Set(["HR_REQUEST_DECIDED", "HR_REQUEST_EXPIRED", "HR_PAYLOAD_CHANGED", "HR_BEFORE_CHANGED", "HR_REQUEST_NOT_FOUND", "HR_FLAG_CHANGED"]);

export function approvalErrorCode(error: unknown): string | null {
  const code = (error as { response?: { data?: { code?: unknown } } })?.response?.data?.code;
  return typeof code === "string" ? code : null;
}
