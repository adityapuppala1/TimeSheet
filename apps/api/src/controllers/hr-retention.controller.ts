/**
 * HRMS phase 6 routes, mounted by hrmsRouter (whose router-wide requireAuth runs first) at /retention: the retention
 * queue, the preview, the hold, the RETENTION_ERASE request and the candidate erase (plan 6 Task 5; D10, D13).
 *
 *   GET    /cases?view=due|coming_up|held        hr:config                      listHrRetentionQueue
 *   GET    /cases/:caseId/preview                hr:config                      previewHrRetentionCase (audited)
 *   POST   /cases/:caseId/hold                   hr:config, write limiter       holdHrRetentionCase { reason, until }
 *   POST   /cases/:caseId/release                hr:config, write limiter       releaseHrRetentionCase (no body)
 *   POST   /cases/:caseId/erase-requests         hr:config, write limiter       requestHrRetentionErase { previewHash, reason } (USER cases)
 *   POST   /cases/:caseId/erase-now              hr:config, write limiter       eraseHrPreJoinerNow { previewHash, confirm: "ERASE" }
 *                                                                               (PRE_JOINER cases; the service also needs hr:approve)
 *   GET    /needs-exit-date                      hr:config                      listHrRetentionNeedsExitDate (gap fix C2)
 *   POST   /people/:userId/exit-date             hr:manage, write limiter       setHrFormerEmployeeExitDate { lastWorkingDate }
 *                                                                               (gap fix C2; audited, never about yourself)
 *
 * THE RULES (the 3a-5 HR route rules, the pieces reused from hr-documents.controller.ts):
 *   - Every route is hr:config FIRST (requireHrAccess, a permission key, never a role name): an ADMIN, HR without
 *     hr:config, a manager or an employee gets 403 and no service runs. The one exception is the C2 exit-day write, hr:manage
 *     (an HR records action; the service checks it again). The services judge the rest (core on, 403
 *     HRMS_MODULE_OFF; hr:approve for the erase-now; the case's kind and visibility; blockers and the preview hash).
 *   - The actor is always req.user with req.ip; nothing in a body names an actor (an unknown key is the fixed 422).
 *   - A :caseId that is not 1-191 characters is the SAME 404 as an unknown id, before any gate (no oracle).
 *   - validate() discards its parse, so every body is parsed here with the STRICT shared schema and the parsed value goes
 *     to the service, which parses again. A query has known keys only. Any ZodError is 422 HR_RETENTION_INVALID with the
 *     first issue's fixed message.
 *   - Writes spend the HR write allowance (hrWriteRateLimit("retention"): the checklist allowance's bucket), after the gate.
 *   - Every response, refusals included, is Cache-Control: no-store + Pragma: no-cache.
 *   - Errors: AppErrors pass through; then hrRouteErrors("hr-retention") (lock contention 409 HR_REQUEST_BUSY; anything
 *     else a generic 500 logged by code only).
 *   - Nothing AI, search or analytics imports this file (hr-documents-ai-boundary.test.ts, D15).
 */
import { Router, type Request } from "express";
import { z } from "zod";
import { hrPreJoinerEraseSchema, hrRetentionEraseRequestSchema, hrRetentionExitDateSchema, hrRetentionHoldSchema, hrStrictObject, permissions } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireHrAccess } from "../middleware/hr-access.js";
import { hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { hrRetentionCaseNotFound } from "../services/hr-retention/anonymiser.js";
import { requestHrRetentionErase } from "../services/hr-retention/retention-erase.handler.js";
import { holdHrRetentionCase, listHrRetentionQueue, releaseHrRetentionCase } from "../services/hr-retention/retention-cases.js";
import { previewHrRetentionCase } from "../services/hr-retention/retention-preview.js";
import { eraseHrPreJoinerNow } from "../services/hr-retention/pre-joiner-erase.js";
import { listHrRetentionNeedsExitDate, setHrFormerEmployeeExitDate } from "../services/hr-retention/retention-exit-date.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn, isHrRouteId } from "./hr-documents.controller.js";

const ROUTE_TAG = "hr-retention";
const QUERY_MESSAGE = "Check the filters and try again.";

const noQuery = hrStrictObject({});
const noBody = hrStrictObject({});
const queueQuery = hrStrictObject({ view: z.string(QUERY_MESSAGE).max(20, QUERY_MESSAGE).optional() });

const bodyOf = (req: Request): unknown => req.body ?? {};
const caseIdOf = (req: Request) => String(req.params.caseId);

const configures = requireHrAccess(permissions.HR_CONFIG);
const writeLimiter = hrWriteRateLimit("retention");

export const hrRetentionRouter = Router();
hrRetentionRouter.use(hrNoStore, hrSignedIn);
hrRetentionRouter.param("caseId", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : hrRetentionCaseNotFound());
});
hrRetentionRouter.param("userId", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" }));
});

hrRetentionRouter.get("/cases", configures, async (req, res) => {
  const query = queueQuery.parse(req.query);
  res.json(await listHrRetentionQueue(hrActorOf(req), query));
});

hrRetentionRouter.get("/cases/:caseId/preview", configures, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await previewHrRetentionCase(hrActorOf(req), caseIdOf(req)));
});

hrRetentionRouter.post("/cases/:caseId/hold", configures, writeLimiter, async (req, res) => {
  const body = hrRetentionHoldSchema.parse(bodyOf(req));
  res.json(await holdHrRetentionCase(hrActorOf(req), caseIdOf(req), body));
});

hrRetentionRouter.post("/cases/:caseId/release", configures, writeLimiter, async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await releaseHrRetentionCase(hrActorOf(req), caseIdOf(req)));
});

hrRetentionRouter.post("/cases/:caseId/erase-requests", configures, writeLimiter, async (req, res) => {
  const body = hrRetentionEraseRequestSchema.parse(bodyOf(req));
  res.json(await requestHrRetentionErase(hrActorOf(req), caseIdOf(req), body));
});

hrRetentionRouter.post("/cases/:caseId/erase-now", configures, writeLimiter, async (req, res) => {
  const body = hrPreJoinerEraseSchema.parse(bodyOf(req));
  res.json(await eraseHrPreJoinerNow(hrActorOf(req), caseIdOf(req), body));
});

hrRetentionRouter.get("/needs-exit-date", configures, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listHrRetentionNeedsExitDate(hrActorOf(req)));
});

hrRetentionRouter.post("/people/:userId/exit-date", requireHrAccess(permissions.HR_MANAGE), writeLimiter, async (req, res) => {
  const body = hrRetentionExitDateSchema.parse(bodyOf(req));
  res.json(await setHrFormerEmployeeExitDate(hrActorOf(req), String(req.params.userId), body));
});

hrRetentionRouter.use(hrFormErrors("HR_RETENTION_INVALID"), hrRouteErrors(ROUTE_TAG));
