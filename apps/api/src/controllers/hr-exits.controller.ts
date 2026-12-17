/**
 * WHAT: the exit lifecycle routes (plan 6 Task 2; spec 3.8, 3.11; D1-D6, D13, D14), mounted by hrmsRouter (whose router-wide
 * requireAuth runs first) at /exits:
 *
 *   GET    /me                      signed in                   getMyExitState (the caller's own exit, D5)
 *   POST   /me                      signed in, write limiter    submitResignation
 *   POST   /me/withdraw             signed in, write limiter    withdrawMyResignation
 *   GET    /team                    signed in                   listTeamExits (the service: the current manager)
 *   POST   /:exitId/manager-accept  signed in, write limiter    managerAcceptExit (the service: the current manager, else 404)
 *   GET    /                        hr:view                     listHrExits (?view=open|left|withdrawn&cursor=)
 *   GET    /by-person/:userId       hr:view                     getHrExitByPerson (plan 8 R1: { exit } = the person's open exit, else
 *                                                               their newest COMPLETED one, never WITHDRAWN; the caller's own: null)
 *   GET    /:exitId                 hr:view                     getHrExit (the caller's own exit: 404)
 *   POST   /people/:userId          hr:manage, write limiter    recordResignation
 *   POST   /:exitId/accept          hr:manage, write limiter    acceptExit
 *   POST   /:exitId/withdraw        hr:manage, write limiter    withdrawExit
 *   POST   /:exitId/rescind         hr:manage or hr:approve,    rescindExit (the service applies D4's split: a resignation
 *                                    write limiter               hr:manage; an HR-initiated exit hr:approve, not its maker)
 *   POST   /:exitId/interview       hr:manage, write limiter    recordExitInterview (the five answers + optional rehireEligible)
 *   POST   /:exitId/fnf-handoff     hr:manage, write limiter    handOffExitFnf
 *
 * NO ROUTER-WIDE MIDDLEWARE (Task 1 review): hrExitRequestsRouter (Task 3) is mounted on the same /exits prefix after this one,
 * so everything here is attached per route: a request this router does not match passes through untouched.
 *
 * THE RULES (the 3a-5 HR route rules; the pieces are reused from hr-documents.controller.ts):
 *   - Every response, refusals included, is Cache-Control: no-store + Pragma: no-cache (reasons and interviews are HR-confidential).
 *   - An :exitId or :userId that is not 1-191 characters is the SAME 404 (HR_EXIT_NOT_FOUND / HR_PERSON_NOT_FOUND) as an unknown
 *     one, before any gate, so a malformed id is no oracle.
 *   - The actor is always req.user with req.ip ({ id, role, permissions, ip }); nothing in a body names the actor or the subject,
 *     and a body that tries (userId, actorId, exitId) is refused as an unknown key.
 *   - validate() discards its parse, so every body is parsed here with the STRICT shared schema and the PARSED value goes to the
 *     service, which parses again (the interview: checked here by parseHrExitInterviewBody, the five answers plus an optional
 *     rehireEligible, and the body handed on for the service's own parse). The reads other than the list take no query. ANY ZodError is 422 HR_EXIT_INVALID with the
 *     first issue's fixed message.
 *   - Writes spend the shared HR write allowance (hrWriteRateLimit("exits"), 60 a minute per person per workspace; its 429 names
 *     exits, plan 8 R7), AFTER the route's gate, so a refused caller spends none. Reads spend nothing.
 *   - Errors: AppErrors pass through; then hrRouteErrors("hr-exits") (lock contention 409 HR_REQUEST_BUSY; anything else a
 *     generic 500 HR_INTERNAL logged by code only).
 *   - Permission keys, never role names. The module switch (D1) is the services' (403 HRMS_MODULE_OFF on writes).
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler, type Response } from "express";
import { hrExitAcceptSchema, hrExitRecordSchema, hrResignSchema, hrStrictObject, permissions } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireAnyHrAccess, requireHrAccess } from "../middleware/hr-access.js";
import { hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import {
  acceptExit,
  getHrExit,
  getHrExitByPerson,
  getMyExitState,
  handOffExitFnf,
  listHrExits,
  listTeamExits,
  managerAcceptExit,
  recordExitInterview,
  recordResignation,
  rescindExit,
  submitResignation,
  withdrawExit,
  withdrawMyResignation
} from "../services/hr-offboarding/exit.service.js";
import { recordHrRecordView } from "../services/hr-access-report/record-views.js";
import { parseHrExitInterviewBody } from "../services/hr-offboarding/exit-rules.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn, isHrRouteId } from "./hr-documents.controller.js";

const ROUTE_TAG = "hr-exits";
const noQuery = hrStrictObject({});
const noBody = hrStrictObject({});
/** No body at all reads as {} (the strict schemas then say what is missing). */
const bodyOf = (req: Request): unknown => req.body ?? {};
const exitOf = (req: Request) => String(req.params.exitId);
const personOf = (req: Request) => String(req.params.userId);

