/**
 * WHAT: the app's single error-handling module — `AppError` (a status-code-carrying error class
 * every controller/service throws instead of a plain `Error`), `notFound` (catch-all 404), and
 * `errorHandler` (the Express error middleware that turns any thrown error into a JSON response).
 * WHY: without one shared error type, every route would need its own try/catch + status-code
 * logic, and a raw unhandled exception would leak a stack trace to the client. Throwing
 * `AppError(404, "...")` anywhere in the call stack is enough — Express's error-handling
 * middleware chain carries it here automatically.
 * HOW: `ZodError` (validation failures from middleware/validate.ts) maps to 422 with the
 * flattened issue list; `AppError` maps to its own status code; anything else is an unexpected
 * 500, logged server-side (never with request details) so real bugs aren't lost.
 * WHO calls this: registered once in app.ts as the last middleware in the chain — every
 * controller/service in the app relies on it implicitly by throwing `AppError` freely.
 */
import { Prisma } from "@prisma/client";
import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { errorCodeOf } from "../utils/error-code.js";
import { isOutOfConnections } from "../utils/lock-contention.js";
import { leftOutOfAccessLog, redactUrlForLog } from "../utils/log-redact.js";

export class AppError extends Error {
  /** Optional machine-readable code for clients that must BRANCH on the error kind rather than
   *  parse prose — e.g. "MAINTENANCE", where the right reaction (show the maintenance page)
   *  differs from every other 503 (show the outage banner). Human text stays the main channel. */
  public code?: string;
  /** Optional structured payload a client needs to recover without a second request (e.g. the
   *  reason options for MISSED_DAY_REASON_REQUIRED). Never put anything secret in here. */
  public details?: Record<string, unknown>;

  constructor(public statusCode: number, message: string, options?: { code?: string; details?: Record<string, unknown> }) {
    super(message);
    this.code = options?.code;
    this.details = options?.details;
  }
}

/** 5xx codes that are a deliberate refusal, never logged as a fault (see errorHandler). */
const DELIBERATE_5XX_CODES = new Set(["MAINTENANCE", "SERVER_BUSY", "SIGN_IN_CROWDED", "HR_DOCUMENT_BUSY", "HR_LOG_BUSY", "BUDDY_BUSY", "BUDDY_LIVE_UNAVAILABLE", "BUDDY_FILES_UNAVAILABLE", "BUDDY_SCANNER_FAILED", "BUDDY_AI_FAILED", "BUDDY_AI_PROVIDER"]);

export const notFound = () => {
  throw new AppError(404, "Route not found");
};

/**
 * What the caller reads. The database client's own words name files, lines and columns of this server, so they stay in the log. Known by its name: the control
 * plane has a client of its own, whose classes are not the ones of `@prisma/client`.
 */
export function messageFor(error: { name?: unknown; message?: string }): string {
  if (typeof error.name === "string" && error.name.startsWith("PrismaClient")) return "Something went wrong on the server. Try again in a moment.";
  return error.message || "Unexpected server error";
}

