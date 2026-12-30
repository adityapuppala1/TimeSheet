/**
 * HRMS phase 6: the offboarding, retention and Download my data contract (spec 3.8, section 7, G7; plan 6 D2-D6,
 * D10, D12, D17).
 *
 * An EXIT (HrExit) is a resignation the person submits (or HR records on their behalf), accepted by their manager and
 * then by HR, or an exit HR starts through a maker-checker request (EXIT_INITIATE, PROBATION_TERMINATE). One open exit
 * per person. An accepted exit's last working day ends the person's access (the daily deactivation worker).
 *
 * RETENTION: a former employee's HR record is reviewed once its retention period has passed (the workspace's
 * hrRecordRetentionYears, and each document type's own period), and erased through a RETENTION_ERASE request; a
 * candidate's (a pre-joiner who never joined) by a dedicated purge. A legal hold stops both.
 *
 * DOWNLOAD MY DATA: one export object (HrSubjectExport) rendered as JSON or PDF, in a self edition and a fuller HR
 * edition.
 *
 * The lists, labels, limits, the zod schemas both the web (before sending) and the API (again, after `validate()`,
 * which discards its parse) validate with, and the views the /api/hr/exits, /retention and /exports routes serve.
 *
 * HR FREE TEXT (D5, D6): a resignation reason, the exit interview's answers and every request reason appear only in
 * the views the plan names, never in an audit row, a log line, a notice, an email or an AI prompt. Every refusal
 * message here is FIXED text that never quotes the input.
 *
 * "TODAY" IS THE SERVER's (D17): these schemas have no clock. A day is checked here to be a real YYYY-MM-DD day; its
 * window (from today to a year ahead; up to 30 days back for a letter handed in on paper) is checked by the API
 * against the server's today through hrExitLastDayInWindow / hrExitSubmittedOnInWindow, with the same fixed message.
 * The web never reads the browser clock for these rules: the views carry `daysToLastDay` and the retention `state`.
 *
 * Type-only import from ./hrms.js; the strict-object helper from ./hrms-documents.js and the hidden formatting rule
 * from ./hrms-policies.js (sibling modules; index.ts re-exports all of them).
 */
import { z } from "zod";
import type { HrChangeKind, HrPersonRef } from "./hrms.js";
import { hrStrictObject } from "./hrms-documents.js";
import { HR_HIDDEN_CHARACTERS_MESSAGE, hasHiddenFormatting } from "./hrms-policies.js";

// ---------------------------------------------------------------------------------------------
// Exits (D2). In the order of the MySQL ENUMs (and the Prisma enums HrExitType, HrExitStatus, HrExitFnfStatus):
// pinned by apps/api/tests/unit/hrms-offboarding-migration.test.ts.
// ---------------------------------------------------------------------------------------------

export const hrExitTypes = ["RESIGNATION", "TERMINATION", "PROBATION_TERMINATION", "END_OF_CONTRACT", "OTHER"] as const;
export type HrExitType = (typeof hrExitTypes)[number];
/** The types an EXIT_INITIATE request may start (D7). A resignation is the person's; PROBATION_TERMINATION is
 *  PROBATION_TERMINATE's. */
export const hrExitInitiateTypes = ["TERMINATION", "END_OF_CONTRACT", "OTHER"] as const satisfies readonly HrExitType[];
export type HrExitInitiateType = (typeof hrExitInitiateTypes)[number];
export const hrExitStatuses = ["SUBMITTED", "ACCEPTED", "WITHDRAWN", "COMPLETED"] as const;
export type HrExitStatus = (typeof hrExitStatuses)[number];
export const hrExitFnfStatuses = ["PENDING", "HANDED_OFF", "SIGNED_OFF"] as const;
export type HrExitFnfStatus = (typeof hrExitFnfStatuses)[number];

export const HR_EXIT_TYPE_LABELS: Record<HrExitType, string> = {
  RESIGNATION: "Resignation",
  TERMINATION: "Termination",
  PROBATION_TERMINATION: "Ended during probation",
  END_OF_CONTRACT: "End of contract",
  OTHER: "Other exit"
};
export const HR_EXIT_STATUS_LABELS: Record<HrExitStatus, string> = {
  SUBMITTED: "Waiting for acceptance",
  ACCEPTED: "Accepted",
  WITHDRAWN: "Withdrawn",
  COMPLETED: "Left"
};
/** D7: the F&F hand-off (the FNF_SIGNOFF masks read "Handed off" / "Signed off"). */
export const HR_EXIT_FNF_STATUS_LABELS: Record<HrExitFnfStatus, string> = {
  PENDING: "Not handed off yet",
  HANDED_OFF: "Handed off",
  SIGNED_OFF: "Signed off"
};

