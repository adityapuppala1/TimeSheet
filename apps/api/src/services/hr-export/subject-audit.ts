/**
 * HRMS phase 6: the `hr.*` audit rows ABOUT one person, as Download my data shows them (plan 6 D5, D12), and the caller's own
 * exit and retention case ids the Audit log page needs to hide the rows about the caller (D5, utils/hr-audit-visibility.ts).
 *
 * WHICH ROWS (D12, "the HR history about them"): the subject-only set of services/hr-retention/audit-scrub.ts
 * (hrAuditRowsAboutSubjectWhere: entity User = the person, metadata.subjectUserId = the person, the person's linked
 * HrPreJoiner rows, so rows written BEFORE joining are included (the 4b TODO), and the person's own HR rows by entity id).
 * Never "rows the person wrote about someone else": the actor branch is not part of it.
 *
 * THEN, PER EDITION:
 *   - self: minus every row the person never reads about themselves (hrOwnSubjectRows: their probation rows, the change rows of
 *     a hidden kind about them, the rows on their exits and their retention cases, D5) and minus the approver-only rows
 *     (hr.change_flagged names a conflict between two people's requests). The actor shows as "You" or "HR team", never a name.
 *   - hr: the HR viewer's own visibility (hrAuditWhere with the viewer's keys, id and own refs), which drops the rows a viewer
 *     without hr:documents:sensitive or hr:approve may not read. The viewer is never the subject (403 HR_EXPORT_USE_SELF).
 *
 * Plain reads, no locks (D14). Never imported by an AI, search or analytics module (hr-documents-ai-boundary.test.ts).
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { HR_APPROVER_ONLY_AUDIT_ACTIONS, canSeeHrAudit, hrAuditWhere, hrOwnSubjectRows, type HrOwnAuditRefs } from "../../utils/hr-audit-visibility.js";
import { hrAuditRowsAboutSubjectWhere } from "../hr-retention/audit-scrub.js";

/** Plan 6 D5: the person's own exit and retention case ids; programme phase 5 D16: their hidden documents and background checks
 *  (plain reads; the person comes from the session, never input). */
export async function loadHrOwnAuditRefs(userId: string, db: Prisma.TransactionClient = prisma): Promise<HrOwnAuditRefs> {
  const [preJoiners, hiddenTypes, exits, cases] = await Promise.all([
    db.hrPreJoiner.findMany({ where: { userId }, select: { id: true } }),
    db.hrDocumentType.findMany({ where: { hiddenFromPerson: true }, select: { id: true } }),
    db.hrExit.findMany({ where: { userId }, select: { id: true } }),
    db.hrRetentionCase.findMany({ where: { subjectUserId: userId }, select: { id: true } })
  ]);
  const theirs = { OR: [{ userId }, { preJoinerId: { in: preJoiners.map((p) => p.id) } }] };
  const [documents, checks] = await Promise.all([
    db.hrDocument.findMany({ where: { AND: [theirs, { typeId: { in: hiddenTypes.map((t) => t.id) } }] }, select: { id: true } }),
    db.hrBackgroundCheck.findMany({ where: theirs, select: { id: true } })
  ]);
  const idsOf = (rows: readonly { id: string }[]) => rows.map((r) => r.id);
  return { exitIds: idsOf(exits), retentionCaseIds: idsOf(cases), hiddenDocumentIds: idsOf(documents), backgroundCheckIds: idsOf(checks) };
}

/** The refs only when they can matter: without hr:view every hr.* row is hidden anyway, so nothing is read. */
export async function hrOwnAuditRefsFor(user: { id: string; permissions?: readonly string[] | null }): Promise<HrOwnAuditRefs | undefined> {
  return canSeeHrAudit(user.permissions) ? loadHrOwnAuditRefs(user.id) : undefined;
}

/** What ties audit rows to the subject: their pre-joiner record ids and their own HR rows by entity. */
export interface HrSubjectAuditScope {
  userId: string;
  preJoinerIds: readonly string[];
  ownRowIds: Record<string, readonly string[]>;
  /** The subject's own exit and retention case ids (the self edition's own-row rule). */
  own: HrOwnAuditRefs;
}

const HR_CHANGE_REQUEST_ENTITY = "HrChangeRequest";

/** The self edition: the rows about the person that D5 lets them see. Gap fix C2's exit day recorded by HR
 *  (hr.former_employee_exit_date_set) is out through hrOwnSubjectRows, the same rule as on the Audit log page (final review fix). */
export function hrSelfHistoryWhere(scope: HrSubjectAuditScope): Prisma.AuditLogWhereInput {
  return {
    AND: [
      hrAuditRowsAboutSubjectWhere(scope.userId, scope.preJoinerIds, scope.ownRowIds),
      { NOT: hrOwnSubjectRows(scope.userId, scope.own) },
      { NOT: { action: { in: [...HR_APPROVER_ONLY_AUDIT_ACTIONS] } } },
      // Task 6 review: rows written against a change request only for the requests the export lists (PROFILE_SENSITIVE,
      // HR_EXPORT_SELF_REQUEST_KINDS). A NULL entityId compares as NULL, so such a row is out (fails closed).
      { OR: [{ entity: { not: HR_CHANGE_REQUEST_ENTITY } }, { entityId: { in: [...(scope.ownRowIds[HR_CHANGE_REQUEST_ENTITY] ?? [])] } }] }
    ]
  };
}

/** The HR edition: the rows about the person, as the HR viewer may read them. */
export function hrPersonHistoryWhere(scope: HrSubjectAuditScope, viewer: { id: string; permissions: readonly string[] }, viewerOwn: HrOwnAuditRefs): Prisma.AuditLogWhereInput {
  return { AND: [hrAuditRowsAboutSubjectWhere(scope.userId, scope.preJoinerIds, scope.ownRowIds), hrAuditWhere(viewer.permissions, viewer.id, viewerOwn)] };
}

export interface HrHistoryRow {
  action: string;
  actorId: string | null;
  createdAt: Date;
}

/** At most this many history rows in one export, newest first (the section says so when there are more). */
export const HR_EXPORT_HISTORY_MAX = 2000;

/** The rows `where` selects (hrSelfHistoryWhere / hrPersonHistoryWhere, both built on hrAuditWhere( or its own-row rule),
 *  newest first; one more than the cap, so the caller can tell the list was cut. */
export async function readHrSubjectHistory(where: Prisma.AuditLogWhereInput): Promise<HrHistoryRow[]> {
  return prisma.auditLog.findMany({ where, select: { action: true, actorId: true, createdAt: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: HR_EXPORT_HISTORY_MAX + 1 });
}
