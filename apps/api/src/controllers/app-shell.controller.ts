/**
 * What a browser needs to install the web app, mounted at /api/app. All of it is public, and none of it is personal.
 *
 *   GET /config                 the same for every workspace, so it is asked before the workspace is known. The service worker's kill switch
 *   GET /manifest.webmanifest   for the workspace of this hostname
 *   GET /icon/:kind             its logo as a square icon; 404 without a logo
 */
import type { AppConfig } from "@timesheet/shared";
import { Router } from "express";
import { env } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { appIcon, buildManifest, isAppIcon } from "../services/app-shell.js";

/** Mounted before the workspace is looked up: it must answer when no workspace can be reached. */
export const appConfigRouter = Router();
appConfigRouter.get("/config", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ serviceWorker: env.SERVICE_WORKER_ENABLED } satisfies AppConfig);
});

export const appShellRouter = Router();
appShellRouter.get("/manifest.webmanifest", async (_req, res) => {
  const manifest = await buildManifest();
  // Asked again each time: a new name or logo reaches the phone within a day of Chrome's own checks.
  res.setHeader("Cache-Control", "no-cache");
  res.type("application/manifest+json").send(JSON.stringify(manifest));
});

appShellRouter.get("/icon/:kind", async (req, res) => {
  const kind = String(req.params.kind);
  if (!isAppIcon(kind)) throw new AppError(404, "There is no such icon.");
  const picture = await appIcon(kind);
  res.setHeader("X-Content-Type-Options", "nosniff");
  // The address changes with the logo.
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.type("png").send(picture);
});
