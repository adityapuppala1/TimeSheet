/**
 * 7.0.0 kiosk / QR punch (services/attendance-kiosk.service.ts has the rules).
 *
 *   /api/attendance/admin/kiosks   SUPER_ADMIN, or HR_ADMIN with hr:config: list, create (token shown once), rename / re-site,
 *                                  rotate (new token shown once), revoke
 *   /api/attendance/kiosk
 *     GET  /status        signed in: is kiosk punch on
 *     GET  /device/code   PUBLIC, the device token in `X-Kiosk-Token` is the credential. Per-IP limit.
 *     GET  /device/code/used?nonce=  PUBLIC, same credential: has the shown code been used yet?
 *     POST /punch         signed in: { code, verificationId? }. Per-IP limit.
 *
 * The tenant is the Host (resolveTenant runs before both), so a device or a code only ever reaches
 * its own workspace.
 */
import { Router, type Request } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { requireAttendanceSettings } from "../middleware/hr-access.js";
import { allowanceEach } from "../middleware/request-limits.js";
import { validate } from "../middleware/validate.js";
import { tellRoleHolders } from "../services/admin-notices.js";
import { createKiosk, isKioskOn, issueKioskCode, kioskCodeUsed, kioskPunch, listKiosks, revokeKiosk, rotateKiosk, updateKiosk } from "../services/attendance-kiosk.service.js";
import { assertAttendanceEntitled } from "../services/attendance-settings.service.js";

export const kioskBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    siteId: z.string().min(1).max(64).nullable().optional()
  })
  .strict();

export const kioskPunchBody = z
  .object({
    code: z.string().min(1).max(400),
    verificationId: z.string().min(1).max(64).nullable().optional()
  })
  .strict();

const idParams = z.object({ id: z.string().min(1).max(64) });

export const kioskAdminRouter = Router();
kioskAdminRouter.use(requireAuth, requireAttendanceSettings);

/** Whoever holds a kiosk's token can show codes to punch in with, so the super admins hear of each one an HR admin hands out. */
async function tellSuperAdmins(req: Request, what: string): Promise<void> {
  if (req.user!.role === "SUPER_ADMIN") return;
  await tellRoleHolders(["SUPER_ADMIN"], req.user!.id, {
    title: `${req.user!.name} ${what}`,
    body: "The device with its token shows the code people punch in with. You can revoke it in Settings.",
    link: "/app/settings?tab=attendance&section=kiosk"
  });
}

kioskAdminRouter.get("/", async (_req, res) => {
  res.json({ items: await listKiosks(), enabled: await isKioskOn() });
});

kioskAdminRouter.post("/", validate(z.object({ body: kioskBody })), async (req, res) => {
  await assertAttendanceEntitled();
  const body = kioskBody.parse(req.body);
  const created = await createKiosk(body, req.user!.id);
  await tellSuperAdmins(req, "added a kiosk");
  res.status(201).json(created);
});

kioskAdminRouter.put("/:id", validate(z.object({ params: idParams, body: kioskBody.partial() })), async (req, res) => {
  await assertAttendanceEntitled();
  const body = kioskBody.partial().parse(req.body);
  res.json(await updateKiosk(String(req.params.id), body, req.user!.id));
});

kioskAdminRouter.post("/:id/rotate", validate(z.object({ params: idParams })), async (req, res) => {
  await assertAttendanceEntitled();
  const rotated = await rotateKiosk(String(req.params.id), req.user!.id);
  await tellSuperAdmins(req, "gave a kiosk a new token");
  res.json(rotated);
});

kioskAdminRouter.post("/:id/revoke", validate(z.object({ params: idParams })), async (req, res) => {
  await revokeKiosk(String(req.params.id), req.user!.id);
  res.status(204).end();
});

export const kioskRouter = Router();

// A kiosk asks for a code about twice a minute; 30 a minute per IP leaves room for a few devices
// behind one NAT and makes guessing a 256-bit token pointless.
const deviceLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true });
// For each person, not for the office: everybody at one door has the same address. The code is signed and works once.
const punchLimiter = allowanceEach(20);

kioskRouter.get("/status", requireAuth, async (_req, res) => {
  res.json({ enabled: await isKioskOn() });
});

kioskRouter.get("/device/code", deviceLimiter, async (req, res) => {
  const token = req.get("x-kiosk-token");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  res.json(await issueKioskCode(token));
});

// The screen asks every few seconds whether its code has been used, to show a fresh one at once.
const usedLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true });

kioskRouter.get("/device/code/used", usedLimiter, async (req, res) => {
  const token = req.get("x-kiosk-token");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  res.json(await kioskCodeUsed(token, typeof req.query.nonce === "string" ? req.query.nonce : null));
});

kioskRouter.post("/punch", punchLimiter, requireAuth, validate(z.object({ body: kioskPunchBody })), async (req, res) => {
  const body = kioskPunchBody.parse(req.body);
  const result = await kioskPunch({ userId: req.user!.id, code: body.code, verificationId: body.verificationId ?? null, ip: req.ip ?? null, userAgent: req.get("user-agent")?.slice(0, 500) ?? null });
  res.status(result.created ? 201 : 200).json(result);
});
