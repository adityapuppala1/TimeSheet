/**
 * The route gate for every /api/hr router (People (HR)). Lives here, not in hrms.controller.ts, so
 * the sub-routers hrmsRouter mounts (hr-approvals.controller.ts, and later phases') can use it
 * without an import cycle back to the router that mounts them.
 */
import type { RequestHandler } from "express";
import { canChangeHrReachSettings, canChangeHrSettings, permissions, SUPER_ADMIN_ONLY_MESSAGE, type Permission } from "@timesheet/shared";
import { AppError } from "./error.js";

/**
 * Passes only when the exact key is in the caller's resolved permission list; a missing list is a
 * refusal. No role-name shortcut: SUPER_ADMIN passes through its seeded hr:* grants.
 *
 * This route gate is never the maker-checker (S2) approval check: holding hr:approve gets a caller
 * to an approval route, and the approval itself must still be judged on the change (not the maker,
 * the checker rules) in the service.
 */
export function requireHrAccess(key: Permission): RequestHandler {
  return (req, _res, next) => {
    const granted = req.user?.permissions;
    if (Array.isArray(granted) && granted.includes(key)) return next();
    next(new AppError(403, "Forbidden"));
  };
}

/**
 * Passes when ANY of the exact keys is in the caller's resolved permission list; a missing list is a refusal.
 * Plan 3b: the policy library and the privacy notice are read by hr:view OR hr:config (who edits a policy reads
 * it), as their services allow. The same "never the maker-checker check" note as requireHrAccess applies.
 */
export function requireAnyHrAccess(...keys: readonly Permission[]): RequestHandler {
  return (req, _res, next) => {
    const granted = req.user?.permissions;
    if (Array.isArray(granted) && keys.some((key) => granted.includes(key))) return next();
    next(new AppError(403, "Forbidden"));
  };
}

/**
 * The WRITE routes of module settings: a super admin or an HR Admin (access round, 26 Dec 2026). The role is the ACTIVE one, so a super
 * admin who works as a manager is refused, and the role alone is not enough without hr:config. Fields only a super admin changes are
 * refused in the services (services/super-admin-settings.ts). Reads, and HR's own work with hr:config, stay on requireHrAccess.
 */
export const requireHrSettings: RequestHandler = (req, _res, next) => {
  if (canChangeHrSettings(req.user)) return next();
  const holdsKey = req.user?.permissions?.includes(permissions.HR_CONFIG) ?? false;
  next(holdsKey ? new AppError(403, "Only a super admin or an HR Admin can change HR settings.", { code: "HR_SETTINGS_ROLE" }) : new AppError(403, "Forbidden"));
};

/** Whole routes of module settings that stay with a super admin: who sits on the private-report committee. */
export const requireHrReachSettings: RequestHandler = (req, res, next) => {
  if (canChangeHrReachSettings(req.user)) return next();
  if (canChangeHrSettings(req.user)) return next(new AppError(403, SUPER_ADMIN_ONLY_MESSAGE, { code: "SETTING_SUPER_ADMIN_ONLY" }));
  return requireHrSettings(req, res, next);
};

/**
 * What Workspace settings > Attendance & Leave reads and writes: a super admin, as before, or an HR Admin with hr:config. Not for any
 * other admin power: imports, exports, data sources and decisions on people stay on requireSuperAdmin.
 */
export const requireAttendanceSettings: RequestHandler = (req, _res, next) => {
  if (req.user?.role === "SUPER_ADMIN" || canChangeHrSettings(req.user)) return next();
  next(new AppError(403, "Forbidden"));
};