/** D3: a last working day is at most this many days after the server's today. */
export const HR_EXIT_MAX_DAYS_AHEAD = 365;
/** D3: HR recording a resignation handed in on paper may date it at most this many days back. */
export const HR_EXIT_RECORD_MAX_DAYS_BACK = 30;
/** D2: a resignation's own reason, after trimming. */
export const HR_EXIT_REASON_MAX = 1000;
/** D6: each free-text interview answer, after trimming. */
export const HR_EXIT_TEXT_MAX = 2000;
/** D7: a maker-checker request's reason, after trimming: the HR change engine's reason limits. */
export const HR_EXIT_REQUEST_REASON_MIN = 3;
export const HR_EXIT_REQUEST_REASON_MAX = 500;

/** D6, question 1. No health option: that would be health data. */
export const HR_EXIT_INTERVIEW_REASONS = [
  "CAREER_GROWTH",
  "PAY",
  "MANAGER",
  "WORK_LIFE_BALANCE",
  "RELOCATION",
  "FURTHER_STUDIES",
  "PERSONAL",
  "OTHER"
] as const;
export type HrExitInterviewReason = (typeof HR_EXIT_INTERVIEW_REASONS)[number];
export const HR_EXIT_INTERVIEW_REASON_LABELS: Record<HrExitInterviewReason, string> = {
  CAREER_GROWTH: "Career growth",
  PAY: "Pay",
  MANAGER: "Manager",
  WORK_LIFE_BALANCE: "Work-life balance",
  RELOCATION: "Relocation",
  FURTHER_STUDIES: "Further studies",
  PERSONAL: "Personal",
  OTHER: "Other"
};
/** D6, question 5. */
export const hrExitWouldReturnAnswers = ["YES", "MAYBE", "NO"] as const;
export type HrExitWouldReturn = (typeof hrExitWouldReturnAnswers)[number];
export const HR_EXIT_WOULD_RETURN_LABELS: Record<HrExitWouldReturn, string> = { YES: "Yes", MAYBE: "Maybe", NO: "No" };

/** D6: the exit interview, recorded by HR (never self-filled in v1), stored as one encrypted JSON. */
export interface HrExitInterviewAnswers {
  mainReason: HrExitInterviewReason;
  wentWell: string | null;
  improve: string | null;
  /** 1 to 5. */
  managerSupport: 1 | 2 | 3 | 4 | 5;
  wouldReturn: HrExitWouldReturn;
}

/** D6: the five questions, in order. */
export const HR_EXIT_INTERVIEW_QUESTIONS: readonly { key: keyof HrExitInterviewAnswers; label: string }[] = [
  { key: "mainReason", label: "What is the main reason you're leaving?" },
  { key: "wentWell", label: "What went well while you worked here?" },
  { key: "improve", label: "What should we improve?" },
  { key: "managerSupport", label: "How well did your manager support you?" },
  { key: "wouldReturn", label: "Would you consider working here again?" }
];

// ---------------------------------------------------------------------------------------------
// The day rules (D3, D17). Pure: the caller hands in the server's today.
// ---------------------------------------------------------------------------------------------

export const HR_EXIT_DAY_MESSAGE = "Choose a last working day from today to a year ahead.";
export const HR_EXIT_SUBMITTED_ON_MESSAGE = "Choose the day they handed in their notice, up to 30 days ago.";

