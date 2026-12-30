/**
 * Signed addresses for what a browser opens without a sign-in header: a video element, and a package on the separate address. A ticket
 * names one person, one lesson and one file, and ends after some hours. It is no permission by itself: every request asks again whether
 * that person may still see the lesson (learn.ts, scorm-host.ts).
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { env } from "../../config/env.js";

export const LEARNING_MEDIA_HOURS = 4;
export const LEARNING_PACKAGE_HOURS = 8;

const ticketSchema = z.strictObject({
  /** FILE: from the app's own address. PACKAGE: only on the separate one. */
  k: z.enum(["FILE", "PACKAGE"]),
  org: z.string(),
  slug: z.string(),
  user: z.string(),
  lesson: z.string(),
  file: z.string(),
  /** MINE: they have the course. PREVIEW: from the catalogue. HR: whoever writes it. */
  side: z.enum(["MINE", "PREVIEW", "HR"]),
  record: z.string().nullable(),
  /** The app that shows the package in a frame. */
  app: z.string().nullable(),
  exp: z.number().int()
});
export type LearningTicket = z.infer<typeof ticketSchema>;

const KEY = createHash("sha256").update(`${env.JWT_ACCESS_SECRET}|timesphere-learning-ticket-v1`).digest();
const mac = (body: string) => createHmac("sha256", KEY).update(body).digest();

export function signLearningTicket(ticket: Omit<LearningTicket, "exp">, now = Date.now()): string {
  const hours = ticket.k === "FILE" ? LEARNING_MEDIA_HOURS : LEARNING_PACKAGE_HOURS;
  const body = Buffer.from(JSON.stringify({ ...ticket, exp: Math.floor(now / 1000) + hours * 3600 } satisfies LearningTicket)).toString("base64url");
  return `${body}.${mac(body).toString("base64url")}`;
}

/** null: changed, ended, or for the other address. */
export function readLearningTicket(token: unknown, kind: LearningTicket["k"], now = Date.now()): LearningTicket | null {
  if (typeof token !== "string" || token.length > 2000) return null;
  const [body, signature, ...rest] = token.split(".");
  if (!body || !signature || rest.length > 0) return null;
  const [given, expected] = [Buffer.from(signature, "base64url"), mac(body)];
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const ticket = ticketSchema.parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
    return ticket.k === kind && ticket.exp * 1000 > now ? ticket : null;
  } catch {
    return null;
  }
}
