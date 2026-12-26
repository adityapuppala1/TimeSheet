/** Phase 7 payroll helpers (pure). Days are the server's, shown in UTC; the browser clock decides nothing (plan 7 D18). */
import {
  HR_PAYROLL_COLUMN_LABELS,
  HR_PAYROLL_JOINED_AND_LEFT_LABEL,
  HR_PAYROLL_MONTH_STATE_LABELS,
  HR_PAYROLL_PERSON_STATUS_LABELS,
  type HrPayrollColumnKey,
  type HrPayrollMonthState,
  type HrPayrollMonthSummary,
  type HrPayrollMonthView,
  type HrPayrollPersonLine,
  type HrPayrollPersonStatus
} from "@timesheet/shared";
import { hrExpiryDay } from "./hr-documents";
import { HR_RATE_LIMIT_UNAVAILABLE_MESSAGE, isRateLimitUnavailable } from "./hr-rate-limit";

export type PayrollTone = "default" | "warning" | "success" | "muted";

export const HR_PAYROLL_PAGE_DESCRIPTION = "Check each month's attendance and leave figures, lock them with a second person's approval, then export them for your payroll provider.";
export const HR_PAYROLL_OFF_BANNER = "Payroll is switched off. You can still read and download past months.";
export const HR_PAYROLL_EMPTY_TITLE = "No payroll months yet.";
export const HR_PAYROLL_EMPTY_DESCRIPTION = "Months appear here once attendance is recorded.";
export const HR_PAYROLL_LOCK_CONSEQUENCE = "Locking freezes these figures. Changes after this need a re-open approved by someone else.";
export const HR_PAYROLL_BANK_WARNING = "Bank details will be in this file. Keep it safe and delete it after upload.";
export const HR_PAYROLL_BANK_OPEN_HINT = "Open the file with your payroll provider's import or as text: spreadsheet apps can drop leading zeros or round long account numbers.";
export const HR_PAYROLL_PROFILE_HELP = "Check these column names against your provider's import template before the first upload.";
export const HR_PAYROLL_CHANGES_HELP = "These changes happened after the lock. Re-open the month to include them.";
export const HR_PAYROLL_REOPEN_WARNING = "An HR approver whose own figures changed can't approve this.";
export const HR_PAYROLL_REOPEN_SENT = "Sent for approval. An HR approver decides it in HR approvals.";
export const HR_PAYROLL_SCROLL_HINT = "Scroll for more columns.";

export const payrollMonthPath = (month: string): string => `/app/people/payroll/${encodeURIComponent(month)}`;

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "November 2026". A value that isn't YYYY-MM comes back unchanged. */
export function monthTitle(month: string): string {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) return month;
  return `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}`;
}

export const monthStateLabel = (state: HrPayrollMonthState): string => HR_PAYROLL_MONTH_STATE_LABELS[state];

/** Open months say "Not over yet" while they can't be locked. The text always carries the meaning; the tone only supports it. */
export function monthStateText(m: Pick<HrPayrollMonthSummary, "state" | "over">): string {
  if (m.state === "OPEN" && !m.over) return "Not over yet";
  return monthStateLabel(m.state);
}

export function monthStateTone(state: HrPayrollMonthState): PayrollTone {
  if (state === "LOCK_REQUESTED" || state === "REOPEN_REQUESTED") return "warning";
  if (state === "LOCKED") return "success";
  return "muted";
}

/** "Locked 3 Dec 2026 by Meera Rao · version 2". Empty for an open month. */
export function lockedLine(m: Pick<HrPayrollMonthSummary, "lockedAt" | "lockedBy" | "version">): string {
  if (!m.lockedAt) return "";
  const who = m.lockedBy ? ` by ${m.lockedBy.name}` : "";
  const version = m.version ? ` · version ${m.version}` : "";
  return `Locked ${hrExpiryDay(m.lockedAt)}${who}${version}`;
}

/** "Waiting 3 days" (the server's `daysWaiting`). */
export function waitingLine(days: number): string {
  if (days <= 0) return "Waiting since today";
  return `Waiting ${days} ${days === 1 ? "day" : "days"}`;
}

export function checklistLine(c: HrPayrollMonthSummary["checklist"]): string {
  return c ? `${c.done} of ${c.total} tasks done` : "No checklist";
}

