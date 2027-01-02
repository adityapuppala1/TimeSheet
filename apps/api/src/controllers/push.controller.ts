/**
 * Push notifications on a device, mounted at /api/push. Everybody signed in has their own; /settings is for super admins.
 *
 *   GET    /                    whether they are on, my choices, my devices, and the key a browser subscribes with
 *   POST   /devices             this browser, for this session
 *   POST   /devices/check       does this browser's subscription still belong to me?
 *   DELETE /devices/:id
 *   POST   /devices/:id/test    one push that says it works
 *   PUT    /choices
 *   GET    /settings, PUT /settings
 *   POST   /approve             the button of a notification. Without a sign-in: services/push/approve.ts
 *
 * An address is never answered, not even to its owner.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit, { type Options } from "express-rate-limit";
import { requireAuth, requireSuperAdmin } from "../middleware/auth.js";
import { AppError } from "../middleware/error.js";
import { hrRateLimitKey } from "../middleware/hr-shared-rate-limit.js";
import { approveFromPush } from "../services/push/approve.js";
import { addDevice, checkDevice, pushSwitchedOff, removeDevice, viewPush, type PushCaller } from "../services/push/devices.js";
import { sendTrial } from "../services/push/outbox.js";
import { changePushChoices, getPushSettings, savePushSettings } from "../services/push/settings.js";
import { devicesNow } from "../services/push/who.js";

export const pushRouter = Router();
pushRouter.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

const tooMany: Options["handler"] = (_req, _res, next) => next(new AppError(429, "Too many tries. Wait a few minutes and try again.", { code: "PUSH_TOO_MANY" }));
/**
 * For one address, as nobody is known yet. Only what was refused counts, and it is a wide limit: a whole office may sit behind one address, and one person
 * there must not stop everybody's buttons. It saves work; what keeps a guess out is the length of the secret. Exported for the tests.
 */
export const MOST_REFUSALS = 600;
export const refusals = rateLimit({ windowMs: 10 * 60_000, limit: MOST_REFUSALS, standardHeaders: true, skipSuccessfulRequests: true, keyGenerator: hrRateLimitKey("push-approve"), handler: tooMany });
// BEFORE requireAuth: the service worker has no token. A body that is not JSON arrives empty, and is refused like any other.
pushRouter.post("/approve", refusals, async (req, res) => {
  res.json(await approveFromPush(req.body));
});

pushRouter.use(requireAuth);

/** For one person in one workspace, in ten minutes, and per copy of the server. */
const limitEach = (bucket: string, limit: number) =>
  rateLimit({
    windowMs: 10 * 60_000,
    limit,
    standardHeaders: true,
    keyGenerator: hrRateLimitKey(bucket),
    handler: tooMany
  });
/** Adding and removing: a script could otherwise fill the audit log. Exported for the tests. */
export const changes = limitEach("push-changes", 20);
const trials = limitEach("push-trials", 5);
const checks = limitEach("push-checks", 60);

const callerOf = (req: Request): PushCaller => ({ id: req.user!.id, sessionId: req.sessionId, userAgent: req.get("user-agent"), ip: req.ip });

pushRouter.get("/", async (req, res) => {
  res.json(await viewPush(callerOf(req)));
});
pushRouter.post("/devices", changes, async (req, res) => {
  res.status(201).json(await addDevice(callerOf(req), req.body ?? {}));
});
pushRouter.post("/devices/check", checks, async (req, res) => {
  res.json(await checkDevice(callerOf(req), req.body ?? {}));
});
pushRouter.delete("/devices/:id", changes, async (req, res) => {
  await removeDevice(callerOf(req), String(req.params.id));
  res.status(204).send();
});
pushRouter.post("/devices/:id/test", trials, async (req, res) => {
  const [device] = (await devicesNow({ deviceId: String(req.params.id) })).filter((d) => d.userId === req.user!.id);
  if (!device) throw new AppError(404, "This device is not on your list any more.", { code: "PUSH_DEVICE_NOT_FOUND" });
  const result = await sendTrial(device);
  if (result === "OFF") throw pushSwitchedOff();
  if (result !== "SENT") throw new AppError(502, "The notification service of this browser did not take it. Try again later, or switch notifications off and on.", { code: "PUSH_NOT_TAKEN" });
  res.status(204).send();
});
pushRouter.put("/choices", async (req, res) => {
  res.json(await changePushChoices(req.user!.id, req.body ?? {}, req.ip));
});

pushRouter.get("/settings", requireSuperAdmin, async (_req, res) => {
  res.json(await getPushSettings());
});
pushRouter.put("/settings", requireSuperAdmin, async (req, res) => {
  res.json(await savePushSettings({ id: req.user!.id, ip: req.ip }, req.body ?? {}));
});
