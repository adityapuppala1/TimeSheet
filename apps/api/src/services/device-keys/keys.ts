/**
 * A person's phones that may sign in with fingerprint or face: added, listed, removed.
 *
 * ADDING ASKS FOR THE PASSWORD AGAIN, and for a code when the account has a second step. An open session at an unlocked computer is not enough to make a lasting way in. It is asked for
 * before the phone wants a finger: the question to sign is only given to somebody who has shown both, and stands for that. Then the phone signs with the new key, so nobody adds a key
 * they don't hold.
 *
 * WRONG ONES COUNT with those of the sign-in page (withSignInLockout), one at a time for each person as in buddy/private/sign-in-again.ts, so this is no second place to guess at.
 *
 * ONLY WHOEVER CAME IN WITH THE PASSWORD. An account made by single sign-on has a random password nobody knows, and who may come in is decided elsewhere.
 */
import { randomUUID } from "node:crypto";
import { DEVICE_KEY_CODES, DEVICE_KEY_LIMITS, deviceKeyAddOptionsSchema, deviceKeyAddSchema, type DeviceKeyKind, type DeviceKeyOptions, type DeviceKeysView, type DeviceKeyView } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { verifyPassword } from "../../utils/security.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { audit } from "../audit.service.js";
import { auditAuthEvent, withSignInLockout } from "../auth.service.js";
import { inLine } from "../buddy/line.js";
import { signInStamp, verifyMfaCode } from "../mfa.service.js";
import { cameByPassword, DEVICE_KEY_METHOD } from "../session-method.js";
import { lockActor, signInTransaction } from "../sign-in-people.js";
import { askForSignature, takeChallenge } from "./challenge.js";
import type { DeviceKeyEnd } from "./end.js";
import { mailDeviceKeyChanged } from "./mail.js";
import { assertWorkspaceTakesKeys, workspaceRefusal } from "./settings.js";
import { isSignedBy, publicKeyHashOf, readPublicKey } from "./signature.js";

export interface KeyOwner {
  id: string;
  sessionId: string | undefined;
  ip?: string;
}
type Db = Prisma.TransactionClient;
const { most } = DEVICE_KEY_LIMITS;
const ACCOUNT = { id: true, name: true, email: true, passwordHash: true, mfaEnabled: true, mfaSecret: true } as const;
type Account = Prisma.UserGetPayload<{ select: typeof ACCOUNT }>;
const BUSY = "Your account is being changed right now. Try again.";

const no = (status: number, message: string, code: string) => new AppError(status, message, { code });
const full = () => no(409, `You have ${most} phones already. Remove one first.`, DEVICE_KEY_CODES.FULL);
export const deviceKeyExpired = () => no(401, "That took too long. Try again.", DEVICE_KEY_CODES.EXPIRED);
/** Not a 401 for somebody who is signed in: their browser would take it for the end of the session. */
const askAgain = () => no(409, "That took too long. Start again with your password.", DEVICE_KEY_CODES.EXPIRED);

async function sessionRefusal(owner: KeyOwner): Promise<AppError | null> {
  const session = owner.sessionId ? await prisma.session.findUnique({ where: { id: owner.sessionId }, select: { userId: true, authMethod: true } }) : null;
  if (session?.userId === owner.id && cameByPassword(session.authMethod)) return null;
  if (!session?.authMethod) return no(403, "Sign in again with your email and password, then add this phone.", DEVICE_KEY_CODES.SIGN_IN_AGAIN);
  return no(403, "You sign in with your organization's account. Fingerprint or face works only for people who sign in here with a password.", DEVICE_KEY_CODES.NOT_PASSWORD);
}

/** One that was added with an earlier password or second step opens nothing. */
const stillWorks = (key: { stamp: string; withCode: boolean }, account: Account, stamp: string): boolean => key.stamp === stamp && (key.withCode || !account.mfaEnabled);
const livingKeys = (db: Db, userId: string) => db.deviceKey.findMany({ where: { userId, removedAt: null }, orderBy: { createdAt: "asc" } });