export function peopleCountLine(people: number | null): string {
  if (people === null) return "Not counted yet";
  return `${people} ${people === 1 ? "person" : "people"}`;
}

/** "3 joined, 1 leaving" for the month list. */
export function peopleChangeLine(m: Pick<HrPayrollMonthSummary, "newPeople" | "leavers">): string {
  const parts: string[] = [];
  if (m.newPeople) parts.push(`${m.newPeople} joined`);
  if (m.leavers) parts.push(`${m.leavers} leaving`);
  return parts.join(", ");
}

export function personStatusLabel(status: HrPayrollPersonStatus, line?: Pick<HrPayrollPersonLine, "joinDate" | "lastWorkingDate">): string {
  if (status === "LEAVER" && line?.joinDate && line.lastWorkingDate && line.joinDate.slice(0, 7) === line.lastWorkingDate.slice(0, 7)) return HR_PAYROLL_JOINED_AND_LEFT_LABEL;
  return HR_PAYROLL_PERSON_STATUS_LABELS[status];
}

/** "Joined 3 Nov 2026" / "Last day 28 Nov 2026" for a row of the people check. */
export function personDayLine(line: HrPayrollPersonLine): string {
  if (line.status === "NEW" && line.joinDate) return `Joined ${hrExpiryDay(line.joinDate)}`;
  if (line.lastWorkingDate) return `Last day ${hrExpiryDay(line.lastWorkingDate)}`;
  return "";
}

/** "2 people joined and 1 left this month. Check them before you lock." */
export function peopleCheckLine(joined: number, leaving: number): string {
  const j = `${joined} ${joined === 1 ? "person" : "people"} joined`;
  return `${j} and ${leaving} left this month. Check them before you lock.`;
}

export function inactiveWithoutLastDayLine(n: number): string {
  return `${n} deactivated ${n === 1 ? "person has" : "people have"} no last working day and ${n === 1 ? "is" : "are"} not in this month.`;
}

export function withoutBankLine(n: number): string {
  return `${n} ${n === 1 ? "person has" : "people have"} no bank details.`;
}

export function columnLabel(key: HrPayrollColumnKey): string {
  if (key.startsWith("leave:")) return `${key.slice("leave:".length)} leave`;
  return HR_PAYROLL_COLUMN_LABELS[key as keyof typeof HR_PAYROLL_COLUMN_LABELS] ?? key;
}

/** "Paid days 22 → 21.5". */
type ChangeValue = number | string | null;
export function changeText(c: { key: HrPayrollColumnKey; before: ChangeValue; after: ChangeValue }): string {
  const show = (v: ChangeValue) => (v === null || v === "" ? "none" : String(v));
  return `${columnLabel(c.key)} ${show(c.before)} → ${show(c.after)}`;
}

export const HR_PAYROLL_PREVIEW_ADMIN_ONLY = "While payroll is switched off, only an administrator sees the figures here. Export downloads every row.";
const PREVIEW_OFF_ROLES = new Set(["SUPER_ADMIN", "ADMIN"]);
/**
 * Whether the figures preview can load. It comes from GET /api/leave/payroll, which with payroll on needs hr:payroll
 * (`can.export`) and with payroll off keeps its old ADMIN rule (plan 7 D2): asking it as anyone else would be a 403.
 * An ADMIN holding `can.export` passes either way; anyone else waits for the status to say payroll is on.
 */
export function canLoadPayrollPreview(canExport: boolean, on: boolean, role: string | null | undefined): boolean {
  if (!canExport) return false;
  return on || PREVIEW_OFF_ROLES.has(String(role ?? ""));
}

/** The request line a checker sees on their own request. */
export function requesterWaitingLine(requestedBy: string): string {
  return `Waiting for someone other than ${requestedBy}, an HR approver.`;
}

const FALLBACK = "Something went wrong. Try again.";

export const HR_PAYROLL_NO_APPROVER = "No one can approve this: every approver's own figures changed. Turn on \"Let a super admin approve\" in HR settings, or give the approver role to someone else.";
export const HR_PAYROLL_FALLBACK_APPROVER = "Only a super admin can approve this (fallback).";
export const HR_PAYROLL_YOUR_FIGURES_CHANGED = "Your figures changed since the last lock. Someone else must approve this lock.";

