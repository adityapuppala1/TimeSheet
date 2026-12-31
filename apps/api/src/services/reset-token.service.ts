/**
 * WHAT: minting and finding the single-use links that set a password — the emailed reset link
 * (auth.service.ts#requestPasswordReset) and the "you were approved, choose a password" welcome link
 * (set-password-link.service.ts). Both are rows in `PasswordResetToken`, redeemed by the one
 * `/reset-password` route.
 *
 * WHY A SELECTOR AND A VERIFIER (security audit #3). The token used to be stored as bcrypt with a
 * per-row salt, which cannot be found by equality — so redemption loaded up to 500 live tokens from
 * EVERY user and bcrypt-compared the submitted one against each. One wrong guess cost about 24 s of
 * CPU once 500 were live, and a genuine link older than the newest 500 could never match, so
 * flooding forgot-password silently broke every real reset in the workspace.
 *
 * A link is now `<selector>.<verifier>`:
 *  - the SELECTOR is an indexed, unique column — finding the row is one read, whatever the table
 *    holds;
 *  - the VERIFIER is 48 characters of nanoid (~286 bits). A slow hash exists to protect guessable
 *    secrets like passwords; against a value nobody can enumerate, SHA-256 is the right tool, and
 *    it is compared in constant time.
 *
 * LEGACY LINKS. Rows minted before this format have no selector and a bcrypt `tokenHash`. They keep
 * working until they expire (72 hours at most, for a welcome link), found by the old scan restricted
 * to NULL-selector rows. Nothing adds to that pool any more, so it drains to empty by itself — and a
 * submitted value only reaches it when it has the exact legacy shape.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { nanoid } from "nanoid";
import { prisma } from "../config/prisma.js";
import { endDeviceKeys } from "./device-keys/end.js";
import { signInTransaction } from "./sign-in-people.js";
import { constantTimeEqual, verifyTokenHash } from "../utils/security.js";

/** 16 nanoid characters is ~96 bits: unique without a retry loop, and not a secret anyway. */
const SELECTOR_LENGTH = 16;
const VERIFIER_LENGTH = 48;
const NEW_FORMAT = /^([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{48})$/;
/** Exactly what `opaqueToken()` produced for the old links — nothing else may reach the scan. */
const LEGACY_FORMAT = /^[A-Za-z0-9_-]{48}$/;
/** The old bound, kept for the draining legacy pool only. */
const LEGACY_SCAN_LIMIT = 500;

const hashVerifier = (verifier: string) => createHash("sha256").update(verifier).digest("hex");

export interface ResetTokenRow {
  id: string;
  userId: string;
  expiresAt: Date;
  usedAt: Date | null;
}

/** Creates the row and returns the raw `<selector>.<verifier>` for the emailed link. */
export async function issueResetToken(userId: string, ttlMs: number, client: Pick<typeof prisma, "passwordResetToken"> = prisma): Promise<string> {
  const selector = nanoid(SELECTOR_LENGTH);
  const verifier = nanoid(VERIFIER_LENGTH);
  await client.passwordResetToken.create({
    data: { userId, selector, tokenHash: hashVerifier(verifier), expiresAt: new Date(Date.now() + ttlMs) }
  });
  return `${selector}.${verifier}`;
}

/**
 * A link for the address it is about to be mailed to, or null: the account has another address by now, or can't be signed in to, or `allowed` said no.
 *
 * WITH THE ACCOUNT LOCKED. Whoever changes an address holds the same row and voids the links that are there. So this one is there before that and void with it, or it is
 * never made. Without the lock it could be made just after, and be good in a mailbox that isn't theirs any more. The mail is the caller's, afterwards.
 *
 * `wait: false`: when somebody else holds the account it fails at once with a 409 USER_BUSY, and keeps no connection while it waits.
 */
export async function issueResetTokenFor(
  user: { id: string; email: string },
  ttlMs: number,
  { allowed = async () => true, wait = true }: { allowed?: (tx: Prisma.TransactionClient) => Promise<boolean>; wait?: boolean } = {}
): Promise<string | null> {
  return signInTransaction("This account is being changed right now. Try again.", async (tx) => {
    if (wait) await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${user.id} FOR UPDATE`;
    else await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${user.id} FOR UPDATE NOWAIT`;
    const now = await tx.user.findUnique({ where: { id: user.id }, select: { email: true, status: true, deletedAt: true } });
    if (now?.email !== user.email || now.status !== "ACTIVE" || now.deletedAt || !(await allowed(tx))) return null;
    return issueResetToken(user.id, ttlMs, tx);
  });
}

/** A link lives this long at most when somebody asked for it on the sign-in page. One to choose a first password lives for days. */
export const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
/** Is somebody still to choose their password with a link they were sent? Every way to set one voids it, so then they have none that they know. */
export async function awaitsFirstPassword(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
  const live = await tx.passwordResetToken.findMany({ where: { userId, usedAt: null, expiresAt: { gt: new Date() } }, select: { createdAt: true, expiresAt: true } });
  return live.some((t) => t.expiresAt.getTime() - t.createdAt.getTime() > 2 * RESET_TOKEN_TTL_MS);
}

/**
 * The live (unused, unexpired) row a submitted token names, or null.
 *
 * A new-format token costs one indexed read and one SHA-256 — never a bcrypt round. A value in
 * neither format costs nothing at all.
 */
export async function findLiveResetToken(rawToken: string): Promise<ResetTokenRow | null> {
  const now = new Date();
  const parts = NEW_FORMAT.exec(rawToken);
  if (parts) {
    const [, selector, verifier] = parts;
    const row = await prisma.passwordResetToken.findUnique({ where: { selector } });
    if (!row || row.usedAt || row.expiresAt <= now) return null;
    return constantTimeEqual(hashVerifier(verifier), row.tokenHash) ? row : null;
  }

  if (!LEGACY_FORMAT.test(rawToken)) return null;
  const candidates = await prisma.passwordResetToken.findMany({
    where: { selector: null, usedAt: null, expiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
    take: LEGACY_SCAN_LIMIT
  });
  for (const candidate of candidates) {
    if (await verifyTokenHash(rawToken, candidate.tokenHash)) return candidate;
  }
  return null;
}

/**
 * Voids every outstanding link for one person. Called in the transaction of every change of a password
 * or an address, whoever makes it: a link sent before the change must not still work after it. A link
 * that the same action sends is made afterwards.
 *
 * The keys of the person's phones (device-keys/) end here for the same reason and at the same moment: they stand for the password they were added with.
 */
export async function voidOutstandingResetTokens(userId: string, client: Pick<typeof prisma, "passwordResetToken" | "deviceKey"> = prisma) {
  await endDeviceKeys(client, userId);
  return client.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
}
