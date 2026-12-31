/**
 * Signing in with fingerprint or face, mounted at /api/auth. The contract: packages/shared/src/device-keys.ts and docs/API.md.
 *
 *   POST /login/device-key/options, POST /login/device-key   nobody is signed in yet
 *   GET /device-keys, POST /device-keys/options, POST /device-keys, DELETE /device-keys/:id   one's own phones
 *   GET /device-keys/settings, PUT /device-keys/settings     super admins: the workspace's switch
 *
 * An administrator reaches somebody else's phones under /api/users/:id/device-keys (user.controller.ts).
 */
import { Router, type Request } from "express";
import { requireAuth, requireSuperAdmin } from "../middleware/auth.js";
import { addDeviceKey, removeDeviceKey, startAddingKey, viewDeviceKeys, type KeyOwner } from "../services/device-keys/keys.js";
import { deviceKeyOrigin } from "../services/device-keys/origin.js";
import { readDeviceKeySettings, saveDeviceKeySettings } from "../services/device-keys/settings.js";
import { signInWithDeviceKey, startSignIn } from "../services/device-keys/sign-in.js";
import { attachDeviceId } from "../utils/device-cookie.js";
import { REFRESH_COOKIE, refreshCookieOptions } from "../utils/refresh-cookie.js";

export const deviceKeysRouter = Router();
const ownerOf = (req: Request): KeyOwner => ({ id: req.user!.id, sessionId: req.sessionId, ip: req.ip });

deviceKeysRouter.post("/login/device-key/options", async (req, res) => {
  // The address is asked for now as well, so that nobody is asked for a finger in vain.
  await deviceKeyOrigin(req);
  res.json(await startSignIn(req.body));
});
deviceKeysRouter.post("/login/device-key", async (req, res) => {
  const origin = await deviceKeyOrigin(req);
  const result = await signInWithDeviceKey(req.body, { origin, userAgent: req.headers["user-agent"], ip: req.ip, browserId: attachDeviceId(req, res) });
  res.cookie(REFRESH_COOKIE, result.refreshToken, refreshCookieOptions(result.refreshTokenExpiresAt, result.persistentCookie));
  res.json({ accessToken: result.accessToken, user: result.user });
});

deviceKeysRouter.get("/device-keys", requireAuth, async (req, res) => {
  res.json(await viewDeviceKeys(ownerOf(req)));
});
deviceKeysRouter.get("/device-keys/settings", requireAuth, requireSuperAdmin, async (_req, res) => {
  res.json(await readDeviceKeySettings());
});
deviceKeysRouter.put("/device-keys/settings", requireAuth, requireSuperAdmin, async (req, res) => {
  res.json(await saveDeviceKeySettings({ id: req.user!.id, ip: req.ip }, req.body));
});
deviceKeysRouter.post("/device-keys/options", requireAuth, async (req, res) => {
  await deviceKeyOrigin(req);
  res.json(await startAddingKey(ownerOf(req), req.body));
});
deviceKeysRouter.post("/device-keys", requireAuth, async (req, res) => {
  const origin = await deviceKeyOrigin(req);
  res.status(201).json(await addDeviceKey(ownerOf(req), origin, req.body));
});
deviceKeysRouter.delete("/device-keys/:id", requireAuth, async (req, res) => {
  await removeDeviceKey({ id: req.user!.id, ip: req.ip }, req.user!.id, String(req.params.id));
  res.status(204).end();
});
