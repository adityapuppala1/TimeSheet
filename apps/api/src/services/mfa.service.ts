/**
 * Two-factor sign-in (TOTP) for workspace users — setup, confirmation, recovery codes, and the
 * second step of a password sign-in.
 *
 * Built on utils/totp.ts, the same primitives the platform console's two-factor uses. The sign-in
 * challenge is a short-lived signed token (5 minutes) that names the user, the workspace and the
 * "remember me" choice — it proves the PASSWORD step passed and nothing more; no session exists
 * until the code is checked. It is worth something only while the account is as it was then (`stamp`):
 * a new password, another authenticator, or an account that was made inactive in between ends it. And
 * only once: it names the one session it can become. SSO sign-ins are the identity provider's business and never reach here.
 */
import { createHmac, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import jwt from "jsonwebtoken";
import { controlPrisma } from "../config/control-prisma.js";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { decryptSecret, encryptSecret } from "../utils/encryption.js";
import { hashToken, verifyTokenHash } from "../utils/security.js";
import { ShortCache } from "../utils/short-cache.js";
import { generateRecoveryCodes, generateTotpSecret, normalizeRecoveryCode, totpAuthUri, verifyTotp } from "../utils/totp.js";
import { audit } from "./audit.service.js";
import { endDeviceKeys } from "./device-keys/end.js";
import { lockActor, signInTransaction } from "./sign-in-people.js";

const CHALLENGE_PURPOSE = "mfa_login";
const CHALLENGE_TTL = "5m";
const ISSUER = "TimeSphere";

export interface MfaChallenge {
  sub: string;
  org: string;
  rememberMe: boolean;
  /** The id of the session it becomes. */
  sid: string;
  /** What the account was like when the password was checked: see signInStamp. */
  stamp: string;
}

/**
 * The password, the authenticator and the last time the account was made active, as one keyed code. The browser holds it, so it is made with the server's key: nobody can
 * try passwords or hashes against it.
 */
export async function signInStamp(db: Prisma.TransactionClient, user: { id: string; passwordHash: string; mfaSecret: string | null }): Promise<string> {
  const back = await db.signInChange.findFirst({ where: { ofId: user.id, what: "ACTIVE" }, orderBy: { id: "desc" }, select: { id: true } });
  return createHmac("sha256", env.JWT_ACCESS_SECRET).update(JSON.stringify(["mfa-login", user.id, user.passwordHash, user.mfaSecret, back ? String(back.id) : null])).digest("base64url");
}
export const newSessionId = (): string => randomUUID();
export const challengeExpired = () => new AppError(401, "That sign-in has expired. Enter your email and password again.", { code: "MFA_CHALLENGE_EXPIRED" });

export function signMfaChallenge(challenge: MfaChallenge): string {
  return jwt.sign({ ...challenge, purpose: CHALLENGE_PURPOSE }, env.JWT_ACCESS_SECRET, { expiresIn: CHALLENGE_TTL });
}

export function readMfaChallenge(token: string): MfaChallenge {
  try {
    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as Partial<MfaChallenge> & { purpose?: string };
    if (payload.purpose !== CHALLENGE_PURPOSE || !payload.sub || !payload.org || typeof payload.sid !== "string" || typeof payload.stamp !== "string") throw new Error("wrong purpose");
    return { sub: payload.sub, org: payload.org, rememberMe: Boolean(payload.rememberMe), sid: payload.sid, stamp: payload.stamp };
  } catch {
    throw challengeExpired();
  }
}

/** Is two-factor required for this workspace's password sign-ins? */
export async function workspaceRequiresMfa(orgId: string): Promise<boolean> {
  const row = await controlPrisma.orgAuthMethod.findUnique({ where: { organizationId: orgId }, select: { requireMfa: true } });
  return row?.requireMfa ?? false;
}

/** The same answer, cached for 30 seconds — requireAuth asks it on every request, and a policy
 *  change reaching everyone within half a minute is ample. `forgetMfaPolicy` drops it on change, and a read
 *  that began before the change can't put the old answer back (utils/short-cache.ts). */
const POLICY_TTL_MS = 30_000;
const policyCache = new ShortCache<boolean>(POLICY_TTL_MS);
export const workspaceRequiresMfaCached = (orgId: string): Promise<boolean> => policyCache.get(orgId, () => workspaceRequiresMfa(orgId));
export function forgetMfaPolicy(orgId: string): void {
  policyCache.forget(orgId);
}

const PENDING_GONE = "Start setup again — there is no pending authenticator to confirm.";
/** A person's own change of their second step: only while the session that asked for it is still theirs, so nothing begun before a new password lands after it. */
const ownChange = <T>(userId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> =>
  signInTransaction("Your account is being changed right now. Try again.", async (tx) => {
    await lockActor(tx, { id: userId }, [userId]);
    return work(tx);
  });

/** Step 1 of setup: a fresh secret, kept PENDING until a code from it is confirmed. */
export async function startMfaSetup(userId: string, workspaceLabel: string) {
  const secret = generateTotpSecret();
  const user = await ownChange(userId, async (tx) => {
    const found = await tx.user.findUnique({ where: { id: userId }, select: { email: true, mfaEnabled: true } });
    if (!found) throw new AppError(404, "Account not found");
    if (found.mfaEnabled) throw new AppError(409, "Two-factor sign-in is already on. Turn it off first to set up a new device.");
    await tx.user.update({ where: { id: userId }, data: { mfaPendingSecret: encryptSecret(secret) } });
    return found;
  });
  return { secret, otpauthUrl: totpAuthUri(secret, user.email, `${ISSUER} (${workspaceLabel})`) };
}

/** Hashed before any lock is taken; `save` belongs in the transaction. */
async function newRecoveryCodes(userId: string) {
  const codes = generateRecoveryCodes(10);
  const hashes = await Promise.all(codes.map((c) => hashToken(normalizeRecoveryCode(c))));
  const save = async (tx: Prisma.TransactionClient) => {
    await tx.userRecoveryCode.deleteMany({ where: { userId } });
    await tx.userRecoveryCode.createMany({ data: hashes.map((codeHash) => ({ userId, codeHash })) });
  };
  return { codes, save };
}

/** Step 2: the first code from the authenticator turns it on and returns recovery codes ONCE. */
export async function confirmMfaSetup(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { mfaPendingSecret: true, mfaEnabled: true } });
  if (!user?.mfaPendingSecret) throw new AppError(409, PENDING_GONE);
  const secret = decryptSecret(user.mfaPendingSecret);
  const check = verifyTotp(secret, code);
  if (!check.ok) throw new AppError(400, "That code doesn't match. Check the time on your phone and try the next code.", { code: "MFA_CODE_INVALID" });
  const { codes: recoveryCodes, save } = await newRecoveryCodes(userId);
  await ownChange(userId, async (tx) => {
    const now = await tx.user.findUnique({ where: { id: userId }, select: { mfaPendingSecret: true } });
    if (now?.mfaPendingSecret !== user.mfaPendingSecret) throw new AppError(409, PENDING_GONE);
    await tx.user.update({
      where: { id: userId },
      data: { mfaEnabled: true, mfaSecret: user.mfaPendingSecret, mfaPendingSecret: null, mfaEnabledAt: new Date(), mfaLastStep: check.step }
    });
    await save(tx);
    // Added without the second step, so they would go around it.
    await endDeviceKeys(tx, userId);
  });
  await audit(userId, "auth.mfa_enabled", "User", userId, {});
  return { recoveryCodes };
}

