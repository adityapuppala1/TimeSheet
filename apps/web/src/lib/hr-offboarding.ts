/** Phase 6 offboarding helpers (pure). Days are the server's, shown in UTC; never the browser clock (plan 6 D17). */
import { HR_EXIT_STATUS_LABELS, HR_EXIT_TYPE_LABELS, type HrExitStatus, type HrExitView, type HrExitType } from "@timesheet/shared";
import { hrExpiryDay } from "./hr-documents";
import { daysBetween, shortDay, weekShortDay } from "./hr-exit-work";
import { HR_RATE_LIMIT_UNAVAILABLE_MESSAGE, isRateLimitUnavailable } from "./hr-rate-limit";

export type ExitTone = "default" | "warning" | "success" | "muted";

/** "14 Feb 2027". */
export const exitDayText = (day: string): string => hrExpiryDay(day);

export const exitTypeLabel = (type: HrExitType): string => HR_EXIT_TYPE_LABELS[type];
export const exitStatusLabel = (status: HrExitStatus): string => HR_EXIT_STATUS_LABELS[status];

/** Badge variant for a status. The text always carries the meaning; the tone only supports it. */
export function exitStatusTone(status: HrExitStatus): ExitTone {
  if (status === "SUBMITTED") return "warning";
  if (status === "ACCEPTED") return "default";
  if (status === "COMPLETED") return "success";
  return "muted";
}

/** "Your notice period is 60 days, so the last day is 14 Feb 2027." (or the no-rule sentence). */
export function noticeLine(noticeDays: number | null, policyLastDay: string | null): string {
  if (noticeDays === null) return "There's no notice period set for you. HR will agree your last day with you.";
  const unit = noticeDays === 1 ? "day" : "days";
  if (policyLastDay === null) return `Your notice period is ${noticeDays} ${unit}.`;
  return `Your notice period is ${noticeDays} ${unit}, so your last day would be ${exitDayText(policyLastDay)}.`;
}

/** The line under the badge on the person's own card. */
export function exitDayLine(exit: { status: HrExitStatus; proposedLastDay: string; lastWorkingDate: string | null }): string {
  if (exit.status === "SUBMITTED") return `Proposed last day: ${exitDayText(exit.proposedLastDay)} · waiting for acceptance`;
  if (exit.status === "WITHDRAWN") return `Proposed last day was ${exitDayText(exit.proposedLastDay)}`;
  return `Last day: ${exitDayText(exit.lastWorkingDate ?? exit.proposedLastDay)}`;
}

/** True when a chosen day (YYYY-MM-DD) is before the policy day. A plain string comparison of two server days: no clock. */
export const isEarlierThanNotice = (day: string, policyLastDay: string | null): boolean => policyLastDay !== null && day !== "" && day < policyLastDay;

/** The blob download's own fixed copy. */
export const EXPORT_HELP = "Your HR record as a file. Sensitive numbers show only their last 4 digits.";
export const EXPORT_TOO_MANY = "You've downloaded a lot in the last hour. Try again later.";
export const EARLIER_THAN_NOTICE = "That's earlier than your notice period. HR will decide whether to agree.";

