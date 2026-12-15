/**
 * HRMS phase 5: who manages probation, when the phase 5 additions apply, and which people have an
 * extension waiting (spec 3.7, C5, C12; plan 5 D1, D5, D8, D17).
 *
 * THE SEAM the parallel phase 5 tasks build against (Task 1, real): probation.service.ts (Task 3), the
 * review service and worker (Task 4) and the routes (Task 5) import from here. The signatures are final.
 *
 *   - mayManageProbation (D5): SUPER_ADMIN and ADMIN by role, "as today" (C5); everyone else only through the
 *     hr:manage KEY, never a role name. HR and HR_ADMIN qualify by their key.
 *   - probationNeedsRequest (D1): People (HR) core enabled AND probation on. The phase 5 additions (reviews,
 *     the extension request, the C12 refusals) apply only then. It reads the control plane: call it before any
 *     transaction, never under a row lock.
 *   - pendingProbationExtensionUserIds (D8, D17): the people among a list with a PENDING, unexpired
 *     PROBATION_EXTEND request. One query. Confirm reads it through its transaction client, under the
 *     subject's lock; the list and the person view read it plainly.
 *   - pendingProbationDecisionUserIds (plan 6 D7, Task 3): the same over PROBATION_EXTEND AND PROBATION_TERMINATE, the
 *     two decisions that block a confirm.
 *   - hasOpenHrExit (plan 6 D7, D8): has the person a SUBMITTED or ACCEPTED exit? Someone on their way out is never confirmed
 *     or extended, whatever the module switches say (an accepted exit outlives a switch-off, D1). Here, beside the other
 *     probation reads, so the probation files need nothing from services/hr-offboarding/ but the 409 itself.
 */
import type { Prisma } from "@prisma/client";
import { permissions } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { isProbationOn } from "../probation.service.js";

/** The acting user, as req.user carries it: `{ id, role, permissions }`. */
export interface ProbationActor {
  id: string;
  role: string;
  permissions: readonly string[];
}

/** D5: SUPER_ADMIN and ADMIN (by role, as today: C5), or a holder of hr:manage (by key). */
export function mayManageProbation(actor: Pick<ProbationActor, "role" | "permissions">): boolean {
  return actor.role === "SUPER_ADMIN" || actor.role === "ADMIN" || actor.permissions.includes(permissions.HR_MANAGE);
}

/** D1: isHrmsModuleOn("core") && isProbationOn(). Core is read first, so with People (HR) off the probation
 *  settings are not read at all. Control plane: never inside a transaction. A control-plane error propagates
 *  (never read as "off", which would reopen the C12 bypasses). */
export async function probationNeedsRequest(): Promise<boolean> {
  if (!(await isHrmsModuleOn("core"))) return false;
  return isProbationOn();
}

/**
 * The subjects among `userIds` with a PENDING, unexpired (expiresAt after `now`) PROBATION_EXTEND request
 * (D8, D17). One query; none at all for an empty list. `db` defaults to the tenant's prisma; confirm passes
 * its transaction client. The set holds the ids as the requests store them (canonical User ids, as the
 * engine writes them): callers look up the ids they read from User rows.
 */
export async function pendingProbationExtensionUserIds(
  userIds: readonly string[],
  db: Prisma.TransactionClient = prisma,
  now: Date = new Date()
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db.hrChangeRequest.findMany({
    where: { kind: "PROBATION_EXTEND", status: "PENDING", expiresAt: { gt: now }, subjectUserId: { in: [...new Set(userIds)] } },
    select: { subjectUserId: true }
  });
  return new Set(rows.map((r) => r.subjectUserId));
}

/** The probation decisions a confirm waits on (plan 6 D7). */
const PROBATION_DECISION_KINDS = ["PROBATION_EXTEND", "PROBATION_TERMINATE"] as const;

/**
 * The subjects among `userIds` with a PENDING, unexpired PROBATION_EXTEND or PROBATION_TERMINATE request (plan 6 D7). One query;
 * none at all for an empty list. The same `db` and id rules as pendingProbationExtensionUserIds.
 */
export async function pendingProbationDecisionUserIds(
  userIds: readonly string[],
  db: Prisma.TransactionClient = prisma,
  now: Date = new Date()
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db.hrChangeRequest.findMany({
    where: { kind: { in: [...PROBATION_DECISION_KINDS] }, status: "PENDING", expiresAt: { gt: now }, subjectUserId: { in: [...new Set(userIds)] } },
    select: { subjectUserId: true }
  });
  return new Set(rows.map((r) => r.subjectUserId));
}

/** Plan 6 D7, D8: a SUBMITTED or ACCEPTED exit for this person, read plainly through `db` (confirm passes its transaction client,
 *  under the subject's lock). Not gated on any switch. */
export async function hasOpenHrExit(userId: string, db: Prisma.TransactionClient = prisma): Promise<boolean> {
  const open = await db.hrExit.findFirst({ where: { userId, status: { in: ["SUBMITTED", "ACCEPTED"] } }, select: { id: true } });
  return open !== null;
}
