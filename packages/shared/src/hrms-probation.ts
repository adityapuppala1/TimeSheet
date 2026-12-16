/**
 * HRMS phase 5: the probation review and extension contract (spec 3.7, G6, C5; plan 5 D2-D6, D15, D17).
 *
 * A PROBATION REVIEW is the person's manager's written review at one checkpoint (30/60/90 days by
 * default, `HrmsSettings.probationReviewCheckpoints`) and at the end of probation: a rating from 1 to 5,
 * what went well, what needs to improve, and a recommendation (confirm, extend or end employment). The
 * recommendation is ADVISORY: HR decides (D3).
 *
 * An EXTENSION, with People (HR) on, is a PROBATION_EXTEND change request that an hr:approve holder
 * approves (D6). Its body is the new end date and the reason the checker reads.
 *
 * The recommendations, rating labels, limits, the zod schemas both the web (before sending) and the API
 * (again, after `validate()`, which discards its parse) validate with, and the views the /api/hr/probation
 * routes serve.
 *
 * HR FREE TEXT (D4): a review's strengths and improvements, and an extension's reason, appear in the review
 * views and HR approvals only, never in an audit row, a log line, a notice, an email or an AI prompt. Every
 * refusal message here is FIXED text that never quotes the input.
 *
 * "Today" (a review's state, `daysToDue`) is the SERVER's day (D15), computed by the API, never here: the web
 * never reads the browser clock for due dates.
 *
 * Type-only import from ./hrms.js; the strict-object helper from ./hrms-documents.js and the hidden
 * formatting rule from ./hrms-policies.js (sibling modules; index.ts re-exports all of them).
 */
import { z } from "zod";
import type { HrPersonRef } from "./hrms.js";
import { hrStrictObject } from "./hrms-documents.js";
import { HR_HIDDEN_CHARACTERS_MESSAGE, hasHiddenFormatting } from "./hrms-policies.js";

/** D3, in the order of the MySQL ENUM (and the Prisma enum HrProbationRecommendation). */
export const hrProbationRecommendations = ["CONFIRM", "EXTEND", "TERMINATE"] as const;
export type HrProbationRecommendation = (typeof hrProbationRecommendations)[number];
export const HR_PROBATION_RECOMMENDATION_LABELS: Record<HrProbationRecommendation, string> = {
  CONFIRM: "Confirm their employment",
  EXTEND: "Extend the probation",
  TERMINATE: "End their employment"
};

/** D17: the 1-5 rating's labels. */
export const HR_PROBATION_RATING_LABELS: Record<1 | 2 | 3 | 4 | 5, string> = {
  1: "Well below expectations",
  2: "Below expectations",
  3: "Meets expectations",
  4: "Above expectations",
  5: "Well above expectations"
};

/** The 7.6 probation status (apps/api probation.service.ts `ProbationStatus`), as the person view carries it. */
export type HrProbationStatus = "CONFIRMED" | "ON_PROBATION" | "DUE" | "OVERDUE" | "UNKNOWN";

/** D2: a review opens this many days before it is due; an interim review that would fall within this many
 *  days of the end of probation merges into the final one. */
export const HR_PROBATION_REVIEW_LEAD_DAYS = 7;
/** D2: an INTERIM review more than this many days overdue is "missed": off the manager's card, never reminded. */
export const HR_PROBATION_REVIEW_STALE_DAYS = 30;
/** D3: strengths and improvements, each, after trimming. */
export const HR_PROBATION_REVIEW_TEXT_MAX = 2000;
/** D3: a checkpoint is a whole number of days after joining, 1 to this. */
export const HR_PROBATION_CHECKPOINT_MAX_DAYS = 3650;
/** D6: an extension's end date is at most this many days after the server's today (the API checks it). */
export const HR_PROBATION_EXTEND_MAX_DAYS = 366;
/** D6: an extension's reason, after trimming: the HR change engine's reason limits. */
export const HR_PROBATION_REASON_MIN = 3;
export const HR_PROBATION_REASON_MAX = 500;

/** "30-day review", or "final review" when final (D11, D17). Lower case: it reads inside a sentence
 *  ("Asha's 30-day review is due"); a heading capitalises it. */
export function hrProbationReviewLabel(checkpointDays: number, final: boolean): string {
  return final ? "final review" : `${checkpointDays}-day review`;
}

const CHECKPOINT_MESSAGE = "Choose a review from the list.";
const RATING_MESSAGE = "Choose a rating from 1 to 5.";
const RECOMMENDATION_MESSAGE = "Choose a recommendation.";
const TEXT_MESSAGE = `Keep this to ${HR_PROBATION_REVIEW_TEXT_MAX} characters or fewer.`;
const IMPROVEMENTS_MESSAGE = "Say what needs to improve.";
const DATE_MESSAGE = "Enter a real date.";
const REASON_MESSAGE = `Give a reason of ${HR_PROBATION_REASON_MIN} to ${HR_PROBATION_REASON_MAX} characters.`;

const noHidden = (text: string) => !hasHiddenFormatting(text);

/** A whole number min..max, from a number only (no z.coerce: "3" is refused). One fixed message. */
const wholeNumber = (min: number, max: number, message: string) => z.number(message).int(message).min(min, message).max(max, message);

/** Trimmed; blank (after trimming) is null, never ""; at most 2000; no hidden formatting; absent is null. */
const reviewText = z
  .string(TEXT_MESSAGE)
  .trim()
  .max(HR_PROBATION_REVIEW_TEXT_MAX, TEXT_MESSAGE)
  .refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE)
  .transform((s) => (s === "" ? null : s))
  .nullable()
  .default(null);

