/**
 * How many requests Buddy Chat takes: one person's allowance for a kind of request (buddyAllowance), and the one per IP below.
 *
 * What an open Buddy Chat causes by itself is counted here, per IP, and not in the general limits (request-limits.ts): the stream,
 * catching up, asking what changed after each event, and the parts and ranges of files. A whole office is one IP, and all its windows do this at the same moment.
 * It is as large as the ceiling an address has for everything else, and apart from it: neither can use up the other.
 * Behind it each person has a small allowance of their own (controllers/buddy-live.controller.ts, and buddyChangesLimit).
 */
import type { Request, RequestHandler } from "express";
import rateLimit, { type RateLimitInfo } from "express-rate-limit";
import { env } from "../config/env.js";
import { AppError } from "./error.js";
import { hrRateLimitKey } from "./hr-shared-rate-limit.js";

const secondsUntil = (at: Date | undefined): number => Math.max(1, Math.ceil(((at?.getTime() ?? 0) - Date.now()) / 1_000));
/** Says when to come back, in the header (the library sets it) and in the answer. */
export const tooManyRequests: RequestHandler = (req, _res, next) =>
  next(new AppError(429, "Too many requests. Wait a moment and try again.", { code: "BUDDY_TOO_MANY", details: { retryAfterSeconds: secondsUntil((req as Request & { rateLimit?: RateLimitInfo }).rateLimit?.resetTime) } }));
/** For one person in one workspace, a minute, and per copy of the server: against a script, not against people. */
export const buddyAllowance = (bucket: string, limit: number) => rateLimit({ windowMs: 60_000, limit, standardHeaders: true, keyGenerator: hrRateLimitKey(bucket), handler: tooManyRequests });
/** The same for one sign-in of that person: each of their open devices has its own. */
export const buddyBrowserAllowance = (bucket: string, limit: number) => {
  const person = hrRateLimitKey(bucket);
  return rateLimit({ windowMs: 60_000, limit, standardHeaders: true, keyGenerator: (req: Request) => `${person(req)}:${req.sessionId ?? "-"}`, handler: tooManyRequests });
};

const LIVE = /^\/api\/buddy\/(?:stream(?:\/(?:view|typing))?|catch-up|chats\/\d{1,10}\/changes)\/?$/i;
const FILES = /^\/api\/buddy\/chats\/\d{1,10}\/(?:pending|files\/[\w-]{1,36}(?:\/(?:parts\/\d{1,3}|content|preview))?)\/?$/i;
const GROUP_PICTURE = /^\/api\/buddy\/chats\/\d{1,10}\/picture(?:\/[\w-]{1,36}\/(?:content|preview))?\/?$/i;
export const isBuddyLivePath = (path: string): boolean => LIVE.test(path) || FILES.test(path) || GROUP_PICTURE.test(path);

/** An address may ask this many times what one person may. */
export const ADDRESS_TIMES_THE_GENERAL_ONE = 10;
export const buddyLiveAllowance = rateLimit({ windowMs: 60_000, limit: env.RATE_LIMIT_PER_MINUTE * ADDRESS_TIMES_THE_GENERAL_ONE, standardHeaders: true, skip: (req: Request) => !isBuddyLivePath(req.path) });
