/**
 * WHAT: /api/hr/approvals, the HR maker-checker inbox (plan 1b Task 7; spec section 6, S2 and S3).
 * Mounted by hrmsRouter, whose router-wide requireAuth runs first.
 *
 *   GET  /approvals?scope=&cursor=&take=  hr:view            listHrChangeRequests
 *   GET  /approvals/:id                   hr:view            getHrChangeRequestView
 *   POST /approvals/:id/reveal            hr:sensitive:view  revealHrChangeRequest (per-user rate limit)
 *   POST /approvals/:id/approve           hr:approve         approveHrChangeRequest
 *   POST /approvals/:id/reject            hr:approve         rejectHrChangeRequest
 *   POST /approvals/:id/cancel            signed in          cancelHrChangeRequest (the service
 *                                                            answers maker / 403 / 404)
 *
 * THE RULES:
 *   - There is NO create route (D1): modules from phase 2 on call the engine's create function from their
 *     own routes, behind their own handler.
 *   - Gates are permission keys only (requireHrAccess), never role names. The gate is never the S2
 *     checker rule: holding hr:approve only gets a caller to the route, and the service judges the
 *     maker, the subject and the fallback on facts read under row locks.
 *   - No module gate here (D9): after a downgrade, or with core switched off, list, read, reveal,
 *     reject and cancel keep working so the data stays readable and closable; approve (and create)
 *     are gated by the service on the handler's module.
 *   - validate() discards its parse, so every body and query is parsed here with a STRICT zod
 *     schema (unknown keys are refused) and the PARSED value goes to the service, which parses again.
 *     The actor comes from req.user and req.ip only; nothing in a body names a person.
 *   - Route ids must look like a UUID (else the same 404 as "no such request"); they are passed as
 *     typed, and the service canonicalises them against the database (B1).
 *   - Every response is Cache-Control: no-store (masked values and reasons are HR-confidential).
 *     Reveal is a POST because it writes an audit row, and is rate limited per user per workspace.
 *   - AppErrors (and 422s) pass through with their status, code and message. Anything else becomes
 *     a generic 500 HR_INTERNAL, logged by error code only: a driver's message can quote a value.
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { ZodError, z } from "zod";
import { hrApprovalScopes, permissions } from "@timesheet/shared";
import { tenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import {
  approveHrChangeRequest,
  cancelHrChangeRequest,
  getHrChangeRequestView,
  isHrLockContention,
  listHrChangeRequests,
  rejectHrChangeRequest,
  revealHrChangeRequest
} from "../services/hr-change/hr-change.service.js";
import type { HrActor } from "../services/hr-change/registry.js";
import { errorCodeOf } from "../utils/error-code.js";
import { redactUrlForLog } from "../utils/log-redact.js";
import { requireHrAccess } from "../middleware/hr-access.js";

/** Reveals one person may make per minute. Enough to review a batch; a script walking every
 *  request trips it, and each reveal it did make is already in the audit log. */
export const HR_REVEALS_PER_MINUTE = 30;

const NOTE_MIN = 3;
const NOTE_MAX = 500;
const LIST_TAKE_MAX = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const approveBody = z.strictObject({
  payloadHash: z.string().regex(/^[0-9a-f]{64}$/, "payloadHash must be 64 lowercase hex characters."),
  note: z.string().trim().max(NOTE_MAX).optional()
});
const rejectBody = z.strictObject({ note: z.string().trim().min(NOTE_MIN).max(NOTE_MAX) });
const cancelBody = z.strictObject({ reason: z.string().trim().max(NOTE_MAX).optional() });
const revealBody = z.strictObject({});
/** Query values stay strings (the service reads take as digits); a repeated key arrives as an array and is refused. */
const listQuery = z.strictObject({
  scope: z.enum(hrApprovalScopes),
  cursor: z.string().regex(UUID, "cursor must be a request id.").optional(),
  take: z
    .string()
    .regex(/^\d{1,2}$/, "take must be a number from 1 to 50.")
    .refine((t) => Number(t) >= 1 && Number(t) <= LIST_TAKE_MAX, "take must be a number from 1 to 50.")
    .optional()
});

function actorOf(req: Request): HrActor {
  const user = req.user!;
  return { id: user.id, role: user.role, permissions: user.permissions ?? [], ip: req.ip };
}

