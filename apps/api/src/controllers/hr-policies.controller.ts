/**
 * 7.6 HR policies: work from home (/api/attendance/wfh) and probation (/api/attendance/probation),
 * plus one status read the web uses to show or hide them (/api/attendance/hr/status).
 *
 * Every route needs a signed-in person; the services check the plan capability, the workspace
 * switch and who may decide. Admin-only routes check the role here AND in the service.
 */
import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { requireAuth } from "../middleware/auth.js";
import { AppError } from "../middleware/error.js";
import { validate } from "../middleware/validate.js";
import { getAttendanceEntitlements, getAttendanceSettings, isoDate } from "../services/attendance-settings.service.js";
import {
  adminCancelWfh,
  cancelMyWfh,
  decideWfh,
  getMyWfh,
  isWfhOn,
  listTeamWfh,
  listWfhInbox,
  listWfhRequests,
  requestWfh,
  wfhAdminCancelBody,
  wfhDecisionBody,
  wfhQuarterReport,
  wfhRequestBody
} from "../services/work-from-home.service.js";
import { assertProbationActor, confirmBody, confirmProbation, extendBody, extendProbation, isProbationOn, listProbation, myProbation } from "../services/probation.service.js";
import { quarterOf } from "../services/wfh-calc.js";
import { isEmployee } from "../services/people-visibility.service.js";

const ADMIN_ROLES = new Set(["SUPER_ADMIN", "ADMIN"]);
const idParams = z.object({ id: z.string().min(1).max(64) });
const userParams = z.object({ userId: z.string().min(1).max(64) });

/* ------------------------------------------------------------------ *
 * Status
 * ------------------------------------------------------------------ */

export const hrStatusRouter = Router();
hrStatusRouter.use(requireAuth);

/** What the web shows: each flag is the full AND (plan + workspace switch [+ attendance]). */
hrStatusRouter.get("/status", async (req, res) => {
  const [wfh, probation, settings, entitlements, me] = await Promise.all([
    isWfhOn(),
    isProbationOn(),
    getAttendanceSettings(),
    getAttendanceEntitlements(),
    prisma.user.findUnique({ where: { id: req.user!.id }, select: { accountType: true } })
  ]);
  res.json({
    // The caller, not the workspace: own attendance, leave and work from home are for employees.
    employee: isEmployee(me ?? {}),
    wfhEnabled: wfh,
    probationEnabled: probation,
    exitEncashmentEnabled: Boolean(entitlements.hrPoliciesEnabled && entitlements.leaveManagementEnabled && settings.leaveEnabled && settings.exitEncashmentMaxDays != null),
    hrPoliciesEntitled: entitlements.hrPoliciesEnabled
  });
});

/* ------------------------------------------------------------------ *
 * Work from home
 * ------------------------------------------------------------------ */

export const wfhRouter = Router();
wfhRouter.use(requireAuth);

wfhRouter.get("/me", async (req, res) => {
  res.json(await getMyWfh(req.user!.id));
});

wfhRouter.post("/me", validate(z.object({ body: wfhRequestBody })), async (req, res) => {
  const body = wfhRequestBody.parse(req.body);
  res.status(201).json(await requestWfh({ userId: req.user!.id, ...body }));
});

wfhRouter.post("/me/:id/cancel", validate(z.object({ params: idParams })), async (req, res) => {
  res.json(await cancelMyWfh(req.user!.id, String(req.params.id)));
});

wfhRouter.get("/inbox", async (req, res) => {
  res.json(await listWfhInbox({ id: req.user!.id, role: req.user!.role }));
});

wfhRouter.post("/inbox/:id/decision", validate(z.object({ params: idParams, body: wfhDecisionBody })), async (req, res) => {
  const body = wfhDecisionBody.parse(req.body);
  res.json(await decideWfh({ actor: { id: req.user!.id, role: req.user!.role, name: req.user!.name }, requestId: String(req.params.id), decision: body.decision, note: body.note ?? null }));
});

wfhRouter.post("/:id/admin-cancel", validate(z.object({ params: idParams, body: wfhAdminCancelBody })), async (req, res) => {
  const body = wfhAdminCancelBody.parse(req.body);
  res.json(await adminCancelWfh({ id: req.user!.id, role: req.user!.role }, String(req.params.id), body.reason));
});

const teamQuery = z.object({ from: isoDate, to: isoDate });

wfhRouter.get("/team", validate(z.object({ query: teamQuery })), async (req, res) => {
  const q = teamQuery.parse(req.query);
  if (q.to < q.from) throw new AppError(422, "The end date is before the start date.");
  // The same window as the leave team calendar: a range is one screen, not a history export.
  if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > 93) throw new AppError(422, "Choose at most 93 days.");
  res.json(await listTeamWfh({ id: req.user!.id, role: req.user!.role }, q.from, q.to));
});

const reportQuery = z.object({ quarter: z.string().regex(/^\d{4}-Q[1-4]$/, "Use YYYY-Qn, for example 2026-Q4").optional() });

const requestsQuery = reportQuery.extend({ userId: z.string().min(1).max(64).optional() });

// Admins: the open requests behind the report, so one can be cancelled (POST /:id/admin-cancel).
wfhRouter.get("/requests", validate(z.object({ query: requestsQuery })), async (req, res) => {
  const q = requestsQuery.parse(req.query);
  res.json(await listWfhRequests({ id: req.user!.id, role: req.user!.role }, q.quarter ?? quarterOf(new Date().toISOString().slice(0, 10)), q.userId));
});

wfhRouter.get("/report", validate(z.object({ query: reportQuery })), async (req, res) => {
  if (!ADMIN_ROLES.has(req.user!.role)) throw new AppError(403, "Only administrators can see the work-from-home report.");
  const q = reportQuery.parse(req.query);
  res.json(await wfhQuarterReport(q.quarter ?? quarterOf(new Date().toISOString().slice(0, 10))));
});

/* ------------------------------------------------------------------ *
 * Probation
 * ------------------------------------------------------------------ */

export const probationRouter = Router();
probationRouter.use(requireAuth);

/** Plan 5 D5: who acts, as the probation gate reads it (role for the two admin roles, the hr:manage key for the rest). */
const probationActor = (req: Request) => ({ id: req.user!.id, role: req.user!.role, permissions: req.user!.permissions });

probationRouter.get("/me", async (req, res) => {
  res.json({ probation: await myProbation(req.user!.id) });
});

probationRouter.get("/", async (req, res) => {
  const actor = probationActor(req);
  assertProbationActor(actor);
  res.json(await listProbation(actor));
});

probationRouter.post("/:userId/confirm", validate(z.object({ params: userParams, body: confirmBody })), async (req, res) => {
  const body = confirmBody.parse(req.body);
  res.json(await confirmProbation(probationActor(req), String(req.params.userId), body.note ?? null, new Date(), { overrideReason: body.overrideReason ?? null }));
});

probationRouter.post("/:userId/extend", validate(z.object({ params: userParams, body: extendBody })), async (req, res) => {
  const body = extendBody.parse(req.body);
  res.json(await extendProbation(probationActor(req), String(req.params.userId), body.endDate, body.reason));
});
