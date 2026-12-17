/**
 * HRMS known-gap fix A3: every HR rate limit counts through ONE shared store (services/hr-rate-limit-counter.ts, the
 * `HrRateLimitCounter` tenant table), so an allowance is per workspace and person across every API replica, not per process.
 *
 * WHAT STAYS THE SAME: each limiter's bucket, limit, window, key (per user per workspace, never per IP: an office behind one
 * NAT must not share an allowance; the IP bucket is only for a request with no user, which the gates make unreachable) and
 * its own 429 code and words. Only the store moved. Mount each limiter AFTER the route's permission gate, as before.
 *
 * WHEN THE SHARED COUNTER FAILS (the database is unreachable, the table is missing before the migration ran):
 *   - "closed" (reveals, document and policy file opens, every export and download of HR, payroll or access log data):
 *     503 HR_RATE_LIMIT_UNAVAILABLE "We couldn't check your allowance just now. Try again in a moment." An access to
 *     personal data whose rate cannot be checked does not happen.
 *   - "open" (uploads, the HR write allowance, pre-joiner conversions, "My payroll days"): the request goes through
 *     uncounted and a warning is logged with the bucket and the error's code only (never the key: it carries a user id).
 *
 * The per-process upload admission and running slots in hr-document-rate-limit.ts are NOT moved: they bound this
 * process's memory (bodies buffered at once), which is a per-replica quantity by nature.
 */
import type { Request } from "express";
import rateLimit, { ipKeyGenerator, type Options, type RateLimitRequestHandler, type Store } from "express-rate-limit";
import { tenantContext } from "../config/tenant-context.js";
import { hrRateLimitCounter } from "../services/hr-rate-limit-counter.js";
import { errorCodeOf } from "../utils/error-code.js";
import { AppError } from "./error.js";

export type HrRateLimitFailMode = "open" | "closed";

export const HR_RATE_LIMIT_UNAVAILABLE_CODE = "HR_RATE_LIMIT_UNAVAILABLE";
export const HR_RATE_LIMIT_UNAVAILABLE_MESSAGE = "We couldn't check your allowance just now. Try again in a moment.";

/** Per user per workspace (the tenant resolved for this request), never per IP (see the header). */
export function hrRateLimitKey(bucket: string): (req: Request) => string {
  return (req: Request) => {
    const org = tenantContext.getStore()?.orgId ?? "-";
    return req.user ? `${bucket}:${org}:${req.user.id}` : `${bucket}:${org}:ip:${ipKeyGenerator(req.ip ?? "unknown", 64)}`;
  };
}

/** A fail-open store's counter failure, as handed to the library (passOnStoreError): the original error is `counterError`. */
export class HrCounterFailedOpen extends Error {
  constructor(readonly counterError: unknown) {
    super("The HR rate limit counter failed.");
    this.name = "HrCounterFailedOpen";
  }
}

/** The express-rate-limit store over the shared counter. One instance per limiter (the library refuses a shared one). */
export class HrSharedRateLimitStore implements Store {
  /** Counts are shared between instances and replicas. */
  readonly localKeys = false;
  readonly prefix: string;
  private windowMs = 60_000;

  constructor(
    readonly bucket: string,
    readonly failMode: HrRateLimitFailMode
  ) {
    this.prefix = `${bucket}|`;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  async increment(key: string): Promise<{ totalHits: number; resetTime: Date }> {
    try {
      const hit = await hrRateLimitCounter().increment(key, this.windowMs, new Date());
      return { totalHits: hit.hits, resetTime: hit.resetAt };
    } catch (error) {
      // Marked, so the limiter's logger can tell the shared counter failing from the library's own warnings.
      if (this.failMode === "open") throw new HrCounterFailedOpen(error);
      console.warn(`[hr-rate-limit] ${this.bucket}: the shared counter failed (${errorCodeOf(error)}); refusing the request (fail closed).`);
      throw new AppError(503, HR_RATE_LIMIT_UNAVAILABLE_MESSAGE, { code: HR_RATE_LIMIT_UNAVAILABLE_CODE });
    }
  }

  async decrement(key: string): Promise<void> {
    try {
      await hrRateLimitCounter().decrement(key, new Date());
    } catch (error) {
      // A hit not given back only makes the allowance stricter until the window ends.
      console.warn(`[hr-rate-limit] ${this.bucket}: could not give a hit back (${errorCodeOf(error)}).`);
    }
  }

  async resetKey(key: string): Promise<void> {
    await hrRateLimitCounter().reset(key);
  }

  async get(key: string): Promise<{ totalHits: number; resetTime: Date } | undefined> {
    const hit = await hrRateLimitCounter().get(key, new Date());
    return hit ? { totalHits: hit.hits, resetTime: hit.resetAt } : undefined;
  }
}

export interface HrSharedRateLimitOptions {
  /** The bucket: the first part of every key, and its own allowance. */
  bucket: string;
  windowMs: number;
  limit: number;
  failMode: HrRateLimitFailMode;
  /** The 429 (the limiter's own code and words). */
  handler: Options["handler"];
  skip?: (req: Request) => boolean;
  /** A refused request (4xx/5xx) gives its hit back. */
  skipFailedRequests?: boolean;
}

/** An HR limiter over the shared store (see the header). */
export function hrSharedRateLimit(options: HrSharedRateLimitOptions): RateLimitRequestHandler {
  const { bucket, failMode } = options;
  // The library's logger hears two things: a fail-open store's counter failure (marked by the store), and its own validation
  // warnings (a misconfiguration it spotted, in either mode). Each is logged as what it is, by code only.
  const log = (error: unknown) =>
    console.warn(
      error instanceof HrCounterFailedOpen
        ? `[hr-rate-limit] ${bucket}: the shared counter failed (${errorCodeOf(error.counterError)}); allowing the request uncounted (fail open).`
        : `[hr-rate-limit] ${bucket}: express-rate-limit reported a configuration warning (${errorCodeOf(error)}).`
    );
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: true,
    ...(options.skip ? { skip: options.skip } : {}),
    ...(options.skipFailedRequests ? { skipFailedRequests: true } : {}),
    keyGenerator: hrRateLimitKey(bucket),
    store: new HrSharedRateLimitStore(bucket, failMode),
    // Fail open: the library logs through `logger` and calls next() uncounted. Fail closed: the store throws the 503 above,
    // which the library hands to next(error).
    passOnStoreError: failMode === "open",
    logger: { error: log, warn: log },
    handler: options.handler
  });
}
