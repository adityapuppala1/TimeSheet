/**
 * WHAT: who may see `hr.*` audit rows, as a Prisma `where` fragment every audit read ANDs in.
 *
 * WHY (HRMS spec section 6, S4): ADMIN holds `audit:view` but no HR data. Without this the audit trail
 * is a side door into probation outcomes, data transfers and, later, sensitive-field changes. The rule
 * covers every `hr.*` action, the existing `hr.probation_*` and `hr.transfer_*` ones included.
 *
 * HOW IT FAILS CLOSED:
 * - The permission key decides, never the role name. A SUPER_ADMIN sees `hr.*` rows because the seed
 *   and the roles migration grant it `hr:view`, not because of who it is. A missing permission list
 *   hides them.
 * - The clause goes into the DATABASE query, always through `AND`, so a caller's own `action` filter
 *   (`?action=hr.probation_extended`, Ask AI's `action: "hr."`) narrows inside it and cannot replace
 *   it, and `take`/paging never count a row the caller will not be shown.
 *
 * WHO CALLS THIS: `controllers/audit.controller.ts` (the Audit log page), the ticket activity feed in
 * `controllers/ticket.controller.ts`, and the Ask AI `audit_log` tool in `services/ai-chat-admin-tools.ts`,
 * which also ANDs in `askAiAuditExclusion()` (no HR document, policy library, checklist or pre-joiner rows for any caller,
 * 3a D8, 3b D18, 4a D16, 4b D15).
 * `tests/unit/hr-audit-visibility.test.ts` keeps the inventory of every other `auditLog` read and why
 * it is safe without this.
 */
import type { Prisma } from "@prisma/client";
import { permissions } from "@timesheet/shared";

export const HR_AUDIT_PREFIX = "hr.";

/**
 * `hr.*` actions that need `hr:approve` on top of `hr:view` (HRMS phase 2). A D10 flag names a
 * conflict between two people's requests, which only the checkers who decide them should see; an
 * `hr:view` holder who cannot approve sees every other `hr.*` row but not these.
 */
export const HR_APPROVER_ONLY_AUDIT_ACTIONS: readonly string[] = ["hr.change_flagged"];

/**
 * `hr.document_*` rows (HRMS phase 3a, decision S3) need `hr:documents:sensitive` on top of `hr:view`.
 * Their metadata is ids only (D8), but a row's very existence says a document exists, and a medical
 * document is hidden outright from an `hr:view` holder without that key (D7: absent from every list,
 * the queue and every count). So every document action, the type actions included, and every row
 * written against an `HrDocument` entity are hidden from such a viewer.
 */
export const HR_DOCUMENT_AUDIT_PREFIX = "hr.document_";
export const HR_DOCUMENT_AUDIT_ENTITY = "HrDocument";

/** The audit entity of an HR document type's rows (document-type.service.ts writes it). */
export const HR_DOCUMENT_TYPE_AUDIT_ENTITY = "HrDocumentType";

/**
 * Plan 3a Task 7: the maker-checker engine audits a DOCUMENT_PURGE request as `hr.change_*` rows on the
 * request (entity HrChangeRequest) whose metadata is `{ kind: "DOCUMENT_PURGE", field: <the document
 * id>, ... }`. Those rows say a document exists (and which one), so they are hidden exactly where the
 * document rows are. A JSON-path filter on metadata.kind (MariaDB 10.4 and MySQL 8; pinned as real SQL by
 * tests/integration/hr-documents.integration.test.ts), scoped to the request entity: a row of any other
 * entity, whatever its metadata, is never dropped by the NOT around it. A request row without a `kind`
 * compares as NULL and is hidden too, which fails closed; the engine writes `kind` on every row it audits.
 */
export const HR_DOCUMENT_PURGE_KIND = "DOCUMENT_PURGE";
const HR_CHANGE_AUDIT_ENTITY = "HrChangeRequest";

function documentPurgeChangeRows(): Prisma.AuditLogWhereInput {
  return { entity: HR_CHANGE_AUDIT_ENTITY, metadata: { path: "$.kind", equals: HR_DOCUMENT_PURGE_KIND } };
}

/**
 * Plan 3b D18: the policy library's audit rows. Every one is written against the `HrCompanyPolicy` entity
 * (hr-policy-library/*: hr.policy_* and hr.privacy_notice_*); an acceptance row carries the person's IP in
 * the audit IP column, and says who accepted which policy when. The version and acknowledgement table
 * names are listed too, so a future row written against them is already out (fails closed).
 */
export const HR_POLICY_AUDIT_PREFIXES: readonly string[] = ["hr.policy_", "hr.privacy_notice_"];
export const HR_POLICY_AUDIT_ENTITIES: readonly string[] = ["HrCompanyPolicy", "HrCompanyPolicyVersion", "HrPolicyAcknowledgement"];