/** What to tell HR about who can approve the waiting request; null when nothing needs saying. `none` wins over the fallback. */
export function approversNote(a: HrPayrollMonthView["approvers"]): { tone: "warning" | "info"; text: string } | null {
  if (!a) return null;
  if (a.none) return { tone: "warning", text: HR_PAYROLL_NO_APPROVER };
  if (a.viaFallback) return { tone: "info", text: HR_PAYROLL_FALLBACK_APPROVER };
  return null;
}
const MESSAGES: Record<string, string> = {
  HR_PAYROLL_FORBIDDEN: "Payroll is run by HR in People > Payroll.",
  HR_PAYROLL_BANK_FORBIDDEN: "Exporting bank details needs the workspace setting and sensitive-field access.",
  HR_PAYROLL_NO_PREVIOUS_VERSION: "There's no earlier version of this month to compare with.",
  HR_PAYROLL_PROFILE_INVALID: "Choose one of the export formats.",
  HR_PAYROLL_EXPORT_LIMIT: "You've downloaded a lot in the last hour. Try again later.",
  HR_PAYROLL_SELF_RATE_LIMITED: "You've opened this a lot in the last hour. Try again later.",
  HR_PAYROLL_SELF_APPROVE: "Someone else must approve the lock you asked for.",
  HR_PAYROLL_NOT_CHECKER: "You can't approve this lock.",
  HR_PAYROLL_LOCK_OWN_CHANGE: "Your own payroll figures changed since the last lock. Someone else must approve this lock.",
  HR_NO_ELIGIBLE_CHECKER: "No approver is free to decide this: each one asked for it or is part of the change. Turn on \"Let a super admin approve\" in HR settings, or give the approver role to someone else.",
  HR_PAYROLL_OWN_CHANGE: "Your own payroll figures changed in this month. Someone else must approve the re-open.",
  PAYROLL_PENDING_ITEMS: "Some items are still waiting. Decide them first, or lock anyway.",
  PAYROLL_LOCK_REQUEST_EXISTS: "This month was already sent for lock approval.",
  PAYROLL_LOCK_REQUEST_CHANGED: "The request changed. Refresh and check it again.",
  PAYROLL_CHANGED_SINCE_REVIEW: "The figures changed after this was sent for approval. Ask for it to be sent again.",
  PAYROLL_LOCK_REQUEST_EXPIRED: "This request is too old. Send it again.",
  PAYROLL_LOCK_CHANGED: "This month changed while you were looking. Refresh and try again.",
  PAYROLL_MONTH_ALREADY_LOCKED: "This month is already locked.",
  PAYROLL_MONTH_NOT_LOCKED: "This month isn't locked.",
  PAYROLL_MONTH_NOT_OVER: "This month isn't over yet in every time zone.",
  PAYROLL_LOCK_NEEDS_APPROVAL: "Send the month for lock approval in People > Payroll.",
  PAYROLL_REOPEN_NEEDS_REQUEST: "Ask to re-open the month in People > Payroll.",
  HRMS_MODULE_OFF: "Payroll is switched off, so you can't do that right now.",
  HR_REQUEST_PENDING: "A request for this is already waiting for approval.",
  HR_REQUEST_BUSY: "Someone else is changing this right now. Try again in a few seconds.",
  HR_NO_CHECKER: "No one is available to approve this request.",
  HR_CHECKLIST_OWNER_INVALID: "Payroll checklists have no employee or manager. Pick HR, Finance or Admin."
};

/** The server's own fixed message for every payroll code (plan 7 Tasks 1-5), else a 4xx's own message (fixed texts, never
 *  echoed input), else a fixed fallback. A 5xx never shows server text. */
/** The 403 the payroll routes answer while Attendance & Leave is off: not a fault, so it gets an explanation, not "Try again". */
export function isAttendanceOffError(error: unknown): boolean {
  const r = (error as { response?: { status?: number; data?: { message?: unknown } } } | null)?.response;
  return r?.status === 403 && typeof r.data?.message === "string" && /attendance[^.]*\bis off\b/i.test(r.data.message);
}
export const HR_PAYROLL_ATTENDANCE_OFF_TITLE = "Turn on Attendance to run payroll";
export const HR_PAYROLL_ATTENDANCE_OFF_BODY = "Payroll figures come from attendance and leave records, and Attendance & Leave is switched off for this workspace. Nothing is wrong with your data.";
export const HR_PAYROLL_ATTENDANCE_OFF_ADMIN_ONLY = "Ask a super admin or an HR Admin to switch on Attendance & Leave in Workspace settings.";