const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** A real calendar day in YYYY-MM-DD, from 1900 to 2100. */
function isCalendarDay(s: unknown): s is string {
  if (typeof s !== "string" || !DAY_SHAPE.test(s) || s < "1900-01-01" || s > "2100-12-31") return false;
  const [y, m, d] = s.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** `day` + `days` calendar days, YYYY-MM-DD (UTC arithmetic on a calendar day, so no zone can shift it). */
function addDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

/** D3: a last working day (proposed, accepted or changed) lies from `today` to `today` + 365, both included. */
export function hrExitLastDayInWindow(day: string, today: string): boolean {
  return isCalendarDay(day) && isCalendarDay(today) && day >= today && day <= addDays(today, HR_EXIT_MAX_DAYS_AHEAD);
}

/** D3: the day HR says a resignation was handed in lies from `today` - 30 to `today`, both included. */
export function hrExitSubmittedOnInWindow(day: string, today: string): boolean {
  return isCalendarDay(day) && isCalendarDay(today) && day <= today && day >= addDays(today, -HR_EXIT_RECORD_MAX_DAYS_BACK);
}

// ---------------------------------------------------------------------------------------------
// Schemas. Strict (an unknown key is refused with the fixed HR_UNKNOWN_KEY_MESSAGE); no z.coerce.
// ---------------------------------------------------------------------------------------------

const REASON_TEXT_MESSAGE = `Keep this to ${HR_EXIT_REASON_MAX} characters or fewer.`;
const INTERVIEW_TEXT_MESSAGE = `Keep this to ${HR_EXIT_TEXT_MAX} characters or fewer.`;
const REQUEST_REASON_MESSAGE = `Give a reason of ${HR_EXIT_REQUEST_REASON_MIN} to ${HR_EXIT_REQUEST_REASON_MAX} characters.`;
const TYPE_MESSAGE = "Choose a type of exit.";
const ANSWER_MESSAGE = "Answer every question.";
const HOLD_REASON_MESSAGE = "Choose a reason for the hold.";
const PREVIEW_MESSAGE = "Preview again before erasing.";
const CONFIRM_MESSAGE = "Type ERASE to confirm.";
const HOLD_UNTIL_MESSAGE = "Enter a real date.";
export const HR_RETENTION_YEARS_MESSAGE = "Enter a retention of 1 to 50 whole years.";

const noHidden = (text: string) => !hasHiddenFormatting(text);

/** YYYY-MM-DD and a real day, one fixed message. */
const calendarDay = (message: string) => z.string(message).refine(isCalendarDay, message);

/** Trimmed; blank (after trimming) is null, never ""; at most `max`; no hidden formatting; absent is null. */
const optionalText = (max: number, message: string) =>
  z
    .string(message)
    .trim()
    .max(max, message)
    .refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE)
    .transform((s) => (s === "" ? null : s))
    .nullable()
    .default(null);

/** A maker-checker reason: trimmed, 3-500, no hidden formatting. For the checker; never shown to the subject (D5). */
const requestReason = z
  .string(REQUEST_REASON_MESSAGE)
  .trim()
  .min(HR_EXIT_REQUEST_REASON_MIN, REQUEST_REASON_MESSAGE)
  .max(HR_EXIT_REQUEST_REASON_MAX, REQUEST_REASON_MESSAGE)
  .refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE);

/** HR's rehire answer (D6): yes, no, or not set. Absent is not set. */
const rehire = z.boolean("Choose yes or no.").nullable().default(null);

export interface HrResignInput {
  /** YYYY-MM-DD. Defaults (on the web) to the policy day; required when there is no notice rule (D3). */
  proposedLastDay: string;
  /** The person's own reason, optional; HR reads it (D5). */
  reason: string | null;
}
/** D3: the person resigns from My HR profile. */
export const hrResignSchema: z.ZodType<HrResignInput> = hrStrictObject({
  proposedLastDay: calendarDay(HR_EXIT_DAY_MESSAGE),
  reason: optionalText(HR_EXIT_REASON_MAX, REASON_TEXT_MESSAGE)
});

export interface HrExitRecordInput {
  /** YYYY-MM-DD: the day the person handed in their notice, up to 30 days back (D3). */
  submittedOn: string;
  proposedLastDay: string;
  reason: string | null;
}
/** D2, D3: HR records a resignation on the person's behalf. */
export const hrExitRecordSchema: z.ZodType<HrExitRecordInput> = hrStrictObject({
  submittedOn: calendarDay(HR_EXIT_SUBMITTED_ON_MESSAGE),
  proposedLastDay: calendarDay(HR_EXIT_DAY_MESSAGE),
  reason: optionalText(HR_EXIT_REASON_MAX, REASON_TEXT_MESSAGE)
});

export interface HrExitAcceptInput {
  lastWorkingDate: string;
  /** D4: HR accepts before the person's manager has. */
  withoutManager: boolean;
  rehireEligible: boolean | null;
}
/** D3, D4: HR accepts a submitted resignation. */
export const hrExitAcceptSchema: z.ZodType<HrExitAcceptInput> = hrStrictObject({
  lastWorkingDate: calendarDay(HR_EXIT_DAY_MESSAGE),
  withoutManager: z.boolean("Choose yes or no.").default(false),
  rehireEligible: rehire
});