/**
 * Plan 4a D16: the checklist engine's audit rows. Every one is `hr.checklist_*` (runs, tasks, templates, re-dating and the
 * run reopen `hr.checklist_reopened`), written against one of the three checklist entities. Ids only, but they say who
 * joins when, who was asked to do what for them, and what was blocked or skipped. The entities are listed too, so a
 * future row written against them under another action is already out (fails closed).
 */
export const HR_CHECKLIST_AUDIT_PREFIX = "hr.checklist_";
export const HR_CHECKLIST_AUDIT_ENTITIES: readonly string[] = ["HrChecklistTemplate", "HrChecklistTemplateTask", "HrChecklistRun", "HrChecklistTask"];

/**
 * Plan 4b D15: the pre-joiner rows. Every one is `hr.pre_joiner_*` (created, updated, accepted, withdrawn, converted), written
 * against the `HrPreJoiner` entity, with ids, counts, enum codes or field names only. A pre-joiner is a person who is not a user
 * yet (D2): their rows say who was offered a job, when, and why they did not join. The entity is listed too, so a future row
 * written against it under another action is already out (fails closed). The run move at conversion is `hr.checklist_moved`,
 * already covered by the checklist prefix; conversion's account row is `user.created`, which stays (ADMIN's Audit log shows it).
 */
export const HR_PRE_JOINER_AUDIT_PREFIX = "hr.pre_joiner_";
export const HR_PRE_JOINER_AUDIT_ENTITY = "HrPreJoiner";

/**
 * What Ask AI's `audit_log` tool ANDs in for EVERY caller, on top of `hrAuditWhere` (plan 3a D8, plan 3b
 * D18, plan 4a D16 and plan 4b D15: no HR document, policy acceptance, policy library, checklist or pre-joiner
 * row reaches any AI feature, whoever asks): no `hr.document_*` action (the type actions included), no `hr.policy_*`,
 * `hr.privacy_notice_*`, `hr.checklist_*` or `hr.pre_joiner_*` action, no row written against an `HrDocument`,
 * `HrDocumentType`, policy library, checklist or `HrPreJoiner` entity, and no maker-checker row about a DOCUMENT_PURGE
 * request (plan 3a Task 7). Unlike `hrAuditWhere` it ignores the caller's keys: a holder of every key
 * still gets none of these rows from the chat, and reads them on the Audit log page instead. A fresh
 * object on every call.
 */
export function askAiAuditExclusion(): Prisma.AuditLogWhereInput {
  return {
    NOT: {
      OR: [
        { action: { startsWith: HR_DOCUMENT_AUDIT_PREFIX } },
        ...HR_POLICY_AUDIT_PREFIXES.map((prefix) => ({ action: { startsWith: prefix } })),
        { action: { startsWith: HR_CHECKLIST_AUDIT_PREFIX } },
        { action: { startsWith: HR_PRE_JOINER_AUDIT_PREFIX } },
        {
          entity: {
            in: [HR_DOCUMENT_AUDIT_ENTITY, HR_DOCUMENT_TYPE_AUDIT_ENTITY, ...HR_POLICY_AUDIT_ENTITIES, ...HR_CHECKLIST_AUDIT_ENTITIES, HR_PRE_JOINER_AUDIT_ENTITY]
          }
        },
        documentPurgeChangeRows()
      ]
    }
  };
}

/** True only when the caller's resolved permission keys include `hr:view` exactly. */
export function canSeeHrAudit(permissionKeys: readonly string[] | null | undefined): boolean {
  return Array.isArray(permissionKeys) && permissionKeys.includes(permissions.HR_VIEW);
}

/**
 * Without `hr:view`: `{ NOT: { action: { startsWith: "hr." } } }`. With it, one clause per key it lacks:
 * `{ NOT: { action: { in: [approver-only] } } }` without `hr:approve`, and
 * `{ NOT: { OR: [{ action: { startsWith: "hr.document_" } }, { entity: "HrDocument" }, <purge request rows>] } }`
 * without `hr:documents:sensitive` (the purge request rows: plan 3a Task 7, documentPurgeChangeRows). No clause is `{}`, one is that clause, two are `{ AND: [both] }`. Always
 * combined through AND by the caller.
 */
export function hrAuditWhere(permissionKeys: readonly string[] | null | undefined): Prisma.AuditLogWhereInput {
  if (!canSeeHrAudit(permissionKeys)) return { NOT: { action: { startsWith: HR_AUDIT_PREFIX } } };
  const clauses: Prisma.AuditLogWhereInput[] = [];
  if (!permissionKeys?.includes(permissions.HR_APPROVE)) clauses.push({ NOT: { action: { in: [...HR_APPROVER_ONLY_AUDIT_ACTIONS] } } });
  if (!permissionKeys?.includes(permissions.HR_DOCUMENTS_SENSITIVE)) {
    clauses.push({ NOT: { OR: [{ action: { startsWith: HR_DOCUMENT_AUDIT_PREFIX } }, { entity: HR_DOCUMENT_AUDIT_ENTITY }, documentPurgeChangeRows()] } });
  }
  if (clauses.length === 0) return {};
  return clauses.length === 1 ? clauses[0] : { AND: clauses };
}
