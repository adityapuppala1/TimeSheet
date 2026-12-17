/**
 * HRMS gap fix C2 (2026-12-16): former employees with no exit day. The retention sweep plans a person from their exit day (the
 * later of a COMPLETED exit's last working day and User.lastWorkingDate, retention-cases.ts#userCandidates); someone who left
 * before People (HR) existed, or was switched off by hand, has neither, so they were only counted ("N former employees have no
 * exit date and are not reviewed", plan 6 D10 residual). Now:
 *
 *   - THE LIST (hr:config, People (HR) core on; the queue's gate): "Needs an exit date", every former employee (INACTIVE or
 *     deleted, never an agent) with no User.lastWorkingDate and no COMPLETED exit with a last day, NEVER an erased person (D20:
 *     a retention case with lastErasedAt), never the caller (D5). By name, at most 500; `total` counts them all, and the queue's
 *     noExitDateCount is the same number (needsExitDateWhere, one definition).
 *   - THE WRITE (hr:manage, core on): HR records the last working day, a real day on or before today (the server's day, as the
 *     queue's) and not before the join date. ONE READ COMMITTED transaction: the actor's and the subject's User rows FOR UPDATE
 *     in one ascending statement (lockProfileSubject: the audit insert share-locks the actor's row), then the re-check under the
 *     lock (still a former employee, still no exit day, not erased: a reactivation, another HR's write or an erase committed
 *     first wins, 409), the write of User.lastWorkingDate, and hr.former_employee_exit_date_set { subjectUserId, to: day }
 *     (an id and a day). From then on the person follows the normal clock: the next sweep plans them like anyone else.
 *   - THE SUBJECT NEVER SEES IT: no notice, no mail; the row is left out of their own Download my data history
 *     (hr-export/subject-audit.ts#hrSelfHistoryWhere). The action avoids the hr.exit_ / hr.retention_ prefixes, whose rows on
 *     another entity are hidden from every reader (hr-audit-visibility.ts#ownEntityRows, fails closed), so HR still reads it on
 *     the Audit log page. Ask AI never sees any hr.* row (plan 8 D8).
 *
 * The person is looked up by the route id and compared, and written, by the LOADED row's id (the collation rule).
 */
