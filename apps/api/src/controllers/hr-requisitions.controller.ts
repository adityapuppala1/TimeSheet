/**
 * Requisitions and approval requests (programme phase 2), two routers mounted by hrmsRouter before /people. Both are open to every
 * signed-in person: the services decide by relation (services/hr-requisitions/access.ts), and an id someone may not see is the 404
 * of an unknown one.
 *
 *   hrRequisitionsRouter at /requisitions
 *     GET  /access                                    getHrHiringAccess
 *     GET  /options, /people?q=                       may raise (options: or hr:view); the search has its own limiter
 *     POST /path, /draft-description                  may raise; own limiters (the draft may call AI)
 *     GET  /, /:id                                    what they may see
 *     POST /; PUT /:id; POST /:id/submit, /withdraw, /cancel    may raise; the requester or hr:manage. Write limiter
 *   hrApprovalRequestsRouter at /approval-requests
 *     GET  /inbox                                     what waits for them
 *     POST /:id/decision                              the person the step names, write limiter
 *     POST /:id/reassign                              hr:config, write limiter
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import { hrStrictObject, permissions } from "@timesheet/shared";
import { z } from "zod";
import { AppError } from "../middleware/error.js";
import { requireHrAccess } from "../middleware/hr-access.js";
import { hrHiringPreviewRateLimit, hrHiringSearchRateLimit, hrJobDraftRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrHumansOnly } from "../middleware/hr-humans-only.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { decideHrApproval, listHrApprovalInbox, reassignHrApproval } from "../services/hr-approval-requests/approval-requests.service.js";
import { assertCanRaiseHrRequisitions, getHrHiringAccess, searchHrHiringPeople } from "../services/hr-requisitions/access.js";
import {
  cancelHrRequisition,
  createHrRequisition,
  draftHrRequisitionDescription,
  getHrRequisition,
  getHrRequisitionOptions,
  listHrRequisitions,
  previewHrRequisitionPath,
  submitHrRequisition,
  updateHrRequisition,
  withdrawHrRequisition
} from "../services/hr-requisitions/requisitions.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn, isHrRouteId } from "./hr-documents.controller.js";
import { approvalKindOpen, approvalKindsOff } from "../services/module-access-kinds.js";

const nothing = hrStrictObject({});
const peopleQuery = hrStrictObject({ q: z.string().max(100, "Use a shorter search.") });
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);

const errorTail = (code: string, tag: string): (RequestHandler | ErrorRequestHandler)[] => [hrFormErrors(code), hrRouteErrors(tag)];
const router = () => {
  const r = Router();
  r.use(hrNoStore, hrSignedIn);
  return r;
};

/* ---------------------------- /requisitions ---------------------------- */

const writeLimiter = hrWriteRateLimit("requisitions");
/** Before a limiter, so a refused caller spends none of it. */
const raises: RequestHandler = async (req, _res, next) => {
  try {
    await assertCanRaiseHrRequisitions(hrActorOf(req));
    next();
  } catch (error) {
    next(error);
  }
};

export const hrRequisitionsRouter = router();
hrRequisitionsRouter.use(hrHumansOnly);
hrRequisitionsRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : new AppError(404, "This requisition was not found.", { code: "HR_REQUISITION_NOT_FOUND" }));
});

hrRequisitionsRouter.get("/access", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrHiringAccess(hrActorOf(req)));
});

hrRequisitionsRouter.get("/options", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrRequisitionOptions(hrActorOf(req)));
});

hrRequisitionsRouter.get("/people", raises, hrHiringSearchRateLimit, async (req, res) => {
  res.json(await searchHrHiringPeople(peopleQuery.parse(req.query).q));
});

hrRequisitionsRouter.post("/path", raises, hrHiringPreviewRateLimit, async (req, res) => {
  res.json(await previewHrRequisitionPath(hrActorOf(req), bodyOf(req)));
});

hrRequisitionsRouter.post("/draft-description", raises, hrJobDraftRateLimit, async (req, res) => {
  res.json(await draftHrRequisitionDescription(hrActorOf(req), bodyOf(req)));
});

hrRequisitionsRouter.get("/", async (req, res) => {
  res.json(await listHrRequisitions(hrActorOf(req), req.query));
});

hrRequisitionsRouter.post("/", raises, writeLimiter, async (req, res) => {
  res.json(await createHrRequisition(hrActorOf(req), bodyOf(req)));
});

hrRequisitionsRouter.get("/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrRequisition(hrActorOf(req), idOf(req)));
});

hrRequisitionsRouter.put("/:id", writeLimiter, async (req, res) => {
  res.json(await updateHrRequisition(hrActorOf(req), idOf(req), bodyOf(req)));
});

for (const [action, run] of [["submit", submitHrRequisition], ["withdraw", withdrawHrRequisition], ["cancel", cancelHrRequisition]] as const) {
  hrRequisitionsRouter.post(`/:id/${action}`, writeLimiter, async (req, res) => {
    nothing.parse(bodyOf(req));
    res.json(await run(hrActorOf(req), idOf(req)));
  });
}

hrRequisitionsRouter.use(...errorTail("HR_REQUISITION_INVALID", "hr-requisitions"));

/* -------------------------- /approval-requests -------------------------- */

const decisionLimiter = hrWriteRateLimit("approvals");

export const hrApprovalRequestsRouter = router();
hrApprovalRequestsRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : new AppError(404, "This approval request was not found.", { code: "HR_APPROVAL_NOT_FOUND" }));
});

hrApprovalRequestsRouter.get("/inbox", hrHumansOnly, async (req, res) => {
  nothing.parse(req.query);
  res.json(await listHrApprovalInbox(hrActorOf(req).id, approvalKindsOff(req.user)));
});

hrApprovalRequestsRouter.post("/:id/decision", hrHumansOnly, approvalKindOpen, decisionLimiter, async (req, res) => {
  res.json(await decideHrApproval(hrActorOf(req), idOf(req), bodyOf(req)));
});

hrApprovalRequestsRouter.post("/:id/reassign", requireHrAccess(permissions.HR_CONFIG), hrHumansOnly, approvalKindOpen, decisionLimiter, async (req, res) => {
  res.json(await reassignHrApproval(hrActorOf(req), idOf(req), bodyOf(req)));
});

hrApprovalRequestsRouter.use(...errorTail("HR_APPROVAL_INVALID", "hr-approval-requests"));