const FALLBACK = "Something went wrong. Try again.";
const MESSAGES: Record<string, string> = {
  HR_EXIT_NOT_FOUND: "This exit isn't available.",
  HR_PERSON_NOT_FOUND: "This person isn't available.",
  HR_EXIT_SELF: "Someone else must handle your own exit.",
  HR_EXIT_FORBIDDEN: "You can't do that on this exit.",
  HRMS_MODULE_OFF: "People (HR) is switched off, so you can't do that right now.",
  HR_EXIT_OPEN: "This person already has an open exit.",
  HR_EXIT_DECIDED: "This exit was already decided or withdrawn.",
  HR_EXIT_NOTICE_SHORT: "This last day cuts the notice period short. Ask for a notice waiver.",
  HR_EXIT_NOT_SHORT: "This day keeps the full notice. Accept the exit instead.",
  HR_EXIT_MANAGER_PENDING: "Their manager hasn't accepted yet. Accept anyway, or wait.",
  HR_EXIT_REQUEST_PENDING: "Another exit request for this person is waiting for approval.",
  HR_REQUEST_PENDING: "A request for this is already waiting for approval.",
  HR_REQUEST_BUSY: "Someone else is changing this right now. Try again in a few seconds.",
  HR_NO_CHECKER: "No one is available to approve this request.",
  HR_EXIT_DAY_INVALID: "Choose a last working day from today to a year ahead.",
  HR_EXIT_INVALID: "Check the details and try again.",
  PROBATION_OFF: "Probation is switched off.",
  PROBATION_NOT_IN_PLAN: "Probation isn't part of your plan.",
  PROBATION_ALREADY_CONFIRMED: "This person is already confirmed.",
  PROBATION_DECISION_PENDING: "A probation decision is waiting for approval. Decide it in HR approvals first.",
  HR_RETENTION_CASE_NOT_FOUND: "This case isn't available.",
  HR_RETENTION_FORBIDDEN: "You can't do that with retention cases.",
  HR_RETENTION_CHANGED: "This record changed. Preview it again.",
  HR_RETENTION_BLOCKED: "This record can't be erased right now.",
  HR_RETENTION_WRONG_SUBJECT: "That action isn't for this kind of record.",
  HR_RETENTION_INVALID: "Check the details and try again.",
  HR_PERSON_ERASED: "This person's record has already been erased.",
  HR_EXPORT_USE_PERSON: "This candidate has joined. Use Export HR record on their person page.",
  HR_PRE_JOINER_NOT_FOUND: "This candidate isn't available.",
  HR_EXPORT_INVALID: "Choose JSON or PDF.",
  HR_EXPORT_USE_SELF: "Use Download my data on your own HR profile."
};

/** The server's own fixed message for every offboarding code (Tasks 2-6), else the 4xx's own message (its texts are
 *  fixed, never echoed input), else a fixed fallback. A 5xx never shows server text. */
export function offboardingServerMessage(error: unknown): string {
  if (isRateLimitUnavailable(error)) return HR_RATE_LIMIT_UNAVAILABLE_MESSAGE;
  const r = (error as { response?: { status?: number; data?: { code?: unknown; message?: unknown } } } | null)?.response;
  if (r?.status === 429) return "Too many tries in a short time. Wait a moment, then try again.";
  const code = r?.data?.code;
  const message = r?.data?.message;
  const text = typeof message === "string" && message.trim() !== "" ? message : null;
  if (typeof code !== "string") return FALLBACK;
  const known = Object.hasOwn(MESSAGES, code);
  const clientError = typeof r?.status === "number" && r.status >= 400 && r.status < 500;
  if (text !== null && (known || clientError)) return text;
  return known ? MESSAGES[code] : FALLBACK;
}

// ---------------------------------------------------------------------------------------------
// Task 8: HR's Exits and Retention pages (pure copy and small helpers; days are the server's).
// ---------------------------------------------------------------------------------------------
export const HR_EXITS_OFF_BANNER = "Offboarding is switched off, so exits are read-only.";
export const HR_EXITS_PAGE_DESCRIPTION = "People who are leaving: resignations, the last working day, the exit interview and the final settlement hand-off.";
export const HR_RETENTION_PAGE_DESCRIPTION = "Records of people who left, and of candidates who never joined, that have reached the end of their retention period.";
export const HR_RETENTION_COUNSEL_LINE = "Retention periods are your organisation's decision. Confirm them with your legal counsel.";
export const HR_RETENTION_SETTING_HELP = "Confirm this period with your legal counsel. Document types keep their own periods.";
export const HR_EXPORT_RECORD_NOTE = "Includes HR assessments. Read it before handing it over.";
export const HR_EXIT_CONFIDENTIAL_HEADING = "Confidential: HR only";
export const HR_EXIT_DEACTIVATION_BLOCKED = "They can't be deactivated while they're the only super admin. Make someone else super admin.";
export const HR_EXIT_NEEDS_APPROVAL = "Sent for approval. An HR admin decides it in HR approvals.";
export const HR_ERASE_WORD = "ERASE";
export const HR_ERASE_APPROVER_NOTE = "An HR admin with restricted-documents access approves it.";
export const HR_ERASE_FOREVER = "This cannot be undone. Erased records cannot be recovered, and this is recorded in the audit log.";

