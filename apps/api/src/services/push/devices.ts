/** A person's devices: added, checked, listed, removed. Everything is asked with the person's own id, so nobody reaches another's device. */
import { createHash } from "node:crypto";
import { PUSH_LIMITS, pushCheckSchema, pushDeviceSchema, type PushCheckAnswer, type PushDeviceView, type PushView } from "@timesheet/shared";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { decryptSecret, encryptSecret } from "../../utils/encryption.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { parseUserAgent } from "../../utils/user-agent.js";
import { audit } from "../audit.service.js";
import { parseTarget } from "./encrypt.js";
import { pushAddress } from "./endpoint.js";
import { pushKeys } from "./keys.js";
import { mayAnyoneDecide, pushChoicesOf, pushIsOn } from "./settings.js";
import type { WebAddress } from "./web-channel.js";
import { endsWithBrowser, livingSessions } from "./who.js";

export interface PushCaller {
  id: string;
  sessionId: string | undefined;
  userAgent?: string;
  ip?: string;
}

export const endpointHashOf = (endpoint: string): string => createHash("sha256").update(endpoint).digest("hex");
/** Throws when it was sealed with another ENCRYPTION_KEY. */
export const openAddress = (sealed: string): WebAddress => JSON.parse(decryptSecret(sealed)) as WebAddress;

/** What a device takes from its session. */
const SESSION = { userId: true, rememberMe: true, deviceId: true } as const;

const VIEW = { id: true, name: true, sessionId: true, createdAt: true, lastSentAt: true } as const;

export async function viewPush(caller: PushCaller, now = new Date()): Promise<PushView> {
  const keys = pushKeys();
  const [on, decideAllowed, choices, rows, session] = await Promise.all([
    pushIsOn(),
    mayAnyoneDecide(),
    pushChoicesOf([caller.id]),
    prisma.pushDevice.findMany({ where: { userId: caller.id }, orderBy: { createdAt: "asc" }, select: VIEW }),
    caller.sessionId ? prisma.session.findUnique({ where: { id: caller.sessionId }, select: SESSION }) : null
  ]);
  // One whose session is over gets nothing any more. The night deletes it.
  const living = rows.length > 0 ? await livingSessions(rows.map((r) => r.sessionId), now) : new Map();
  const reason = keys ? "OFF" : "SERVER";
  return {
    reason: on ? null : reason,
    publicKey: on ? keys!.publicKey : null,
    endsWithBrowser: session !== null && endsWithBrowser(session),
    idleMinutes: env.SESSION_IDLE_TIMEOUT_MINUTES,
    choices: choices.get(caller.id)!,
    decideAllowed,
    devices: rows
      .filter((row) => living.has(row.sessionId))
      .map((row): PushDeviceView => ({ id: row.id, name: row.name, addedAt: row.createdAt.toISOString(), lastSentAt: row.lastSentAt?.toISOString() ?? null, here: row.sessionId === caller.sessionId }))
  };
}

export const pushSwitchedOff = () => new AppError(409, "Push notifications are switched off for this workspace.", { code: "PUSH_OFF" });

/** The oldest ones give way: somebody with ten devices still adds the one in their hand. */
async function keepNewest(userId: string, keepId: string): Promise<void> {
  const rows = await prisma.pushDevice.findMany({ where: { userId, id: { not: keepId } }, select: { id: true, createdAt: true, lastSentAt: true } });
  const used = (row: { createdAt: Date; lastSentAt: Date | null }): number => (row.lastSentAt ?? row.createdAt).getTime();
  const doomed = rows.sort((a, b) => used(b) - used(a)).slice(PUSH_LIMITS.devices - 1);
  if (doomed.length > 0) await prisma.pushDevice.deleteMany({ where: { id: { in: doomed.map((r) => r.id) }, userId } });
}

