/** Pure helpers for My HR profile > Policies, the accept dialog, the banner and the expiry badges (phase 3b Task 7). Every message is fixed text. */
import { HR_HIDDEN_CHARACTERS_MESSAGE, hasHiddenFormatting, type HrDocumentView, type HrMyPolicyItem, type HrPolicyPersonRow } from "@timesheet/shared";
import { documentErrorMessage } from "./hr-documents";
import { HR_RATE_LIMIT_UNAVAILABLE_MESSAGE, isRateLimitUnavailable } from "./hr-rate-limit";

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const dayText = (iso: string) => DAY.format(new Date(iso));

export const HR_POLICY_EMPTY = "No policies to show yet.";
export const HR_POLICY_STALE_MESSAGE = "This policy was updated. Read the new version, then accept it.";
export const HR_POLICY_OPEN_FIRST = "Open the policy to read it before you accept.";

/** "Accepted on 14 Dec 2026" | "Needs your acceptance" | "Accepted version 1. Version 2 needs your acceptance." */
export function policyStatusLabel(item: Pick<HrMyPolicyItem, "status" | "acknowledgedAt" | "acknowledgedVersion" | "version">): string {
  if (item.status === "ACKNOWLEDGED") return item.acknowledgedAt ? `Accepted on ${dayText(item.acknowledgedAt)}` : "Accepted";
  if (item.acknowledgedVersion !== null) return `Accepted version ${item.acknowledgedVersion}. Version ${item.version.number} needs your acceptance.`;
  return "Needs your acceptance";
}

/** One person in the "who accepted" lists: "Accepted on 14 Dec 2026" | "Accepted version 1 earlier" | "Has not accepted yet". */
export function policyPersonLabel(row: Pick<HrPolicyPersonRow, "status" | "acknowledgedAt" | "acknowledgedVersion">): string {
  if (row.status === "ACKNOWLEDGED") return row.acknowledgedAt ? `Accepted on ${dayText(row.acknowledgedAt)}` : "Accepted";
  return row.acknowledgedVersion === null ? "Has not accepted yet" : `Accepted version ${row.acknowledgedVersion} earlier`;
}

/** Whole days since a version was published (never negative); null when the date is missing or unreadable. Pure: the caller supplies `now`. */
export function policyDaysWaiting(publishedAt: string | null | undefined, now: Date): number | null {
  if (!publishedAt) return null;
  const at = new Date(publishedAt).getTime();
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.floor((now.getTime() - at) / 86_400_000));
}

/** "Waiting since today" | "Waiting 1 day" | "Waiting 12 days"; null when unknown. */
export function policyWaitingText(days: number | null): string | null {
  if (days === null) return null;
  if (days === 0) return "Waiting since today";
  return `Waiting ${days} ${days === 1 ? "day" : "days"}`;
}

/** Urgency colour for a wait: warning from a week, danger from a fortnight. */
export function policyWaitingTone(days: number | null): "neutral" | "warning" | "danger" {
  if (days === null || days < 7) return "neutral";
  return days < 14 ? "warning" : "danger";
}

/** Text colour classes per waiting tone. */
export const POLICY_WAITING_CLASS = { neutral: "text-muted-foreground", warning: "font-medium text-warning", danger: "font-medium text-destructive" } as const;

export function policyBannerText(pendingCount: number): string | null {
  if (Number.isNaN(pendingCount) || pendingCount <= 0) return null;
  return pendingCount === 1 ? "You have 1 HR policy to read and accept." : `You have ${pendingCount} HR policies to read and accept.`;
}

export type ExpiryTone = "neutral" | "warning" | "danger";

/**
 * The expiry badge of one document. "Today" is the SERVER zone's day: the view carries `expiryState` and
 * `expiryDaysLeft`, computed by the API the same way the reminder sweep counts, so the browser clock never
 * decides. A replaced copy (a newer one expires later) shows "Replaced by a newer copy" instead.
 */
