/**
 * HRMS phase 5: the probation review SCHEDULE and its states (spec 3.7; plan 5 D2, D15). PURE: no Prisma, no
 * clock. Dates are YYYY-MM-DD calendar days; "today" is the SERVER zone's day, passed in by the caller.
 *
 * NOTHING SCHEDULES REVIEWS IN THE DATABASE. The schedule is a function of the join date, the end of probation in
 * force (probationState().endDate) and the configured checkpoints (HrmsSettings.probationReviewCheckpoints):
 *   - no join date, no end date, an end on or before the join date, confirmed, or settled: no schedule;
 *   - INTERIM reviews: every configured checkpoint EXCEPT the last, due joinDate + n days, kept only when due
 *     before endDate - HR_PROBATION_REVIEW_LEAD_DAYS (one falling within a week of the end merges into the final);
 *   - the FINAL review: always one, due on endDate, checkpointDays = days(joinDate, endDate). So the last
 *     configured checkpoint means "the final review, at the end of probation", whatever the probation's length,
 *     and an extension moves it (the old final, once submitted, stays as history: the review service lists it);
 *   - no checkpoint beyond HR_PROBATION_CHECKPOINT_MAX_DAYS (the submit schema's limit): such a review could never
 *     be submitted, so it is never shown as due or reminded.
 *
 * STATES, on today: upcoming before dueOn - 7; open from dueOn - 7 to dueOn; overdue after dueOn; missed for an
 * INTERIM review more than HR_PROBATION_REVIEW_STALE_DAYS overdue (off the manager's card, never reminded; the
 * final review never goes missed); submitted wins over all of them.
 */
import {
  HR_PROBATION_CHECKPOINT_MAX_DAYS,
  HR_PROBATION_REVIEW_LEAD_DAYS,
  HR_PROBATION_REVIEW_STALE_DAYS,
  type HrProbationCheckpointState
} from "@timesheet/shared";

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** A YYYY-MM-DD as UTC midnight milliseconds. */
const atDay = (day: string) => Date.parse(`${day}T00:00:00.000Z`);
/** day + n calendar days. */
export const addProbationDays = (day: string, n: number) => new Date(atDay(day) + n * DAY_MS).toISOString().slice(0, 10);

export interface HrProbationScheduledReview {
  /** Days from joinDate to dueOn. The final review's is days(joinDate, endDate). */
  checkpointDays: number;
  /** YYYY-MM-DD. */
  dueOn: string;
  final: boolean;
}

/** Whole days from today to dueOn (negative when past). */
export function hrProbationDaysToDue(dueOn: string, today: string): number {
  return Math.round((atDay(dueOn) - atDay(today)) / DAY_MS);
}

/** D2. [] when no joinDate, no endDate, endDate <= joinDate, confirmed or settled. Interims (all but the last
 *  checkpoint) kept only when dueOn < endDate - LEAD; then one final at endDate. Sorted by dueOn. */
export function hrProbationSchedule(
  input: { joinDate: string | null; endDate: string | null; confirmed: boolean; settled: boolean },
  checkpoints: readonly number[]
): HrProbationScheduledReview[] {
  const { joinDate, endDate } = input;
  if (joinDate === null || endDate === null || endDate <= joinDate || input.confirmed || input.settled) return [];
  // The settings keep them strictly increasing whole numbers; sorted and de-duplicated here all the same.
  const sorted = [...new Set(checkpoints.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  const mergeFrom = addProbationDays(endDate, -HR_PROBATION_REVIEW_LEAD_DAYS);
  const interims = sorted
    .slice(0, -1)
    .map((n) => ({ checkpointDays: n, dueOn: addProbationDays(joinDate, n), final: false }))
    .filter((r) => r.dueOn < mergeFrom);
  const final = { checkpointDays: hrProbationDaysToDue(endDate, joinDate), dueOn: endDate, final: true };
  // A checkpoint the submit schema cannot name (an explicit end date long after an old join date) is not scheduled:
  // it would show as overdue and be reminded while every submit for it is refused.
  return [...interims, final].filter((r) => r.checkpointDays <= HR_PROBATION_CHECKPOINT_MAX_DAYS);
}

/** D2 on the server's today. submitted wins; "missed" only for a non-final review more than STALE days past due. */
export function hrProbationCheckpointState(review: { dueOn: string; final: boolean }, today: string, submitted: boolean): HrProbationCheckpointState {
  if (submitted) return "submitted";
  const daysToDue = hrProbationDaysToDue(review.dueOn, today);
  if (daysToDue > HR_PROBATION_REVIEW_LEAD_DAYS) return "upcoming";
  if (daysToDue >= 0) return "open";
  if (!review.final && -daysToDue > HR_PROBATION_REVIEW_STALE_DAYS) return "missed";
  return "overdue";
}

/** "1 Apr 2027" (d MMM yyyy) for a YYYY-MM-DD: the date in a notice (D11). */
export function hrProbationDayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