/** The route id, already checked to look like a UUID by the "id" param handler. */
function idOf(req: Request): string {
  return String(req.params.id);
}

/** A body is optional only where the schema says every key is: no body at all reads as {}. */
function bodyOf(req: Request): unknown {
  return req.body ?? {};
}

const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  next();
};

/** Defence in depth: hrmsRouter runs requireAuth first, but this router must never answer without a user. */
const signedIn: RequestHandler = (req, _res, next) => {
  next(req.user ? undefined : new AppError(401, "Authentication required"));
};

const revealRateLimit = rateLimit({
  windowMs: 60_000,
  limit: HR_REVEALS_PER_MINUTE,
  standardHeaders: true,
  // Per user per workspace (the tenant resolved for this request), never per IP: an office behind
  // one NAT must not share one allowance. The IP bucket is only for a request with no user, which
  // the gates above make unreachable.
  keyGenerator: (req: Request) => {
    const org = tenantContext.getStore()?.orgId ?? "-";
    return req.user ? `hr-reveal:${org}:${req.user.id}` : `hr-reveal:${org}:ip:${ipKeyGenerator(req.ip ?? "unknown", 64)}`;
  },
  handler: (_req, _res, next) => {
    next(new AppError(429, "Too many values viewed in a minute. Wait a moment and try again.", { code: "HR_REVEAL_RATE_LIMITED" }));
  }
});

export const hrApprovalsRouter = Router();
hrApprovalsRouter.use(noStore, signedIn);

hrApprovalsRouter.param("id", (_req, _res, next, id: unknown) => {
  next(typeof id === "string" && UUID.test(id) ? undefined : new AppError(404, "Request not found", { code: "HR_REQUEST_NOT_FOUND" }));
});

hrApprovalsRouter.get("/", requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  const query = listQuery.parse(req.query);
  res.json(await listHrChangeRequests(actorOf(req), query));
});

hrApprovalsRouter.get("/:id", requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  res.json(await getHrChangeRequestView(actorOf(req), idOf(req)));
});

hrApprovalsRouter.post("/:id/reveal", requireHrAccess(permissions.HR_SENSITIVE_VIEW), revealRateLimit, async (req, res) => {
  revealBody.parse(bodyOf(req));
  res.json(await revealHrChangeRequest(actorOf(req), idOf(req)));
});

hrApprovalsRouter.post("/:id/approve", requireHrAccess(permissions.HR_APPROVE), async (req, res) => {
  const body = approveBody.parse(bodyOf(req));
  res.json(await approveHrChangeRequest(actorOf(req), idOf(req), body));
});

hrApprovalsRouter.post("/:id/reject", requireHrAccess(permissions.HR_APPROVE), async (req, res) => {
  const body = rejectBody.parse(bodyOf(req));
  res.json(await rejectHrChangeRequest(actorOf(req), idOf(req), body));
});

// Signed in only: the service answers a maker, a 403 (hr:view, not the maker) or a 404 (anyone else).
hrApprovalsRouter.post("/:id/cancel", async (req, res) => {
  const body = cancelBody.parse(bodyOf(req));
  res.json(await cancelHrChangeRequest(actorOf(req), idOf(req), body));
});

/** AppErrors and validation failures go on to the app's errorHandler as they are. Lock contention
 *  that escaped a service (a read lost to a deadlock or a lock wait) is 409 HR_REQUEST_BUSY: nothing
 *  was written and trying again is safe. Anything else is an unexpected fault: logged by code only
 *  (never the message), answered with a generic 500. */
const hrApprovalsErrors: ErrorRequestHandler = (error, req, _res, next) => {
  if (error instanceof AppError || error instanceof ZodError) return next(error);
  if (isHrLockContention(error)) {
    return next(new AppError(409, "Someone else is acting on this request. Try again.", { code: "HR_REQUEST_BUSY" }));
  }
  console.error(`[hr-approvals] ${req.method} ${redactUrlForLog(req.originalUrl)} failed: ${errorCodeOf(error)}`);
  next(new AppError(500, "Something went wrong with this HR request. Try again.", { code: "HR_INTERNAL" }));
};
hrApprovalsRouter.use(hrApprovalsErrors);
