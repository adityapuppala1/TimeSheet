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
 * `controllers/ticket.controller.ts`, and the Ask AI `audit_log` tool in `services/ai-chat-admin-tools.ts`.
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

/** True only when the caller's resolved permission keys include `hr:view` exactly. */
export function canSeeHrAudit(permissionKeys: readonly string[] | null | undefined): boolean {
  return Array.isArray(permissionKeys) && permissionKeys.includes(permissions.HR_VIEW);
}

/**
 * {} when the caller holds `hr:view` and `hr:approve`; `{ NOT: { action: { in: [approver-only] } } }`
 * with `hr:view` alone; otherwise `{ NOT: { action: { startsWith: "hr." } } }`. Always combined through AND.
 */
export function hrAuditWhere(permissionKeys: readonly string[] | null | undefined): Prisma.AuditLogWhereInput {
  if (!canSeeHrAudit(permissionKeys)) return { NOT: { action: { startsWith: HR_AUDIT_PREFIX } } };
  if (permissionKeys?.includes(permissions.HR_APPROVE)) return {};
  return { NOT: { action: { in: [...HR_APPROVER_ONLY_AUDIT_ACTIONS] } } };
}
