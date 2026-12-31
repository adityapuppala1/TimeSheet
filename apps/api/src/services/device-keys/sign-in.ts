/**
 * Signing in with a phone's key. The question first (`startSignIn`), then the answer: a signature over it, over this workspace's id and over the address the app has opened (origin.ts).
 *
 * ONE ANSWER FOR EVERY REFUSED KEY: unknown, removed, another person's, a wrong signature, a new password since, an account that is closed. Why stands in the audit log only. For an unknown key
 * the same rows are asked for and a signature is checked as well, so the time says nothing either.
 *
 * WRONG ANSWERS COUNT FOR THE KEY'S ID, known or not, in the lockout of the sign-in page. Not for the person: a signature can't be guessed, and a stranger's guesses at a
 * password lock that password, which is just when the owner's phone should still get them in.
 *
 * THE KEY STANDS FOR WHAT IT WAS ADDED WITH. `stamp` is that password and that second step: when either is another one now, the key opens nothing. One added with a code counts as both steps; one
 * added without, for an account that has a second step now, is refused. It is all asked again with the account locked, in the transaction that makes the session (`stillGood`).
 */
import { DEVICE_KEY_CODES, deviceKeySignInOptionsSchema, deviceKeySignInSchema, type DeviceKeyOptions } from "@timesheet/shared";
import type { DeviceKey } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { auditAuthEvent, establishSession, SIGN_IN_ACCOUNT, signedInUser, withSignInLockout, type SignInAccount, type StillGood } from "../auth.service.js";
import { signInStamp } from "../mfa.service.js";
import { DEVICE_KEY_METHOD } from "../session-method.js";
import { askForSignature, takeChallenge } from "./challenge.js";
import { deviceKeyExpired } from "./keys.js";
import { assertWorkspaceTakesKeys, readDeviceKeySettings, switchedOff } from "./settings.js";
import { isSignedBy, NOBODYS_KEY } from "./signature.js";

const refused = () => new AppError(401, "This phone can't be used to sign in any more. Sign in with your password, then switch fingerprint or face on again.", { code: DEVICE_KEY_CODES.REFUSED });
const NOBODY = "00000000-0000-0000-0000-000000000000";

export async function startSignIn(body: unknown): Promise<DeviceKeyOptions> {
  const { keyId } = deviceKeySignInOptionsSchema.parse(body);
  await assertWorkspaceTakesKeys(requireTenantContext().orgId);
  return askForSignature("sign-in", keyId);
}

/** Why this key opens nothing now, for the audit log. null: it does. */
function whyNot(key: DeviceKey | null, account: SignInAccount | null, stamp: string): string | null {
  if (!key) return "unknown_key";
  if (key.removedAt) return "removed_key";
  if (!account || account.deletedAt || account.isAgent) return "no_account";
  if (account.status !== "ACTIVE") return "inactive";
  if (account.mfaEnabled && !key.withCode) return "added_without_second_step";
  return key.stamp === stamp ? null : "sign_in_changed";
}

export interface SignInFrom {
  origin: string;
  userAgent?: string;
  ip?: string;
  /** utils/device-cookie.ts: groups a browser's sessions, and proves nothing. */
  browserId?: string;
}

async function proveKey(given: { keyId: string; challenge: string; signature: string }, { origin, ip }: SignInFrom): Promise<DeviceKey> {
  const { keyId, challenge, signature } = given;
  const key = await prisma.deviceKey.findUnique({ where: { id: keyId } });
  const account = await prisma.user.findUnique({ where: { id: key?.userId ?? NOBODY }, select: SIGN_IN_ACCOUNT });
  const stamp = await signInStamp(prisma, account ?? { id: NOBODY, passwordHash: "", mfaSecret: null });
  const signed = isSignedBy(key?.publicKey ?? NOBODYS_KEY, { purpose: "sign-in", origin, workspaceId: requireTenantContext().orgId, keyId, challenge }, signature);
  const proof = signed && key?.origin === origin ? null : "wrong_signature";
  const reason = whyNot(key, account, stamp) ?? proof;
  if (key && reason === null) return key;
  await auditAuthEvent(account?.id, "auth.login_failed", account?.id, { method: DEVICE_KEY_METHOD, reason, keyId, ...(key ? { phone: key.name } : {}) }, { actorType: "GUEST", actorLabel: "sign-in with a phone's key", ipAddress: ip });
  throw refused();
}

export async function signInWithDeviceKey(body: unknown, from: SignInFrom) {
  const { rememberMe, ...given } = deviceKeySignInSchema.parse(body);
  const { orgId } = requireTenantContext();
  await assertWorkspaceTakesKeys(orgId);
  // Used up by this answer, right or wrong.
  if (!(await takeChallenge("sign-in", given.keyId, given.challenge))) throw deviceKeyExpired();
  const { id, userId, name } = await withSignInLockout(orgId, `device-key:${given.keyId}`, () => proveKey(given, from));

  const stillGood: StillGood = async (account, tx) => {
    const key = await tx.deviceKey.findUnique({ where: { id } });
    if (whyNot(key, account, await signInStamp(tx, account)) !== null) throw refused();
    if (!(await readDeviceKeySettings(tx)).enabled) throw switchedOff();
    // Removed since it was read just above: a write of its own finds out.
    const { count } = await tx.deviceKey.updateMany({ where: { id, removedAt: null }, data: { lastUsedAt: new Date() } });
    if (count !== 1) throw refused();
  };
  const options = { rememberMe, authMethod: DEVICE_KEY_METHOD, stillGood, userAgent: from.userAgent, ipAddress: from.ip, deviceId: from.browserId } as const;
  const session = await establishSession({ id: userId }, orgId, options).catch(async (error: unknown) => {
    // The signature was right and still nobody came in: the log says so.
    const reason = error instanceof AppError ? (error.code ?? "refused") : "error";
    await auditAuthEvent(userId, "auth.login_failed", userId, { method: DEVICE_KEY_METHOD, reason, keyId: id, phone: name }, { actorType: "GUEST", actorLabel: "sign-in with a phone's key", ipAddress: from.ip });
    throw error;
  });
  await auditAuthEvent(userId, "auth.login_succeeded", userId, { method: DEVICE_KEY_METHOD, keyId: id, phone: name }, { ipAddress: from.ip });
  return { ...session, user: await signedInUser(userId) };
}
