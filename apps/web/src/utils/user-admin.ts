/**
 * WHAT: the small decisions behind User Management's People tab — which roles a picker offers,
 * which row actions are held back and why, who may be picked as a manager, and which tab the URL
 * asks for. Pure, so tests/unit/user-admin.test.ts pins each one.
 *
 * EACH MIRRORS A SERVER RULE (apps/api/src/services/user-authority.service.ts and
 * reporting-line.service.ts). The server is what enforces them; this only keeps the screen from
 * offering what the API would refuse, and says why instead of letting a click fail.
 */
import { isHrRole, roles, type RoleName } from "@timesheet/shared";

/** RECRUITER reads candidates, so it is granted under the same rules as the HR roles (plan 2026-12-25, D2). It is not an
 *  HR role: it opens no employee records. */
export function needsHrAuthority(role: string): boolean {
  return isHrRole(role) || role === "RECRUITER";
}

/** Mirrors the server: SUPER_ADMIN, HR, HR_ADMIN and RECRUITER are a super admin's to grant (HR roles only while
 *  the plan includes HRMS core). A role the account already holds stays listed so an edit select
 *  can still show its current value. A super admin may give any role to anyone, themselves included. */
export function assignableRoles(
  viewerRole: string | undefined,
  opts: { hrmsCore?: boolean; alreadyHeld?: readonly string[] } = {}
): RoleName[] {
  const isSuper = viewerRole === "SUPER_ADMIN";
  const held = new Set(opts.alreadyHeld ?? []);
  return roles.filter((role) => {
    if (held.has(role)) return true;
    if (role === "SUPER_ADMIN") return isSuper;
    if (needsHrAuthority(role)) return isSuper && Boolean(opts.hrmsCore);
    return true;
  });
}

/** The roles a super admin's edit form shows locked, and the one reason. Null when nothing is held back. */
export function withheldRoles(
  viewerRole: string | undefined,
  opts: { hrmsCore?: boolean; alreadyHeld?: readonly string[] } = {}
): { roles: RoleName[]; reason: string } | null {
  if (viewerRole !== "SUPER_ADMIN") return null;
  const offered = new Set(assignableRoles(viewerRole, opts));
  const withheld = roles.filter((role) => !offered.has(role));
  if (withheld.length === 0) return null;
  return { roles: withheld, reason: "HR roles need HRMS core in your plan." };
}

/** Why a role cannot be granted by this viewer, or null when it can (CSV rows and the pickers). */
export function roleRefusalReason(viewerRole: string | undefined, role: string, opts: { hrmsCore?: boolean } = {}): string | null {
  if (role !== "SUPER_ADMIN" && !needsHrAuthority(role)) return null;
  if (viewerRole !== "SUPER_ADMIN") return `Only a super admin can grant ${role}`;
  if (needsHrAuthority(role) && !opts.hrmsCore) return "HR roles need HRMS core in your plan";
  return null;
}

export interface RowActionLocks {
  /** Why anything below is locked, shown once in the menu — or null when nothing is. */
  reason: string | null;
  edit: boolean;
  /** Deactivate / Activate. */
  toggleStatus: boolean;
  resetPassword: boolean;
  signOut: boolean;
  remove: boolean;
  /** The server refuses it on accounts the viewer may not act on (assertMayActOn). */
  resendWelcome: boolean;
}

interface RowTarget {
  id: string;
  status: string;
  role?: { name?: string } | null;
  heldRoles?: string[];
}

const UNLOCKED: RowActionLocks = { reason: null, edit: false, toggleStatus: false, resetPassword: false, signOut: false, remove: false, resendWelcome: false };

/**
 * What the viewer may not do from this row.
 *  - A super admin's account (held, not only active: someone switched into another role can switch
 *    back) is a super admin's to change, and so is an HR holder's or a recruiter's. Resend-welcome is locked there too:
 *    the server refuses it for accounts the viewer may not act on.
 *  - Your own row: no deactivating or deleting yourself. Editing stays open (the server refuses
 *    only a self-demotion), and so does signing yourself out everywhere.
 */
export function rowActionLocks(viewer: { id?: string; role?: string }, target: RowTarget): RowActionLocks {
  const held = target.heldRoles ?? (target.role?.name ? [target.role.name] : []);
  if (held.includes("SUPER_ADMIN") && viewer.role !== "SUPER_ADMIN") {
    return {
      reason: "Only a super admin can change a super admin's account.",
      edit: true,
      toggleStatus: true,
      resetPassword: true,
      signOut: true,
      remove: true,
      resendWelcome: true
    };
  }
  if (held.some(needsHrAuthority) && viewer.role !== "SUPER_ADMIN") {
    return {
      reason: held.some(isHrRole) ? "Only a super admin can change an HR account." : "Only a super admin can change a recruiter's account.",
      edit: true,
      toggleStatus: true,
      resetPassword: true,
      signOut: true,
      remove: true,
      resendWelcome: true
    };
  }
  if (viewer.id && viewer.id === target.id) {
    return { ...UNLOCKED, reason: "You can't deactivate or delete your own account. Ask another admin.", toggleStatus: target.status === "ACTIVE", remove: true };
  }
  return UNLOCKED;
}

const MANAGER_ROLES = new Set(["MANAGER", "TEAM_LEAD", "ADMIN", "SUPER_ADMIN"]);

/** Who the manager picker offers: people in a managing role who are ACTIVE. The server refuses an
 *  inactive manager — they approve nothing and are skipped by every notification. */
export function eligibleManagers<T extends { status?: string; role?: { name?: string } | null }>(people: T[]): T[] {
  return people.filter((person) => person.status === "ACTIVE" && MANAGER_ROLES.has(person.role?.name ?? ""));
}

export type UsersTab = "people" | "requests";

/** The tab the URL asks for. Read on every render, not once at mount — the bell's "asked to join"
 *  link changes only the query string when you are already on Users, and the page stays mounted. */
export function usersTabFrom(params: URLSearchParams): UsersTab {
  return params.get("tab") === "requests" ? "requests" : "people";
}
