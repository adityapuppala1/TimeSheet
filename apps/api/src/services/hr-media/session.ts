/**
 * An <img> and a <video> send no sign-in header, and an address that opens a file by itself must not exist: it could be passed on. So every page
 * of an area hands this browser a cookie that no script can read. It goes only to the addresses of that area and is looked at only when a file of hr-media is asked for.
 *
 * THE COOKIE GIVES NO RIGHT. It says whose session asks; then the request goes through requireAuth like any other, and the service asks whether that
 * person may see the item now. Signing out ends it at once, and it never lasts longer than the session. A request signed by it is no sign of life: it
 * hands out no new cookie and does not count as activity, or a page left open would keep a session alive for ever. (Buddy Chat does the same for one file at a time: buddy/files/play.ts.)
 */
import crypto from "node:crypto";
import type { Request, RequestHandler } from "express";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { signAccessToken } from "../../utils/security.js";
import { isIdleSession } from "../session-idle.js";
import { asksForMediaFile, type HrMediaArea } from "./core.js";

export const MEDIA_COOKIE = "hrMedia";
const LASTS_MS = 12 * 3_600_000;
/** From the same secret as the sessions, and never interchangeable with one. */
const KEY = crypto.createHash("sha256").update(`${env.JWT_ACCESS_SECRET}|timesphere-hr-media-v1`).digest();
const macOf = (orgId: string, userId: string, sessionId: string, until: number): Buffer => crypto.createHmac("sha256", KEY).update(JSON.stringify([orgId, userId, sessionId, until])).digest();

const COOKIE = new RegExp(`(?:^|;)\\s*${MEDIA_COOKIE}=([\\w-]{1,64})\\.([\\w-]{1,64})\\.(\\d{13})\\.([\\w-]{43})(?:;|$)`);
interface Ticket {
  userId: string;
  sessionId: string;
  until: number;
}
/** What the cookie says, if this server wrote it for this workspace and it is not over. */
function ticketOf(req: Request): Ticket | null {
  const found = COOKIE.exec(req.headers.cookie ?? "");
  if (!found) return null;
  const [, userId, sessionId, until, mac] = found as unknown as [string, string, string, string, string];
  const [given, right] = [Buffer.from(mac, "base64url"), macOf(requireTenantContext().orgId, userId, sessionId, Number(until))];
  return Number(until) > Date.now() && given.length === right.length && crypto.timingSafeEqual(given, right) ? { userId, sessionId, until: Number(until) } : null;
}
const sessionRow = (id: string) => prisma.session.findUnique({ where: { id }, select: { userId: true, expiresAt: true, lastSeenAt: true, createdAt: true } });

/** After requireAuth, on a read of the area: when there is none, or less than half of its time is left. */
export const handOutMediaCookie = (area: HrMediaArea): RequestHandler => async (req, res, next) => {
  const { user, sessionId } = req;
  if (req.method !== "GET" || req.byMediaCookie || !user || !sessionId) return next();
  const now = Date.now();
  const has = ticketOf(req);
  if (has?.userId === user.id && has.sessionId === sessionId && has.until - now > LASTS_MS / 2) return next();
  const until = Math.min(now + LASTS_MS, (await sessionRow(sessionId))?.expiresAt.getTime() ?? 0);
  if (until > now) {
    const mac = macOf(requireTenantContext().orgId, user.id, sessionId, until).toString("base64url");
    res.cookie(MEDIA_COOKIE, [user.id, sessionId, until, mac].join("."), { httpOnly: true, secure: env.NODE_ENV === "production", sameSite: "strict", path: `/api/hr/${area}`, maxAge: until - now });
  }
  next();
};

/** Before requireAuth. Without a header and with a good cookie, a request for a file goes on as that session. */
export const mediaSession: RequestHandler = async (req, _res, next) => {
  const ticket = !req.headers.authorization && asksForMediaFile(req.method, req.baseUrl + req.path) ? ticketOf(req) : null;
  const session = ticket && (await sessionRow(ticket.sessionId));
  // What a refresh would ask. requireAuth asks the rest: signed out, the account, the role.
  if (ticket && session?.userId === ticket.userId && session.expiresAt.getTime() > Date.now() && !isIdleSession(session)) {
    req.headers.authorization = `Bearer ${signAccessToken(ticket.userId, ticket.sessionId, requireTenantContext().orgId)}`;
    req.byMediaCookie = true;
  }
  next();
};
