/**
 * What the holder of a joining link may use (programme phase 5 D6, D21), and what bounds the memory and the threads their files take.
 * Nothing here is shared with an allowance or a place of HR staff, of the careers page or of the offer page.
 *
 * Counts go through the shared counter, so they hold across replicas; a counter that cannot be read refuses. An address is only ever part
 * of a key as a salted hash. A wrong link has no count of its own, for the reason given in hr-offer-rate-limit.ts: a token is 256 random
 * bits, and such a count only shuts out joiners who share an address with somebody whose link is old.
 */
import crypto from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ipKeyGenerator } from "express-rate-limit";
import { env } from "../config/env.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { hrRateLimitCounter } from "../services/hr-rate-limit-counter.js";
import { errorCodeOf } from "../utils/error-code.js";
import { AppError } from "./error.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const HR_JOINING_REQUESTS_PER_MINUTE = 60;
/** Per joiner; `workspace` counts all of them together. */
export const HR_JOINING_LIMITS = {
  save: { limit: 60, windowMs: HOUR, workspace: null },
  file: { limit: 30, windowMs: HOUR, workspace: null },
  policy: { limit: 60, windowMs: HOUR, workspace: null },
  question: { limit: 10, windowMs: DAY, workspace: null },
  ask: { limit: 20, windowMs: DAY, workspace: 200 },
  check: { limit: 20, windowMs: DAY, workspace: 100 }
} as const;
export type HrJoiningUse = keyof typeof HR_JOINING_LIMITS;

/** Files being received or worked on at once in this process, of those for one workspace and one address, and scanned at one moment. */
export const HR_JOINING_FILES_AT_ONCE = 10;
export const HR_JOINING_FILES_PER_WORKSPACE = 6;
export const HR_JOINING_FILES_PER_ADDRESS = 3;
export const HR_JOINING_FILES_RUNNING = 2;
/** A phone photo over a slow mobile line takes about a minute. */
export const HR_JOINING_BODY_TIMEOUT_MS = 120_000;
const RETRY_SECONDS = 10;

export const hrJoiningBusy = () => new AppError(503, "We could not do this just now. Try again in a few minutes.", { code: "HR_JOINING_BUSY" });
const tooMany = () => new AppError(429, "That is a lot in a short time. Try again later.", { code: "HR_JOINING_RATE_LIMITED" });

const ipHash = (ip: string | undefined) =>
  crypto.createHmac("sha256", env.JWT_ACCESS_SECRET).update(`hr-joining:${requireTenantContext().orgId}:${ipKeyGenerator(ip ?? "unknown", 64)}`).digest("hex");

async function hitsOf(key: string, windowMs: number): Promise<number> {
  try {
    return (await hrRateLimitCounter().increment(`joining-${key}`, windowMs, new Date())).hits;
  } catch (error) {
    console.warn(`[hr-joining] the counter failed (${errorCodeOf(error)}); refusing the request`);
    throw hrJoiningBusy();
  }
}

/** Every request of one address, before the link is looked at. */
export const hrJoiningAddressLimit: RequestHandler = async (req, _res, next) => {
  if ((await hitsOf(`ip:${requireTenantContext().orgId}:${ipHash(req.ip)}`, MINUTE)) > HR_JOINING_REQUESTS_PER_MINUTE) throw tooMany();
  next();
};

/** Once the link is known to be good, so nobody can use up the allowance of somebody else. */
export async function spendHrJoiningAllowance(use: HrJoiningUse, preJoinerId: string): Promise<void> {
  const { limit, windowMs, workspace } = HR_JOINING_LIMITS[use];
  const { orgId } = requireTenantContext();
  if ((await hitsOf(`${use}:${orgId}:${preJoinerId}`, windowMs)) > limit) throw tooMany();
  if (workspace !== null && (await hitsOf(`${use}:${orgId}`, windowMs)) > workspace) throw tooMany();
}

/* ---------- Files in work ---------- */

let admitted = 0;
const held = new Map<string, number>();
function change(keys: readonly string[], by: 1 | -1): void {
  admitted += by;
  for (const key of keys) {
    const count = (held.get(key) ?? 0) + by;
    if (count > 0) held.set(key, count);
    else held.delete(key);
  }
}
const working = new WeakMap<Response, Promise<unknown>>();

/** Before a byte of the body is read; given back when the response is over and the work on the file has ended. */
export const hrJoiningAdmission: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (res.destroyed) return;
  const org = `org:${requireTenantContext().orgId}`;
  const address = `ip:${ipHash(req.ip)}`;
  if (admitted >= HR_JOINING_FILES_AT_ONCE || (held.get(org) ?? 0) >= HR_JOINING_FILES_PER_WORKSPACE || (held.get(address) ?? 0) >= HR_JOINING_FILES_PER_ADDRESS) {
    res.setHeader("Retry-After", String(RETRY_SECONDS));
    return next(hrJoiningBusy());
  }
  const keys = [org, address];
  change(keys, 1);
  // A client that sends one byte a minute must not keep the place.
  const timer = setTimeout(() => req.destroy(), HR_JOINING_BODY_TIMEOUT_MS);
  req.once("end", () => clearTimeout(timer));
  let over = false;
  const giveBack = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    const release = () => change(keys, -1);
    (working.get(res) ?? Promise.resolve()).then(release, release);
  };
  res.once("finish", giveBack);
  res.once("close", giveBack);
  next();
};

let running = 0;
const waiting: Array<() => void> = [];

/** Runs the heavy part in one of the few slots, in order of arrival. Admission bounds the queue. */
export async function inHrJoiningSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running < HR_JOINING_FILES_RUNNING) running += 1;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

/** Keeps the place of this response until the work on its file has ended, also when the client has hung up. */
export function whileHrJoiningFile<T>(res: Response, work: () => Promise<T>): Promise<T> {
  const done = work();
  working.set(res, done);
  return done;
}

/** What is counted now in this process (tests). */
export const hrJoiningLoad = () => ({ admitted, running, waiting: waiting.length, keys: held.size });
