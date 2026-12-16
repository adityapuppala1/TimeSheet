/**
 * HRMS gap fix C5 (2026-12-16): an approved extension and a confirm could both land with nothing between them. After an
 * APPROVED PROBATION_EXTEND, confirming BEFORE the new end needs the extended FINAL review submitted: the final checkpoint of
 * the schedule in force (review-rules.ts#hrProbationSchedule: due on the new end, checkpointDays = days(joinDate, end)). The
 * old final, written for the end before the extension, does not count (the schedule matches rows by checkpointDays alone).
 * Otherwise 409 PROBATION_FINAL_REVIEW_REQUIRED, unless a holder of hr:approve confirms with an override and a reason
 * (probation.service.ts#confirmProbation records the reason on its hr.probation_confirmed row, a free-text key the erase
 * removes: audit-scrub.ts).
 *
 * WHEN IT APPLIES: People (HR) core and probation on (the caller's strict mode: reviews exist only then), unconfirmed, the end in
 * force later than the default (`extended`), an APPROVED PROBATION_EXTEND about the person, today (the server's day, plan 5 D15)
 * before that end, and a schedule with a final review (no join date, or a final past the checkpoint limit, has none to ask for).
 * On or after the end the rule is off: the probation has run its course, and the existing "no review" warning applies.
 *
 * PURE but for two plain reads through `db` (confirm passes its transaction client, under the subject's User lock; the person
 * view passes prisma). No import of probation.service.ts: the caller hands in probationState's result (the import cycle rule of
 * that file).
 */
import type { Prisma } from "@prisma/client";
import { AppError } from "../../middleware/error.js";
import { hrProbationSchedule } from "./review-rules.js";

export const PROBATION_FINAL_REVIEW_REQUIRED_CODE = "PROBATION_FINAL_REVIEW_REQUIRED";

export const probationFinalReviewRequired = () =>
  new AppError(409, "This probation was extended, so the final review is needed before confirming. Ask the reviewer to submit it, or confirm with an override and a reason.", {
    code: PROBATION_FINAL_REVIEW_REQUIRED_CODE
  });

export const probationOverrideForbidden = () =>
  new AppError(403, "Only someone who can approve HR requests can confirm without the final review.", { code: "PROBATION_OVERRIDE_FORBIDDEN" });

export interface FinalReviewGateInput {
  userId: string;
  joinDate: string | null;
  confirmed: boolean;
  /** probationState() on `today`. */
  state: { endDate: string | null; extended: boolean; settled: boolean };
  checkpoints: readonly number[];
  today: string;
}

/** Is the extended final review missing for a confirm today? See the header for every condition. */
export async function isFinalReviewMissing(db: Prisma.TransactionClient, input: FinalReviewGateInput): Promise<boolean> {
  const { state, today } = input;
  if (input.confirmed || !state.extended || state.endDate === null || today >= state.endDate) return false;
  const final = hrProbationSchedule({ joinDate: input.joinDate, endDate: state.endDate, confirmed: false, settled: state.settled }, input.checkpoints).find((r) => r.final);
  if (!final) return false;
  const approved = await db.hrChangeRequest.findFirst({ where: { kind: "PROBATION_EXTEND", status: "APPROVED", subjectUserId: input.userId }, select: { id: true } });
  if (!approved) return false;
  const submitted = await db.hrProbationReview.findFirst({
    where: { userId: input.userId, checkpointDays: final.checkpointDays, status: "SUBMITTED" },
    select: { id: true }
  });
  return submitted === null;
}