const isRealDay = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** YYYY-MM-DD, a real calendar day. One check, so a refused date carries exactly one (fixed) message.
 *  The D6 window (after the current end, at most 366 days ahead) is the API's (the server's day, D15). */
const calendarDay = z
  .string(DATE_MESSAGE)
  .refine((s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && isRealDay(s) && s >= "1900-01-01" && s <= "2100-12-31", DATE_MESSAGE);

export interface HrProbationReviewInput {
  /** The checkpoint being reviewed: days from joinDate to its due date (the final review's is days(joinDate, endDate)). */
  checkpointDays: number;
  /** 1-5 (HR_PROBATION_RATING_LABELS). */
  rating: number;
  recommendation: HrProbationRecommendation;
  strengths: string | null;
  /** Required for EXTEND and TERMINATE (D3): a negative recommendation must be explained. */
  improvements: string | null;
}

/** D3. Strict; ints from numbers (no coerce); text trimmed, "" -> null, at most 2000; improvements required for
 *  EXTEND and TERMINATE (the issue sits on `improvements`). */
export const hrProbationReviewSubmitSchema: z.ZodType<HrProbationReviewInput> = hrStrictObject({
  checkpointDays: wholeNumber(1, HR_PROBATION_CHECKPOINT_MAX_DAYS, CHECKPOINT_MESSAGE),
  rating: wholeNumber(1, 5, RATING_MESSAGE),
  recommendation: z.enum(hrProbationRecommendations, RECOMMENDATION_MESSAGE),
  strengths: reviewText,
  improvements: reviewText
}).superRefine((value, ctx) => {
  if ((value.recommendation === "EXTEND" || value.recommendation === "TERMINATE") && value.improvements === null) {
    ctx.addIssue({ code: "custom", message: IMPROVEMENTS_MESSAGE, path: ["improvements"] });
  }
});

export interface HrProbationExtensionInput {
  /** YYYY-MM-DD: the new end of probation. */
  endDate: string;
  /** For the checker (HR approvals). Never shown to the person, never mailed (D4, D11). */
  reason: string;
}

/** D6. Strict; endDate YYYY-MM-DD and a real day; reason trimmed, 3-500, no hidden formatting. */
export const hrProbationExtensionRequestSchema: z.ZodType<HrProbationExtensionInput> = hrStrictObject({
  endDate: calendarDay,
  reason: z
    .string(REASON_MESSAGE)
    .trim()
    .min(HR_PROBATION_REASON_MIN, REASON_MESSAGE)
    .max(HR_PROBATION_REASON_MAX, REASON_MESSAGE)
    .refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE)
});

// ---------------------------------------------------------------------------------------------
// Views. Server-computed state and daysToDue (D15). Dates are YYYY-MM-DD; times ISO.
// ---------------------------------------------------------------------------------------------

/** D2, on the server's today: upcoming before dueOn - 7; open from dueOn - 7 to dueOn; overdue after dueOn;
 *  missed: an INTERIM review more than 30 days overdue (never the final one while unconfirmed); submitted. */
export type HrProbationCheckpointState = "upcoming" | "open" | "overdue" | "missed" | "submitted";

/** A submitted review, in full. hr:view holders and the person's CURRENT manager only (D4). */
export interface HrProbationReviewView {
  id: string;
  checkpointDays: number;
  /** YYYY-MM-DD. */
  dueOn: string;
  final: boolean;
  rating: number;
  recommendation: HrProbationRecommendation;
  strengths: string | null;
  improvements: string | null;
  reviewer: HrPersonRef | null;
  /** ISO time. */
  submittedAt: string;
}

/** One scheduled checkpoint, or a submitted review whose checkpoint left the schedule (state "submitted"). */
export interface HrProbationCheckpointView {
  checkpointDays: number;
  /** YYYY-MM-DD. */
  dueOn: string;
  final: boolean;
  state: HrProbationCheckpointState;
  /** Whole days from the server's today to dueOn; negative when overdue. */
  daysToDue: number;
  review: HrProbationReviewView | null;
}

export interface HrProbationPersonView {
  subject: HrPersonRef;
  manager: HrPersonRef | null;
  /** YYYY-MM-DD. */
  joinDate: string | null;
  /** The end in force (YYYY-MM-DD). */
  endDate: string | null;
  extended: boolean;
  status: HrProbationStatus;
  /** By dueOn. */
  checkpoints: HrProbationCheckpointView[];
  pendingExtension: boolean;
  /** Gap fix C5: after an approved extension, before the new end, the extended final review is not submitted yet, so a confirm
   *  is refused (409 PROBATION_FINAL_REVIEW_REQUIRED) unless it carries an override reason. */
  finalReviewRequired: boolean;
  /** Gap fix C5: the caller may confirm with `overrideReason` (hr:approve). False when no override is needed. */
  canOverrideFinalReview: boolean;
  can: { submit: boolean; requestExtension: boolean; confirm: boolean };
}

/** A row of the manager's My team > Probation reviews card: a review that is open or overdue (never missed). */
export interface HrMyProbationReviewItem {
  subject: HrPersonRef;
  checkpointDays: number;
  /** YYYY-MM-DD. */
  dueOn: string;
  final: boolean;
  state: "open" | "overdue";
  daysToDue: number;
  /** YYYY-MM-DD. */
  endDate: string;
}

export interface HrMyProbationReviews {
  items: HrMyProbationReviewItem[];
}

/** Per row of the 7.6 list when People (HR) core is on (D17). reviews is null for a caller without hr:view. */
export interface HrProbationListExtras {
  pendingExtension: boolean;
  reviews: {
    submitted: number;
    open: number;
    overdue: number;
    latest: { recommendation: HrProbationRecommendation; rating: number; final: boolean } | null;
  } | null;
}