/**
 * Checks a sign-in code: a 6-digit TOTP (never the same 30-second step twice) or an unused recovery
 * code (spent on use). Returns how it was satisfied, for the audit row.
 */
export async function verifyMfaCode(userId: string, code: string): Promise<"totp" | "recovery"> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { mfaEnabled: true, mfaSecret: true, mfaLastStep: true } });
  if (!user?.mfaEnabled || !user.mfaSecret) throw new AppError(409, "Two-factor sign-in isn't on for this account.");

  const digits = code.replace(/\s/g, "");
  if (/^\d{6}$/.test(digits)) {
    const check = verifyTotp(decryptSecret(user.mfaSecret), digits);
    if (check.ok && (user.mfaLastStep === null || check.step > user.mfaLastStep)) {
      // Conditional on the step still being newer: two requests with one code — only one wins.
      const claimed = await prisma.user.updateMany({
        where: { id: userId, OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: check.step } }] },
        data: { mfaLastStep: check.step }
      });
      if (claimed.count === 1) return "totp";
    }
    throw new AppError(401, "That code isn't right, or it was already used. Wait for the next one.", { code: "MFA_CODE_INVALID" });
  }

  const normalized = normalizeRecoveryCode(code);
  const unused = await prisma.userRecoveryCode.findMany({ where: { userId, usedAt: null }, select: { id: true, codeHash: true } });
  for (const row of unused) {
    if (await verifyTokenHash(normalized, row.codeHash)) {
      const spent = await prisma.userRecoveryCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
      if (spent.count === 1) return "recovery";
    }
  }
  throw new AppError(401, "That recovery code isn't right, or it was already used.", { code: "MFA_CODE_INVALID" });
}

/** Turns two-factor off — refused while the workspace requires it, and only with a working code. */
export async function disableMfa(userId: string, orgId: string, code: string): Promise<void> {
  if (await workspaceRequiresMfa(orgId)) {
    throw new AppError(409, "This workspace requires two-factor sign-in, so it can't be turned off. Set up a new device instead.");
  }
  await verifyMfaCode(userId, code);
  await ownChange(userId, async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { mfaEnabled: false, mfaSecret: null, mfaPendingSecret: null, mfaEnabledAt: null, mfaLastStep: null } });
    await tx.userRecoveryCode.deleteMany({ where: { userId } });
    await endDeviceKeys(tx, userId);
  });
  await audit(userId, "auth.mfa_disabled", "User", userId, {});
}

/** New recovery codes (the old ones stop working) — needs a current code. */
export async function regenerateRecoveryCodes(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
  await verifyMfaCode(userId, code);
  const { codes: recoveryCodes, save } = await newRecoveryCodes(userId);
  await ownChange(userId, save);
  await audit(userId, "auth.mfa_recovery_regenerated", "User", userId, {});
  return { recoveryCodes };
}

export async function mfaStatus(userId: string, orgId: string) {
  const [user, unused, required] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { mfaEnabled: true, mfaEnabledAt: true } }),
    prisma.userRecoveryCode.count({ where: { userId, usedAt: null } }),
    workspaceRequiresMfa(orgId)
  ]);
  return { enabled: user?.mfaEnabled ?? false, enabledAt: user?.mfaEnabledAt ?? null, recoveryCodesLeft: unused, requiredByWorkspace: required };
}
