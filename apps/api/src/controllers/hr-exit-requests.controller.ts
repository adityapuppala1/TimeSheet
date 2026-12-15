/**
 * HRMS phase 6 routes (plan 6 Task 3, D5, D7, D13), mounted by hrmsRouter (whose router-wide requireAuth runs first) at /exits,
 * AFTER hrExitsRouter (two routers on one prefix): the exit maker-checker requests, decided in /approvals.
 *
 *   POST /exits/people/:userId/initiate-requests   hr:manage, write limiter   requestExitInitiate   (EXIT_INITIATE)
 *   POST /exits/:exitId/notice-waiver-requests     hr:manage, write limiter   requestNoticeWaiver   (NOTICE_WAIVE)
 *   POST /exits/:exitId/last-day-requests          hr:manage, write limiter   requestLastDayChange  (LWD_CHANGE)
 *   POST /exits/:exitId/fnf-signoff-requests       hr:manage, write limiter   requestFnfSignoff     (FNF_SIGNOFF)
 *   PROBATION_TERMINATE is POST /probation/people/:userId/termination-requests (hr-probation.controller.ts).
 *
 * THE RULES (the Task 2 conventions, the 3a-5 HR route rules):
 *   - NOTHING router-wide: this router shares /exits with hrExitsRouter, so every middleware (no-store, signed in, the id check)
 *     sits on each route, and a request this router does not own passes through untouched.
 *   - An id that is not 1-191 characters (VARCHAR(191)) is the SAME 404 as an unknown one (HR_PERSON_NOT_FOUND for :userId,
 *     HR_EXIT_NOT_FOUND for :exitId), before any gate, so a malformed id is no oracle.
 *   - The gate is the permission KEY hr:manage (requireHrAccess), never a role name; the engine then judges the maker and the
 *     checker. A request about an exit takes its subject from the exit row (the service), never from the body.
 *   - validate() discards its parse, so the body is parsed here with the STRICT shared schema and the parsed value goes to the
 *     service, which parses again. A body naming a person (subjectUserId, userId) is an unknown key. Any ZodError is 422
 *     HR_EXIT_INVALID with the first issue's fixed message.
 *   - Writes spend the checklist write allowance (hrWriteRateLimit("exitRequests"): the checklist allowance's bucket) AFTER the gate. Every response, refusals included,
 *     is Cache-Control: no-store. Errors: AppErrors pass through; then hrRouteErrors("hr-exits") (lock contention 409
 *     HR_REQUEST_BUSY; anything else a generic 500 logged by code only, never a message: it could quote a reason).
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import { hrExitInitiateRequestSchema, hrExitLastDayRequestSchema, hrExitReasonOnlySchema, permissions } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireHrAccess } from "../middleware/hr-access.js";
import { hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { hrExitNotFound } from "../services/hr-offboarding/exit-access.js";
import { requestExitInitiate, requestFnfSignoff, requestLastDayChange, requestNoticeWaiver } from "../services/hr-offboarding/exit-handlers.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn, isHrRouteId } from "./hr-documents.controller.js";

const ROUTE_TAG = "hr-exits";

const bodyOf = (req: Request): unknown => req.body ?? {};
const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });

/** Per route (never router-wide): the id check, then no-store and signed-in, then the gate and the limiter. */
const checkId =
  (param: "userId" | "exitId", notFound: () => AppError): RequestHandler =>
  (req, _res, next) => {
    next(isHrRouteId(req.params[param]) ? undefined : notFound());
  };
const manages = requireHrAccess(permissions.HR_MANAGE);
const writeLimiter = hrWriteRateLimit("exitRequests");
const personRoute: RequestHandler[] = [hrNoStore, checkId("userId", personNotFound), hrSignedIn, manages, writeLimiter];
const exitRoute: RequestHandler[] = [hrNoStore, checkId("exitId", hrExitNotFound), hrSignedIn, manages, writeLimiter];
/** The error chain, attached to each route so it never handles another router's errors. */
const errors: ErrorRequestHandler[] = [hrFormErrors("HR_EXIT_INVALID"), hrRouteErrors(ROUTE_TAG)];

export const hrExitRequestsRouter = Router();

/** One route: its own middleware and error chain (see the header). */
function post(path: string, guards: RequestHandler[], handler: RequestHandler): void {
  hrExitRequestsRouter.post(path, [...guards, handler], errors);
}

post("/people/:userId/initiate-requests", personRoute, async (req, res) => {
  const body = hrExitInitiateRequestSchema.parse(bodyOf(req));
  res.json(await requestExitInitiate(hrActorOf(req), String(req.params.userId), body));
});

post("/:exitId/notice-waiver-requests", exitRoute, async (req, res) => {
  const body = hrExitLastDayRequestSchema.parse(bodyOf(req));
  res.json(await requestNoticeWaiver(hrActorOf(req), String(req.params.exitId), body));
});

post("/:exitId/last-day-requests", exitRoute, async (req, res) => {
  const body = hrExitLastDayRequestSchema.parse(bodyOf(req));
  res.json(await requestLastDayChange(hrActorOf(req), String(req.params.exitId), body));
});

post("/:exitId/fnf-signoff-requests", exitRoute, async (req, res) => {
  const body = hrExitReasonOnlySchema.parse(bodyOf(req));
  res.json(await requestFnfSignoff(hrActorOf(req), String(req.params.exitId), body));
});
