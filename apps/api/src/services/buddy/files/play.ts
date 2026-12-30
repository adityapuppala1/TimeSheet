/**
 * Playing video and audio while it loads. A <video> element can't send the Authorization header, and an address that opens a file by itself must not exist (it could be
 * passed on). So the page asks for playing first (POST .../play, after every check of a download), and gets a cookie that only this browser holds and no script can read. It
 * goes only to the address of this one file, for an hour.
 *
 * THE COOKIE GIVES NO RIGHT. It says whose session asks, and then the request takes the same way as any other: requireAuth (session, account, maintenance, plan), and the
 * rule of the chat, again for every range. Signing out, leaving the chat or deleting the message ends it at once.
 */
import crypto from "node:crypto";
import type { CookieOptions, RequestHandler } from "express";
import { env } from "../../../config/env.js";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { AppError } from "../../../middleware/error.js";
import { signAccessToken } from "../../../utils/security.js";
import type { BuddyCaller } from "../gate.js";
import { openFile } from "./download.js";

export const PLAY_COOKIE = "buddyPlay";
const LASTS_MS = 3_600_000;
/** From the same secret as the sessions, and never interchangeable with one (utils/file-url.ts does the same). */
const KEY = crypto.createHash("sha256").update(`${env.JWT_ACCESS_SECRET}|timesphere-buddy-play-v1`).digest();

export const contentPath = (chatId: number | string, fileId: string): string => `/api/buddy/chats/${chatId}/files/${fileId}/content`;
const macOf = (parts: readonly (string | number)[]): Buffer => crypto.createHmac("sha256", KEY).update(JSON.stringify(parts)).digest();

export interface PlayCookie {
  value: string;
  options: CookieOptions;
  until: Date;
}
export async function letPlay(caller: BuddyCaller, sessionId: string | undefined, chatId: number, fileId: string, now = new Date()): Promise<PlayCookie> {
  const { type } = await openFile(caller, chatId, fileId, "content");
  if (!/^(?:video|audio)\//.test(type)) throw new AppError(409, "Only video and audio can be played.", { code: "BUDDY_FILE_NOT_PLAYABLE" });
  // A sign-in from before sessions had a number: signing in again gives it one.
  if (!sessionId) throw new AppError(401, "Sign in again to play this.", { code: "BUDDY_PLAY_SESSION" });
  const until = new Date(now.getTime() + LASTS_MS);
  const mac = macOf([caller.orgId, caller.id, sessionId, chatId, fileId, until.getTime()]).toString("base64url");
  return {
    value: [caller.id, sessionId, until.getTime(), mac].join("."),
    until,
    options: { httpOnly: true, secure: env.NODE_ENV === "production", sameSite: "strict", path: contentPath(chatId, fileId), maxAge: LASTS_MS }
  };
}

const COOKIE = new RegExp(`(?:^|;)\\s*${PLAY_COOKIE}=([0-9a-zA-Z-]{1,64})\\.([0-9a-zA-Z-]{1,64})\\.(\\d{13})\\.([\\w-]{43})(?:;|$)`);

/** Before requireAuth, on GET .../content only. Without a header and with a good cookie, the request goes on as that session. */
export const playerSession: RequestHandler = (req, _res, next) => {
  const found = req.headers.authorization ? null : COOKIE.exec(req.headers.cookie ?? "");
  if (found) {
    const [, userId, sessionId, until, mac] = found;
    const { orgId } = requireTenantContext();
    const right = macOf([orgId, userId, sessionId, Number(req.params.chatId), String(req.params.fileId), Number(until)]);
    const given = Buffer.from(mac, "base64url");
    if (Number(until) > Date.now() && given.length === right.length && crypto.timingSafeEqual(given, right)) req.headers.authorization = `Bearer ${signAccessToken(userId, sessionId, orgId)}`;
  }
  next();
};
