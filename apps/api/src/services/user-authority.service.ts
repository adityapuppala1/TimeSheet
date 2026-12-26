/**
 * WHAT: the one rule for who may change whose access in User Management, and the one definition of
 * "a super admin" that every last-super-admin guard counts.
 *
 * WHY ONE MODULE. The "only a super admin may act on a super admin" check existed in three routes
 * (bulk-action, force-logout, the role branch of PATCH) and was missing from the rest. The gap that
 * mattered most was POST /users/:id/reset-password: an ADMIN could reset a SUPER_ADMIN's password,
 * receive the plaintext in the response, and sign in as them. A rule that lives in the routes that
 * remembered it is a rule with holes, so every single-user and bulk mutation now asks here.
 *
 * WHO HOLDS SUPER_ADMIN. An ACTIVE, undeleted account whose primary `roleId` is SUPER_ADMIN, or
 * which holds a `UserRole` row for it. Both halves, because neither alone is the truth: the
 * `UserRole` backfill ran once (migration 20260826120000_user_multi_role), and the founding super
 * admin of every workspace provisioned after it was seeded with no row — so a guard counting rows
 * alone saw zero super admins in a workspace that had one, and let that one demote themselves.
 *
 * THE ACTOR'S AUTHORITY is their ACTIVE role (`req.user.role`), the same thing every permission
 * check in the app reads. Someone who holds SUPER_ADMIN but has switched into ADMIN acts as an
 * ADMIN until they switch back — that is what switching means.
 *
 * THE HR ROLES (HRMS, spec 3.1 and correction C2). HR_ADMIN is granted by a SUPER_ADMIN only; HR by
 * a SUPER_ADMIN or an HR_ADMIN (who holds no `users:manage`, so in practice only a super admin reaches
 * a grant route). An ADMIN may grant NEITHER, and may not act on an account that holds either: ADMIN
 * holds no `hr:*` key, because running the workspace and reading people's HR records are separate
 * duties, and an ADMIN who could reset an HR user's password would receive it in plaintext and read
 * HR data as them. Nobody else grants an HR role to themselves; a super admin may (2026-12-26), because
 * holding a role opens it to test and use, and every approval compares PEOPLE, not roles: whoever raised
 * something never decides it, whichever role they switched into. Both roles need the
 * plan's `hrmsCoreEnabled`, read only when a role is NEWLY granted: the edit dialog echoes the roles
 * an account already holds, and re-sending those after a downgrade is not a grant.
 *
 * RECRUITER (programme phase 3 D2) follows the HR rule in every way: an ADMIN who could grant it, or reset a recruiter's password,
 * could read candidates through it.
 *
 * The join-request approval path applies the same grant rule (join-request.service.ts
 * #approveJoinRequest): a non-super-admin is refused with a 403 when the grant goes above what they
 * may hand out, and an HR role there goes through `grantRefusal` like everywhere else.
 */
import { type HrRoleName, isHrRole, type RoleName, resolveHeldRoles } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { isPlanningCapabilityAllowed } from "./plan-limits.service.js";

export interface AuthorityActor {
  id: string;
  role: string;
}

export interface AuthorityTarget {
  id: string;
  status: string;
  deletedAt: Date | null;
  /** Primary role plus every `UserRole` row — `resolveHeldRoles`. */
  heldRoles: RoleName[];
}

/** What a guard needs to know about the account being changed. Spread into a route's own `select`
 *  when it needs more columns, so the guard and the route read one row. */
export const AUTHORITY_TARGET_SELECT = {
  id: true,
  status: true,
  deletedAt: true,
  role: { select: { name: true } },
  userRoles: { select: { role: { select: { name: true } } } }
} as const;

type AuthorityRow = {
  id: string;
  status: string;
  deletedAt: Date | null;
  role: { name: string };
  userRoles?: Array<{ role: { name: string } }>;
};

export function toAuthorityTarget(row: AuthorityRow): AuthorityTarget {
  return {
    id: row.id,
    status: row.status,
    deletedAt: row.deletedAt ?? null,
    heldRoles: resolveHeldRoles(row.role.name as RoleName, (row.userRoles ?? []).map((ur) => ur.role.name as RoleName))
  };
}

/** The target, deleted or not — whether a deleted target is a 404 is each route's own decision. */
export async function loadAuthorityTarget(id: string): Promise<AuthorityTarget> {
  const row = await prisma.user.findUnique({ where: { id }, select: AUTHORITY_TARGET_SELECT });
  if (!row) throw new AppError(404, "User not found");
  return toAuthorityTarget(row);
}

export function holdsSuperAdmin(heldRoles: readonly string[]): boolean {
  return heldRoles.includes("SUPER_ADMIN");
}

/** The roles that open HR or candidate data, so an ADMIN can neither grant them nor act on whoever holds one. */
export type HrDataRole = HrRoleName | "RECRUITER";
export const isHrDataRole = (role: string): role is HrDataRole => isHrRole(role) || role === "RECRUITER";

