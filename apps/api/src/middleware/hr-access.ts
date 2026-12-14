/**
 * The route gate for every /api/hr router (People (HR)). Lives here, not in hrms.controller.ts, so
 * the sub-routers hrmsRouter mounts (hr-approvals.controller.ts, and later phases') can use it
 * without an import cycle back to the router that mounts them.
 */
import type { RequestHandler } from "express";
import type { Permission } from "@timesheet/shared";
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