/** D6. Every answer required except the two texts; a choice or rating that is missing or not in the list is
 *  "Answer every question."; ratings are whole numbers from a number only (no z.coerce). */
export const hrExitInterviewSchema: z.ZodType<HrExitInterviewAnswers> = hrStrictObject({
  mainReason: z.enum(HR_EXIT_INTERVIEW_REASONS, ANSWER_MESSAGE),
  wentWell: optionalText(HR_EXIT_TEXT_MAX, INTERVIEW_TEXT_MESSAGE),
  improve: optionalText(HR_EXIT_TEXT_MAX, INTERVIEW_TEXT_MESSAGE),
  managerSupport: z
    .number(ANSWER_MESSAGE)
    .int(ANSWER_MESSAGE)
    .min(1, ANSWER_MESSAGE)
    .max(5, ANSWER_MESSAGE)
    .transform((n) => n as 1 | 2 | 3 | 4 | 5),
  wouldReturn: z.enum(hrExitWouldReturnAnswers, ANSWER_MESSAGE)
});

export interface HrExitInitiateInput {
  type: HrExitInitiateType;
  lastWorkingDate: string;
  rehireEligible: boolean | null;
  reason: string;
}
/** D7: EXIT_INITIATE. A resignation and a probation termination are not types it may start. */
export const hrExitInitiateRequestSchema: z.ZodType<HrExitInitiateInput> = hrStrictObject({
  type: z.enum(hrExitInitiateTypes, TYPE_MESSAGE),
  lastWorkingDate: calendarDay(HR_EXIT_DAY_MESSAGE),
  rehireEligible: rehire,
  reason: requestReason
});

export interface HrProbationTerminationInput {
  lastWorkingDate: string;
  rehireEligible: boolean | null;
  reason: string;
}
/** D7: PROBATION_TERMINATE (from the probation view). */
export const hrProbationTerminationRequestSchema: z.ZodType<HrProbationTerminationInput> = hrStrictObject({
  lastWorkingDate: calendarDay(HR_EXIT_DAY_MESSAGE),
  rehireEligible: rehire,
  reason: requestReason
});

export interface HrExitLastDayRequestInput {
  lastWorkingDate: string;
  reason: string;
}
/** D7: NOTICE_WAIVE and LWD_CHANGE. */
export const hrExitLastDayRequestSchema: z.ZodType<HrExitLastDayRequestInput> = hrStrictObject({
  lastWorkingDate: calendarDay(HR_EXIT_DAY_MESSAGE),
  reason: requestReason
});

/** D7: FNF_SIGNOFF. */
export const hrExitReasonOnlySchema: z.ZodType<{ reason: string }> = hrStrictObject({ reason: requestReason });

// ---------------------------------------------------------------------------------------------
// Exit views. Dates are YYYY-MM-DD; times ISO. `daysToLastDay` is computed on the server's today (D17).
// ---------------------------------------------------------------------------------------------

/** A list row or card: NEVER a reason, an answer or a request reason (D5). */
export interface HrExitSummary {
  id: string;
  subject: HrPersonRef;
  type: HrExitType;
  status: HrExitStatus;
  submittedOn: string;
  proposedLastDay: string;
  policyLastDay: string | null;
  lastWorkingDate: string | null;
  noticeDays: number | null;
  managerAccepted: boolean;
  fnfStatus: HrExitFnfStatus;
  /** Whole days from the server's today to the last working day; negative once it has passed; null without one. */
  daysToLastDay: number | null;
  /** A pending exit request's kind ("Notice waiver waiting for approval"); null when none. */
  pendingRequestKind: HrChangeKind | null;
  /** D8: the deactivation was blocked (the only active super admin). */
  deactivationBlocked: boolean;
}

/** The hr:view detail (D5, D6). */
export interface HrExitView extends HrExitSummary {
  /** The resignation's own reason, decrypted. */
  reason: string | null;
  interview: HrExitInterviewAnswers | null;
  /** The workspace's own day. */
  interviewAt: string | null;
  rehireEligible: boolean | null;
  manager: HrPersonRef | null;
  /** `at` is the moment, for the order; `day` is the workspace's own day of it, for the page. */
  timeline: { at: string; day: string; label: string; by: HrPersonRef | null }[];
  checklistRunId: string | null;
  can: {
    accept: boolean;
    withdraw: boolean;
    rescind: boolean;
    interview: boolean;
    requestNoticeWaiver: boolean;
    requestLastDayChange: boolean;
    handOffFnf: boolean;
    requestFnfSignoff: boolean;
  };
}

