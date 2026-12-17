/** Phase 5 probation helpers (pure). Dates are the server's days, shown in UTC; never the browser clock (D15). */
import { HR_PROBATION_RATING_LABELS, hrProbationReviewLabel, type HrProbationCheckpointState } from "@timesheet/shared";
import { hrExpiryDay } from "./hr-documents";

export type ProbationTone = "neutral" | "warning" | "danger" | "success" | "muted";

export function reviewDueText(r: { dueOn: string; state: HrProbationCheckpointState; daysToDue: number }): { text: string; tone: ProbationTone } {
  const day = hrExpiryDay(r.dueOn);
  if (r.state === "submitted") return { text: "Submitted", tone: "success" };
  if (r.state === "missed") return { text: `Missed (was due ${day})`, tone: "muted" };
  if (r.state === "overdue") return { text: `Was due ${day}`, tone: "danger" };
  if (r.state === "upcoming") return { text: `Due ${day}`, tone: "neutral" };
  const n = Math.max(0, r.daysToDue);
  let when = `in ${n} days`;
  if (n === 0) when = "today";
  else if (n === 1) when = "in 1 day";
  return { text: `Due ${day} (${when})`, tone: "warning" };
}

/** "30-day review" / "Final review". */
export function reviewTitle(checkpointDays: number, final: boolean): string {
  const label = hrProbationReviewLabel(checkpointDays, final);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export const ratingText = (rating: number): string => `${rating} - ${HR_PROBATION_RATING_LABELS[rating as 1] ?? ""}`.trim();

const FALLBACK = "Something went wrong. Try again.";
const MESSAGES: Record<string, string> = {
  PROBATION_FINAL_REVIEW_REQUIRED: "This probation was extended, so the final review is needed before confirming. Ask the reviewer to submit it. An HR approver can also confirm with a reason.",
  PROBATION_OVERRIDE_FORBIDDEN: "Only an HR approver can confirm without the final review.",
  HR_PERSON_NOT_FOUND: "This person isn't available.",
  HR_PROBATION_REVIEW_FORBIDDEN: "You can't review this person.",
  HR_PROBATION_SELF_REVIEW: "You can't review yourself.",
  HR_NOT_MAKER: "You can't decide a request you made.",
  HRMS_MODULE_OFF: "People (HR) is switched off, so you can't do that right now.",
  PROBATION_OFF: "Probation is switched off.",
  PROBATION_NOT_IN_PLAN: "Probation isn't part of your plan.",
  HR_PROBATION_REVIEW_EXISTS: "This review has already been sent.",
  PROBATION_ALREADY_CONFIRMED: "This person is already confirmed.",
  PROBATION_EXTENSION_PENDING: "An extension is waiting for approval. Reject or cancel it in HR approvals before confirming.",
  HR_REQUEST_PENDING: "An extension is already waiting for approval.",
  HR_NO_CHECKER: "No one is available to approve this request.",
  HR_REQUEST_BUSY: "Someone else is changing this right now. Try again in a few seconds.",
  HR_PROBATION_CHECKPOINT_INVALID: "This review is no longer on the schedule.",
  PROBATION_NO_JOIN_DATE: "This person has no joining date.",
  PROBATION_END_NOT_LATER: "The new end date must be after the current one.",
  PROBATION_END_TOO_FAR: "The new end date is too far ahead.",
  HR_PROBATION_INVALID: "Check the details and try again.",
  PROBATION_SELF_DECISION: "You can't confirm or extend your own probation. Ask another administrator.",
  PROBATION_FORBIDDEN: "Only administrators and HR can manage probation.",
  HR_REASON_INVALID: "Give a longer reason and try again."
};

/** The server's own fixed message for every probation code (Task 5's table), else its fixed fallback. A 4xx carrying a
 *  code this table doesn't know still shows the server's message (its texts are fixed, never echoed input), which
 *  beats a generic "Something went wrong"; a 5xx never does. */
export function probationServerMessage(error: unknown): string {
  const r = (error as { response?: { status?: number; data?: { code?: unknown; message?: unknown } } } | null)?.response;
  if (r?.status === 429) return "Too many changes in a minute. Wait a moment, then try again.";
  const code = r?.data?.code;
  const message = r?.data?.message;
  const text = typeof message === "string" && message.trim() !== "" ? message : null;
  if (typeof code !== "string") return FALLBACK;
  const known = Object.hasOwn(MESSAGES, code);
  const clientError = typeof r?.status === "number" && r.status >= 400 && r.status < 500;
  if (text !== null && (known || clientError)) return text;
  return known ? MESSAGES[code] : FALLBACK;
}
