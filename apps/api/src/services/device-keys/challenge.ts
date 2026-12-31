/**
 * The questions a phone signs. They are kept in the workspace's database, so any copy of the server can take the answer. Whoever takes one deletes it: of two answers at the same moment
 * only one finds it. Stored is the SHA-256, not the question.
 *
 * SIGNING IN ASKS NOBODY WHETHER THE KEY EXISTS. The question for a made-up id is written down like any other, so asking says nothing about a key.
 */
import { createHash, randomBytes } from "node:crypto";
import { DEVICE_KEY_LIMITS, type DeviceKeyOptions, type DeviceKeyPurpose } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { runInBackground } from "../../utils/run-in-background.js";

const idOf = (challenge: string): string => createHash("sha256").update(challenge).digest("hex");

/** Who asked to add a key, and what they had shown by then. */
export interface AddedBy {
  userId: string;
  sessionId: string;
  withCode: boolean;
  stamp: string;
}

const SWEEP_MS = 10 * 60_000;
/** Why a key ended is of use for a while: "Why did my phone stop?" The audit log keeps it for longer. */
const REMOVED_KEPT_MS = 90 * 24 * 3_600_000;
const sweptAt = new Map<string, number>();
/** Whenever somebody asks, and at most every ten minutes for each workspace: a workspace where nobody asks has nothing to clean up. */
function sweep(now: number): void {
  const { orgId } = requireTenantContext();
  if (now - (sweptAt.get(orgId) ?? 0) < SWEEP_MS) return;
  sweptAt.set(orgId, now);
  const work = async () => {
    await prisma.deviceKeyChallenge.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
    await prisma.deviceKey.deleteMany({ where: { removedAt: { lt: new Date(now - REMOVED_KEPT_MS) } } });
  };
  runInBackground(work(), "device-keys");
}

export async function askForSignature(purpose: DeviceKeyPurpose, keyId: string, by?: AddedBy): Promise<DeviceKeyOptions> {
  const now = Date.now();
  sweep(now);
  const challenge = randomBytes(32).toString("base64url");
  await prisma.deviceKeyChallenge.create({
    data: { id: idOf(challenge), purpose, keyId, expiresAt: new Date(now + DEVICE_KEY_LIMITS.answerWithinSeconds * 1000), ...by }
  });
  return { keyId, workspaceId: requireTenantContext().orgId, challenge, expiresInSeconds: DEVICE_KEY_LIMITS.answerWithinSeconds };
}

export interface Asked {
  userId: string | null;
  sessionId: string | null;
  withCode: boolean;
  stamp: string | null;
}
/** Once, and only for what it was asked for. null: too late, answered already, or never asked. A wrong signature has used it up as well. */
export async function takeChallenge(purpose: DeviceKeyPurpose, keyId: string, challenge: string): Promise<Asked | null> {
  const where = { id: idOf(challenge), purpose, keyId, expiresAt: { gt: new Date() } };
  const row = await prisma.deviceKeyChallenge.findFirst({ where, select: { userId: true, sessionId: true, withCode: true, stamp: true } });
  const { count } = await prisma.deviceKeyChallenge.deleteMany({ where });
  return count === 1 ? row : null;
}

/** For tests. */
export const forgetDeviceKeySweeps = (): void => sweptAt.clear();