const exitNotFound = () => new AppError(404, "Exit not found.", { code: "HR_EXIT_NOT_FOUND" });
const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });

/** The route id check (isHrRouteId: the shared charset and length), before any gate. */
const exitIdCheck: RequestHandler = (req, _res, next) => next(isHrRouteId(req.params.exitId) ? undefined : exitNotFound());
const userIdCheck: RequestHandler = (req, _res, next) => next(isHrRouteId(req.params.userId) ? undefined : personNotFound());

const views = requireHrAccess(permissions.HR_VIEW);
const manages = requireHrAccess(permissions.HR_MANAGE);
/** D13: rescinding a resignation is hr:manage's, an HR-initiated exit hr:approve's; the service picks per exit. */
const rescinds = requireAnyHrAccess(permissions.HR_MANAGE, permissions.HR_APPROVE);
const writeLimiter = hrWriteRateLimit("exits");

/** Every route's head (no-store, signed in) and tail (the error mapping): per route, never router-wide. */
const head: RequestHandler[] = [hrNoStore, hrSignedIn];
const tail: ErrorRequestHandler[] = [hrFormErrors("HR_EXIT_INVALID"), hrRouteErrors(ROUTE_TAG)];

export const hrExitsRouter = Router();

/** One route: the head, its own gates, the handler, the tail. Per route, never router-wide (Task 3 shares the prefix). */
function exitRoute(method: "get" | "post", path: string, gates: RequestHandler[], handler: (req: Request, res: Response) => Promise<void>): void {
  hrExitsRouter[method](path, [...head, ...gates, handler], tail);
}

// The fixed paths first, so /me and /team are never read as an :exitId.
exitRoute("get", "/me", [], async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getMyExitState(hrActorOf(req)));
});

exitRoute("post", "/me", [writeLimiter], async (req, res) => {
  const body = hrResignSchema.parse(bodyOf(req));
  res.json(await submitResignation(hrActorOf(req), body));
});

exitRoute("post", "/me/withdraw", [writeLimiter], async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await withdrawMyResignation(hrActorOf(req)));
});

exitRoute("get", "/team", [], async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listTeamExits(hrActorOf(req)));
});

exitRoute("get", "/", [views], async (req, res) => {
  res.json(await listHrExits(hrActorOf(req), req.query));
});

// Plan 8 R1: before /:exitId (two segments, so never read as one anyway). The person id is checked before the gate.
exitRoute("get", "/by-person/:userId", [userIdCheck, views], async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getHrExitByPerson(hrActorOf(req), personOf(req)));
});

exitRoute("post", "/people/:userId", [userIdCheck, manages, writeLimiter], async (req, res) => {
  const body = hrExitRecordSchema.parse(bodyOf(req));
  res.json(await recordResignation(hrActorOf(req), personOf(req), body));
});

exitRoute("get", "/:exitId", [exitIdCheck, views], async (req, res) => {
  noQuery.parse(req.query);
  const view = await getHrExit(hrActorOf(req), exitOf(req));
  await recordHrRecordView(hrActorOf(req), { area: "exit", exitId: view.id, subjectUserId: view.subject.id, interview: view.interview !== null });
  res.json(view);
});

exitRoute("post", "/:exitId/manager-accept", [exitIdCheck, writeLimiter], async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await managerAcceptExit(hrActorOf(req), exitOf(req)));
});

exitRoute("post", "/:exitId/accept", [exitIdCheck, manages, writeLimiter], async (req, res) => {
  const body = hrExitAcceptSchema.parse(bodyOf(req));
  res.json(await acceptExit(hrActorOf(req), exitOf(req), body));
});

exitRoute("post", "/:exitId/withdraw", [exitIdCheck, manages, writeLimiter], async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await withdrawExit(hrActorOf(req), exitOf(req)));
});

exitRoute("post", "/:exitId/rescind", [exitIdCheck, rescinds, writeLimiter], async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await rescindExit(hrActorOf(req), exitOf(req)));
});

exitRoute("post", "/:exitId/interview", [exitIdCheck, manages, writeLimiter], async (req, res) => {
  const body = bodyOf(req);
  parseHrExitInterviewBody(body);
  res.json(await recordExitInterview(hrActorOf(req), exitOf(req), body));
});

exitRoute("post", "/:exitId/fnf-handoff", [exitIdCheck, manages, writeLimiter], async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await handOffExitFnf(hrActorOf(req), exitOf(req)));
});
