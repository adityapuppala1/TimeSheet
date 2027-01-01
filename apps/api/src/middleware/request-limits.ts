/**
 * WHOSE allowance a request uses up. An office of 500 people is one IP address, so a limit for each address refuses them all together; a limit
 * for each PERSON does not.
 *
 * WHO THE PERSON IS comes only from a valid access token: signature, expiry, issuer and audience, with the algorithm pinned (utils/security.ts).
 * Nothing is read from a database, so a session that was ended still names its person until the token runs out: it uses up that person's
 * allowance and gets nothing for it. The person, not the session: signing in again gives nobody a second allowance. A token without a workspace
 * is from before that was written into it, and counts by address.
 *
 * ALWAYS BY ADDRESS, whatever header is sent: every way to sign in, to stay signed in and to sign out, sign-up, the platform console, and what
 * works with a link alone. Whoever guesses passwords or codes must not get more tries by sending a token along. Their own, much lower limits
 * (app.ts, auth-limits.ts, signup-limits.ts) do not use this file at all.
 *
 * NO ADDRESS IS UNLIMITED: before any token is looked at, addressCeiling counts every request, and buddyLiveAllowance (buddy-live-allowance.ts)
 * does the same for what an open Buddy Chat asks by itself. Each request counts in exactly one of the two, so a busy chat can't lock an office
 * out of everything else.
 */
import type { Request, RequestHandler } from "express";
import rateLimit, { ipKeyGenerator, type RateLimitInfo } from "express-rate-limit";
import { env } from "../config/env.js";
import { verifyAccessToken } from "../utils/security.js";
import { ADDRESS_TIMES_THE_GENERAL_ONE, isBuddyLivePath } from "./buddy-live-allowance.js";
import { AppError } from "./error.js";
import { asksForMediaFile } from "../services/hr-media/core.js";

const MINUTE = 60_000;

/** Asked by every open tab, again and again, and nothing in them can be guessed. */
const OWN_SESSION = /^\/api\/auth\/(?:heartbeat|me|onboarding-status)\/?$/i;
const BY_ADDRESS = /^\/api\/(?:auth|signup|platform-admin|public|shared|contact)(?:\/|$)/i;
/** As the router reads it: without the query, in any case, also behind a mount point. */
const pathOf = (req: Request): string => req.baseUrl + req.path;
export const countsByAddress = (path: string): boolean => !/^\/api\//i.test(path) || (BY_ADDRESS.test(path) && !OWN_SESSION.test(path));

const known = new WeakMap<Request, string | null>();
function read(req: Request): string | null {
  const header = req.headers.authorization ?? "";
  if (!header.startsWith("Bearer ")) return null;
  try {
    const { sub, org } = verifyAccessToken(header.slice(7).trim());
    return typeof sub === "string" && sub !== "" && typeof org === "string" && org !== "" ? `${org}:${sub}` : null;
  } catch {
    return null;
  }
}
/** Workspace and person of the token, or null. Checked once for each request, however many limits ask. */
function personOf(req: Request): string | null {
  const before = known.get(req);
  if (before !== undefined) return before;
  const person = read(req);
  known.set(req, person);
  return person;
}

const byAddress = (req: Request): string => `address:${ipKeyGenerator(req.ip ?? "unknown")}`;
export function personOrAddress(req: Request): string {
  const person = countsByAddress(pathOf(req)) ? null : personOf(req);
  return person === null ? byAddress(req) : `person:${person}`;
}

/** For everything that Buddy Chat's own allowance does not count. */
export const addressCeiling = rateLimit({ windowMs: MINUTE, limit: env.RATE_LIMIT_PER_MINUTE * ADDRESS_TIMES_THE_GENERAL_ONE, standardHeaders: true, skip: (req) => isBuddyLivePath(req.path), keyGenerator: byAddress });
/**
 * Not for the pictures and videos of hr-media: an <img> sends no token, so an office that opens one announcement would use up what it needs to sign in. They
 * count in addressCeiling, and for each person in the route itself (controllers/hr-media-routes.ts).
 */
const notInGeneral = (req: Request): boolean => isBuddyLivePath(req.path) || asksForMediaFile(req.method, req.path);
export const generalAllowance = rateLimit({ windowMs: MINUTE, limit: env.RATE_LIMIT_PER_MINUTE, standardHeaders: true, skip: notInGeneral, keyGenerator: personOrAddress });

/** One allowance of its own for each person, or for the address when nobody is signed in. */
export const allowanceEach = (limit: number): RequestHandler => rateLimit({ windowMs: MINUTE, limit, standardHeaders: true, keyGenerator: personOrAddress });

/* ---------- Face checks ---------- */

/**
 * A check and an enrolment work out faces: 150 to 400 ms of this server's processor for each picture, two pictures for a check. So they have two limits
 * more than the rest of /api/face:
 *  - one person: ten a minute. A check that fails is tried again every few seconds, not faster.
 *  - one address: 60 a minute, which is what protects the processor. 500 people who come to work within 15 minutes are 34 a minute, so half of
 *    them may need a second try.
 * A request without a valid token is not counted here: it is refused before a picture is read, and must not use up what the office needs.
 */
export const FACE_CHECKS_PER_PERSON = 10;
export const FACE_CHECKS_PER_ADDRESS = 60;
export const FACE_REQUESTS_PER_MINUTE = 60;
const FACE_WORK = /^\/api\/face\/(?:verify|enroll)\/?$/i;
const noFaceWork = (req: Request): boolean => req.method !== "POST" || !FACE_WORK.test(pathOf(req)) || personOf(req) === null;
const tooManyFaceChecks =
  (message: string): RequestHandler =>
  (req, _res, next) => {
    const until = (req as Request & { rateLimit?: RateLimitInfo }).rateLimit?.resetTime?.getTime() ?? 0;
    next(new AppError(429, message, { code: "FACE_TOO_MANY", details: { retryAfterSeconds: Math.max(1, Math.ceil((until - Date.now()) / 1_000)) } }));
  };
export const faceLimits: RequestHandler[] = [
  allowanceEach(FACE_REQUESTS_PER_MINUTE),
  rateLimit({ windowMs: MINUTE, limit: FACE_CHECKS_PER_PERSON, standardHeaders: true, skip: noFaceWork, keyGenerator: personOrAddress, handler: tooManyFaceChecks("Too many face checks. Wait a minute and try again.") }),
  rateLimit({ windowMs: MINUTE, limit: FACE_CHECKS_PER_ADDRESS, standardHeaders: true, skip: noFaceWork, keyGenerator: byAddress, handler: tooManyFaceChecks("Many people are checking in right now. Wait a minute and try again.") })
];
