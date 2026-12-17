/**
 * HRMS phase 4b: the pre-joiner LEAF module (plan 4b D3, D4, D13): the one pre-joiner lock helper, the row select, the audit
 * entity and the fixed refusals every pre-joiner path shares.
 *
 * WHY A LEAF. The pre-joiner service imports the checklist engine's pre-joiner hooks (services/hr-checklists/
 * pre-joiner-subject.ts), and those hooks (Task 4), the document actions (Task 5) and conversion (Task 6) need the lock. Kept
 * here, with no import of any other pre-joiner or checklist module, the lock never closes an import cycle. Keep it that way:
 * this file imports only @prisma/client types, @timesheet/shared and the error class.
 *
 * Every refusal is fixed text with a stable code that never quotes input (D2): never a name, an email, a phone, a date or an id.
 */
import type { Prisma } from "@prisma/client";
import { AppError } from "../../middleware/error.js";

/** The audit entity of every hr.pre_joiner_* row (entityId = the pre-joiner id, D15). */
export const HR_PRE_JOINER_ENTITY = "HrPreJoiner";

/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;

/* ------------------------------------------------------------------ *
 * Errors (one text per code, whichever path answers it)
 * ------------------------------------------------------------------ */

/** 404: an unknown id, or one the caller may not see (D4). */
export const hrPreJoinerNotFound = () => new AppError(404, "Joiner not found.", { code: "HR_PRE_JOINER_NOT_FOUND" });
/** 403: a write without hr:manage AND hr:view (D4). */
export const hrPreJoinerForbidden = () => new AppError(403, "You can't change joiners.", { code: "HR_PRE_JOINER_FORBIDDEN" });
/** 409: a write on a JOINED or WITHDRAWN pre-joiner, other than the one repeat (D3). */
/** Plan 6 D20: an erased candidate is read-only (409 HR_PERSON_ERASED). Call on the row read under lockHrPreJoiner. */
export function assertHrPreJoinerNotErased(row: { erasedAt?: Date | null }): void {
  if (row.erasedAt) throw hrCandidateErased();
}
/** 409 HR_PERSON_ERASED for a candidate (plan 6 D20; the user-side twin is services/hr-erased.ts, not imported: this file is a leaf). */
export const hrCandidateErased = () =>
  new AppError(409, "This candidate's details were erased under the retention policy, so the record can't be changed.", { code: "HR_PERSON_ERASED" });
export const hrPreJoinerClosed = () => new AppError(409, "This joiner has already joined or withdrawn.", { code: "HR_PRE_JOINER_CLOSED" });
/** 409: the status under the lock is not the one the caller read before its transaction (D3). */
export const hrPreJoinerChanged = () => new AppError(409, "This joiner changed. Reload and try again.", { code: "HR_PRE_JOINER_CHANGED" });
/** 422: the manager is not an active human (D1, D8). */
export const hrPreJoinerManagerInvalid = () => new AppError(422, "Choose an active person as the manager.", { code: "HR_PRE_JOINER_MANAGER_INVALID" });
/** 422: the site is not an AttendanceSite (D1, D8). */
export const hrPreJoinerSiteInvalid = () => new AppError(422, "Choose a site from the list.", { code: "HR_PRE_JOINER_SITE_INVALID" });
/** 422: the pre-joiner already has a joining checklist, OPEN or DONE (never two per person): a conversion templateId (D8), or HR's
 *  start while a DONE run waits to move at conversion (D10). */
export const hrPreJoinerHasChecklist = () => new AppError(422, "This joiner already has a joining checklist.", { code: "HR_PRE_JOINER_HAS_CHECKLIST" });
/** 409: lock contention, or a unique collision no write owns (D13). */
export const hrPreJoinerBusy = () => new AppError(409, "Someone else is changing this joiner. Try again.", { code: "HR_REQUEST_BUSY" });

/* ------------------------------------------------------------------ *
 * The row and the lock
 * ------------------------------------------------------------------ */

/** What every pre-joiner read selects: never the personal email or the phone (D2). */
export const HR_PRE_JOINER_SELECT = {
  id: true,
  name: true,
  status: true,
  plannedJoinDate: true,
  designation: true,
  department: true,
  managerId: true,
  siteId: true,
  employmentType: true,
  userId: true,
  acceptedAt: true,
  joinedAt: true,
  withdrawnAt: true,
  withdrawReason: true,
  createdAt: true,
  erasedAt: true
} as const satisfies Prisma.HrPreJoinerSelect;

export type HrPreJoinerRow = Prisma.HrPreJoinerGetPayload<{ select: typeof HR_PRE_JOINER_SELECT }>;

/**
 * The pre-joiner row FOR UPDATE (or LOCK IN SHARE MODE with mode "share"), then re-read under it; unknown -> 404
 * HR_PRE_JOINER_NOT_FOUND. The one lock helper Tasks 3-6 use (D13: the pre-joiner row comes FIRST). The row never carries the
 * personal email or the phone (D2).
 */
export async function lockHrPreJoiner(tx: Prisma.TransactionClient, preJoinerId: string, mode: "update" | "share"): Promise<HrPreJoinerRow> {
  if (!validId(preJoinerId)) throw hrPreJoinerNotFound();
  if (mode === "update") await tx.$queryRaw`SELECT id FROM \`HrPreJoiner\` WHERE id = ${preJoinerId} FOR UPDATE`;
  else await tx.$queryRaw`SELECT id FROM \`HrPreJoiner\` WHERE id = ${preJoinerId} LOCK IN SHARE MODE`;
  const row = await tx.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: HR_PRE_JOINER_SELECT });
  if (!row) throw hrPreJoinerNotFound();
  return row;
}