/** The subject's own exit (D5): never the interview, HR's request reasons, rehireEligible or the F&F detail. */
export interface HrMyExitView {
  id: string;
  type: HrExitType;
  status: HrExitStatus;
  submittedOn: string;
  proposedLastDay: string;
  policyLastDay: string | null;
  lastWorkingDate: string | null;
  noticeDays: number | null;
  /** Their own resignation reason only; null for an HR-initiated exit. */
  reason: string | null;
  can: { withdraw: boolean };
}

/** GET /exits/me. */
export interface HrMyExitState {
  exit: HrMyExitView | null;
  canResign: boolean;
  noticeDays: number | null;
  /** The policy day if the person resigned today (server's today, D17); null with no rule. */
  policyLastDayIfToday: string | null;
}

/** A row of the manager's "Resignations to accept" card (D5: never a reason). */
export interface HrTeamExitItem {
  id: string;
  subject: HrPersonRef;
  type: HrExitType;
  status: HrExitStatus;
  proposedLastDay: string;
  lastWorkingDate: string | null;
  managerAccepted: boolean;
}

export interface HrExitsPage {
  items: HrExitSummary[];
  nextCursor: string | null;
}

/** People > Exits tabs (D18). */
export const hrExitListViews = ["open", "left", "withdrawn"] as const;
export type HrExitListView = (typeof hrExitListViews)[number];

// ---------------------------------------------------------------------------------------------
// Retention (D10). In the order of the MySQL ENUMs (Prisma HrRetentionSubjectKind, HrRetentionCaseStatus,
// HrRetentionHoldReason).
// ---------------------------------------------------------------------------------------------

export const HR_RETENTION_DEFAULT_YEARS = 8;
export const HR_RETENTION_MIN_YEARS = 1;
export const HR_RETENTION_MAX_YEARS = 50;
/** A case opens this many days before its first item falls due; "Coming up" is this window. */
export const HR_RETENTION_LOOKAHEAD_DAYS = 30;

/** HrmsSettings.hrRecordRetentionYears: a whole number of years, 1 to 50, from a number only. */
export const hrRetentionYearsSchema = z
  .number(HR_RETENTION_YEARS_MESSAGE)
  .int(HR_RETENTION_YEARS_MESSAGE)
  .min(HR_RETENTION_MIN_YEARS, HR_RETENTION_YEARS_MESSAGE)
  .max(HR_RETENTION_MAX_YEARS, HR_RETENTION_YEARS_MESSAGE);

export const hrRetentionSubjectKinds = ["USER", "PRE_JOINER"] as const;
export type HrRetentionSubjectKind = (typeof hrRetentionSubjectKinds)[number];
export const hrRetentionCaseStatuses = ["OPEN", "HELD", "CLOSED"] as const;
export type HrRetentionCaseStatus = (typeof hrRetentionCaseStatuses)[number];
export const hrRetentionHoldReasons = ["LEGAL_CLAIM", "INVESTIGATION", "STATUTORY", "OTHER"] as const;
export type HrRetentionHoldReason = (typeof hrRetentionHoldReasons)[number];
export const HR_RETENTION_HOLD_LABELS: Record<HrRetentionHoldReason, string> = {
  LEGAL_CLAIM: "Legal claim",
  INVESTIGATION: "Investigation",
  STATUTORY: "Required by law",
  OTHER: "Other reason"
};

/** D10: why a case cannot be erased now (re-checked under the locks at erase time). */
export type HrRetentionBlocker = "ACTIVE" | "OPEN_EXIT" | "OPEN_RUN" | "PENDING_REQUEST" | "OPEN_CLAIM" | "HELD" | "CHAT_HELD";
export const HR_RETENTION_BLOCKER_TEXT: Record<HrRetentionBlocker, string> = {
  ACTIVE: "This person is active again, so their record is kept.",
  OPEN_EXIT: "This person has an open exit.",
  OPEN_RUN: "This person has a checklist that is still open.",
  PENDING_REQUEST: "An HR request about this person is waiting for approval.",
  OPEN_CLAIM: "An expense claim of this person still waits for approval or payment. Decide it, then pay it or send it back.",
  HELD: "This record is on hold.",
  CHAT_HELD: "This person took part in a chat that is on hold. Try again when the hold has ended."
};

