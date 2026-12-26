/**
 * The error tail of every /api/hr sub-router (approvals, profile, people). HR routes carry masked
 * values, reasons and, on a reveal, a real value, so an unexpected error must never reach the client
 * or the log with its message: a database driver's message can quote a value.
 *
 *   - AppErrors and validation failures (ZodError) go on to the app's errorHandler as they are. The
 *     HR schemas' issue messages are fixed texts that never quote an input.
 *   - Lock contention that escaped a service (a read lost to a deadlock or a lock wait; P2028/P2034,
 *     MySQL 1213/1205) is 409 HR_REQUEST_BUSY: nothing was written and trying again is safe.
 *   - Anything else is an unexpected fault: logged by error code only (never the message), under the
 *     router's tag, and answered with a generic 500 HR_INTERNAL.
 */
import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { isHrLockContention } from "../services/hr-change/hr-change.service.js";
import { errorCodeOf } from "../utils/error-code.js";
import { leftOutOfAccessLog, redactUrlForLog } from "../utils/log-redact.js";
import { AppError } from "./error.js";

export function hrRouteErrors(tag: string): ErrorRequestHandler {
  return (error, req, _res, next) => {
    if (error instanceof AppError || error instanceof ZodError) return next(error);
    if (isHrLockContention(error)) {
      return next(new AppError(409, "Someone else is acting on this request. Try again.", { code: "HR_REQUEST_BUSY" }));
    }
    // A route that has no access log line is not named here either: the method and the time would say the same as that line.
    const what = leftOutOfAccessLog(req.originalUrl) ? "a request" : `${req.method} ${redactUrlForLog(req.originalUrl)}`;
    console.error(`[${tag}] ${what} failed: ${errorCodeOf(error)}`);
    next(new AppError(500, "Something went wrong with this HR request. Try again.", { code: "HR_INTERNAL" }));
  };
}