export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  // Part of an answer is already out, so no other can follow. Express closes the connection, and a second answer on top of a
  // stream that is still writing is what used to end the server.
  if (res.headersSent) {
    console.error(`[error] after the answer began: ${errorCodeOf(error)}`);
    return next(error);
  }

  if (error instanceof ZodError) {
    // The message NAMES the fields. The bare "Validation failed" this used to send made every
    // form's error toast useless — a 501-character project description produced a rejection
    // that never mentioned "description" anywhere a person would look (flatten() even collapses
    // the path to "body"). Machines still get the full issue list; humans get the first three
    // problems in words.
    const detail = error.issues
      .slice(0, 3)
      .map((issue) => {
        // Drop the validate-middleware wrapper segment (body/query/params) — nobody typed into
        // a field called "body".
        const path = issue.path.filter((p) => !["body", "query", "params"].includes(String(p))).join(".");
        return path ? `${path}: ${issue.message}` : issue.message;
      })
      .join("; ");
    return res.status(422).json({
      message: detail ? `Validation failed — ${detail}` : "Validation failed",
      issues: error.flatten()
    });
  }

  // Prisma's known errors are CLIENT mistakes wearing a stack trace. Without this translation,
  // any unique-constraint hit anywhere in the app leaked the raw `Invalid prisma.x.create()
  // invocation …` dump to the browser as a 500 — which is how "that project code is taken"
  // reached a user as a wall of ORM internals. Routes with context still pre-check and throw
  // their own precise AppError; this is the floor, not the ceiling.
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") {
      const target = error.meta?.target;
      const fields = Array.isArray(target) ? target.join(", ") : typeof target === "string" ? target : null;
      return res.status(409).json({
        message: fields
          ? `That value is already in use — ${fields} must be unique. Pick a different value.`
          : "That value is already in use — it must be unique. Pick a different value."
      });
    }
    if (error.code === "P2025") {
      return res.status(404).json({ message: "The record this action targets no longer exists — it may have just been deleted." });
    }
  }

  // express.json()/body-parser raise-time failures — malformed JSON, an oversized body, a bad
  // charset — arrive here as plain errors that already carry an HTTP status and a `type`, NOT as
  // AppError. Without this branch they fall through to the 500 below, so a single malformed
  // request body both mislabels a client mistake as a server fault AND echoes the parser's own
  // message ("Expected property name … at position 1") straight back to the caller, while logging
  // a stack trace on every hit. Same class as the Prisma/Zod translations above: map to the
  // status the parser already chose, with a stable message that leaks nothing.
  const parserError = error as { type?: unknown; statusCode?: unknown };
  if (typeof parserError.type === "string" && typeof parserError.statusCode === "number" && parserError.statusCode < 500) {
    const message =
      parserError.type === "entity.parse.failed"
        ? "Malformed JSON in request body."
        : parserError.type === "entity.too.large"
          ? "Request body is too large."
          : "The request body could not be read.";
    return res.status(parserError.statusCode).json({ message });
  }

  // Every database connection was in use for as long as a request may wait. Nobody's mistake and no fault of the route, and
  // the driver's own words name the size of the pool. One line in the log: the stack is of whichever request came last.
  if (!(error instanceof AppError) && isOutOfConnections(error, true)) {
    console.error("[error] no database connection became free in time");
    return res.status(503).json({ message: "Many people are using the app right now. Try again in a moment.", code: "SERVER_BUSY" });
  }

  const statusCode = error instanceof AppError ? error.statusCode : 500;
  // The maintenance lockout is a 503 by protocol but a DELIBERATE state, not a fault — during a
  // real window every locked-out user's polling would otherwise flood the log with identical
  // stack traces and bury any actual 500 that happens mid-maintenance (the worst possible time
  // to lose one). The HR document upload cap's 503 HR_DOCUMENT_BUSY is the same kind: a burst
  // refused on purpose (middleware/hr-document-rate-limit.ts), not a fault.
  const deliberateLockout = error instanceof AppError && error.code !== undefined && DELIBERATE_5XX_CODES.has(error.code);
  if (statusCode >= 500 && !deliberateLockout) {
    // Redacted: a feed token in the path or a query value (an OIDC code) must not reach the log.
    // A route left out of the access log gives its code only: its name or the stack would say what was done, and when.
    if (leftOutOfAccessLog(req.originalUrl)) console.error(`[error] a request failed: ${error instanceof AppError ? (error.code ?? statusCode) : errorCodeOf(error)}`);
    else console.error(`[error] ${req.method} ${redactUrlForLog(req.originalUrl)}`, error);
  }
  return res.status(statusCode).json({
    message: messageFor(error),
    // Only present when an AppError carries one — absent otherwise, so no client is tempted to
    // treat "no code" as a code.
    ...(error instanceof AppError && error.code ? { code: error.code } : {}),
    ...(error instanceof AppError && error.details ? { details: error.details } : {})
  });
};