export interface HrRetentionCaseView {
  id: string;
  subjectKind: HrRetentionSubjectKind;
  /** The person's name, or the candidate's. */
  label: string;
  employeeCode: string | null;
  exitDay: string;
  nextDueOn: string;
  /** On the server's today (D17). */
  state: "due" | "coming_up" | "held";
  hold: { reason: HrRetentionHoldReason; until: string | null } | null;
  pendingErase: boolean;
}

export interface HrRetentionQueue {
  items: HrRetentionCaseView[];
  /** Former employees with no exit day, so never reviewed (D10 residual). */
  noExitDateCount: number;
}

/** Gap fix C2: a former employee (INACTIVE or deleted, never an agent, never erased) with no exit day, so never reviewed until
 *  HR records one. The retention page's "Needs an exit date" list. */
export interface HrRetentionNeedsExitDateItem {
  userId: string;
  name: string;
  employeeCode: string | null;
  /** DELETED wins over INACTIVE. */
  status: "INACTIVE" | "DELETED";
  /** YYYY-MM-DD, or null. The exit day may not be before it. */
  joinDate: string | null;
}

export interface HrRetentionNeedsExitDate {
  /** By name, at most 500. */
  items: HrRetentionNeedsExitDateItem[];
  /** Everyone on the list (the queue's noExitDateCount), even past the 500 shown. */
  total: number;
}

/** Gap fix C2: HR records a former employee's last working day (YYYY-MM-DD, on or before today, not before the join date). */
export const hrRetentionExitDateSchema: z.ZodType<{ lastWorkingDate: string }> = hrStrictObject({
  lastWorkingDate: calendarDay("Enter the last working day as a real date.")
});

export interface HrRetentionExitDateResult {
  userId: string;
  lastWorkingDate: string;
}

export interface HrRetentionPreview {
  caseId: string;
  /** sha256 over the sorted ids of the due items; an erase must send it back (D10). */
  previewHash: string;
  dueNow: { category: string; label: string; count: number }[];
  keptUntil: { category: string; label: string; until: string; count: number }[];
  blockers: HrRetentionBlocker[];
  /** What HR should do first. None of them stops the erasure. */
  warnings: HrRetentionWarning[];
}
export type HrRetentionWarning = "INSURER_NOT_TOLD";
export const HR_RETENTION_WARNING_TEXT: Record<HrRetentionWarning, string> = {
  INSURER_NOT_TOLD: "An insurer has not been told yet that this person's benefits ended. Close the insurer file of the month first: after the erasure they are not in the next one."
};

/** D10: a hold is a reason CODE, never free text, and an optional end day. */
export const hrRetentionHoldSchema: z.ZodType<{ reason: HrRetentionHoldReason; until: string | null }> = hrStrictObject({
  reason: z.enum(hrRetentionHoldReasons, HOLD_REASON_MESSAGE),
  until: calendarDay(HOLD_UNTIL_MESSAGE).nullable().default(null)
});

const previewHash = z.string(PREVIEW_MESSAGE).regex(/^[0-9a-f]{64}$/, PREVIEW_MESSAGE);

/** D10: the RETENTION_ERASE request (a former employee). */
export const hrRetentionEraseRequestSchema: z.ZodType<{ previewHash: string; reason: string }> = hrStrictObject({
  previewHash,
  reason: requestReason
});

/** D10: the candidate erase (no checker): the preview hash and the typed confirmation. */
export const hrPreJoinerEraseSchema: z.ZodType<{ previewHash: string; confirm: "ERASE" }> = hrStrictObject({
  previewHash,
  confirm: z.literal("ERASE", CONFIRM_MESSAGE)
});

// ---------------------------------------------------------------------------------------------
// Download my data (D12): one object, rendered as JSON or as a PDF of the same sections.
// ---------------------------------------------------------------------------------------------

export const hrExportFormats = ["json", "pdf"] as const;
export type HrExportFormat = (typeof hrExportFormats)[number];
export type HrExportEdition = "self" | "hr";

export interface HrExportSection {
  key: string;
  title: string;
  rows: Record<string, string | number | boolean | null>[];
  note: string | null;
}

export interface HrSubjectExport {
  edition: HrExportEdition;
  /** ISO time. */
  generatedAt: string;
  sections: HrExportSection[];
}
