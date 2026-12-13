/**
 * HRMS (People (HR)) routes, mounted at /api/hr. Phase 1a: the workspace settings and the status.
 * Later phases add their routes here.
 *
 *   GET /status   - any signed-in user. The web gates the People nav from it, so it answers
 *                   booleans; the document storage quota is zeroed for a caller without hr:view.
 *                   Served from a 30-second per-tenant cache (a save drops it); the zeroing is
 *                   per caller, so it is applied here, after the cache.
 *   GET /settings - hr:view. Stays readable after a plan downgrade.
 *   PUT /settings - hr:config. The service parses the body (validate() discards its parse),
 *                   refuses a false-to-true switch the plan lacks, and audits.
 *
 * Gates are permission keys, never role names. SUPER_ADMIN passes through its seeded hr:* grants
 * like anyone else; ADMIN holds every key except hr:*, so "is an admin" is exactly the check that
 * must not appear here.
 */
import { Router, type RequestHandler } from "express";
import { canViewHrms, permissions, type Permission } from "@timesheet/shared";
import { requireAuth } from "../middleware/auth.js";
import { AppError } from "../middleware/error.js";
import { getHrmsSettings, getHrmsStatusCached, saveHrmsSettings } from "../services/hrms-settings.service.js";

/**
 * Passes only when the exact key is in the caller's resolved permission list; a missing list is a
 * refusal. No role-name shortcut: SUPER_ADMIN passes through its seeded hr:* grants. Exported for
 * the later /api/hr routers.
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

export const hrmsRouter = Router();
hrmsRouter.use(requireAuth);

hrmsRouter.get("/status", async (req, res) => {
  const status = await getHrmsStatusCached();
  res.json({
    entitled: status.entitled,
    enabled: status.enabled,
    documentStorageMb: canViewHrms(req.user) ? status.documentStorageMb : 0
  });
});

hrmsRouter.get("/settings", requireHrAccess(permissions.HR_VIEW), async (_req, res) => {
  res.json(await getHrmsSettings());
});

hrmsRouter.put("/settings", requireHrAccess(permissions.HR_CONFIG), async (req, res) => {
  res.json(await saveHrmsSettings({ id: req.user!.id, ip: req.ip }, req.body));
});