export function payrollServerMessage(error: unknown): string {
  if (isRateLimitUnavailable(error)) return HR_RATE_LIMIT_UNAVAILABLE_MESSAGE;
  const r = (error as { response?: { status?: number; data?: { code?: unknown; message?: unknown } } } | null)?.response;
  const code = r?.data?.code;
  if (r?.status === 429 && code !== "HR_PAYROLL_SELF_RATE_LIMITED") return MESSAGES.HR_PAYROLL_EXPORT_LIMIT;
  const message = r?.data?.message;
  const text = typeof message === "string" && message.trim() !== "" ? message : null;
  const known = typeof code === "string" && Object.hasOwn(MESSAGES, code);
  const clientError = typeof r?.status === "number" && r.status >= 400 && r.status < 500;
  if (text !== null && (known || clientError)) return text;
  if (known) return MESSAGES[code as string];
  return FALLBACK;
}

/** True for the 409s that mean "the request is gone or stale": the dialog shows the message and closes. */
export function closesLockDialog(error: unknown): boolean {
  const code = (error as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code;
  return code === "PAYROLL_CHANGED_SINCE_REVIEW" || code === "PAYROLL_LOCK_REQUEST_EXPIRED" || code === "PAYROLL_LOCK_REQUEST_CHANGED" || code === "PAYROLL_LOCK_CHANGED";
}

export type PayrollCan = HrPayrollMonthView["can"];

/** Is this export allowed to carry a corrections-only file? Version 2 or later. */
export const canCorrect = (version: number | null): boolean => version !== null && version >= 2;

export function noteProblem(text: string, min: number, max: number): string | null {
  const n = text.trim().length;
  if (n < min) return `Write at least ${min} characters.`;
  if (n > max) return `Keep it to ${max} characters or fewer.`;
  return null;
}

// ---- Task 7: My payroll days, workspace requests, month checklists ----

export const HR_MY_PAYROLL_TITLE = "My payroll days";
export const HR_MY_PAYROLL_DESCRIPTION = "Figures sent to payroll for months that are locked.";
export const HR_MY_PAYROLL_EMPTY = "No locked months yet.";
export const HR_MY_PAYROLL_DEFINITIONS = "Paid days = calendar days - not applicable - loss of pay days.";
export const HR_PAYROLL_POINTER = "Payroll is run by HR in People > Payroll.";
export const HR_PAYROLL_POINTER_LOCK = "Lock and re-open are in People > Payroll.";
export const HR_PAYROLL_EXPORT_PROFILE_LABEL = "Default payroll export format";
export const HR_PAYROLL_BANK_HELP = "Off keeps bank details out of the file. On adds them, so the export file needs the same care as the HR record. Only people who can reveal sensitive fields will see the option.";
export const HR_PAYROLL_SWITCH_HELP = "Turning on Payroll also turns on the payroll month lock.";
export const HR_FNF_FILE_LABEL = "Full and final inputs file";

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

/** "November 2026 · Paid days 21.5 · Loss of pay 0.5" for a row of My payroll days. */
export function myPayrollRowLine(m: { month: string; paidDays: number; lopDays: number }): string {
  return `${monthTitle(m.month)} · Paid days ${m.paidDays} · Loss of pay ${m.lopDays}`;
}

/** A workspace-scope change request (a payroll re-open) names its month in `field`; anything else is not a month. */
export function workspaceRequestMonth(request: { scope: string; field: string }): string | null {
  return request.scope === "workspace" && MONTH_KEY.test(request.field) ? request.field : null;
}

/** The month a checklist run is about, when it is a payroll run (the subject has a month and no person). */
export function checklistRunMonth(subject: { month?: string }): string | null {
  return subject.month !== undefined && MONTH_KEY.test(subject.month) ? subject.month : null;
}

/** The F&F inputs file is cut by month: the month of the last working day. */
export function fnfMonthOf(lastWorkingDate: string | null): string | null {
  return lastWorkingDate !== null && MONTH_KEY.test(lastWorkingDate.slice(0, 7)) ? lastWorkingDate.slice(0, 7) : null;
}