/** "in 12 days", "today", "yesterday", "3 days ago" from the server's `daysToLastDay`. Never the browser clock. */
export function daysToText(days: number | null): string {
  if (days === null) return "";
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

/** The list row's day line: "Last day 14 Feb 2027 · in 12 days", or the proposed day while waiting. */
export function exitRowDayLine(e: { status: HrExitStatus; proposedLastDay: string; lastWorkingDate: string | null; daysToLastDay: number | null }): string {
  if (e.status === "WITHDRAWN") return `Proposed last day was ${exitDayText(e.proposedLastDay)}`;
  if (e.lastWorkingDate === null) return `Proposed last day ${exitDayText(e.proposedLastDay)}`;
  const when = e.status === "COMPLETED" ? "" : daysToText(e.daysToLastDay);
  return [`Last day ${exitDayText(e.lastWorkingDate)}`, when].filter(Boolean).join(" · ");
}

export const exitManagerLabel = (e: { status: HrExitStatus; managerAccepted: boolean }): string | null => {
  if (e.status !== "SUBMITTED") return null;
  return e.managerAccepted ? "Manager accepted" : "Waiting for manager";
};

/** A pending request's kind in plain words, for the badge ("Notice waiver waiting for approval"). */
const REQUEST_KIND_TEXT: Record<string, string> = {
  EXIT_INITIATE: "Exit",
  PROBATION_TERMINATE: "Ending employment",
  NOTICE_WAIVE: "Notice waiver",
  LWD_CHANGE: "Last day change",
  FNF_SIGNOFF: "F&F sign-off",
  RETENTION_ERASE: "Erase request"
};
export const pendingRequestText = (kind: string): string => `${REQUEST_KIND_TEXT[kind] ?? "Request"} waiting for approval`;

/** The deactivation line on the exit page. */
export function deactivationLine(e: { status: HrExitStatus; lastWorkingDate: string | null; deactivationBlocked: boolean }): string | null {
  if (e.deactivationBlocked) return HR_EXIT_DEACTIVATION_BLOCKED;
  if (e.status === "COMPLETED") return "Access ended";
  if (e.status === "ACCEPTED" && e.lastWorkingDate) return `Access ends after ${exitDayText(e.lastWorkingDate)}`;
  return null;
}

export const HR_RETENTION_TABS = [
  { value: "due", label: "Due", empty: "Nothing is due for erasure." },
  { value: "coming_up", label: "Coming up", empty: "Nothing is coming due in the next 30 days." },
  { value: "held", label: "On hold", empty: "No records are on hold." }
] as const;

/** "Due since 1 Jan 2027" / "Due 14 Feb 2027" / "On hold until ...". */
export function retentionDueLine(c: { state: "due" | "coming_up" | "held"; nextDueOn: string; hold: { until: string | null } | null }): string {
  if (c.state === "held") return c.hold?.until ? `On hold until ${exitDayText(c.hold.until)}` : "On hold with no end date";
  return c.state === "due" ? `Due since ${exitDayText(c.nextDueOn)}` : `Due ${exitDayText(c.nextDueOn)}`;
}

export const HR_CANDIDATE_EXPORT_NOTE = "Prepared for a candidate's request to see their data. HR hands the file over: it is never sent to the candidate. Read it first.";
export const HR_NEEDS_EXIT_DATE_HELP = "These former employees have no last working day, so their retention clock has not started. Set one and they follow the normal clock.";
export const needsExitDateShown = (shown: number, total: number): string | null => (total > shown ? `Showing ${shown} of ${total}` : null);
export const noExitDateLine = (n: number): string => (n === 1 ? "1 former employee has no exit date and is not reviewed." : `${n} former employees have no exit date and are not reviewed.`);

/** The server's own codes for a retention change of mind ask the person to preview again. */
export const isRetentionChanged = (error: unknown): boolean => (error as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code === "HR_RETENTION_CHANGED";

export interface ExitLifecycle {
  steps: Array<{ id: string; label: string; hint?: string }>;
  /** Index of the first step not yet done; steps.length when everything is. */
  current: number;
}

interface ExitFacts {
  /** The workspace's own day, from the server. */
  today?: string;
  settlement?: { paidOn: string | null; dueOn: string | null } | null;
}

function settlementHint(s: ExitFacts["settlement"]): { hint?: string } {
  if (s?.paidOn) return { hint: `Paid ${shortDay(s.paidOn)}` };
  return s?.dueOn ? { hint: `Due ${weekShortDay(s.dueOn)}` } : {};
}

/** The exit's five steps from the server's days. Null for a withdrawn exit (nothing left to walk). Pure. */
export function exitLifecycle(
  exit: Pick<HrExitView, "status" | "fnfStatus" | "submittedOn" | "lastWorkingDate"> & Partial<Pick<HrExitView, "type" | "timeline">>,
  facts: ExitFacts = {}
): ExitLifecycle | null {
  if (exit.status === "WITHDRAWN") return null;
  const accepted = exit.status === "ACCEPTED" || exit.status === "COMPLETED";
  const last = exit.lastWorkingDate;
  const served = exit.status === "COMPLETED" || (accepted && Boolean(last && facts.today && facts.today > last));
  const paid = facts.settlement ? facts.settlement.paidOn !== null : exit.fnfStatus === "SIGNED_OFF";
  const done = [true, accepted, served, served, paid];
  const acceptedOn = exit.timeline?.find((t) => t.label === "Accepted by HR" || t.label === "Approved")?.day;
  const steps = [
    { id: "submitted", label: exit.type && exit.type !== "RESIGNATION" ? "Recorded" : "Resigned", hint: shortDay(exit.submittedOn) },
    { id: "accepted", label: "Accepted", ...(acceptedOn && { hint: shortDay(acceptedOn) }) },
    { id: "served", label: "Notice served", ...(last && { hint: `${daysBetween(exit.submittedOn, last)} days` }) },
    { id: "left", label: "Last working day", ...(last && { hint: weekShortDay(last) }) },
    { id: "settlement", label: "Settlement", ...settlementHint(facts.settlement) }
  ];
  const first = done.findIndex((d) => !d);
  return { steps, current: first === -1 ? steps.length : first };
}

export type ExitNextKey = "accept" | "handoff" | "signoff" | "interview" | "wait";

/** The one thing worth doing next for this viewer, from the server's `can` flags. Null once the person has left or the exit was withdrawn. Pure. */
export function exitNextStep(
  exit: Pick<HrExitView, "status" | "interview" | "pendingRequestKind">,
  can: Pick<HrExitView["can"], "accept" | "handOffFnf" | "requestFnfSignoff" | "interview">
): { key: ExitNextKey; title: string; body: string } | null {
  if (exit.status === "WITHDRAWN" || exit.status === "COMPLETED") return null;
  if (can.accept && exit.pendingRequestKind === "NOTICE_WAIVE") return { key: "wait", title: "Wait for the notice waiver", body: "It is with HR approvals. Accept the resignation once it is decided." };
  if (can.accept) return { key: "accept", title: "Accept this resignation", body: "Set the last working day and start the exit." };
  if (can.handOffFnf) return { key: "handoff", title: "Hand off the F&F inputs", body: "Tell payroll the details for the final settlement are ready." };
  if (can.requestFnfSignoff) return { key: "signoff", title: "Ask for F&F sign-off", body: "An HR admin signs off the final settlement inputs." };
  if (can.interview && exit.interview === null && exit.status === "ACCEPTED") return { key: "interview", title: "Record the exit interview", body: "It is under the Exit interview tab." };
  return { key: "wait", title: "Nothing is needed from you right now", body: exit.pendingRequestKind ? pendingRequestText(exit.pendingRequestKind) : exitStatusLabel(exit.status) };
}