export async function addDevice(caller: PushCaller, body: unknown): Promise<{ id: string }> {
  const { endpoint, keys: given } = pushDeviceSchema.parse(body);
  const keys = pushKeys();
  if (!keys || !(await pushIsOn())) throw pushSwitchedOff();
  // A device lives as long as its session. A sign-in from before sessions had a number in the token has none.
  const session = caller.sessionId ? await prisma.session.findUnique({ where: { id: caller.sessionId }, select: SESSION }) : null;
  if (!caller.sessionId || session?.userId !== caller.id) throw new AppError(409, "Sign in again, then switch notifications on.", { code: "PUSH_NO_SESSION" });
  if (endsWithBrowser(session)) throw new AppError(409, "You signed in without Remember me, so notifications can't be switched on here.", { code: "PUSH_SESSION_SHORT" });
  if (!pushAddress(endpoint)) throw new AppError(422, "This browser's notification service is not supported.", { code: "PUSH_SERVICE_UNKNOWN" });
  if (!parseTarget(given)) throw new AppError(422, "The browser's keys can't be used. Try again.", { code: "PUSH_KEYS_INVALID" });

  const endpointHash = endpointHashOf(endpoint);
  const data = {
    sessionId: caller.sessionId,
    addressEnc: encryptSecret(JSON.stringify({ endpoint, p256dh: given.p256dh, auth: given.auth } satisfies WebAddress)),
    keyId: keys.keyId,
    name: parseUserAgent(caller.userAgent).label.slice(0, 120),
    browserId: session.deviceId,
    failingSince: null,
    lastFailedAt: null
  };
  // Whoever had this browser before loses it, whatever they did or did not do. A new id, so that a push still on its way for them is recognised.
  await prisma.pushDevice.deleteMany({ where: { OR: [{ endpointHash, userId: { not: caller.id } }, { userId: caller.id, sessionId: caller.sessionId, endpointHash: { not: endpointHash } }] } });
  const before = await prisma.pushDevice.findUnique({ where: { endpointHash }, select: { id: true } });
  const save = () => prisma.pushDevice.upsert({ where: { endpointHash }, create: { ...data, userId: caller.id, endpointHash }, update: { ...data, userId: caller.id }, select: { id: true } });
  const { id } = await save().catch((error: unknown) => (isUniqueViolation(error) ? save() : Promise.reject(error)));
  if (!before) {
    await keepNewest(caller.id, id);
    await audit(caller.id, "push.device_added", "PushDevice", id, { name: data.name }, { ipAddress: caller.ip });
  }
  return { id };
}

/** Asked when the app opens: does the browser's subscription still belong to whoever is signed in? */
export async function checkDevice(caller: PushCaller, body: unknown, now = new Date()): Promise<PushCheckAnswer> {
  const { endpoint } = pushCheckSchema.parse(body);
  const off: PushCheckAnswer = { state: "OFF", id: null };
  const row = await prisma.pushDevice.findUnique({ where: { endpointHash: endpointHashOf(endpoint) }, select: { id: true, userId: true, sessionId: true, keyId: true } });
  if (!row || !caller.sessionId) return off;
  const end = async () => {
    await prisma.pushDevice.deleteMany({ where: { id: row.id } });
    return off;
  };
  // Who knows the address holds the browser. So the one it belonged to is not there any more.
  if (row.userId !== caller.id) return end();
  const own = await prisma.session.findUnique({ where: { id: caller.sessionId }, select: SESSION });
  // Signed in without "Remember me" now: nothing is sent to such a session (who.ts).
  if (!own || endsWithBrowser(own)) return end();
  if (row.sessionId !== caller.sessionId) {
    const session = await prisma.session.findUnique({ where: { id: row.sessionId }, select: { revokedAt: true } });
    // Ended on purpose, here or from another device: then it is switched on again on purpose. One that only ran out goes on with the new sign-in.
    if (!session || session.revokedAt) return end();
    await prisma.pushDevice.updateMany({ where: { id: row.id, userId: caller.id }, data: { sessionId: caller.sessionId, browserId: own.deviceId } });
  }
  const keys = pushKeys();
  return { state: keys && keys.keyId !== row.keyId ? "RENEW" : "ON", id: row.id };
}

export async function removeDevice(caller: PushCaller, id: string): Promise<void> {
  const { count } = await prisma.pushDevice.deleteMany({ where: { id, userId: caller.id } });
  if (count === 0) throw new AppError(404, "This device is not on your list any more.", { code: "PUSH_DEVICE_NOT_FOUND" });
  await audit(caller.id, "push.device_removed", "PushDevice", id, undefined, { ipAddress: caller.ip });
}