/** Holds HR, HR_ADMIN or RECRUITER, as primary role or through a `UserRole` row (switched away or not). */
export function holdsHrRole(heldRoles: readonly string[]): boolean {
  return heldRoles.some(isHrDataRole);
}

/** Why this actor may not touch this account, or null when they may. The bulk route skips with this
 *  reason; the single-user routes throw it as a 403 through `assertMayActOn`. */
export function actOnRefusal(actor: AuthorityActor, target: Pick<AuthorityTarget, "heldRoles">): string | null {
  if (holdsSuperAdmin(target.heldRoles) && actor.role !== "SUPER_ADMIN") {
    return "Only a super admin can change a super admin's account.";
  }
  // HR as well as HR_ADMIN: an ADMIN resetting an HR user's password gets it in plaintext and reads
  // HR data as them, which is the separation of duties the HR roles exist for.
  if (holdsHrRole(target.heldRoles) && actor.role !== "SUPER_ADMIN") {
    return "Only a super admin can change an HR account.";
  }
  return null;
}

export function assertMayActOn(actor: AuthorityActor, target: Pick<AuthorityTarget, "heldRoles">): void {
  const refusal = actOnRefusal(actor, target);
  if (refusal) throw new AppError(403, refusal);
}

/**
 * Who may grant each HR role (spec 3.1). ADMIN is absent on purpose: ADMIN holds no hr:* key.
 * HR_ADMIN as a grantor of HR is unused today: HR_ADMIN holds no `users:manage`, so no route it can
 * reach grants a role. When a later phase opens a grant route to HR_ADMIN, settle the act-on rule
 * (`actOnRefusal` lets only a super admin act on an HR holder) in the same change.
 */
export const HR_ROLE_GRANTORS: Record<HrDataRole, readonly RoleName[]> = { HR: ["SUPER_ADMIN", "HR_ADMIN"], HR_ADMIN: ["SUPER_ADMIN"], RECRUITER: ["SUPER_ADMIN", "HR_ADMIN"] };

const HR_GRANTOR_REFUSALS: Record<HrDataRole, string> = {
  HR: "Only a super admin or an HR admin can grant HR.",
  HR_ADMIN: "Only a super admin can grant HR admin.",
  RECRUITER: "Only a super admin or an HR admin can grant Recruiter."
};

export interface GrantContext {
  /** The account receiving the roles; null while it is being created (so it cannot be the actor). */
  targetId: string | null;
  /** Roles the target already holds. Re-sending one (the edit dialog echoes them) is not a grant. */
  alreadyHeld: readonly string[];
  /** The tenant's hrmsCoreEnabled. Consulted only when an HR role is NEWLY granted. */
  hrmsCoreEnabled: boolean;
}

/** The HR roles in `roleNames` that the target does not hold yet, each once. */
function newlyGrantedHrRoles(roleNames: readonly string[], alreadyHeld: readonly string[]): HrDataRole[] {
  return [...new Set(roleNames.filter((role): role is HrDataRole => isHrDataRole(role) && !alreadyHeld.includes(role)))];
}

/**
 * Why this actor may not grant these roles, or null. SUPER_ADMIN is reserved to super admins, checked
 * on every role named (not diffed against what is held, exactly as before the HR roles). An ADMIN
 * otherwise keeps every grant it had (ADMIN, MANAGER, TEAM_LEAD, EMPLOYEE). A NEWLY granted HR role
 * then needs, in this order: an actor in `HR_ROLE_GRANTORS`, a target that is not the actor (a super
 * admin may be the target), and the plan's HRMS core.
 */
export function grantRefusal(actor: AuthorityActor, roleNames: readonly string[], ctx: GrantContext): string | null {
  if (roleNames.includes("SUPER_ADMIN") && actor.role !== "SUPER_ADMIN") {
    return "Only a super admin can grant super admin.";
  }
  const newHrRoles = newlyGrantedHrRoles(roleNames, ctx.alreadyHeld);
  if (newHrRoles.length === 0) return null;
  for (const role of newHrRoles) {
    if (!HR_ROLE_GRANTORS[role].includes(actor.role as RoleName)) return HR_GRANTOR_REFUSALS[role];
  }
  if (ctx.targetId === actor.id && actor.role !== "SUPER_ADMIN") {
    return "You can't grant yourself an HR role. Ask a super admin.";
  }
  if (!ctx.hrmsCoreEnabled) {
    return "HR roles need HRMS core, which is not included in this workspace's plan.";
  }
  return null;
}

/** Reads the entitlement only when `roleNames` newly grants an HR role; otherwise reports false without a control-plane read. */
export async function resolveGrantContext(
  roleNames: readonly string[],
  target: { id: string | null; heldRoles?: readonly string[] }
): Promise<GrantContext> {
  const alreadyHeld = [...(target.heldRoles ?? [])];
  const hrmsCoreEnabled =
    newlyGrantedHrRoles(roleNames, alreadyHeld).length > 0
      ? await isPlanningCapabilityAllowed(requireTenantContext().orgId, "hrmsCoreEnabled")
      : false;
  return { targetId: target.id, alreadyHeld, hrmsCoreEnabled };
}

