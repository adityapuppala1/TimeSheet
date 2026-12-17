/**
 * WHAT: the probation review and extension request routes (plan 5 Task 5; spec 3.1, 3.7, C5, C12; D3, D4, D6, D14, D15),
 * mounted by hrmsRouter (whose router-wide requireAuth runs first) at /probation:
 *
 *   GET    /my-reviews                               signed in                   listMyProbationReviews (the caller's reports)
 *   GET    /people/:userId                           signed in                   getHrProbationPerson (the service: hr:view or the
 *                                                                                current manager; anyone else the 404)
 *   POST   /people/:userId/reviews                   signed in, write limiter    submitHrProbationReview (the service: D3)
 *   POST   /people/:userId/extension-requests        hr:manage, write limiter    requestProbationExtension (the PROBATION_EXTEND
 *                                                                                maker-checker request; HR approvals decides it)
 *   POST   /people/:userId/termination-requests      hr:manage, write limiter    requestProbationTermination (the PROBATION_TERMINATE
 *                                                                                request, plan 6 D7: "End employment"; needs
 *                                                                                offboarding and probation on, the engine's gates)
 *   The 7.6 list, confirm and the legacy direct extend stay at /api/attendance/probation (hr-policies.controller.ts).
 *
 * THE RULES (the 3a-4b HR route rules; the pieces are reused from hr-documents.controller.ts):
 *   - The review routes are signed in only: who may read or write a review is an ASSIGNMENT (the person's current manager, or
 *     HR when there is none, D3/D4), which only the service can judge on facts from the database. The extension request is a
 *     permission (hr:manage, requireHrAccess, never a role name); the engine then judges the maker and the checker. Module and
 *     probation switches are the services' (403 HRMS_MODULE_OFF, PROBATION_OFF, PROBATION_NOT_IN_PLAN on writes; reads of
 *     stored reviews stay open, 4a D12).
 *   - The actor is always req.user with req.ip ({ id, role, permissions, ip }); nothing in a body names the actor, and a body
 *     that tries (userId, actorId, reviewerId) is refused as an unknown key.
 *   - A :userId that is not 1-191 characters (the VARCHAR(191) id) is the SAME 404 HR_PERSON_NOT_FOUND (status, code and
 *     message) as an unknown or unreadable person. It runs before any gate, so a malformed id is no oracle.
 *   - validate() discards its parse, so every body is parsed here with the STRICT shared schema and the PARSED value goes to the
 *     service, which parses again. The reads take no query. ANY ZodError (here or the service's) is 422 HR_PROBATION_INVALID with
 *     the first issue's fixed message; an unknown key is always HR_UNKNOWN_KEY_MESSAGE. Nothing answers with an input.
 *   - Writes spend the checklist write allowance (hrWriteRateLimit("probation"): the checklist allowance's bucket, 60 a minute per person per workspace), AFTER the
 *     route's gate, so a refused caller spends none. Reads spend nothing.
 *   - Every response, refusals included, is Cache-Control: no-store + Pragma: no-cache (review text is HR-confidential, D4).
 *   - Errors: AppErrors pass through with their status, code and fixed message; then hrRouteErrors("hr-probation") (escaped lock
 *     contention is 409 HR_REQUEST_BUSY; anything else a generic 500 HR_INTERNAL logged by code only, never a message, which
 *     could quote review text or a reason).
 *   - D14: nothing AI, search or analytics imports this file (hr-documents-ai-boundary.test.ts).
 */
import { Router, type Request } from "express";
import {
  hrProbationExtensionRequestSchema,
  hrProbationReviewSubmitSchema,
  hrProbationTerminationRequestSchema,
  hrStrictObject,
  permissions
} from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireHrAccess } from "../middleware/hr-access.js";
import { hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { requestProbationExtension } from "../services/hr-probation/probation-extend.handler.js";
import { requestProbationTermination } from "../services/hr-probation/probation-terminate.handler.js";
import { getHrProbationPerson, listMyProbationReviews, submitHrProbationReview } from "../services/hr-probation/review.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn, isHrRouteId } from "./hr-documents.controller.js";

const ROUTE_TAG = "hr-probation";

const noQuery = hrStrictObject({});
/** No body at all reads as {} (the strict schemas then say what is missing). */
const bodyOf = (req: Request): unknown => req.body ?? {};
/** The route id, already checked by the param check below (isHrRouteId). */
const personOf = (req: Request) => String(req.params.userId);
const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });

const manages = requireHrAccess(permissions.HR_MANAGE);
/** The checklist write allowance, spent by every probation write; always after the route's gate. */
const writeLimiter = hrWriteRateLimit("probation");

export const hrProbationRouter = Router();
hrProbationRouter.use(hrNoStore, hrSignedIn);
hrProbationRouter.param("userId", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : personNotFound());
});

hrProbationRouter.get("/my-reviews", async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listMyProbationReviews(hrActorOf(req)));
});

hrProbationRouter.get("/people/:userId", async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getHrProbationPerson(hrActorOf(req), personOf(req)));
});

hrProbationRouter.post("/people/:userId/reviews", writeLimiter, async (req, res) => {
  const body = hrProbationReviewSubmitSchema.parse(bodyOf(req));
  res.json(await submitHrProbationReview(hrActorOf(req), personOf(req), body));
});

hrProbationRouter.post("/people/:userId/extension-requests", manages, writeLimiter, async (req, res) => {
  const body = hrProbationExtensionRequestSchema.parse(bodyOf(req));
  res.json(await requestProbationExtension(hrActorOf(req), personOf(req), body));
});

hrProbationRouter.post("/people/:userId/termination-requests", manages, writeLimiter, async (req, res) => {
  const body = hrProbationTerminationRequestSchema.parse(bodyOf(req));
  res.json(await requestProbationTermination(hrActorOf(req), personOf(req), body));
});

hrProbationRouter.use(hrFormErrors("HR_PROBATION_INVALID"), hrRouteErrors(ROUTE_TAG));