import type { Prisma } from "@prisma/client";
import {
  hrRetentionExitDateSchema,
  permissions,
  type HrRetentionExitDateResult,
  type HrRetentionNeedsExitDate,
  type HrRetentionNeedsExitDateItem
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import type { HrActor } from "../hr-change/registry.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { hrPersonRecordErased, isHrUserErased } from "../hr-erased.js";
import { hrSubjectTransaction, lockProfileSubject } from "../hr-profile/profile.service.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { hrRetentionForbidden, hrRetentionInvalid } from "./anonymiser.js";

/** The audit action. Not hr.exit_* nor hr.retention_* (see the header). */
export const HR_FORMER_EXIT_DATE_AUDIT_ACTION = "hr.former_employee_exit_date_set";

const LIST_TAKE = 500;
const ID_MAX = 191;
const FUTURE_MESSAGE = "Choose a day on or before today.";
const BEFORE_JOIN_MESSAGE = "Choose a day on or after the join date.";

const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
const recordChanged = () => new AppError(409, "This person's record changed. Refresh the list and try again.", { code: "HR_RETENTION_CHANGED" });
const busy = () => new AppError(409, "Someone else is changing this person right now. Try again.", { code: "HR_REQUEST_BUSY" });
const ipOf = (actor: HrActor): AuditProvenance | undefined => (actor.ip ? { ipAddress: actor.ip } : undefined);

/** Former employees: a human who is INACTIVE or deleted. */
const FORMER: Prisma.UserWhereInput = { isAgent: false, OR: [{ status: "INACTIVE" }, { deletedAt: { not: null } }] };

/** Whoever has an exit day through an exit (the sweep's rule reads COMPLETED exits with a last day). */
async function completedExitUserIds(db: Prisma.TransactionClient): Promise<string[]> {
  const rows = await db.hrExit.findMany({ where: { status: "COMPLETED", lastWorkingDate: { not: null } }, select: { userId: true } });
  return [...new Set(rows.map((r) => r.userId))];
}

/** D20: the people the retention erase has run on. */
async function erasedUserIds(db: Prisma.TransactionClient): Promise<string[]> {
  const rows = await db.hrRetentionCase.findMany({ where: { subjectUserId: { not: null }, lastErasedAt: { not: null } }, select: { subjectUserId: true } });
  return [...new Set(rows.flatMap((r) => (r.subjectUserId ? [r.subjectUserId] : [])))];
}

/** THE definition of "needs an exit date" (the list, its total, and the queue's noExitDateCount). Plain reads. */
export async function needsExitDateWhere(db: Prisma.TransactionClient = prisma, exceptUserId?: string): Promise<Prisma.UserWhereInput> {
  const [withExit, erased] = await Promise.all([completedExitUserIds(db), erasedUserIds(db)]);
  const out = [...withExit, ...erased, ...(exceptUserId ? [exceptUserId] : [])];
  return { ...FORMER, lastWorkingDate: null, ...(out.length > 0 ? { NOT: { id: { in: out } } } : {}) };
}

/** hr:config and core on (the queue's gate). */
export async function listHrRetentionNeedsExitDate(actor: HrActor): Promise<HrRetentionNeedsExitDate> {
  if (!actor.permissions.includes(permissions.HR_CONFIG)) throw hrRetentionForbidden();
  await assertHrmsModuleEnabled("core");
  const where = await needsExitDateWhere(prisma, actor.id);
  const [people, total] = await Promise.all([
    prisma.user.findMany({
      where,
      select: { id: true, name: true, employeeCode: true, deletedAt: true, joinDate: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: LIST_TAKE
    }),
    prisma.user.count({ where })
  ]);
  const items = people.map(
    (p): HrRetentionNeedsExitDateItem => ({
      userId: p.id,
      name: p.name,
      employeeCode: p.employeeCode ?? null,
      status: p.deletedAt ? "DELETED" : "INACTIVE",
      joinDate: p.joinDate ? dayKey(p.joinDate) : null
    })
  );
  return { items, total };
}

function parseDay(body: unknown): string {
  const parsed = hrRetentionExitDateSchema.safeParse(body);
  if (!parsed.success) throw hrRetentionInvalid(parsed.error.issues[0]?.message ?? "Enter the last working day as a real date.");
  return parsed.data.lastWorkingDate;
}

/** hr:manage and core on. Records a former employee's last working day (see the header). */
export async function setHrFormerEmployeeExitDate(actor: HrActor, userId: string, body: unknown, now: Date = new Date()): Promise<HrRetentionExitDateResult> {
  if (!actor.permissions.includes(permissions.HR_MANAGE)) throw new AppError(403, "Forbidden", { code: "HR_FORBIDDEN" });
  const day = parseDay(body);
  await assertHrmsModuleEnabled("core");
  if (day > hrChecklistToday(now)) throw hrRetentionInvalid(FUTURE_MESSAGE);
  if (typeof userId !== "string" || userId === "" || userId.length > ID_MAX) throw personNotFound();
  const found = await prisma.user.findFirst({ where: { id: userId, isAgent: false }, select: { id: true } });
  // Never about yourself: judged on the loaded row's id (D5; the same 404 as an unknown id, no oracle).
  if (!found || sameUserId(found.id, actor.id)) throw personNotFound();
  const subjectId = found.id;

  return hrSubjectTransaction(async (tx) => {
    await lockProfileSubject(tx, subjectId, actor.id);
    const locked = await tx.user.findFirst({ where: { id: subjectId }, select: { id: true, status: true, deletedAt: true, isAgent: true, lastWorkingDate: true, joinDate: true } });
    if (!locked || locked.isAgent) throw personNotFound();
    if (await isHrUserErased(tx, subjectId)) throw hrPersonRecordErased();
    const former = locked.status === "INACTIVE" || locked.deletedAt !== null;
    const hasExitDay = locked.lastWorkingDate !== null || (await tx.hrExit.count({ where: { userId: subjectId, status: "COMPLETED", lastWorkingDate: { not: null } } })) > 0;
    if (!former || hasExitDay) throw recordChanged();
    if (locked.joinDate && day < dayKey(locked.joinDate)) throw hrRetentionInvalid(BEFORE_JOIN_MESSAGE);
    await tx.user.update({ where: { id: subjectId }, data: { lastWorkingDate: new Date(`${day}T00:00:00Z`) }, select: { id: true } });
    await auditTx(tx, actor.id, HR_FORMER_EXIT_DATE_AUDIT_ACTION, "User", subjectId, { subjectUserId: subjectId, to: day }, ipOf(actor));
    return { userId: subjectId, lastWorkingDate: day };
  }, busy);
}
