/**
 * HRMS phase 6: the candidate erase (spec section 7, the 4b TODO: "a dedicated retention purge"; plan 6 D10, D11, D14).
 *
 * ONE PERSON, NO CHECKER. The maker-checker engine's subject is a User and a candidate never was one, so this path asks
 * for more of the one person instead: hr:config AND hr:approve (403 HR_RETENTION_FORBIDDEN), the hash of the preview
 * they saw, and the typed confirmation "ERASE" (hrPreJoinerEraseSchema, 422 HR_RETENTION_INVALID). Core must be on.
 * Only a PRE_JOINER case (409 HR_RETENTION_WRONG_SUBJECT for a former employee: that is a RETENTION_ERASE request).
 *
 * LOCKS (D14, 4b D13: the pre-joiner first): HrPreJoiner FOR UPDATE -> HrRetentionCase FOR UPDATE -> the anonymiser's
 * plain updates (closed runs and tasks, documents, the candidate row, audit rows), in one READ COMMITTED transaction.
 * The anonymiser re-plans under those locks: a blocker is 409 HR_RETENTION_BLOCKED, a changed plan 409
 * HR_RETENTION_CHANGED, and either writes nothing. After the commit, the candidate's purged files are unlinked.
 * Audited hr.retention_erased { caseId, subjectKind, counts } (the anonymiser): no name, no notice to anyone.
 */
import { hrPreJoinerEraseSchema, permissions, type HrRetentionCaseView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { lockHrPreJoiner } from "../hr-pre-joiners/pre-joiner-lock.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { eraseHrSubjectTx, hrRetentionForbidden, hrRetentionWrongSubject, removeErasedHrDocumentFiles } from "./anonymiser.js";
import { HR_RETENTION_CASE_SELECT, hrRetentionCaseViews, parseRetention, visibleHrRetentionCase } from "./retention-cases.js";

export async function eraseHrPreJoinerNow(actor: HrActor, caseId: string, body: unknown, now: Date = new Date()): Promise<HrRetentionCaseView> {
  if (!actor.permissions.includes(permissions.HR_CONFIG) || !actor.permissions.includes(permissions.HR_APPROVE)) throw hrRetentionForbidden();
  const input = parseRetention(hrPreJoinerEraseSchema, body);
  await assertHrmsModuleEnabled("core");
  const found = await visibleHrRetentionCase(actor, caseId);
  if (found.subjectKind !== "PRE_JOINER" || !found.preJoinerId) throw hrRetentionWrongSubject();
  const preJoinerId = found.preJoinerId;
  const today = hrChecklistToday(now);
  let view: HrRetentionCaseView;
  try {
    view = await prisma.$transaction(async (tx) => {
      const pj = await lockHrPreJoiner(tx, preJoinerId, "update");
      await tx.$queryRaw`SELECT id FROM \`HrRetentionCase\` WHERE id = ${found.id} FOR UPDATE`;
      await eraseHrSubjectTx(tx, { kind: "PRE_JOINER", preJoinerId: pj.id }, input.previewHash, actor.id, today, { caseId: found.id, requireDue: true, now });
      const row = await tx.hrRetentionCase.findUniqueOrThrow({ where: { id: found.id }, select: HR_RETENTION_CASE_SELECT });
      return (await hrRetentionCaseViews(tx, [row], today))[0];
    }, HR_TX_OPTIONS);
  } catch (error) {
    if (isHrLockContention(error)) throw new AppError(409, "Someone else is changing this record. Try again.", { code: "HR_REQUEST_BUSY" });
    throw error;
  }
  // After the commit: the bytes are unreadable already (their keys are gone); the files go now rather than overnight.
  await removeErasedHrDocumentFiles({ kind: "PRE_JOINER", preJoinerId });
  return view;
}