export function expiryBadge(doc: Pick<HrDocumentView, "expiryState" | "expiryDaysLeft">, superseded: boolean): { label: string; tone: ExpiryTone } | null {
  if (superseded) return { label: "Replaced by a newer copy", tone: "neutral" };
  if (doc.expiryState === "expired") return { label: "Expired", tone: "danger" };
  if (doc.expiryState !== "soon" || doc.expiryDaysLeft === null) return null;
  if (doc.expiryDaysLeft <= 0) return { label: "Expires today", tone: "warning" };
  return { label: doc.expiryDaysLeft === 1 ? "Expires in 1 day" : `Expires in ${doc.expiryDaysLeft} days`, tone: "warning" };
}

const MESSAGES: Record<string, string> = {
  POLICY_NOT_OPENED: "Open the policy and read it before you accept it.",
  HR_POLICY_NOT_FOUND: "This policy is no longer available.",
  HR_POLICY_VERSION_STALE: HR_POLICY_STALE_MESSAGE,
  HR_POLICY_EXISTS: "A policy with this title already exists.",
  HR_POLICY_KIND: "That can't be done to this kind of policy.",
  HR_POLICY_ARCHIVED: "This policy is archived, so it can't be changed.",
  HR_POLICY_SCOPE_REQUIRED: "Choose who this policy applies to before you restore it.",
  HR_POLICY_TYPE_MISSING: "The policy document type is missing. Ask an administrator.",
  HR_POLICY_INVALID: "Check the form and try again.",
  UNKNOWN_SITE: "Choose work sites from the list.",
  HR_REQUEST_BUSY: "Someone else is changing this right now. Try again in a few seconds.",
  HRMS_MODULE_OFF: "People (HR) is switched off, so you can't do that right now.",
  HR_POLICY_DRAFT_UNSUPPORTED: "Upload a PDF or Word (.docx) file.",
  HR_POLICY_DRAFT_NO_TEXT: "This file has no readable text (it may be a scanned image). Upload a text-based PDF or a Word file.",
  HR_POLICY_DRAFT_TOO_LONG: "This file is too long to draft in one go. Split it into smaller policies, or use it as-is."
};

/** A friendly FIXED message by `code`, then by status, never the server's own text. */
export function policyErrorMessage(error: unknown, fallback: string): string {
  if (isRateLimitUnavailable(error)) return HR_RATE_LIMIT_UNAVAILABLE_MESSAGE;
  const r = (error as { response?: { status?: number; data?: { code?: unknown } } } | null)?.response;
  const code = r?.data?.code;
  if (typeof code === "string" && MESSAGES[code]) return MESSAGES[code];
  if (typeof code === "string" && (code.startsWith("HR_STORAGE_") || code.startsWith("HR_DOCUMENT_"))) return documentErrorMessage(error, fallback);
  if (r?.status === 413) return documentErrorMessage(error, fallback);
  if (r?.status === 429) return "Too many requests. Wait a minute, then try again.";
  if (r?.status === 404) return MESSAGES.HR_POLICY_NOT_FOUND;
  return fallback;
}

export const isStalePolicyError = (error: unknown): boolean =>
  (error as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code === "HR_POLICY_VERSION_STALE";

/** Client check for a free-text field: hidden formatting characters are refused here too, with the server's fixed words. */
export const hiddenTextProblem = (...texts: string[]): string | null => (texts.some(hasHiddenFormatting) ? HR_HIDDEN_CHARACTERS_MESSAGE : null);

export const HR_ARCHIVE_WARNING = "People stop being asked to accept this policy. HR can restore it later.";
export const HR_NOTICE_COUNSEL_NOTE = "You are responsible for this wording. Check it with your counsel.";
export const HR_NOTICE_REASK_LINE = "Everyone in the workspace, you included, will be asked to read and accept it again.";
export const HR_POLICY_REASK_LINE = "Everyone it applies to will be asked to accept this new version.";
