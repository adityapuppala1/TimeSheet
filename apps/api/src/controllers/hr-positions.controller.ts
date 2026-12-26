/**
 * Positions and the headcount plan (programme phase 2), two routers mounted by hrmsRouter before /people:
 *
 *   hrPositionsRouter at /positions
 *     GET  /, /summary, /chart                        hr:view
 *     GET  /:id                                       signed in: hr:view, or a person its approval asked or belongs to (404 otherwise)
 *     POST /, PUT /:id                                hr:manage, write limiter
 *     POST /record; GET and POST /backfill            hr:config (the writes with the limiter)
 *     POST /:id/submit, /withdraw, /freeze, /unfreeze, /close; PUT /:id/holder    hr:manage, write limiter
 *   hrHeadcountPlanRouter at /headcount-plan          GET / hr:view; PUT / hr:config, write limiter
 *
 * The usual HR route rules (hr-organisation.controller.ts). Reads stay open when the module is off; the services refuse writes.
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import { hrPositionActions, hrStrictObject, permissions } from "@timesheet/shared";
import { requireHrAccess } from "../middleware/hr-access.js";
import { hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrHumansOnly } from "../middleware/hr-humans-only.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { previewHrPositionBackfill, runHrPositionBackfill } from "../services/hr-positions/backfill.service.js";
import { getHrHeadcountPlan, saveHrHeadcountPlan } from "../services/hr-positions/headcount-plan.service.js";
import { positionNotFound } from "../services/hr-positions/position-shared.js";
import {
  actOnHrPosition,
  createHrPosition,
  getHrPosition,
  getHrPositionChart,
  getHrPositionSummary,
  listHrPositions,
  recordHrPosition,
  setHrPositionHolder,
  submitHrPosition,
  updateHrPosition,
  withdrawHrPosition
} from "../services/hr-positions/positions.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn, isHrRouteId } from "./hr-documents.controller.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);

// The key first: a refused caller costs no read.
const views: RequestHandler[] = [requireHrAccess(permissions.HR_VIEW), hrHumansOnly];
const manages: RequestHandler[] = [requireHrAccess(permissions.HR_MANAGE), hrHumansOnly];
const configures: RequestHandler[] = [requireHrAccess(permissions.HR_CONFIG), hrHumansOnly];
const writeLimiter = hrWriteRateLimit("positions");

const errorTail: (RequestHandler | ErrorRequestHandler)[] = [hrFormErrors("HR_POSITION_INVALID"), hrRouteErrors("hr-positions")];
const router = () => {
  const r = Router();
  r.use(hrNoStore, hrSignedIn);
  return r;
};

/* ----------------------------- /positions ----------------------------- */

export const hrPositionsRouter = router();
hrPositionsRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : positionNotFound());
});

hrPositionsRouter.get("/", ...views, async (req, res) => {
  res.json(await listHrPositions(hrActorOf(req), req.query));
});

hrPositionsRouter.get("/summary", ...views, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrPositionSummary());
});

hrPositionsRouter.get("/chart", ...views, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrPositionChart());
});

hrPositionsRouter.get("/backfill", ...configures, async (req, res) => {
  nothing.parse(req.query);
  res.json(await previewHrPositionBackfill());
});

hrPositionsRouter.post("/backfill", ...configures, writeLimiter, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await runHrPositionBackfill(hrActorOf(req)));
});

hrPositionsRouter.post("/record", ...configures, writeLimiter, async (req, res) => {
  res.json(await recordHrPosition(hrActorOf(req), bodyOf(req)));
});

hrPositionsRouter.post("/", ...manages, writeLimiter, async (req, res) => {
  res.json(await createHrPosition(hrActorOf(req), bodyOf(req)));
});

hrPositionsRouter.get("/:id", hrHumansOnly, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrPosition(hrActorOf(req), idOf(req)));
});

hrPositionsRouter.put("/:id", ...manages, writeLimiter, async (req, res) => {
  res.json(await updateHrPosition(hrActorOf(req), idOf(req), bodyOf(req)));
});

hrPositionsRouter.put("/:id/holder", ...manages, writeLimiter, async (req, res) => {
  res.json(await setHrPositionHolder(hrActorOf(req), idOf(req), bodyOf(req)));
});

hrPositionsRouter.post("/:id/submit", ...manages, writeLimiter, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await submitHrPosition(hrActorOf(req), idOf(req)));
});

hrPositionsRouter.post("/:id/withdraw", ...manages, writeLimiter, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await withdrawHrPosition(hrActorOf(req), idOf(req)));
});

for (const action of hrPositionActions) {
  hrPositionsRouter.post(`/:id/${action}`, ...manages, writeLimiter, async (req, res) => {
    nothing.parse(bodyOf(req));
    res.json(await actOnHrPosition(hrActorOf(req), idOf(req), action));
  });
}

hrPositionsRouter.use(...errorTail);

/* --------------------------- /headcount-plan --------------------------- */

export const hrHeadcountPlanRouter = router();

hrHeadcountPlanRouter.get("/", ...views, async (req, res) => {
  res.json(await getHrHeadcountPlan(hrActorOf(req), req.query));
});

hrHeadcountPlanRouter.put("/", ...configures, writeLimiter, async (req, res) => {
  res.json(await saveHrHeadcountPlan(hrActorOf(req), bodyOf(req)));
});

hrHeadcountPlanRouter.use(...errorTail);
