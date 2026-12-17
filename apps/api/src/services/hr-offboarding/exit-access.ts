/**
 * HRMS phase 6: who sees an exit, the notice in force, the one-open-exit key, and the exit-creating requests
 * (spec 3.8; plan 6 D2, D3, D5, D7).
 *
 * THE SEAM the parallel phase 6 tasks build against (Task 1, real): the exit service and routes (Task 2), the
 * five handlers (Task 3), deactivation (Task 4) and retention (Task 5) import from here. The signatures are final.
 *
 *   - hrExitNoticeDays (D3, pure): the profile's own notice period, else the workspace rule for the person's
 *     employment type, else null (no rule). An override of 0 is a rule (no notice), not "no override".
 *   - hrExitAudience (D5, pure): "subject" for the person themselves, WHATEVER their keys (nobody reads their own
 *     exit as HR); "hr" for an hr:view holder; "manager" for the subject's CURRENT manager while that manager is an
 *     active human; null for anyone else (a peer, a former manager, an ADMIN without hr:*), who gets the 404.
 *     A manager who also holds hr:view reads as HR (more, never less).
 *   - hrExitOpenKey (D2): "exit:<userId>" while SUBMITTED or ACCEPTED (the S7 nullable unique pattern), or
 *     "sha256:<hex>" of it past VARCHAR(191) (the checklist open-key rule).
 *   - pendingExitCreatingRequest (D7): the kind of a PENDING, unexpired EXIT_INITIATE / PROBATION_TERMINATE
 *     request about the person, or null. Read through the caller's transaction client under the engine's locks.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  HR_EXIT_DAY_MESSAGE,
  HR_EXIT_SUBMITTED_ON_MESSAGE,
  hrExitLastDayInWindow,
  hrExitSubmittedOnInWindow,
  permissions,
  type EmploymentTypeKey,
  type HrChangeKind
} from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { sameUserId } from "../hr-change/eligibility.js";
import type { HrActor } from "../hr-change/registry.js";

/** The audit entity of every exit row (D15). */
export const HR_EXIT_ENTITY = "HrExit";

/** The same 404 for "no such exit" and "not yours to see" (D5). */
export const hrExitNotFound = (): AppError => new AppError(404, "Exit not found.", { code: "HR_EXIT_NOT_FOUND" });

/** HrExit.openKey is VARCHAR(191). */
const OPEN_KEY_MAX = 191;

/** D2: the one-open-exit key, "exit:<userId>", or "sha256:<hex>" of it when longer than 191 characters. */
export function hrExitOpenKey(userId: string): string {
  const plain = `exit:${userId}`;
  if (plain.length <= OPEN_KEY_MAX) return plain;
  return `sha256:${createHash("sha256").update(plain, "utf8").digest("hex")}`;
}

/** D3, pure: profile override ?? policy by employment type ?? null. A prototype key ("toString") is never a rule. */
export function hrExitNoticeDays(
  profileOverride: number | null,
  byType: Partial<Record<EmploymentTypeKey, number>>,
  employmentType: string | null
): number | null {
  if (typeof profileOverride === "number" && Number.isInteger(profileOverride) && profileOverride >= 0) return profileOverride;
  if (employmentType === null || !Object.hasOwn(byType, employmentType)) return null;
  const days = (byType as Record<string, unknown>)[employmentType];
  return typeof days === "number" && Number.isInteger(days) && days >= 0 ? days : null;
}

/** D5: what this actor may see of this exit ("hr" | "manager" | "subject" | null). Owner never gets "hr" for their own exit. */
export function hrExitAudience(
  actor: Pick<HrActor, "id" | "permissions">,
  exit: { userId: string },
  subject: { managerId: string | null; managerActive: boolean }
): "hr" | "manager" | "subject" | null {
  if (sameUserId(actor.id, exit.userId)) return "subject";
  if (actor.permissions.includes(permissions.HR_VIEW)) return "hr";
  if (subject.managerId !== null && subject.managerActive && sameUserId(actor.id, subject.managerId)) return "manager";
  return null;
}

/**
 * D3 (Task 1 review SF2): a last working day (proposed, accepted, waived or changed) from the server's `today` to a year
 * ahead, else 422 HR_EXIT_DAY_INVALID with the fixed shared message. Every caller uses it: resign, record, accept (Task 2)
 * and the handlers (Task 3). `today` is the server zone's day (D17).
 */
export function assertHrExitLastDay(day: string, today: string): void {
  if (!hrExitLastDayInWindow(day, today)) throw new AppError(422, HR_EXIT_DAY_MESSAGE, { code: "HR_EXIT_DAY_INVALID" });
}

/** D3: the day HR says a resignation was handed in, up to 30 days before `today`, else 422 HR_EXIT_DAY_INVALID (fixed text). */
export function assertHrExitSubmittedOn(day: string, today: string): void {
  if (!hrExitSubmittedOnInWindow(day, today)) throw new AppError(422, HR_EXIT_SUBMITTED_ON_MESSAGE, { code: "HR_EXIT_DAY_INVALID" });
}

/** The exit-creating kinds whose pending request blocks another (D7). */
export const HR_EXIT_CREATING_KINDS: readonly HrChangeKind[] = Object.freeze(["EXIT_INITIATE", "PROBATION_TERMINATE"] as const);

/** Pending, unexpired requests of those kinds about userId, through db (D7; pass `prisma` outside a transaction): the
 *  oldest one's kind, or null. */
export async function pendingExitCreatingRequest(db: Prisma.TransactionClient, userId: string, now: Date = new Date()): Promise<HrChangeKind | null> {
  const row = await db.hrChangeRequest.findFirst({
    where: { kind: { in: [...HR_EXIT_CREATING_KINDS] }, status: "PENDING", expiresAt: { gt: now }, subjectUserId: userId },
    orderBy: { createdAt: "asc" },
    select: { kind: true }
  });
  return row?.kind ?? null;
}
