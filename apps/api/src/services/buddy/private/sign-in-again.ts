/**
 * Before a device is set up, or everything is started again, the person shows once more that it is them: an open session at an unlocked computer is not enough.
 *
 * WHICH WAY. As this session was signed in to:
 *   with the password,     the password, or a code when they have a second step
 *   or a phone's key
 *   any other way          a code when they have a second step. If not, they must have signed in within the last 10 minutes. Whether such an account also has a
 *                          password nobody knows: one made by single sign-on gets a random one, so it is not asked for
 * A password the workspace doesn't take for signing in is not taken here either.
 *
 * WRONG ONES COUNT with those of the sign-in page (withSignInLockout), and leave the same row in the audit log, so this is no second place to guess at. A code works once, here as there.
 *
 * ONE AT A TIME FOR EACH PERSON (inLine). A wrong one is counted after it was compared, which takes a quarter of a second: of many sent in the same moment all would be compared before the
 * first is counted. The line and the lock are both in the memory of this server. Over all copies of it `countPrivateProof` counts, before the comparison.
 *
 * IT IS WORTH SOMETHING ONLY WHILE THE ACCOUNT IS AS IT WAS (`stillGood`). Checking a password takes a quarter of a second. Whoever resets the password in that time ends
 * the devices, so nothing that was proved with the old one may make another after it.
 */
import { BUDDY_PRIVATE_CODES, BUDDY_PRIVATE_LIMITS, type BuddyPrivateAgain } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { AppError } from "../../../middleware/error.js";
import { verifyPassword } from "../../../utils/security.js";
import { auditAuthEvent, signedInAt, withSignInLockout } from "../../auth.service.js";
import { signInStamp, verifyMfaCode } from "../../mfa.service.js";
import { passwordSignInRefused } from "../../password-sign-in.js";
import { cameByPassword } from "../../session-method.js";
import { lockActor } from "../../sign-in-people.js";
import { countPrivateProof } from "../limits.js";
import { inLine } from "../line.js";
import type { BuddyDb } from "../tx.js";
import type { PrivateMe } from "./rows.js";

const ACCOUNT = { id: true, email: true, passwordHash: true, mfaEnabled: true, mfaSecret: true } as const;

const SAID: Record<BuddyPrivateAgain, string> = {
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- a sentence
  PASSWORD: "Enter your password to go on.",
  CODE: "Enter a code from your authenticator app to go on.",
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- a sentence
  PASSWORD_OR_CODE: "Enter your password, or a code from your authenticator app, to go on.",
  FRESH: `Sign in again to go on. For this you must have signed in within the last ${BUDDY_PRIVATE_LIMITS.freshSignInMinutes} minutes.`
};
const refused = (needs: BuddyPrivateAgain, message = SAID[needs]) => new AppError(403, message, { code: BUDDY_PRIVATE_CODES.SIGN_IN_AGAIN, details: { needs } });

export interface ProvedAgain {
  /** The first thing in the transaction of what it was for: locks the account and the session, and refuses when either is not what it was. */
  stillGood: (tx: BuddyDb) => Promise<void>;
}

function waysOf(byPassword: boolean, hasCode: boolean): BuddyPrivateAgain {
  if (byPassword) return hasCode ? "PASSWORD_OR_CODE" : "PASSWORD";
  return hasCode ? "CODE" : "FRESH";
}

const CLOCK_MS = 60_000;
/** A sign-in that seems to come later than now is no fresh one: how long sessions live was made shorter since, so when it was can't be worked out any more. */
function isFresh(at: Date): boolean {
  const age = Date.now() - at.getTime();
  return age >= -CLOCK_MS && age <= BUDDY_PRIVATE_LIMITS.freshSignInMinutes * 60_000;
}

export async function signInAgain(me: PrivateMe, given: { password?: string; code?: string }): Promise<ProvedAgain> {
  const [user, session] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: me.id }, select: ACCOUNT }),
    prisma.session.findUniqueOrThrow({ where: { id: me.sessionId }, select: { authMethod: true, expiresAt: true, rememberMe: true } })
  ]);
  const stamp = await signInStamp(prisma, user);
  const byPassword = cameByPassword(session.authMethod);
  const takesPassword = byPassword && !(await passwordSignInRefused(me.orgId));
  const needs = waysOf(takesPassword, user.mfaEnabled && user.mfaSecret !== null);

  const attempt = async (check: () => Promise<unknown>, reason: "invalid_credentials" | "mfa_code_invalid", wrong: string) => {
    const counted = async () => {
      await countPrivateProof(me);
      await check();
    };
    try {
      await inLine(`private-proof:${me.orgId}:${me.id}`, () => withSignInLockout(me.orgId, user.email, counted));
    } catch (error) {
      if (!(error instanceof AppError && error.statusCode === 401)) throw error;
      // It doesn't say what it was for: who uses Private chat is nobody's business (private-mail.ts).
      await auditAuthEvent(me.id, "auth.login_failed", me.id, { email: user.email, method: session.authMethod, reason }, { actorType: "GUEST", actorLabel: "asked again while signed in", ipAddress: requireTenantContext().request?.ip });
      // A 401 would tell the browser that the session is over.
      throw refused(needs, wrong);
    }
  };
  if (takesPassword && given.password !== undefined) {
    const { password } = given;
    await attempt(async () => {
      if (!(await verifyPassword(password, user.passwordHash))) throw new AppError(401, "Wrong password");
    }, "invalid_credentials", "That password isn't right.");
  } else if (needs !== "FRESH" && needs !== "PASSWORD" && given.code !== undefined) {
    const { code } = given;
    await attempt(() => verifyMfaCode(me.id, code), "mfa_code_invalid", "That code isn't right, or it was already used. Wait for the next one.");
  } else if (needs !== "FRESH" || byPassword || !isFresh(signedInAt(session))) throw refused(needs);

  return {
    stillGood: async (tx) => {
      await lockActor(tx, { id: me.id, sessionId: me.sessionId });
      if ((await signInStamp(tx, await tx.user.findUniqueOrThrow({ where: { id: me.id }, select: ACCOUNT }))) !== stamp) throw refused(needs);
    }
  };
}