export async function listDeviceKeys(userId: string): Promise<DeviceKeyView[]> {
  const [account, keys] = await Promise.all([prisma.user.findUniqueOrThrow({ where: { id: userId }, select: ACCOUNT }), livingKeys(prisma, userId)]);
  if (keys.length === 0) return [];
  const stamp = await signInStamp(prisma, account);
  return keys.map((key) => ({
    id: key.id,
    kind: key.kind as DeviceKeyKind,
    name: key.name,
    addedAt: key.createdAt.toISOString(),
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    works: stillWorks(key, account, stamp)
  }));
}

export async function viewDeviceKeys(owner: KeyOwner): Promise<DeviceKeysView> {
  const [keys, account, workspace, session] = await Promise.all([
    listDeviceKeys(owner.id),
    prisma.user.findUniqueOrThrow({ where: { id: owner.id }, select: { mfaEnabled: true } }),
    workspaceRefusal(requireTenantContext().orgId),
    sessionRefusal(owner)
  ]);
  const refusal = workspace ?? session ?? (keys.filter((key) => key.works).length >= most ? full() : null);
  return { keys, most, cantAdd: refusal && { code: refusal.code!, message: refusal.message }, needsCode: account.mfaEnabled };
}

/** The password, and the code where there is one. Both in one attempt: a right password must not forgive wrong codes. */
async function proveAgain(owner: KeyOwner, account: Account, given: { password: string; code?: string }): Promise<void> {
  const { orgId } = requireTenantContext();
  const { code } = given;
  if (account.mfaEnabled && code === undefined) throw no(422, "Enter a code from your authenticator app as well.", DEVICE_KEY_CODES.CODE_NEEDED);
  let reason: "invalid_credentials" | "mfa_code_invalid" = "invalid_credentials";
  const attempt = async () => {
    if (!(await verifyPassword(given.password, account.passwordHash))) throw new AppError(401, "Wrong password");
    reason = "mfa_code_invalid";
    if (account.mfaEnabled) await verifyMfaCode(owner.id, code!);
  };
  try {
    await inLine(`device-key:${orgId}:${owner.id}`, () => withSignInLockout(orgId, account.email, attempt));
  } catch (error) {
    // The line is the chat's and speaks of a chat.
    if (error instanceof AppError && error.code === "BUDDY_BUSY") throw new AppError(409, BUSY, { code: "USER_BUSY" });
    if (!(error instanceof AppError && error.statusCode === 401)) throw error;
    await auditAuthEvent(owner.id, "auth.login_failed", owner.id, { email: account.email, method: "PASSWORD", reason }, { actorType: "GUEST", actorLabel: "asked again to add a phone", ipAddress: owner.ip });
    if (reason === "invalid_credentials") throw no(422, "That password isn't right.", DEVICE_KEY_CODES.PASSWORD_WRONG);
    throw no(422, error.message, DEVICE_KEY_CODES.CODE_WRONG);
  }
}

async function assertMayAdd(owner: KeyOwner): Promise<void> {
  await assertWorkspaceTakesKeys(requireTenantContext().orgId);
  const refusal = await sessionRefusal(owner);
  if (refusal) throw refusal;
}
/** Those that stopped working take no place. */
async function assertRoom(db: Db, account: Account, stamp: string): Promise<void> {
  if ((await livingKeys(db, account.id)).filter((key) => stillWorks(key, account, stamp)).length >= most) throw full();
}

export async function startAddingKey(owner: KeyOwner, body: unknown): Promise<DeviceKeyOptions> {
  const given = deviceKeyAddOptionsSchema.parse(body);
  await assertMayAdd(owner);
  const account = await prisma.user.findUniqueOrThrow({ where: { id: owner.id }, select: ACCOUNT });
  // From the same row as the password that is checked now. Checking takes a while, and a new password in that time makes the stamp another one.
  const stamp = await signInStamp(prisma, account);
  await assertRoom(prisma, account, stamp);
  await proveAgain(owner, account, given);
  return askForSignature("add", randomUUID(), { userId: owner.id, sessionId: owner.sessionId!, withCode: account.mfaEnabled, stamp });
}

