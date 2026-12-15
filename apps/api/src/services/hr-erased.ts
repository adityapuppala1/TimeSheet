/**
 * HRMS phase 6, D20 (the retention erase is final): once the retention erase has run on a person, nothing brings them back.
 *
 *   - A former employee whose HR data was erased (an HrRetentionCase about them with lastErasedAt set) is never reactivated:
 *     the user PATCH, the bulk ACTIVATE and the SCIM reactivate refuse with 409 HR_PERSON_ERASED, checked under the User row
 *     lock each path already takes (the erase's apply holds the same row, so the two serialise). An import never changes an
 *     existing person's status, so it needs no check.
 *   - An erased candidate (HrPreJoiner.erasedAt set) is read-only: edit, accept, withdraw, conversion, document upload, verify
 *     and reject refuse with the same code, checked under the pre-joiner row lock (pre-joiner-lock.ts#assertHrPreJoinerNotErased and its hrCandidateErased: that file is a
 *     leaf, so it keeps its own copy of the error).
 *
 * Plain reads under the caller's locks; the messages name nobody. Kept out of services/hr-retention/ so the user, SCIM and
 * pre-joiner paths depend on one small file, not on the anonymiser.
 */
import type { Prisma } from "@prisma/client";
import { AppError } from "../middleware/error.js";

export const HR_PERSON_ERASED_CODE = "HR_PERSON_ERASED";
export const HR_PERSON_ERASED_MESSAGE = "This person's HR data was erased under the retention policy, so the account can't be reactivated.";

export const hrPersonErased = () => new AppError(409, HR_PERSON_ERASED_MESSAGE, { code: HR_PERSON_ERASED_CODE });

/** Has the retention erase run on this user (any case about them with lastErasedAt set)? Read through `db`, under its lock. */
export async function isHrUserErased(db: Prisma.TransactionClient, userId: string): Promise<boolean> {
  const row = await db.hrRetentionCase.findFirst({ where: { subjectUserId: userId, lastErasedAt: { not: null } }, select: { id: true } });
  return row !== null;
}

/** Refuses a reactivation (to ACTIVE from anything else) of an erased user. Call under the user's row lock. */
export async function assertNotReactivatingErased(db: Prisma.TransactionClient, userId: string, currentStatus: string, nextStatus: string | undefined): Promise<void> {
  if (nextStatus !== "ACTIVE" || currentStatus === "ACTIVE") return;
  if (await isHrUserErased(db, userId)) throw hrPersonErased();
}