/** The roles a super admin adds to their OWN account in this edit: audited apart from an ordinary edit
 *  (`user.self_role_granted`), so whoever reads the audit log finds them without reading every save. */
export function selfGrantedRoles(actor: AuthorityActor, target: { id: string; heldRoles: readonly string[] }, after: readonly string[] | null): string[] {
  if (actor.id !== target.id) return [];
  return [...new Set(after ?? [])].filter((role) => !target.heldRoles.includes(role));
}

/** The roles a super admin takes off their OWN account in this edit (`user.self_role_removed`). */
export function selfRemovedRoles(actor: AuthorityActor, target: { id: string; heldRoles: readonly string[] }, after: readonly string[] | null): string[] {
  if (actor.id !== target.id || after === null) return [];
  return [...new Set(target.heldRoles)].filter((role) => !after.includes(role));
}

/**
 * Dropping a role from your own account. A super admin may drop any role but SUPER_ADMIN: that is the one they could not
 * give back to themselves. Nobody else changes their own roles.
 */
export function assertMayDropOwnRoles(actor: AuthorityActor, targetId: string, dropped: readonly string[]): void {
  if (dropped.length === 0 || (actor.role === "SUPER_ADMIN" && !dropped.includes("SUPER_ADMIN"))) return;
  assertNotSelfLockout(actor, targetId, actor.role === "SUPER_ADMIN" ? "demoteSuperAdmin" : "demote");
}

export async function assertMayGrant(
  actor: AuthorityActor,
  roleNames: readonly string[],
  target: { id: string | null; heldRoles?: readonly string[] }
): Promise<void> {
  const refusal = grantRefusal(actor, roleNames, await resolveGrantContext(roleNames, target));
  if (refusal) throw new AppError(403, refusal);
}

const SELF_LOCKOUT_MESSAGES = {
  deactivate: "You can't deactivate your own account here. Ask another admin if it really should be.",
  delete: "You can't delete your own account here. Ask another admin if it really should be.",
  demote: "You can't remove roles from your own account here. Ask a super admin if it really should be done.",
  demoteSuperAdmin: "You can't remove the super admin role from your own account. Ask another super admin if it really should be done."
} as const;

/**
 * Refused rather than confirmed — the same reasoning the bulk self-target guard has always used:
 * locking yourself out is unrecoverable without a second admin, and there is no version of it the
 * operator meant. 422, because the request is well-formed and the actor is authorised; it is the
 * change itself that is not allowed.
 */
export function assertNotSelfLockout(actor: AuthorityActor, targetId: string, change: keyof typeof SELF_LOCKOUT_MESSAGES): void {
  if (actor.id === targetId) throw new AppError(422, SELF_LOCKOUT_MESSAGES[change]);
}

/** "Who holds SUPER_ADMIN", as a `where` — the header's definition, and the only copy of it. */
async function superAdminHolderWhere() {
  const superAdminRole = await prisma.role.findUniqueOrThrow({ where: { name: "SUPER_ADMIN" } });
  return {
    status: "ACTIVE" as const,
    deletedAt: null,
    OR: [{ roleId: superAdminRole.id }, { userRoles: { some: { roleId: superAdminRole.id } } }]
  };
}

export async function countActiveSuperAdmins(options: { excludeUserId?: string } = {}): Promise<number> {
  const holder = await superAdminHolderWhere();
  return prisma.user.count({
    where: options.excludeUserId ? { ...holder, id: { not: options.excludeUserId } } : holder
  });
}

/**
 * Refuses a change that would leave no ACTIVE account holding SUPER_ADMIN. Unlike a role switch,
 * that is not reversible from inside the workspace: once nobody holds it, nobody can use the
 * super-admin-only path to grant it back, and only a platform operator can recover the workspace.
 *
 * `after` describes the target once the change lands. A target that is not an active holder today
 * loses nothing, so no count is taken — an unrelated edit must never be refused because some OTHER
 * account happens to be the only super admin.
 */
export async function assertNotLastSuperAdmin(
  target: AuthorityTarget,
  after: { heldRoles?: readonly string[] | null; status?: string; deleted?: boolean }
): Promise<void> {
  const holdsNow = target.status === "ACTIVE" && !target.deletedAt && holdsSuperAdmin(target.heldRoles);
  if (!holdsNow) return;
  const holdsAfter = !after.deleted && (after.status ?? target.status) === "ACTIVE" && holdsSuperAdmin(after.heldRoles ?? target.heldRoles);
  if (holdsAfter) return;
  if ((await countActiveSuperAdmins({ excludeUserId: target.id })) === 0) {
    throw new AppError(422, "This would leave no super admin able to manage the workspace — grant super admin to someone else first.");
  }
}