export async function addDeviceKey(owner: KeyOwner, origin: string, body: unknown): Promise<DeviceKeyView> {
  const { keyId, challenge, kind, publicKey: sent, signature, name } = deviceKeyAddSchema.parse(body);
  await assertMayAdd(owner);
  const asked = await takeChallenge("add", keyId, challenge);
  if (!asked?.stamp || asked.userId !== owner.id || asked.sessionId !== owner.sessionId) throw askAgain();
  const publicKey = readPublicKey(sent);
  if (!publicKey) throw no(422, "This phone made a key that can't be used here.", DEVICE_KEY_CODES.KEY_INVALID);
  const message = { purpose: "add", origin, workspaceId: requireTenantContext().orgId, keyId, challenge } as const;
  if (!isSignedBy(publicKey, message, signature)) throw no(422, "The phone's answer doesn't fit. Try again.", DEVICE_KEY_CODES.SIGNATURE_WRONG);

  const { stamp, withCode } = asked;
  const { account, key } = await signInTransaction(BUSY, async (tx) => {
    await lockActor(tx, { id: owner.id, sessionId: owner.sessionId }, [owner.id]);
    const now = await tx.user.findUniqueOrThrow({ where: { id: owner.id }, select: ACCOUNT });
    // The password or the second step is another one than the one that was shown.
    if ((await signInStamp(tx, now)) !== stamp || withCode !== now.mfaEnabled) throw askAgain();
    await tx.deviceKey.updateMany({ where: { userId: owner.id, removedAt: null, stamp: { not: stamp } }, data: { removedAt: new Date(), removedWhy: "STALE" satisfies DeviceKeyEnd } });
    await assertRoom(tx, now, stamp);
    const made = await tx.deviceKey.create({ data: { id: keyId, userId: owner.id, kind, name, publicKey, publicKeyHash: publicKeyHashOf(publicKey), origin, withCode, stamp } });
    return { account: now, key: made };
  }).catch((error: unknown) => {
    throw isUniqueViolation(error) ? no(409, "This key was added before. The phone has to make a new one.", DEVICE_KEY_CODES.KNOWN) : error;
  });
  await audit(owner.id, "auth.device_key_added", "DeviceKey", keyId, { name, kind, secondFactor: withCode }, { ipAddress: owner.ip });
  mailDeviceKeyChanged(account, `Signing in with fingerprint or face was switched on for the phone "${name}"`);
  return { id: keyId, kind, name, addedAt: key.createdAt.toISOString(), lastUsedAt: null, works: true };
}

const removal = (userId: string, keyId: string, removedWhy: DeviceKeyEnd) => ({ where: { id: keyId, userId, removedAt: null }, data: { removedAt: new Date(), removedWhy } });

/** A lost phone may be signed in right now, so everything that came in with a phone's key ends with it. The account is locked first, as when a session is made. */
const removeForThem = (adminId: string, userId: string, keyId: string): Promise<{ count: number }> =>
  signInTransaction(BUSY, async (tx) => {
    await lockActor(tx, { id: adminId }, [userId]);
    const removed = await tx.deviceKey.updateMany(removal(userId, keyId, "ADMIN"));
    if (removed.count > 0) await tx.session.updateMany({ where: { userId, authMethod: DEVICE_KEY_METHOD, revokedAt: null }, data: { revokedAt: new Date() } });
    return removed;
  });

/** By the person, or by an administrator who may act on them: the route has asked that. The person's own open sessions go on: the profile lists and ends those. */
export async function removeDeviceKey(actor: { id: string; ip?: string }, userId: string, keyId: string): Promise<void> {
  const own = actor.id === userId;
  const [key, account] = await Promise.all([
    prisma.deviceKey.findFirst({ where: { id: keyId, userId, removedAt: null }, select: { name: true } }),
    prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } })
  ]);
  const { count } = own ? await prisma.deviceKey.updateMany(removal(userId, keyId, "PERSON")) : await removeForThem(actor.id, userId, keyId);
  if (!key || !account || count === 0) throw no(404, "This phone is not on the list any more.", DEVICE_KEY_CODES.NOT_FOUND);
  await audit(actor.id, "auth.device_key_removed", "DeviceKey", keyId, { name: key.name, ofId: userId, by: own ? "person" : "administrator" }, { ipAddress: actor.ip });
  mailDeviceKeyChanged(account, `Signing in with fingerprint or face was ${own ? "switched off" : "switched off by an administrator"} for the phone "${key.name}"`);
}
