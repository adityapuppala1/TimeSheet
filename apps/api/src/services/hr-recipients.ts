/**
 * WHAT: who HR's daily digests go to (plan 3b D10, plan 4a D10). One rule for every HR digest: the 3b
 * document-expiry sweep (services/hr-documents/document-expiry.ts) and the 4a overdue checklist digest
 * (services/hr-checklists/checklist-digest.ts). Moved here from document-expiry.ts unchanged.
 *
 * THE RULE: active humans (status ACTIVE, not deleted, not an AI agent) holding, by their primary or a held
 * role, ONE role that grants both hr:view and hr:manage: someone who can see the list a digest points at
 * AND act on it (as approveRoleWhere in hr-change.service.ts). A person who holds the two keys only through
 * two different roles, or hr:manage alone, is told nothing. Ordered by id, at most HR_RECIPIENTS_MAX.
 *
 * Permission keys, never role names. A caller narrows the list further for what each recipient may see
 * (3b: MEDICAL documents only for hr:documents:sensitive holders; 4a: never their own checklist alone).
 */
import type { Prisma } from "@prisma/client";
import { permissions, type RoleName } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { ACTIVE_PERSON_WHERE } from "./people-visibility.service.js";

/** HR digest recipients per run: a bound, not a policy (a workspace has a handful of hr:manage holders). */
export const HR_RECIPIENTS_MAX = 200;

const ACTIVE_HUMAN: Prisma.UserWhereInput = ACTIVE_PERSON_WHERE;

/** A role granting `key`. */
export const grants = (key: string): Prisma.RoleWhereInput => ({ permissions: { some: { permission: { key } } } });

/** Users holding a role matching `role`, as their primary or a held role. */
export function holdsRoleWhere(role: Prisma.RoleWhereInput): Prisma.UserWhereInput {
  return { OR: [{ role }, { userRoles: { some: { role } } }] };
}

/** Active people holding one of these roles, whichever role they act as now. */
export const holderWhere = (roleNames: readonly RoleName[]): Prisma.UserWhereInput => ({ ...ACTIVE_HUMAN, ...holdsRoleWhere({ name: { in: [...roleNames] } }) });

/** The digest's recipients hold ONE role that can see AND act (hr:view and hr:manage), as approveRoleWhere in
 *  hr-change.service.ts: someone who could act but not open the list is told nothing. */
export const HR_DIGEST_ROLE: Prisma.RoleWhereInput = { AND: [grants(permissions.HR_MANAGE), grants(permissions.HR_VIEW)] };

/** The HR digest recipients: active humans holding HR_DIGEST_ROLE (primary or held), ordered by id, at most HR_RECIPIENTS_MAX. */
export async function loadHrDigestRecipients(): Promise<{ id: string; name: string }[]> {
  return prisma.user.findMany({
    where: { AND: [ACTIVE_HUMAN, holdsRoleWhere(HR_DIGEST_ROLE)] },
    select: { id: true, name: true },
    orderBy: { id: "asc" },
    take: HR_RECIPIENTS_MAX
  });
}

/** Plan 6 D10: the retention digest's recipients: active humans holding a role granted hr:config (primary or held),
 *  ordered by id, at most HR_RECIPIENTS_MAX. They are the ones who can open People > Retention and act on it. */
export async function loadHrConfigRecipients(): Promise<{ id: string; name: string }[]> {
  return prisma.user.findMany({
    where: { AND: [ACTIVE_HUMAN, holdsRoleWhere(grants(permissions.HR_CONFIG))] },
    select: { id: true, name: true },
    orderBy: { id: "asc" },
    take: HR_RECIPIENTS_MAX
  });
}
