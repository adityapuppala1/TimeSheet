/**
 * /api/attendance/admin/welcome-moments: the designs of holidays on the phone Home. Mounted by attendance-settings.controller.ts, whose gate
 * (a super admin, or an HR Admin holding hr:config) is the one of the holiday calendars. The two switches are saved with its PUT /settings.
 */
import type { Router } from "express";
import rateLimit from "express-rate-limit";
import { WELCOME_TEXT_LIMITS } from "@timesheet/shared";
import { z } from "zod";
import { requireTenantContext } from "../config/tenant-context.js";
import { validate } from "../middleware/validate.js";
import { assertAttendanceEntitled } from "../services/attendance-settings.service.js";
import { acceptDraft, changeWelcome, draftMissingWelcomes, draftWelcome, dropDraft, putBackBuiltIn, welcomeMomentsAdmin } from "../services/welcome-moments/admin.js";

const params = z.object({ key: z.string().regex(/^[a-z0-9-]{1,80}$/, "Unknown holiday") });
const changeBody = z.strictObject({ enabled: z.boolean().optional(), recipe: z.unknown().optional() }).refine((b) => b.enabled !== undefined || b.recipe !== undefined, "Nothing to change.");
const aiBody = z.strictObject({ wish: z.string().trim().max(WELCOME_TEXT_LIMITS.wish).optional() });
const useBody = z.strictObject({ updatedAt: z.iso.datetime() });

/** On top of the AI budget: a held-down button should not reach it. */
const aiLimit = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, keyGenerator: (req) => `welcome-ai:${requireTenantContext().orgId}:${req.user?.id ?? "anon"}` });

const keyOf = (req: { params: Record<string, unknown> }) => String(req.params.key);

export function welcomeMomentRoutes(router: Router): void {
  router.get("/welcome-moments", async (_req, res) => {
    res.json(await welcomeMomentsAdmin());
  });
  router.post("/welcome-moments/ai-missing", aiLimit, async (req, res) => {
    await assertAttendanceEntitled();
    res.status(202).json(await draftMissingWelcomes(req.user!.id));
  });
  router.put("/welcome-moments/:key", validate(z.object({ params, body: changeBody })), async (req, res) => {
    await assertAttendanceEntitled();
    res.json(await changeWelcome(req.user!.id, keyOf(req), changeBody.parse(req.body)));
  });
  router.post("/welcome-moments/:key/built-in", validate(z.object({ params })), async (req, res) => {
    await assertAttendanceEntitled();
    res.json(await putBackBuiltIn(req.user!.id, keyOf(req)));
  });
  router.post("/welcome-moments/:key/ai", aiLimit, validate(z.object({ params, body: aiBody })), async (req, res) => {
    await assertAttendanceEntitled();
    res.json(await draftWelcome(req.user!.id, keyOf(req), aiBody.parse(req.body).wish || undefined));
  });
  router.post("/welcome-moments/:key/draft/use", validate(z.object({ params, body: useBody })), async (req, res) => {
    await assertAttendanceEntitled();
    res.json(await acceptDraft(req.user!.id, keyOf(req), useBody.parse(req.body).updatedAt));
  });
  router.delete("/welcome-moments/:key/draft", validate(z.object({ params })), async (req, res) => {
    await assertAttendanceEntitled();
    res.json(await dropDraft(req.user!.id, keyOf(req)));
  });
}
