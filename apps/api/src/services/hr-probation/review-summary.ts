/**
 * HRMS phase 5: the per-row extras of the 7.6 probation list when People (HR) core is on (plan 5 D17).
 *
 * Filled by Task 4 (Task 1 fixed the signature). Task 3's listProbation calls it (only with People (HR) core on).
 *
 * For each person: `pendingExtension` (one pendingProbationExtensionUserIds read for the whole list; its ids are
 * matched case-insensitively, as the collation does) and, only when the actor holds hr:view, `reviews` (one batched
 * read of SUBMITTED reviews, `userId IN`, NO free text selected: D4):
 *   - submitted: every submitted review of the person, history (an old final) included;
 *   - open / overdue: the D2 schedule's checkpoints on `today` with no submitted review, matched by checkpointDays
 *     alone (as the review views and the worker match them);
 *   - latest: the most recently submitted review's recommendation, rating and finality (in-app only, D4).
 * `reviews` is null for a caller without hr:view. On the caller's own row both are blanked (reviews null,
 * pendingExtension false): the subject never reads their own reviews (D4, final review B1).
 * People with no schedule (confirmed, settled, no dates) still get their pendingExtension.
 */
import { permissions, type HrProbationListExtras } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { getHrmsSettings } from "../hrms-settings.service.js";
import { pendingProbationExtensionUserIds, type ProbationActor } from "./probation-access.js";
import { hrProbationCheckpointState, hrProbationSchedule } from "./review-rules.js";

/** One row of the 7.6 list, as the list already computed it. Dates are YYYY-MM-DD. */
export interface ProbationListPerson {
  userId: string;
  joinDate: string | null;
  /** The end in force (probationState().endDate). */
  endDate: string | null;
  confirmed: boolean;
  /** probationState().settled: joined before probation was tracked. */
  settled: boolean;
}

type SubmittedRow = { userId: string; checkpointDays: number; final: boolean; rating: number | null; recommendation: "CONFIRM" | "EXTEND" | "TERMINATE" | null; submittedAt: Date | null };

const lower = (id: string) => id.toLowerCase();

/** The reviews summary of one person (D17), from their submitted rows (newest first) and their schedule on `today`. */
function reviewsOf(person: ProbationListPerson, rows: readonly SubmittedRow[], checkpoints: readonly number[], today: string): NonNullable<HrProbationListExtras["reviews"]> {
  const done = new Set(rows.map((r) => r.checkpointDays));
  const states = hrProbationSchedule(person, checkpoints).map((s) => hrProbationCheckpointState(s, today, done.has(s.checkpointDays)));
  const latest = rows.find((r): r is SubmittedRow & { rating: number; recommendation: NonNullable<SubmittedRow["recommendation"]> } => r.rating !== null && r.recommendation !== null);
  return {
    submitted: rows.length,
    open: states.filter((s) => s === "open").length,
    overdue: states.filter((s) => s === "overdue").length,
    latest: latest ? { recommendation: latest.recommendation, rating: latest.rating, final: latest.final } : null
  };
}

/** D17: the extras by userId (the ids as given), one entry per person given. `today` is the server's day (D15).
 *  A caller treats a missing entry as no extras (`hrms: null` on the row). */
export async function hrProbationListExtras(
  actor: ProbationActor,
  people: readonly ProbationListPerson[],
  today: string
): Promise<Map<string, HrProbationListExtras>> {
  const out = new Map<string, HrProbationListExtras>();
  if (people.length === 0) return out;
  const ids = people.map((p) => p.userId);
  const pending = new Set([...(await pendingProbationExtensionUserIds(ids))].map(lower));
  let byUser: Map<string, SubmittedRow[]> | null = null;
  let checkpoints: readonly number[] = [];
  if (actor.permissions.includes(permissions.HR_VIEW)) {
    checkpoints = (await getHrmsSettings()).probationReviewCheckpoints;
    const rows = await prisma.hrProbationReview.findMany({
      where: { userId: { in: ids }, status: "SUBMITTED" },
      // D4: never strengths or improvements here.
      select: { userId: true, checkpointDays: true, final: true, rating: true, recommendation: true, submittedAt: true },
      orderBy: [{ submittedAt: "desc" }, { dueOn: "desc" }]
    });
    byUser = new Map();
    for (const row of rows) byUser.set(lower(row.userId), [...(byUser.get(lower(row.userId)) ?? []), row]);
  }
  for (const person of people) {
    // Final review B1 (D4): the subject never reads their own reviews, hr:view or not, and is not told that an
    // extension request about them exists. Ids compare as the database does (case-insensitively).
    if (sameUserId(actor.id, person.userId)) {
      out.set(person.userId, { pendingExtension: false, reviews: null });
      continue;
    }
    const rows = byUser?.get(lower(person.userId)) ?? [];
    out.set(person.userId, {
      pendingExtension: pending.has(lower(person.userId)),
      reviews: byUser === null ? null : reviewsOf(person, rows, checkpoints, today)
    });
  }
  return out;
}
