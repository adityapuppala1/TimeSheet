/**
 * What an anonymous visitor of the careers page may use (hiring plan D8), and what bounds the memory and the threads their files
 * take. Nothing here is shared with an allowance or a slot of HR staff, so a flood from outside never blocks an upload inside.
 *
 * Counts go through the shared counter (services/hr-rate-limit-counter.ts), so they hold across replicas; a counter that cannot be
 * read refuses. An address is only ever part of a key as a salted hash. Files in work are counted per process: they bound this
 * process's memory.
 */
import crypto from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ipKeyGenerator } from "express-rate-limit";
import { env } from "../config/env.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { hrRateLimitCounter } from "../services/hr-rate-limit-counter.js";
import { errorCodeOf } from "../utils/error-code.js";
import { AppError } from "./error.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** At the mount, every request of one address: reading a few jobs and sending a form. A college or an office shares one address. */
export const HR_CAREERS_REQUESTS_PER_MINUTE = 60;
/** Reading a résumé costs money, sending an application does not: hence two sets. */
export const HR_CAREERS_LIMITS = {
  apply: { perAddressHour: 30, perJobHour: 100, perWorkspaceDay: 1000 },
  read: { perAddressHour: 6, perJobHour: 20, perWorkspaceDay: 60 }
} as const;
export type HrCareersUse = keyof typeof HR_CAREERS_LIMITS;

/** Files being received or worked on at once in this process. */
export const HR_CAREERS_FILES_AT_ONCE = 12;
/** Of those, for one workspace, for one address, and being read by AI (the slow part). */
export const HR_CAREERS_FILES_PER_WORKSPACE = 8;
export const HR_CAREERS_FILES_PER_ADDRESS = 3;
export const HR_CAREERS_READS_AT_ONCE = 4;
/** Of those, scanned, parsed or encrypted at the same moment. */
export const HR_CAREERS_FILES_RUNNING = 3;
/** A body that has not arrived by then is dropped: 5 MB over a slow mobile line takes about a minute. */
export const HR_CAREERS_BODY_TIMEOUT_MS = 90_000;
const RETRY_SECONDS = 10;

const busy = () => new AppError(503, "Many people are applying right now. Try again in a minute.", { code: "HR_CAREERS_BUSY" });
const tooMany = (use: HrCareersUse) =>
  new AppError(429, use === "apply" ? "We cannot take more applications right now. Try again later." : "Résumés cannot be read right now. Fill in the form yourself, or try again later.", { code: "HR_HIRING_RATE_LIMITED" });

/** Salted, so it cannot be turned back by hashing every address there is, and different in every workspace. */
export function hrCareersIpHash(ip: string | undefined): string {
  const address = ipKeyGenerator(ip ?? "unknown", 64);
  return crypto.createHmac("sha256", env.JWT_ACCESS_SECRET).update(`hr-careers:${requireTenantContext().orgId}:${address}`).digest("hex");
}

async function spend(key: string, limit: number, windowMs: number, use: HrCareersUse): Promise<void> {
  const hit = await hrRateLimitCounter()
    .increment(`careers-${use}:${requireTenantContext().orgId}:${key}`, windowMs, new Date())
    .catch((error: unknown) => {
      console.warn(`[hr-careers] the counter failed (${errorCodeOf(error)}); refusing the request`);
      throw busy();
    });
  if (hit.hits > limit) throw tooMany(use);
}

/** Per address, before the job is looked up, so it answers the same for a job that exists and one that does not. */
export const hrCareersAddressLimit =
  (use: HrCareersUse): RequestHandler =>
  async (req, _res, next) => {
    await spend(`ip:${hrCareersIpHash(req.ip)}`, HR_CAREERS_LIMITS[use].perAddressHour, HOUR, use);
    next();
  };

/** Per job and per workspace: only for a request that is otherwise in order, so rubbish cannot use them up. */
export async function spendHrCareersAllowance(use: HrCareersUse, jobId: string): Promise<void> {
  await spend(`job:${jobId}`, HR_CAREERS_LIMITS[use].perJobHour, HOUR, use);
  await spend("workspace", HR_CAREERS_LIMITS[use].perWorkspaceDay, DAY, use);
}

/* ---------- Files in work ---------- */

let admitted = 0;
const held = new Map<string, number>();
const holdsOf = (key: string) => held.get(key) ?? 0;
function change(keys: readonly string[], by: 1 | -1): void {
  admitted += by;
  for (const key of keys) {
    const count = holdsOf(key) + by;
    if (count > 0) held.set(key, count);
    else held.delete(key);
  }
}

const working = new WeakMap<Response, Promise<unknown>>();

/** Before a byte of the body is read; given back when the response is over and the work on the file has ended. */
export const hrCareersAdmission =
  (use: HrCareersUse): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    if (res.destroyed) return;
    const org = requireTenantContext().orgId;
    const limits = new Map([
      [`org:${org}`, HR_CAREERS_FILES_PER_WORKSPACE],
      [`ip:${hrCareersIpHash(req.ip)}`, HR_CAREERS_FILES_PER_ADDRESS],
      ...(use === "read" ? [["read", HR_CAREERS_READS_AT_ONCE] as const] : [])
    ]);
    const keys = [...limits.keys()];
    if (admitted >= HR_CAREERS_FILES_AT_ONCE || keys.some((k) => holdsOf(k) >= (limits.get(k) ?? 0))) {
      res.setHeader("Retry-After", String(RETRY_SECONDS));
      return next(busy());
    }
    change(keys, 1);
    // A client that sends one byte a minute must not keep the place.
    const timer = setTimeout(() => req.destroy(), HR_CAREERS_BODY_TIMEOUT_MS);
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
export async function inHrCareersSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running < HR_CAREERS_FILES_RUNNING) running += 1;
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
export function whileHrCareersFile<T>(res: Response, work: () => Promise<T>): Promise<T> {
  const done = work();
  working.set(res, done);
  return done;
}

/** What is counted now in this process (tests). */
export const hrCareersLoad = () => ({ admitted, running, waiting: waiting.length, keys: held.size });
