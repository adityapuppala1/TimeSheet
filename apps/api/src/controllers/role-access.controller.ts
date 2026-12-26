/**
 * /api/settings/role-access: "Roles & access" in Workspace settings (services/role-access.service.ts).
 * Super admins only, by the role they work in now. Mounted ahead of settingsRouter in app.ts.
 *
 *   GET  /          what every role can use, and why not
 *   POST /preview   the same for choices that are not saved yet, with what else stops and what is waiting
 *   PUT  /          save the whole map; 409 when somebody saved in between
 *
 * "Back to standard" for a role is a PUT without that role, and for all roles a PUT of {}.
 */
import { Router } from "express";
import { requireAuth, requireSuperAdmin } from "../middleware/auth.js";
import { getRoleAccess, previewRoleAccess, saveRoleAccess } from "../services/role-access.service.js";

export const roleAccessRouter = Router();
roleAccessRouter.use(requireAuth, requireSuperAdmin);
roleAccessRouter.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

roleAccessRouter.get("/", async (_req, res) => {
  res.json(await getRoleAccess());
});

roleAccessRouter.post("/preview", async (req, res) => {
  res.json(await previewRoleAccess(req.body));
});

roleAccessRouter.put("/", async (req, res) => {
  res.json(await saveRoleAccess({ id: req.user!.id, name: req.user!.name }, req.body));
});
