/**
 * What one address may do with offer links (programme phase 4 D24). Counts go through the shared counter
 * (services/hr-rate-limit-counter.ts), so they hold across replicas; a counter that cannot be read refuses. An address is only ever part
 * of a key as a salted hash.
 *
 * Wrong links have no count of their own: a token is 256 random bits, so guessing is hopeless at any speed, and such a count only shuts
 * out the candidates who share an address with somebody whose link is old. For the same reason a wrong link, like a mistyped name, gives
 * its place among the answers and letters back. What one address can make the server do is bounded by `request`.
 */
import crypto from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import { ipKeyGenerator } from "express-rate-limit";
import { env } from "../config/env.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { hrRateLimitCounter } from "../services/hr-rate-limit-counter.js";
import { errorCodeOf } from "../utils/error-code.js";
import { AppError } from "./error.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const HR_OFFER_LINK_LIMITS = {
  request: { limit: 60, windowMs: MINUTE },
  answer: { limit: 10, windowMs: HOUR },
  letter: { limit: 10, windowMs: HOUR }
} as const;
type Use = keyof typeof HR_OFFER_LINK_LIMITS;

export const hrOfferBusy = () => new AppError(503, "We could not do this just now. Try again in a few minutes.", { code: "HR_OFFER_BUSY" });

/** Salted, so it cannot be turned back by hashing every address there is, and different in every workspace. */
export function hrOfferIpHash(ip: string | undefined): string {
  return crypto.createHmac("sha256", env.JWT_ACCESS_SECRET).update(`hr-offers:${requireTenantContext().orgId}:${ipKeyGenerator(ip ?? "unknown", 64)}`).digest("hex");
}

const keyOf = (use: Use, ip: string | undefined) => `offer-${use}:${requireTenantContext().orgId}:${hrOfferIpHash(ip)}`;

async function counted<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    console.warn(`[hr-offers] the counter failed (${errorCodeOf(error)}); refusing the request`);
    throw hrOfferBusy();
  }
}

export const hrOfferLinkLimit =
  (use: "request" | "answer" | "letter"): RequestHandler =>
  async (req, res, next) => {
    const { limit, windowMs } = HR_OFFER_LINK_LIMITS[use];
    const { hits } = await counted(hrRateLimitCounter().increment(keyOf(use, req.ip), windowMs, new Date()));
    if (hits > limit) throw hrOfferBusy();
    if (use !== "request") res.locals.hrOfferUse = use;
    next();
  };

/** Gives back what this request counted, when it came to nothing. A counter that fails keeps it. */
export async function giveBackHrOfferUse(req: Request, res: Response): Promise<void> {
  const use = res.locals.hrOfferUse as Use | undefined;
  if (use !== undefined) await counted(hrRateLimitCounter().decrement(keyOf(use, req.ip), new Date())).catch(() => undefined);
}
