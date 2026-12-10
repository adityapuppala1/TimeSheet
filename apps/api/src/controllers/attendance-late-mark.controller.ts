/**
 * /api/attendance/late-marks — 7.x late-mark rules (attendance-late-mark.service.ts).
 *
 *   GET  /me                 the caller's own month and proposals ({ enabled: false } while off)
 *   GET  /                   proposals in the caller's Team scope (managers: direct reports, admins: all)
 *   POST /:id/confirm        SUPER_ADMIN: confirm, one ledger deduction
 *   POST /:id/waive          SUPER_ADMIN: waive, reason required
 *   POST /:id/reverse        SUPER_ADMIN: reverse a confirmed one, reason required, one compensating entry
 *   POST /:id/keep           SUPER_ADMIN: "Keep as is" on a confirmed one flagged for review, reason
 *                            required, audited, no ledger write
 *   POST /recalculate        SUPER_ADMIN: evaluate now (optionally one month)
 *
 * Every route needs attendance on (workspace toggle AND plan). The decisions are the SUPER_ADMIN's,
 * the same role as a manual leave-balance adjustment; the service checks the role again, because a
 * route guard alone is one refactor away from gone.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireSuperAdmin } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { assertAttendanceOn } from "../services/attendance-punch.service.js";
import {
  confirmBody,
  confirmLateMark,
  getMyLateMarks,
  lateMarkListQuery,
  listLateMarks,
  reasonBody,
  recalculateBody,
  recalculateLateMarks,
  keepLateMark,
  reverseLateMark,
  waiveLateMark
} from "../services/attendance-late-mark.service.js";

export const lateMarkRouter = Router();

const idParams = z.object({ id: z.string().min(1).max(64) });
const actorOf = (req: { user?: { id: string; role: string; name?: string | null } }) => ({ id: req.user!.id, role: req.user!.role, name: req.user!.name ?? null });

lateMarkRouter.get("/me", requireAuth, async (req, res) => {
  res.json(await getMyLateMarks(req.user!.id));
});

lateMarkRouter.get("/", requireAuth, validate(z.object({ query: lateMarkListQuery })), async (req, res) => {
  await assertAttendanceOn();
  res.json(await listLateMarks(actorOf(req), lateMarkListQuery.parse(req.query)));
});

lateMarkRouter.post("/recalculate", requireAuth, requireSuperAdmin, validate(z.object({ body: recalculateBody })), async (req, res) => {
  await assertAttendanceOn();
  res.json(await recalculateLateMarks(actorOf(req), recalculateBody.parse(req.body ?? {}).month));
});

lateMarkRouter.post("/:id/confirm", requireAuth, requireSuperAdmin, validate(z.object({ params: idParams, body: confirmBody })), async (req, res) => {
  await assertAttendanceOn();
  const { id } = idParams.parse(req.params);
  res.json(await confirmLateMark(actorOf(req), id, confirmBody.parse(req.body ?? {}).note ?? null));
});

lateMarkRouter.post("/:id/waive", requireAuth, requireSuperAdmin, validate(z.object({ params: idParams, body: reasonBody })), async (req, res) => {
  await assertAttendanceOn();
  const { id } = idParams.parse(req.params);
  res.json(await waiveLateMark(actorOf(req), id, reasonBody.parse(req.body).reason));
});

lateMarkRouter.post("/:id/reverse", requireAuth, requireSuperAdmin, validate(z.object({ params: idParams, body: reasonBody })), async (req, res) => {
  await assertAttendanceOn();
  const { id } = idParams.parse(req.params);
  res.json(await reverseLateMark(actorOf(req), id, reasonBody.parse(req.body).reason));
});

lateMarkRouter.post("/:id/keep", requireAuth, requireSuperAdmin, validate(z.object({ params: idParams, body: reasonBody })), async (req, res) => {
  await assertAttendanceOn();
  const { id } = idParams.parse(req.params);
  res.json(await keepLateMark(actorOf(req), id, reasonBody.parse(req.body).reason));
});
