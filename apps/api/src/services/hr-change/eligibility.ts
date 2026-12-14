/**
 * WHAT: the S2 checker rule, pure: may this person decide (approve or reject) this HR change
 * request? (spec 3.2 and section 6 S2; plan 1b Review Focus 1 and 3.)
 *
 * The facts are HELD roles (User.roleId plus every UserRole row), read from the database by the
 * caller, never the active role: someone holding HR_ADMIN who is currently working as EMPLOYEE is
 * a checker, and someone holding SUPER_ADMIN plus HR_ADMIN who made the request is not, whatever
 * role is active. The route gate (hr:approve on the active role) is separate and never this rule.
 *
 * Order matters, so the first refusal is the most specific: maker, then subject, then role. A
 * SUPER_ADMIN is a checker only as the single-HR fallback: SUPER_ADMIN is itself granted hr:approve,
 * the setting is on AND nobody else holds a non-super-admin approve role. HR approvals never consult approval delegations (S2).
 */
export interface CheckerFacts {
  actorId: string;
  /** HELD roles (S2), read from the database. */
  actorHeldRoles: readonly string[];
  makerId: string;
  subjectUserId: string;
  /** Roles whose grants include hr:approve (SUPER_ADMIN, HR_ADMIN today). */
  approveRoleNames: readonly string[];
  /** Active humans holding a NON-super-admin approve role, minus maker, subject and actor. */
  otherCheckerCount: number;
  /** HrmsSettings.checkerFallbackToSuperAdmin. */
  fallbackOn: boolean;
}

export type CheckerVerdict = { ok: true; viaFallback: boolean } | { ok: false; code: string; message: string };

const SUPER_ADMIN = "SUPER_ADMIN";

/**
 * User.id is utf8mb4_unicode_ci: the database treats "ABC" and "abc" as one person. Callers pass
 * the canonical ids the database returned (B1); comparing case-insensitively is the second line, so
 * a re-cased id can never make the maker or the subject look like someone else.
 *
 * This matches the database only for ASCII ids without trailing spaces. The collation also folds
 * accents and other Unicode equivalents, and as a PAD SPACE collation it ignores trailing spaces
 * ("abc " = "abc"); toLowerCase does neither. That is enough because ids are uuid() (lower-case
 * ASCII hex, no spaces), and it is why the canonical id from the database, not this comparison,
 * is the first line of defence.
 */
export function sameUserId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function checkerVerdict(f: CheckerFacts): CheckerVerdict {
  if (sameUserId(f.actorId, f.makerId)) {
    return { ok: false, code: "HR_SELF_MAKER", message: "You made this request, so someone else must decide it." };
  }
  if (sameUserId(f.actorId, f.subjectUserId)) {
    return { ok: false, code: "HR_SELF_SUBJECT", message: "This change is about you, so someone else must decide it." };
  }
  const regularRoles = new Set(f.approveRoleNames.filter((name) => name !== SUPER_ADMIN));
  if (f.actorHeldRoles.some((role) => regularRoles.has(role))) return { ok: true, viaFallback: false };
  // The fallback is for a super admin whose role is still granted hr:approve (N1): revoking the grant
  // switches the fallback off as surely as the setting does.
  if (f.actorHeldRoles.includes(SUPER_ADMIN) && f.approveRoleNames.includes(SUPER_ADMIN)) {
    if (!f.fallbackOn) {
      return {
        ok: false,
        code: "HR_FALLBACK_OFF",
        message: 'A super admin can decide HR changes only when "Let a super admin approve" is on in HR settings.'
      };
    }
    if (f.otherCheckerCount > 0) {
      return { ok: false, code: "HR_FALLBACK_NOT_NEEDED", message: "An HR admin can decide this, so a super admin can't." };
    }
    return { ok: true, viaFallback: true };
  }
  return { ok: false, code: "HR_NOT_CHECKER", message: "You can't decide HR changes." };
}
