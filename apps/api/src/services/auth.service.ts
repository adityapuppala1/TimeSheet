/**
 * WHAT: tenant user authentication — password `login()`, `completeSsoLogin()` (the shared
 * find-or-create tail for every SSO provider), `establishSession()` (session row + JWT mint,
 * used by both), refresh-token rotation with reuse detection, password change/reset, and
 * profile shaping.
 * WHY: every login method in this app — password or any of Google/Microsoft/SAML/LDAP — ends
 * at the exact same `establishSession()` call, so there's one session/rotation/revocation model
 * for the whole app, not a parallel one per auth method. See docs/ARCHITECTURE.md §3.2/§7.2 for
 * the full picture of how the four SSO flavors normalize into `completeSsoLogin`'s input shape.
 * WHO calls this: `controllers/auth.controller.ts` (password + LDAP), `controllers/sso.controller.ts`
 * (Google/Microsoft/SAML).
 */
import { randomInt } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { resolveHeldRoles, type RoleName, isAccentId, isAiAnswerStyle, isDensity, isPhoneLook, isThemeMode, PHONE_DESIGN_OFF, type AiPreferences, type AppearancePreference, type PhoneDesign } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { controlPrisma } from "../config/control-prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { env } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { audit, type AuditProvenance } from "./audit.service.js";
import { dispatchInAppToMany, dispatchTransactional } from "./notify.service.js";
import { templates } from "./mail-templates.js";
import { endPushOfOthersHere, endPushOfPerson, endPushOfSessions } from "./push/end.js";
import { getEffectiveSeatLimit } from "./plan-limits.service.js";
import { countActiveSeats } from "./seat-count.service.js";
import { rememberWorkspaceMembership, tenantBaseUrl } from "./workspace-directory.service.js";
import { isMaintenanceActive } from "./maintenance.service.js";
import { challengeExpired, newSessionId, readMfaChallenge, signInStamp, signMfaChallenge, verifyMfaCode, workspaceRequiresMfaCached } from "./mfa.service.js";
import { findLiveResetToken, issueResetTokenFor, RESET_TOKEN_TTL_MS, voidOutstandingResetTokens } from "./reset-token.service.js";
import { assertPasswordPolicy } from "../utils/password-policy.js";
import { syncSubscriptionSeats } from "./billing-sync.service.js";
import { tellSignInChangedFor } from "./sign-in-changes.js";
import { ACTOR_TX, byResetLink, lockActor, NOBODY_KNOWN, noteSignIn, orBusy, signInTransaction, unlessCrowded } from "./sign-in-people.js";
import { runInBackground } from "../utils/run-in-background.js";
import { sessionUserAgent } from "../utils/user-agent.js";
import { emailDomainOf, jitRefusalReason, loadJitPolicy } from "./sso-jit.service.js";
import type { SsoProviderType } from "./sso.service.js";
import {
  DUMMY_PASSWORD_HASH,
  hashPassword,
  hashToken,
  opaqueToken,
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyPassword,
  verifyRefreshToken,
  verifyTokenHash
} from "../utils/security.js";
import { accessOf, planDeniedModules } from "./module-access.service.js";
import { readPhoneDesign } from "./phone-design.service.js";
import { weatherIsOn } from "./weather/settings.js";
import { readClosedModules } from "./workspace-switches.service.js";
import { cameByPassword, type DEVICE_KEY_METHOD } from "./session-method.js";

const PROFILE_INCLUDE = {
  role: { include: { permissions: { include: { permission: true } } } },
  manager: { select: { id: true, name: true, email: true } },
  userRoles: { select: { role: { select: { name: true } } } }
} as const;

export type ProfilePayload = {
  id: string;
  name: string;
  email: string;
  role: string;
  heldRoles: RoleName[];
  mustChangePassword: boolean;
  joinDate: string | null;
  /** True when THIS session is held at the forced change-password screen: the flag is set and the
   *  session was established by password (middleware/auth.ts). Set by /login and /auth/me; absent
   *  from SSO results, which are never gated. */
  passwordChangeRequired?: boolean;
  permissions: string[];
  /** Modules the active role has lost, for hiding menus, pages and tiles. */
  deniedModules: string[];
  /** Of those, what the workspace's plan leaves out for everybody. */
  planModules: string[];
  /** Modules the workspace has switched off, whatever the role. Hides menus and pages; the services keep their own checks. */
  closedModules: string[];
  avatarUrl: string | null;
  bio: string | null;
  phoneNumber: string | null;
  timezone: string | null;
  managerId: string | null;
  manager: { id: string; name: string; email: string } | null;
  appearance: AppearancePreference | null;
  phoneDesign: PhoneDesign;
  weather: boolean;
  aiPreferences: AiPreferences | null;
};

/** Only the known keys, only if valid; anything else reads as absent. */
function readAppearance(raw: unknown): AppearancePreference | null {
  if (!raw || typeof raw !== "object") return null;
  const { mode, accent, density, look } = raw as Record<string, unknown>;
  const out: AppearancePreference = {};
  if (isThemeMode(mode)) out.mode = mode;
  if (isAccentId(accent)) out.accent = accent;
  if (isDensity(density)) out.density = density;
  if (isPhoneLook(look)) out.look = look;
  return Object.keys(out).length ? out : null;
}

/** Only the one known key, only if it names a style this build still has guidance for. A row
 *  written by an older build, edited by hand, or naming a style since withdrawn reads as "never
 *  chose" — the default answer — rather than as a key the prompt layer would look up and miss.
 *  "default" stored as a value is treated the same way: it is what no choice looks like. */
function readAiPreferences(raw: unknown): AiPreferences | null {
  if (!raw || typeof raw !== "object") return null;
  const { answerStyle } = raw as Record<string, unknown>;
  return isAiAnswerStyle(answerStyle) && answerStyle !== "default" ? { answerStyle } : null;
}

/** What the web may show. Unreadable choices must not end a sign-in: the guard on every request still decides. */
async function profileAccess(role: { name: string; permissions: { permission: { key: string } }[] }) {
  const held = role.permissions.map((p) => p.permission.key);
  const [access, planModules, closedModules, phoneDesign, weather] = await Promise.all([
    accessOf(role.name, held).catch(() => ({ permissions: held, deniedModules: [] as string[] })),
    planDeniedModules().catch((): string[] => []),
    readClosedModules().catch((): string[] => []),
    readPhoneDesign().catch((): PhoneDesign => ({ ...PHONE_DESIGN_OFF })),
    weatherIsOn().catch(() => false)
  ]);
  return { ...access, planModules, closedModules, phoneDesign, weather };
}

/** Their own first day, for "of 8h to date" on Home in the first week. */
const firstDay = (user: { joinDate: Date | null }): string | null => user.joinDate?.toISOString().slice(0, 10) ?? null;

export async function buildProfilePayload(userId: string): Promise<ProfilePayload> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    include: PROFILE_INCLUDE
  });
  const access = await profileAccess(user.role);
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role.name,
    heldRoles: resolveHeldRoles(user.role.name as RoleName, user.userRoles.map((ur) => ur.role.name as RoleName)),
    // An admin created or reset the account, so the admin knows the password. For a PASSWORD
    // session this is a gate (middleware/auth.ts); for SSO it only drives the banner.
    mustChangePassword: user.mustChangePassword,
    ...access,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
    phoneNumber: user.phoneNumber,
    timezone: user.timezone,
    joinDate: firstDay(user),
    managerId: user.managerId,
    manager: user.manager ?? null,
    // Read back through the shared guards rather than cast: a row written by an older build, or
    // edited by hand, must degrade to "never chose" and not to a palette id the web cannot render.
    appearance: readAppearance(user.appearance),
    aiPreferences: readAiPreferences(user.aiPreferences)
  };
}

/**
 * Self-service — switching among roles you already hold, never granting a new one (granting is
 * SUPER_ADMIN-only, from User Management: see user.controller.ts). `User.roleId` is the currently
 * ACTIVE role everywhere it's read (every permission check in the app), so this is a one-column
 * write — no JWT re-issue needed, the access token carries no role claims at all.
 */
export async function switchActiveRole(userId: string, targetRole: RoleName) {
  const before = await prisma
    .$transaction(async (tx) => {
      // Whoever takes a role away holds the same row: a role that is gone by now can't come back by this.
      await lockActor(tx, { id: userId }, [userId]);
      const held = await tx.userRole.findFirst({ where: { userId, role: { name: targetRole } }, select: { roleId: true } });
      if (!held) throw new AppError(403, "You don't hold that role.");
      const found = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { role: { select: { name: true } } } });
      await tx.user.update({ where: { id: userId }, data: { roleId: held.roleId } });
      return found;
    }, ACTOR_TX)
    .catch(orBusy(ACCOUNT_BUSY));
  await audit(userId, "user.role_switched", "User", userId, { from: before.role.name, to: targetRole });

  return buildProfilePayload(userId);
}

/* ============================ Sign-in audit trail ============================ */

/**
 * An audit row for an authentication event (security audit #16): password sign-in and its failures,
 * sign-out, a password change, a reset requested and a reset completed. SSO sign-ins write their own
 * rows inside `completeSsoLogin`.
 *
 * NEVER FAILS THE ACTION IT RECORDS — a sign-in must not be refused because the audit table is
 * locked. And never given a password: metadata carries the address tried, nothing typed into the
 * password field.
 */
export function auditAuthEvent(
  actorId: string | undefined,
  action: string,
  entityId: string | undefined,
  metadata: Record<string, unknown>,
  provenance: AuditProvenance
): Promise<void> {
  return audit(actorId, action, "User", entityId, metadata, provenance).catch((error: unknown) => {
    console.warn(`[auth] could not write the ${action} audit row: ${(error as Error).message}`);
  });
}

/**
 * "Your password was changed" (security audit #16) — how an owner learns that somebody ELSE changed
 * it. Not awaited: a slow mail server must not hold up the change it reports, and a failed send is
 * logged rather than turned into a failed password change. The name goes into `vars` as plain text:
 * a stored template escapes every var (template-store.service.ts#applyVars), and the compiled
 * fallback escapes for itself.
 */
function mailPasswordChanged(user: { name: string; email: string }, how: string): void {
  // Built inside the promise, so even a malformed row cannot throw out of the password change.
  const send = async () => {
    const changedAt = new Date().toUTCString();
    const forgotUrl = `${tenantBaseUrl()}/forgot-password`;
    const name = user.name ?? "";
    await dispatchTransactional({
      to: user.email,
      templateKey: "account.password_changed",
      vars: { name, changedAt, how, forgotUrl },
      fallback: { subject: "Your TimeSphere password was changed", html: templates.passwordChanged({ name, changedAt, how, forgotUrl }) }
    });
  };
  send().catch((error: unknown) => console.warn(`[auth] could not send the password-changed mail: ${(error as Error).message}`));
}

/* ============================== Login lockout ============================== */

/**
 * Per-account failed-login counter, layered on top of the existing per-IP rate limiter
 * (app.ts's authLimiter). The IP limiter alone doesn't stop credential stuffing against one
 * specific known account from a botnet of different IPs; this does. In-memory by design —
 * same tradeoff as express-rate-limit's default store, acceptable at this app's scale (a
 * restart clears lockouts, which just means "worst case, an attacker gets a few more tries").
 *
 * The key is (orgId, email), NOT email alone. One Node process serves every tenant database, so
 * an email-only key makes this map a cross-tenant weapon: `recordFailedLogin` fires even when no
 * such user exists in the org being hit, so five unauthenticated POSTs at ANY org's login route
 * would lock that address out of EVERY org. orgId comes from the resolved tenant context, never
 * from the request body — the caller can pick which tenant it talks to via the host/slug the
 * tenant middleware already validated, but it can't forge a key for a tenant it isn't addressing.
 *
 * ENTRIES EXPIRE, and that is a memory property before it is a policy one: every key here is
 * (tenant, ATTACKER-SUPPLIED EMAIL), written on the unauthenticated login path — "no such user"
 * records a failure too, deliberately, so the map cannot be probed for which addresses exist.
 * Without expiry the map is an append-only log of every address ever typed at a login form, and
 * it grows for the life of the process. `FAILURE_WINDOW_MS` doubles as the counter's decay
 * window: four failures a fortnight ago should not combine with one today into a lockout.
 *
 * NO HARD ENTRY CAP, on purpose. A cap needs an eviction rule, and every eviction rule hands an
 * attacker the same primitive: flood the map with fresh keys until the victim's ARMED lockout is
 * the one evicted, and the lockout is gone. The bound is instead the TTL multiplied by what the
 * rate limiters allow through (app.ts: 20/min/IP on /api/auth/login, 900/min/IP overall) — tens
 * of thousands of small entries in the worst case, which costs single-digit megabytes and no
 * security.
 *
 * THE LOCK ESCALATES (security audit #12). Five failures arm a 5-minute lock, and the count is NOT
 * reset when it does — it used to be, so every five minutes bought five fresh guesses, about 1,440 a
 * day against one account, forever. Now, once an account has been locked, each further failure
 * re-locks it, for longer each time: 5 minutes, 15, then 60 — and 60 thereafter. A successful
 * sign-in or a completed password reset clears it; a quiet spell of FAILURE_WINDOW_MS after the last
 * lock ends forgives it.
 *
 * WHY THE LADDER STOPS AT AN HOUR. Every step is time a STRANGER can take from the real owner with a
 * single wrong guess per lock — the lockout-abuse cost OWASP's Authentication Cheat Sheet warns
 * about. An hour per guess already caps a determined attacker at about 24 guesses a day per account
 * (NIST 800-63B-4 allows up to 100 consecutive failures); 4-hour and 24-hour steps would buy little
 * more against them and cost a targeted person a working day. The (account, IP) weighting that
 * blunts the abuse further is a proposal, alongside moving this map to a store every replica shares.
 */
const FAILED_LOGIN_LIMIT = 5;
const LOCK_STEPS_MS = [5, 15, 60].map((minutes) => minutes * 60 * 1000);
/** The decay window: how long after the last failure (or the end of the last lock) an entry lives. */
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const failedLogins = new Map<string, { count: number; locks: number; lockedUntil: number | null; expiresAt: number }>();

/** A NUL separator can't occur in an orgId or an email, so no (org, email) pair can collide. */
const lockoutKey = (orgId: string, email: string) => `${orgId}\u0000${email.toLowerCase()}`;

/** Swept on write, not on a timer: a per-entry `setTimeout` would mean one live timer per email
 *  an attacker types, which is the same unbounded growth wearing a different hat. A full pass, at
 *  most once a minute: an escalated lock gives its entry a longer life than its neighbours, so
 *  insertion order is no longer expiry order and an early `break` would leave stale keys behind a
 *  locked one for up to a day. */
const SWEEP_INTERVAL_MS = 60 * 1000;
let lastSweepAt = 0;
function purgeExpiredLockouts(now: number) {
  if (now - lastSweepAt < SWEEP_INTERVAL_MS) return;
  lastSweepAt = now;
  for (const [key, entry] of failedLogins) {
    if (entry.expiresAt <= now) failedLogins.delete(key);
  }
}

function checkAccountLockout(orgId: string, email: string) {
  const entry = failedLogins.get(lockoutKey(orgId, email));
  if (entry?.lockedUntil && entry.lockedUntil > Date.now()) {
    const minutesLeft = Math.ceil((entry.lockedUntil - Date.now()) / 60_000);
    throw new AppError(429, `Too many failed attempts. Try again in ${minutesLeft} minute${minutesLeft === 1 ? "" : "s"}.`);
  }
}

function recordFailedLogin(orgId: string, email: string) {
  const now = Date.now();
  purgeExpiredLockouts(now);

  const key = lockoutKey(orgId, email);
  const existing = failedLogins.get(key);
  // Only a live entry carries its count forward; one past its window starts counting again.
  const entry = existing && existing.expiresAt > now ? existing : { count: 0, locks: 0, lockedUntil: null, expiresAt: 0 };
  entry.count += 1;
  // At the threshold and at EVERY failure after it — the count is never reset by a lock.
  if (entry.count >= FAILED_LOGIN_LIMIT) {
    entry.lockedUntil = now + LOCK_STEPS_MS[Math.min(entry.locks, LOCK_STEPS_MS.length - 1)];
    entry.locks += 1;
  }
  // The entry outlives the lock it holds, then decays a window later.
  entry.expiresAt = Math.max(now, entry.lockedUntil ?? 0) + FAILURE_WINDOW_MS;
  failedLogins.set(key, entry);
}

function clearFailedLogins(orgId: string, email: string) {
  failedLogins.delete(lockoutKey(orgId, email));
}

/**
 * The same per-account lockout around a sign-in that is not `login()` — the LDAP bind
 * (auth.controller.ts). Same (org, email) key, so password and directory failures count against the
 * one account they both are. Only a 401 counts: a directory that cannot be reached (502) is not the
 * person's failure.
 */
export async function withSignInLockout<T>(orgId: string, email: string, attempt: () => Promise<T>): Promise<T> {
  checkAccountLockout(orgId, email);
  try {
    const result = await attempt();
    clearFailedLogins(orgId, email);
    return result;
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 401) recordFailedLogin(orgId, email);
    throw error;
  }
}

/** Test-only: the map is module state that survives across tests in one Vitest file. */
export function __resetLoginLockoutsForTests() {
  failedLogins.clear();
  lastSweepAt = 0;
}

/** Test-only: the sweep leaves no trace in any response, so pin it on the size directly. */
export function __loginLockoutEntryCountForTests() {
  return failedLogins.size;
}

/* ================================== Login =================================== */

/**
 * Shared session-establishment tail — creates the Session row, mints the org-aware
 * access/refresh token pair, and stamps lastLoginAt. Every login path (password today; a
 * future SSO callback per Phase B4/B5) terminates here, so they all get the exact same
 * rotation/grace-window session model automatically rather than each having to replicate it.
 */
/**
 * How many live sessions one person may hold at once.
 *
 * THE SAFETY NET, not the mechanism. `deviceId` is what stops the list growing in normal use —
 * one browser, one row. This bounds everything it cannot cover: clients with no cookie jar (curl,
 * the MCP server, a mobile app), rows created before `deviceId` existed, and anyone who really
 * does sign in from a dozen machines. Without it the table has no ceiling at all, which is how a
 * single user reached 7,486 live sessions.
 *
 * Ten is deliberately generous — a laptop, a desktop, a phone, a tablet and a few browsers each
 * still fit — and it is a TARGET rather than a hard ceiling: `enforceSessionCap` only ever evicts
 * sessions that have gone IDLE, so someone genuinely using twelve keeps all twelve until some go
 * quiet. A cap willing to revoke an in-use session is worse than the problem it solves.
 */
export const MAX_ACTIVE_SESSIONS_PER_USER = 10;

/**
 * AN ACTIVE SESSION IS NEVER EVICTED, whatever the count.
 *
 * The cap alone was too blunt, and the e2e suite proved it by failing: a workload that signs in
 * many times in a short window pushed working sessions past the cap and revoked them, which
 * surfaced as a 401 on a token that had been minted minutes earlier. That is not a test artifact —
 * it is the same shape as a script or an integration polling `/auth/login` and quietly signing a
 * person out of the browser they are sitting in front of. A cap that can do that is worse than the
 * problem it solves.
 *
 * So idleness, not merely rank, is the eviction condition. Fifteen minutes matches
 * `maintenance.service.ts`'s ONLINE_WINDOW_MS, which is already this codebase's definition of
 * "using the app right now" — one idea, one number.
 *
 * The cap is therefore a TARGET, not a hard ceiling: someone genuinely holding twelve active
 * sessions keeps all twelve, and they are swept as they go quiet. That is the honest behaviour —
 * "you have too many devices" is only ever a reason to drop the ones nobody is using.
 */
const SESSION_IDLE_BEFORE_EVICTION_MS = 15 * 60 * 1000;

async function enforceSessionCap(userId: string, keepId: string): Promise<number> {
  const live = await prisma.session.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, lastSeenAt: true, createdAt: true }
  });
  if (live.length <= MAX_ACTIVE_SESSIONS_PER_USER) return 0;

  /** Creation counts as activity: a row written seconds ago has been used — to sign in. Sorting
   *  on this rather than on `lastSeenAt` alone also removes NULL-ordering from the question. */
  const activeAt = (session: { lastSeenAt: Date | null; createdAt: Date }) =>
    (session.lastSeenAt ?? session.createdAt).getTime();
  const idleBefore = Date.now() - SESSION_IDLE_BEFORE_EVICTION_MS;

  const doomed = live
    // `keepId` is the session this very login issued. It is pinned rather than trusted to sort
    // safely: without it a brand-new row could be evicted at the instant it was created.
    .filter((session) => session.id !== keepId)
    .sort((a, b) => activeAt(b) - activeAt(a))
    .slice(MAX_ACTIVE_SESSIONS_PER_USER - 1)
    .filter((session) => activeAt(session) < idleBefore)
    .map((session) => session.id);
  if (doomed.length === 0) return 0;

  await prisma.session.updateMany({ where: { id: { in: doomed } }, data: { revokedAt: new Date() } });
  return doomed.length;
}

/** As stored in Session.authMethod. */
type SessionMethod = "PASSWORD" | typeof DEVICE_KEY_METHOD | `SSO_${SsoProviderType}` | null;

const ACCOUNT_BUSY = "This account is being changed right now. Wait a moment and try again.";
const ONLY_SINGLE_SIGN_ON = "Password sign-in is disabled for this workspace — use your organization's SSO login instead.";
const invalidCredentials = () => new AppError(401, "Invalid email or password");
const notActive = (code?: string) => new AppError(403, "Account is not active", code ? { code } : undefined);

/** What a sign-in is judged by once more when its session is made. */
export const SIGN_IN_ACCOUNT = { id: true, email: true, passwordHash: true, status: true, deletedAt: true, isAgent: true, mfaEnabled: true, mfaSecret: true } as const;
export type SignInAccount = Prisma.UserGetPayload<{ select: typeof SIGN_IN_ACCOUNT }>;
/** Throws what the person is told when this account may not be signed in to any more by what they proved. */
export type StillGood = (account: SignInAccount, tx: Prisma.TransactionClient) => Promise<void>;

/** Is this way of signing in still switched on? */
async function assertMethodOn(orgId: string, method: SessionMethod): Promise<void> {
  if (method === null) return;
  // A phone's key stands for the password it was added with (services/device-keys/).
  if (cameByPassword(method)) {
    if (await passwordSignInDisabled(orgId)) throw new AppError(403, ONLY_SINGLE_SIGN_ON);
    return;
  }
  const providerType = method.slice("SSO_".length) as SsoProviderType;
  const config = await controlPrisma.orgSsoConfig.findUnique({ where: { organizationId_providerType: { organizationId: orgId, providerType } }, select: { isEnabled: true } });
  if (!config?.isEnabled) throw new AppError(403, "This way of signing in was switched off. Go back to the sign-in page and use another one.");
}

/** How long a session lives from the sign-in on. Nothing makes it longer afterwards. */
const sessionLifetimeMs = (rememberMe: boolean | null | undefined): number => (rememberMe ? 30 : env.REFRESH_TOKEN_TTL_DAYS) * 24 * 60 * 60 * 1000;
/** When somebody last signed in to this session. `createdAt` is older when the browser's row was used again. */
export const signedInAt = (session: { expiresAt: Date; rememberMe: boolean | null }): Date => new Date(session.expiresAt.getTime() - sessionLifetimeMs(session.rememberMe));

interface SessionOptions {
  /** Passed only by PASSWORD sign-in and by a phone's key; SSO and LDAP leave it out and keep the expiring refresh cookie they have always had. */
  rememberMe?: boolean;
  /** Names the way in: only "PASSWORD" and "DEVICE_KEY" (session-method.ts) meet the mustChangePassword gate (middleware/auth.ts), and the provider of the others counts when somebody decides
   *  about an investigation (services/buddy/investigations/people.ts). */
  authMethod: SessionMethod;
  /** Asked with the account locked, just before the session is made: checking a password takes a quarter of a second, a second step minutes, and in between the
   *  password can be reset or the account made inactive. */
  stillGood: StillGood;
  /** The one session that a second step can become. */
  sessionId?: string;
  userAgent?: string;
  ipAddress?: string;
  deviceId?: string;
}

/**
 * ONE BROWSER, ONE ROW.
 *
 * Signing in again from a device that already has a live session REPLACES that session rather
 * than adding a second one — new secret, new expiry, same row. This is the whole fix: without
 * it every sign-in INSERTed, and since nothing ever reaped them, one person on one machine
 * accumulated one "active device" per sign-in.
 *
 * MATCHED ON USER AGENT TOO, not on `deviceId` alone. The cookie is not an authenticator and is
 * never treated as one — pairing it with the browser string means a copied or stale cookie
 * cannot silently take over a different browser's row, and the failure mode when they disagree
 * is the harmless old behaviour (a new row) rather than a hijacked one.
 *
 * The grace-window fields are cleared: this is a fresh credential, not a rotation, so the
 * previous secret must stop working immediately. Another tab can still send it a moment later:
 * see `signedInAMomentAgo`.
 *
 * THE SAME ROW ONLY FOR THE SAME WAY IN, and never for a second step, whose session has an id of its own. What a tab still does in the old session would
 * otherwise count as done by the new way of signing in. The old row of this browser ends then, so the list of devices stays as long as it was, and its other
 * tabs go on with the new cookie.
 */
async function saveSession(tx: Prisma.TransactionClient, userId: string, refreshHash: string, opts: SessionOptions): Promise<{ id: string; expiresAt: Date }> {
  // Two answers to one second step at the same moment: the account is locked, so the later one finds the session of the first.
  if (opts.sessionId && (await tx.session.findUnique({ where: { id: opts.sessionId }, select: { id: true } }))) throw challengeExpired();
  const userAgent = sessionUserAgent(opts.userAgent);
  const before = opts.deviceId
    ? await tx.session.findFirst({
        where: { userId, deviceId: opts.deviceId, revokedAt: null, expiresAt: { gt: new Date() }, userAgent: userAgent ?? null },
        orderBy: { createdAt: "desc" },
        select: { id: true, authMethod: true }
      })
    : null;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + sessionLifetimeMs(opts.rememberMe));
  const data = {
    refreshHash,
    expiresAt,
    ipAddress: opts.ipAddress,
    // Signing in IS activity. Without this a brand-new row reads as "never used" to every
    // idle-based sweep and to the Profile page's "Last used" column alike.
    lastSeenAt: now,
    rememberMe: opts.rememberMe ?? null,
    authMethod: opts.authMethod
  };
  if (before && !opts.sessionId && before.authMethod === opts.authMethod) {
    await tx.session.update({ where: { id: before.id }, data: { ...data, previousRefreshHash: null, refreshRotatedAt: null } });
    return { id: before.id, expiresAt };
  }
  if (before) await tx.session.update({ where: { id: before.id }, data: { revokedAt: now } });
  // `createdAt` is the moment `expiresAt` was counted from: `signedInAMomentAgo` tells a new row from one that is used again by it.
  const { id } = await tx.session.create({ data: { ...(opts.sessionId ? { id: opts.sessionId } : {}), userId, userAgent, deviceId: opts.deviceId, createdAt: now, ...data } });
  return { id, expiresAt };
}

export async function establishSession(
  user: { id: string },
  orgId: string,
  opts: SessionOptions
) {
  // MAINTENANCE GATE, at the one place every login method funnels through — password, Google,
  // Microsoft, SAML and LDAP all terminate here, so none of them can become the forgotten side
  // door. Checked AFTER credentials verified (we need the role, and a wrong-password attempt
  // during maintenance should still say "wrong password"). SUPER_ADMIN passes — someone has to
  // be able to get in, do the maintenance, and switch it off. One light query per LOGIN, not
  // per request.
  const roleRow = await unlessCrowded(() =>
    prisma.user.findUnique({ where: { id: user.id }, select: { firstLoginAt: true, isAgent: true, email: true, role: { select: { name: true } } } })
  );

  /**
   * AGENT IDENTITIES CAN NEVER AUTHENTICATE (decision 2, docs/AGENTIC_WORK_MANAGEMENT.md §7).
   *
   * Enforced HERE for the same reason the maintenance gate above is: this function is the single
   * point every login method funnels through — password, Google, Microsoft, SAML and LDAP — so a
   * guard placed here cannot be bypassed by the next auth path somebody adds. Checking it in
   * `login()` alone would leave SSO open, which is exactly the class of bug the comment above this
   * one was written about.
   *
   * An agent's `User` row exists so that assignment, workload, audit and attestation work
   * unchanged; it is not a person, its password hash is unusable random bytes, and there is no
   * flow in which signing in as one is correct. 403 rather than 401 because the credential is not
   * the problem and retrying will never help.
   */
  if (roleRow?.isAgent) {
    throw new AppError(403, "This is an automation identity and cannot be signed in to.");
  }

  if (roleRow?.role.name !== "SUPER_ADMIN" && (await isMaintenanceActive())) {
    throw new AppError(503, "This workspace is undergoing scheduled maintenance. Please try again after the window ends.", {
      code: "MAINTENANCE"
    });
  }

  const refreshSecret = opaqueToken();
  const refreshHash = await hashToken(refreshSecret);

  /**
   * ONE TRANSACTION, WITH THE ACCOUNT LOCKED FIRST. Whoever sets a password, or makes the account inactive, holds the same row. So a session is there before
   * that, and ends with it, or `stillGood` refuses it here. Nothing slow is done under the lock.
   */
  const session = await signInTransaction(ACCOUNT_BUSY, async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${user.id} FOR UPDATE`;
    const account = await tx.user.findUnique({ where: { id: user.id }, select: SIGN_IN_ACCOUNT });
    if (!account || account.isAgent) throw invalidCredentials();
    await opts.stillGood(account, tx);
    await assertMethodOn(orgId, opts.authMethod);
    const made = await saveSession(tx, user.id, refreshHash, opts);
    // firstLoginAt is written exactly once, then never touched again — pre-existing accounts keep
    // null (unknown) rather than a backfilled guess. Same write as lastLoginAt, so no extra query.
    await tx.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date(), ...(roleRow?.firstLoginAt ? {} : { firstLoginAt: new Date() }) }
    });
    return made;
  });

  // A shared browser: pushes for whoever used it before end here (services/push/end.ts).
  await endPushOfOthersHere(opts.deviceId, user.id);

  // The ceiling for everything `deviceId` cannot cover — cookie-less clients, rows predating the
  // column, and genuinely many devices. Best-effort: a failure here must never turn a successful
  // sign-in into an error, since the session itself is already valid.
  await enforceSessionCap(user.id, session.id).catch((error) =>
    console.warn(`[auth] session cap sweep failed for ${user.id}: ${(error as Error).message}`)
  );

  // WORKSPACE DISCOVERY INDEX, written HERE for the same reason the maintenance and agent gates
  // above are: this is the one function password, Google, Microsoft, SAML and LDAP all funnel
  // through, so five login paths populate it without five call sites to keep in step. Any other
  // placement would be one auth method away from a person's workspace being unfindable.
  if (roleRow?.email) await rememberWorkspaceMembership(orgId, roleRow.email);

  return {
    accessToken: signAccessToken(user.id, session.id, orgId),
    refreshToken: `${signRefreshToken(user.id, session.id, sessionLifetimeMs(opts.rememberMe) / (24 * 60 * 60 * 1000), orgId)}.${refreshSecret}`,
    refreshTokenExpiresAt: session.expiresAt,
    /** False only for an unticked "Remember me" — see utils/refresh-cookie.ts#refreshCookieOptions. */
    persistentCookie: opts.rememberMe !== false
  };
}

export async function login(
  email: string,
  password: string,
  rememberMe = false,
  userAgent?: string,
  ipAddress?: string,
  /** See utils/device-cookie.ts — groups a browser's sessions into one row. Never an authenticator. */
  deviceId?: string
) {
  const { orgId } = requireTenantContext();
  checkAccountLockout(orgId, email);

  if (await passwordSignInDisabled(orgId)) {
    throw new AppError(403, ONLY_SINGLE_SIGN_ON);
  }

  const user = await unlessCrowded(() => prisma.user.findUnique({ where: { email }, include: PROFILE_INCLUDE }));
  // Always run one bcrypt round, even when the account doesn't exist. Comparing the supplied
  // password against a constant sentinel hash equalizes the response time with the wrong-password
  // path, so the "Invalid email or password" reply — already identical in body and status — is
  // also identical in timing. Skipping the compare for a missing user (the `||` short-circuit
  // this replaces) turned that reply into a timing oracle: ~6ms unknown vs ~200ms real account.
  const passwordOk = await verifyPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
  if (!user || user.deletedAt || !passwordOk) {
    recordFailedLogin(orgId, email);
    // The address tried, never the password. An unknown address has no actor to name.
    await auditAuthEvent(user && !user.deletedAt ? user.id : undefined, "auth.login_failed", user?.id, { email, method: "PASSWORD", reason: "invalid_credentials" }, { actorType: "GUEST", actorLabel: "sign-in form", ipAddress });
    throw invalidCredentials();
  }
  if (user.status !== "ACTIVE") {
    await auditAuthEvent(user.id, "auth.login_failed", user.id, { email, method: "PASSWORD", reason: "inactive" }, { actorType: "GUEST", actorLabel: "sign-in form", ipAddress });
    throw notActive();
  }
  clearFailedLogins(orgId, email);

  // TWO-FACTOR: the password was right, but no session exists until the second factor is too. The
  // challenge proves only the password step (mfa.service.ts#signMfaChallenge) and lasts 5 minutes.
  if (user.mfaEnabled) {
    await auditAuthEvent(user.id, "auth.login_mfa_challenged", user.id, { method: "PASSWORD" }, { ipAddress });
    return { mfaRequired: true as const, mfaToken: signMfaChallenge({ sub: user.id, org: orgId, rememberMe, sid: newSessionId(), stamp: await signInStamp(prisma, user) }) };
  }

  const stillGood: StillGood = async (account) => {
    // The password that was checked is not theirs any more: what a wrong one says.
    if (account.deletedAt || account.passwordHash !== user.passwordHash) throw invalidCredentials();
    if (account.status !== "ACTIVE") throw notActive();
    // Two-factor was switched on meanwhile: from the beginning, to be asked for the code.
    if (account.mfaEnabled) throw challengeExpired();
  };
  const session = await establishSession(user, orgId, { rememberMe, authMethod: "PASSWORD", stillGood, userAgent, ipAddress, deviceId });
  await auditAuthEvent(user.id, "auth.login_succeeded", user.id, { method: "PASSWORD", rememberMe }, { ipAddress });
  // The workspace requires two-factor and this person has none yet: the SPA goes straight to setup
  // (requireAuth holds the session there anyway — this only saves a refused request first).
  const mfaSetupRequired = await workspaceRequiresMfaCached(orgId);
  return { ...session, user: { ...(await passwordLoginUser(user)), mfaSetupRequired } };
}

/**
 * The second step of a password sign-in with two-factor on: a valid challenge plus a code (or a
 * recovery code) creates the session exactly as `login` would have. A wrong code counts toward the
 * same per-account lockout a wrong password does.
 */
export async function completeMfaLogin(mfaToken: string, code: string, userAgent?: string, ipAddress?: string, deviceId?: string) {
  const { orgId } = requireTenantContext();
  const challenge = readMfaChallenge(mfaToken);
  if (challenge.org !== orgId) throw challengeExpired();
  const user = await prisma.user.findUnique({ where: { id: challenge.sub }, include: PROFILE_INCLUDE });
  if (!user) throw invalidCredentials();
  // Asked before the code is looked at, so that none is spent for nothing, and again when the session is made.
  const stillGood: StillGood = async (account, tx) => {
    if (account.deletedAt || account.status !== "ACTIVE") throw invalidCredentials();
    if (!account.mfaEnabled || (await signInStamp(tx, account)) !== challenge.stamp) throw challengeExpired();
  };
  await stillGood(user, prisma);
  if (await prisma.session.findUnique({ where: { id: challenge.sid }, select: { id: true } })) throw challengeExpired();
  checkAccountLockout(orgId, user.email);
  let method: "totp" | "recovery";
  try {
    method = await verifyMfaCode(user.id, code);
  } catch (error) {
    recordFailedLogin(orgId, user.email);
    await auditAuthEvent(user.id, "auth.login_failed", user.id, { email: user.email, method: "PASSWORD", reason: "mfa_code_invalid" }, { actorType: "GUEST", actorLabel: "sign-in form", ipAddress });
    throw error;
  }
  clearFailedLogins(orgId, user.email);
  const session = await establishSession(user, orgId, { rememberMe: challenge.rememberMe, authMethod: "PASSWORD", stillGood, sessionId: challenge.sid, userAgent, ipAddress, deviceId }).catch((error: unknown) => {
    // The code was used up: the same one would be refused.
    if (error instanceof AppError && (error.code === "SIGN_IN_CROWDED" || error.code === "USER_BUSY")) throw new AppError(error.statusCode, `${error.message} You need a new code.`, { code: error.code });
    throw error;
  });
  await auditAuthEvent(user.id, "auth.login_succeeded", user.id, { method: "PASSWORD", rememberMe: challenge.rememberMe, secondFactor: method }, { ipAddress });
  return { ...session, user: await passwordLoginUser(user) };
}

/** The same for a sign-in with a phone's key (services/device-keys/sign-in.ts), which counts as one with the password. */
export async function signedInUser(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: PROFILE_INCLUDE });
  return { ...(await passwordLoginUser(user)), mfaSetupRequired: !user.mfaEnabled && (await workspaceRequiresMfaCached(requireTenantContext().orgId)) };
}

type LoginUserRow = NonNullable<Awaited<ReturnType<typeof prisma.user.findUnique<{ where: { id: string }; include: typeof PROFILE_INCLUDE }>>>>;

/** What a password sign-in returns about the person — shared by `login` and `completeMfaLogin`. */
async function passwordLoginUser(user: LoginUserRow) {
  const access = await profileAccess(user.role);
  return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role.name,
      heldRoles: resolveHeldRoles(user.role.name as RoleName, user.userRoles.map((ur) => ur.role.name as RoleName)),
      mustChangePassword: user.mustChangePassword,
      // This IS a password session, so the flag is the gate — see middleware/auth.ts.
      passwordChangeRequired: user.mustChangePassword,
      ...access,
      avatarUrl: user.avatarUrl,
      bio: user.bio,
      phoneNumber: user.phoneNumber,
      timezone: user.timezone,
      joinDate: firstDay(user),
      managerId: user.managerId,
      manager: user.manager ?? null,
      appearance: readAppearance(user.appearance),
      aiPreferences: readAiPreferences(user.aiPreferences)
    } satisfies ProfilePayload;
}

/* ================================== SSO ====================================== */

/** What every SSO provider hands completeSsoLogin. `provider` is optional only so older callers and
 *  tests that predate it still type-check; every production caller passes it (sso.service.ts). */
export interface SsoLoginIdentity {
  email: string;
  name: string | null;
  provider?: SsoProviderType;
  /** Google `hd` — see sso-jit.service.ts for the one decision it takes part in. */
  hostedDomain?: string | null;
  /** Microsoft `tid` — recorded on the sign-in audit row; see recordSsoSignIn. */
  tenantId?: string | null;
}

/**
 * Creates the account for an SSO identity that has none — "just-in-time" provisioning.
 *
 * It used to be unconditional and silent (audit H5). Now, in order:
 *  - the provider's policy is asked first (sso-jit.service.ts): switched off, or an address outside the
 *    allowed domains, or a Google address `hd` does not vouch for → `not_provisioned`, "ask your admin
 *    for an invite". The defaults — no row, switch on, no list — are today's behaviour exactly.
 *  - the seat limit, as before;
 *  - the account, WITH its UserRole row (the held-role set every permission check and the role
 *    switcher read; an account without one held no role at all) and its notification preferences,
 *    the same shape join-request and SCIM create;
 *  - the audit row (`user.sso_provisioned`: provider and email DOMAIN, never the address), the
 *    workspace-directory row and the Stripe seat sync, as every other create path writes them;
 *  - an in-app note to the super admins, best-effort, so the people who can undo this hear about it.
 */
async function provisionSsoUser(orgId: string, identity: SsoLoginIdentity) {
  const refusal = jitRefusalReason(await loadJitPolicy(orgId, identity.provider), identity);
  if (refusal) {
    throw new AppError(403, "You don't have an account in this workspace yet. Ask your workspace admin to send you an invite.", {
      code: "SSO_NOT_PROVISIONED"
    });
  }

  // Same seat-limit enforcement as user.controller.ts's manual creation path — an SSO-only
  // org shouldn't be able to grow past its plan's seat limit just because its users
  // self-provision on first login instead of an admin creating them by hand.
  const [seatLimit, activeSeats] = await Promise.all([
    getEffectiveSeatLimit(orgId),
    countActiveSeats()
  ]);
  if (activeSeats >= seatLimit) {
    throw new AppError(402, `This workspace has reached its seat limit (${seatLimit} seats). Contact your workspace admin to request more seats.`, {
      code: "SSO_SEAT_LIMIT"
    });
  }

  const employeeRole = await prisma.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" } });
  const passwordHash = await hashPassword(opaqueToken());
  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        // The column holds 191 characters, and a directory may send more.
        name: (identity.name || identity.email.split("@")[0]!).slice(0, 191),
        email: identity.email,
        passwordHash,
        roleId: employeeRole.id,
        status: "ACTIVE",
        emailVerifiedAt: new Date(),
        userRoles: { create: { roleId: employeeRole.id } },
        notificationPreference: { create: {} }
      },
      include: PROFILE_INCLUDE
    });
    await noteSignIn(tx, NOBODY_KNOWN, "CREATED", { ofId: user.id });
    return user;
  });
  const emailDomain = emailDomainOf(identity.email);
  await audit(created.id, "user.sso_provisioned", "User", created.id, { provider: identity.provider ?? "UNKNOWN", emailDomain });
  await rememberWorkspaceMembership(orgId, created.email);
  // Never throws, and returns at once for a workspace with no Stripe subscription — see billing-sync.
  await syncSubscriptionSeats(orgId);
  await tellSuperAdminsAboutProvisioning(created, identity.provider);
  return created;
}

const SSO_PROVIDER_NAMES: Record<SsoProviderType, string> = {
  GOOGLE: "Google",
  MICROSOFT: "Microsoft",
  SAML: "SAML single sign-on",
  LDAP: "the directory (LDAP)"
};

/** Best-effort: the account exists and the sign-in should complete whether or not the bell row lands. */
async function tellSuperAdminsAboutProvisioning(created: { id: string; name: string; email: string }, provider: SsoProviderType | undefined) {
  try {
    const superAdmins = await prisma.user.findMany({
      where: { status: "ACTIVE", deletedAt: null, isAgent: false, role: { name: "SUPER_ADMIN" }, id: { not: created.id } },
      select: { id: true }
    });
    await dispatchInAppToMany({
      userIds: superAdmins.map((admin) => admin.id),
      category: "sso.user_provisioned",
      title: `${created.name} joined through ${provider ? SSO_PROVIDER_NAMES[provider] : "single sign-on"}`,
      body: `An account was created automatically for ${created.email} on their first sign-in. Check their role in Users, or limit automatic accounts in Settings → Single sign-on.`,
      link: "/app/users"
    });
  } catch (error) {
    console.warn(`[sso] could not notify super admins about a new SSO account: ${(error as Error).message}`);
  }
}

/**
 * One audit row per successful SSO sign-in, naming the provider — and, for Microsoft, the directory
 * (`tid`) the token came from, which is what lets the settings card offer "Restrict to my directory"
 * prefilled with the admin's OWN directory. A directory id identifies an organisation, not a person;
 * the address is never written.
 *
 * Best-effort: the session already exists, and losing an audit row must not cost a person their
 * sign-in. A failure is logged for the operator.
 */
async function recordSsoSignIn(userId: string, identity: SsoLoginIdentity): Promise<void> {
  try {
    await audit(userId, "auth.sso_login", "User", userId, {
      provider: identity.provider ?? "UNKNOWN",
      ...(identity.provider === "MICROSOFT" && identity.tenantId ? { directory: identity.tenantId } : {})
    });
  } catch (error) {
    console.warn(`[sso] sign-in audit row could not be written for user ${userId}: ${(error as Error).message}`);
  }
}

/**
 * Completes an SSO login (Google/Microsoft/SAML/LDAP — see services/sso.service.ts for each protocol,
 * which hands this function a verified identity once it's done). Finds an existing tenant User by
 * email — so someone who already had a password account and later enables SSO just starts using it
 * against the same account — or, when the provider's policy allows it, creates one on first sign-in
 * (provisionSsoUser), defaulting to the EMPLOYEE role (an admin can promote them afterward the same
 * way as any other user). The password hash on an SSO-created account is an unusable random
 * value, the same pattern already used for the email-intake system account in prisma/seed.ts
 * — nobody is meant to password-login to it; it exists purely to satisfy User's required
 * fields and give SSO users an ordinary account row everything else in the app can reference.
 */
export async function completeSsoLogin(
  orgId: string,
  identity: SsoLoginIdentity,
  userAgent?: string,
  ipAddress?: string,
  /** See utils/device-cookie.ts. Threaded here too so SSO users are not the one login path that
   *  keeps accumulating a session row per sign-in. */
  deviceId?: string
) {
  const user = (await prisma.user.findUnique({ where: { email: identity.email }, include: PROFILE_INCLUDE })) ?? (await provisionSsoUser(orgId, identity));

  // The code is what sso.controller.ts turns into `?sso_error=inactive` on the login page.
  if (user.deletedAt || user.status !== "ACTIVE") throw notActive("SSO_INACTIVE");

  const stillGood: StillGood = async (account) => {
    // The provider vouched for an address, and this account may have another one by now.
    if (account.deletedAt || account.status !== "ACTIVE" || account.email.toLowerCase() !== user.email.toLowerCase()) throw notActive("SSO_INACTIVE");
  };
  const session = await establishSession(user, orgId, { authMethod: identity.provider ? `SSO_${identity.provider}` : null, stillGood, userAgent, ipAddress, deviceId });
  await recordSsoSignIn(user.id, identity);
  const access = await profileAccess(user.role);

  return {
    ...session,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role.name,
      heldRoles: resolveHeldRoles(user.role.name as RoleName, user.userRoles.map((ur) => ur.role.name as RoleName)),
      mustChangePassword: user.mustChangePassword,
      ...access,
      avatarUrl: user.avatarUrl,
      bio: user.bio,
      phoneNumber: user.phoneNumber,
      timezone: user.timezone,
      joinDate: firstDay(user),
      managerId: user.managerId,
      manager: user.manager ?? null,
      appearance: readAppearance(user.appearance),
      aiPreferences: readAiPreferences(user.aiPreferences)
    } satisfies ProfilePayload
  };
}

/* ============================ Refresh (rotating) ============================= */

/**
 * Rotates the refresh token on every use and detects reuse of an already-rotated secret —
 * the standard "refresh token rotation" defense: a stolen refresh token is only usable once
 * before the legitimate client's next refresh invalidates it, and if the *stolen* copy gets
 * used after that, the mismatch here is treated as a theft signal and the whole session is
 * revoked (forcing a fresh login) rather than just rejecting the one request.
 *
 * GRACE_PERIOD_MS exists because "any mismatch = theft" is too strict for real usage: the same
 * session cookie is shared across every tab of one browser, so two tabs racing a 401 at the
 * same moment both legitimately try to refresh with the same (about-to-be-stale) secret — one
 * wins the rotation, and without a grace window the other tab's presentation of the
 * now-previous secret would look identical to an attacker replaying a stolen token, and get
 * the whole session revoked out from under an innocent user. Allowing the immediately-prior
 * secret to keep working for a short window closes that false positive while still catching
 * real replay (a secret reused well after it was last rotated).
 *
 * A NEW SIGN-IN OF THE SAME BROWSER takes over its row with a secret of its own, and another tab may be sending
 * the old one at that moment (`signedInAMomentAgo`). For the same 30 seconds that is refused, and nothing more: the
 * old secret is worth nothing, but it is no theft either, and revoking would end the session that was just made.
 *
 * The session's own `expiresAt` (set once at login, "remember me" 30d vs default 14d) is
 * never extended by rotation — that bounds how long a session can live in total regardless
 * of how often it's refreshed, rather than sliding forward forever on activity.
 */
const REFRESH_GRACE_PERIOD_MS = 30_000;

/** Splits `<JWT>.<opaque-secret>` and verifies the JWT half. Throws the 401 a caller should see. */
function readRefreshToken(refreshToken: unknown): { payload: { sub: string; sid: string; org?: string }; secret: string } {
  if (typeof refreshToken !== "string" || refreshToken.length === 0) {
    throw new AppError(401, "Missing refresh token");
  }

  // The refresh token is `<JWT>.<opaque-secret>` — and the JWT itself contains
  // two dots (header.payload.signature). Split on the LAST dot to peel off the
  // opaque secret without slicing the JWT in half.
  const lastDot = refreshToken.lastIndexOf(".");
  if (lastDot < 0) throw new AppError(401, "Malformed refresh token");
  const jwtPart = refreshToken.slice(0, lastDot);
  const secret = refreshToken.slice(lastDot + 1);
  if (!jwtPart || !secret) throw new AppError(401, "Malformed refresh token");

  let payload: { sub: string; sid: string; org?: string };
  try {
    payload = verifyRefreshToken(jwtPart);
  } catch (error) {
    const name = (error as Error).name;
    if (name === "TokenExpiredError") throw new AppError(401, "Refresh token expired");
    throw new AppError(401, "Invalid refresh token");
  }

  if (!payload?.sid || !payload?.sub) throw new AppError(401, "Invalid refresh token");
  return { payload, secret };
}

/**
 * Did this browser sign in again a moment ago, in the row it had? Nobody writes that down, and a refresh since then has written its own time over the row's. But `expiresAt` is
 * counted from the sign-in and never moves, and the row is older than that only when it was used again.
 */
function signedInAMomentAgo(session: { createdAt: Date; expiresAt: Date; rememberMe: boolean | null }): boolean {
  const last = signedInAt(session).getTime();
  return last > session.createdAt.getTime() && Math.abs(Date.now() - last) < REFRESH_GRACE_PERIOD_MS;
}

/**
 * Which of the session's secrets this one is — the CURRENT one, or the PREVIOUS one replayed inside
 * the grace window. Anything else is a stale or stolen secret: the session is revoked and a 401
 * thrown, so the legitimate owner is forced to sign in again. Only just after a new sign-in of the
 * same browser is it the 401 alone.
 */
async function matchRefreshSecret(
  session: { id: string; refreshHash: string; previousRefreshHash: string | null; refreshRotatedAt: Date | null; createdAt: Date; expiresAt: Date; rememberMe: boolean | null },
  secret: string
): Promise<"current" | "previous"> {
  if (await verifyTokenHash(secret, session.refreshHash)) return "current";
  const withinGracePeriod =
    session.previousRefreshHash !== null &&
    session.refreshRotatedAt !== null &&
    Date.now() - session.refreshRotatedAt.getTime() < REFRESH_GRACE_PERIOD_MS;
  if (withinGracePeriod && (await verifyTokenHash(secret, session.previousRefreshHash!))) return "previous";

  if (signedInAMomentAgo(session)) throw new AppError(401, "Refresh token expired");
  await prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
  throw new AppError(401, "Invalid refresh token");
}

/**
 * SESSION_IDLE_TIMEOUT_MINUTES (security audit #14; 0 = off, the default). A session whose last
 * activity is older than the limit is revoked rather than refreshed. A row never stamped is judged
 * by when it was created. See env.ts for what counts as activity.
 */
async function refuseIdleSession(session: { id: string; lastSeenAt: Date | null; createdAt: Date }): Promise<void> {
  const limitMinutes = env.SESSION_IDLE_TIMEOUT_MINUTES;
  if (limitMinutes <= 0) return;
  const lastActive = (session.lastSeenAt ?? session.createdAt).getTime();
  if (Date.now() - lastActive <= limitMinutes * 60_000) return;
  await prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
  throw new AppError(401, "You were signed out after a period of inactivity.");
}

export async function refresh(refreshToken: unknown) {
  const { payload, secret } = readRefreshToken(refreshToken);

  // Same cross-tenant defense as middleware/auth.ts#requireAuth — a refresh token minted
  // under one org shouldn't be honored against another, even though the signing secret is
  // currently shared across all orgs. Tokens minted before this claim existed skip the check.
  const { orgId } = requireTenantContext();
  if (payload.org && payload.org !== orgId) throw new AppError(401, "Invalid refresh token");

  const session = await prisma.session.findUnique({ where: { id: payload.sid } });
  if (!session || session.revokedAt || session.expiresAt < new Date()) {
    throw new AppError(401, "Refresh token expired");
  }
  await refuseIdleSession(session);

  // The session row alone isn't enough: deactivating or soft-deleting an account doesn't
  // necessarily revoke its sessions (SCIM's DELETE /Users/:id only flips status), so without
  // this a disabled account would keep rotating itself a fresh token pair indefinitely.
  // requireAuth already refuses the resulting access token, but a session that outlives the
  // account it belongs to shouldn't stay alive at all — revoke it here rather than just
  // rejecting this one request.
  const owner = await prisma.user.findUnique({ where: { id: payload.sub }, select: { status: true, deletedAt: true } });
  if (!owner || owner.deletedAt || owner.status !== "ACTIVE") {
    await prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    throw new AppError(401, "Invalid refresh token");
  }

  const accessToken = signAccessToken(payload.sub, session.id, orgId);

  const replay = { accessToken, refreshToken: null, refreshTokenExpiresAt: session.expiresAt, persistentCookie: session.rememberMe !== false };
  if ((await matchRefreshSecret(session, secret)) === "previous") {
    // A GRACE-WINDOW REPLAY of the secret that was just rotated away — a second tab, a retried
    // request. It gets an ACCESS token and nothing else: no new secret, no write, and (in the
    // controller) no Set-Cookie. Security audit #17: minting a fresh secret here overwrote the one
    // the first rotation had just handed out, so if the browser's cookie jar ended on THAT response
    // — two responses can land in either order — the next refresh matched nothing and the whole
    // session was revoked as a theft. With nothing written, whichever secret the jar holds is valid.
    // The window itself stays anchored to the first rotation, so replays cannot keep it open.
    return replay;
  }

  // First rotation off this secret: anchor a new grace window to it.
  const newSecret = opaqueToken();
  // Only while the secret that was checked is still the row's: hashing takes a moment, and a new sign-in of this browser or another tab may have replaced it.
  const { count } = await prisma.session.updateMany({
    where: { id: session.id, refreshHash: session.refreshHash, revokedAt: null },
    data: { previousRefreshHash: session.refreshHash, refreshHash: await hashToken(newSecret), refreshRotatedAt: new Date() }
  });
  if (count === 0) {
    const now = await prisma.session.findUnique({ where: { id: session.id }, select: { revokedAt: true, previousRefreshHash: true } });
    if (!now || now.revokedAt || now.previousRefreshHash !== session.refreshHash) throw new AppError(401, "Refresh token expired");
    // Another tab was a moment earlier with the same one: a replay as above, and the cookie is the one that tab was given.
    return replay;
  }

  const remainingDays = Math.max(1 / 24, (session.expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000));

  return {
    accessToken,
    refreshToken: `${signRefreshToken(payload.sub, session.id, remainingDays, orgId)}.${newSecret}`,
    refreshTokenExpiresAt: session.expiresAt,
    // The choice made at sign-in, kept on the row because this request does not carry it: an
    // unticked "Remember me" stays a browser-session cookie through every rotation. NULL (SSO, LDAP,
    // older rows) keeps the expiring cookie.
    persistentCookie: session.rememberMe !== false
  };
}

/* ================================= Sign-out ================================= */

/** The `sub`/`sid` a signed token names, or null when it is absent, forged, or for another workspace.
 *  Expiry is ignored on purpose — see `endSessions`. */
function claimsFrom(verify: () => { sub?: unknown; sid?: unknown; org?: unknown }, orgId: string) {
  try {
    const claims = verify();
    if (typeof claims.sub !== "string") return null;
    if (typeof claims.org === "string" && claims.org !== orgId) return null;
    return { sub: claims.sub, sid: typeof claims.sid === "string" ? claims.sid : undefined };
  } catch {
    return null;
  }
}

/**
 * Ends the session(s) the presented credentials name. What `/logout` calls (security audit #9).
 *
 * WHY THE REFRESH COOKIE IS ENOUGH. Sign-out used to require a valid ACCESS token, through
 * `requireAuth` — so it answered 503 to everyone but a super admin during maintenance, 402 on a
 * lapsed plan, and 401 once the 15-minute token had expired in a tab left open. Each time the
 * refresh cookie and the server session survived, and the next page load signed the person straight
 * back in. The cookie is the credential that keeps a session alive, so it is the right thing to
 * name the session that should die: its JWT is signed by this server and carries the session id.
 *
 * EXPIRY IS IGNORED, the signature is not. An expired access token or refresh JWT still names a
 * session this server issued to whoever holds it, and ending it is the only thing it can be used
 * for here. A token minted for another workspace is ignored.
 *
 * Revokes nothing — and throws nothing — when nothing valid was presented. Returns how many rows
 * were revoked, for the audit trail.
 */
export async function endSessions(
  credentials: { refreshToken?: unknown; accessToken?: string },
  ipAddress?: string
): Promise<{ userId: string | null; revoked: number }> {
  const { orgId } = requireTenantContext();
  const named: Array<{ sid: string; sub: string }> = [];

  if (typeof credentials.refreshToken === "string") {
    // `<JWT>.<secret>` — the JWT itself has two dots, so split on the LAST one (see `refresh`).
    const jwtPart = credentials.refreshToken.slice(0, Math.max(0, credentials.refreshToken.lastIndexOf(".")));
    const fromCookie = jwtPart ? claimsFrom(() => verifyRefreshToken(jwtPart, { ignoreExpiration: true }), orgId) : null;
    if (fromCookie?.sid) named.push({ sid: fromCookie.sid, sub: fromCookie.sub });
  }

  const token = credentials.accessToken;
  const fromAccess = token ? claimsFrom(() => verifyAccessToken(token, { ignoreExpiration: true }), orgId) : null;
  if (fromAccess?.sid) named.push({ sid: fromAccess.sid, sub: fromAccess.sub });

  const now = new Date();
  // One person per call in practice — the cookie and the token come from the same browser. Scoped by
  // userId as well as id anyway, so a mismatched pair can only ever end its own rows.
  let revoked = 0;
  for (const sub of new Set(named.map((entry) => entry.sub))) {
    const ids = [...new Set(named.filter((entry) => entry.sub === sub).map((entry) => entry.sid))];
    revoked += (await prisma.session.updateMany({ where: { id: { in: ids }, userId: sub, revokedAt: null }, data: { revokedAt: now } })).count;
  }
  if (named.length > 0) {
    await endPushOfSessions(named.map((entry) => entry.sid));
    await auditAuthEvent(named[0].sub, "auth.logout", named[0].sub, { sessionsEnded: revoked }, { ipAddress });
    return { userId: named[0].sub, revoked };
  }

  // An access token from before the `sid` claim existed: the old behaviour, revoke all of that
  // person's sessions — and only for an UNEXPIRED one, as the requireAuth-guarded route demanded.
  if (token && fromAccess && claimsFrom(() => verifyAccessToken(token), orgId)) {
    const { count } = await prisma.session.updateMany({ where: { userId: fromAccess.sub, revokedAt: null }, data: { revokedAt: now } });
    await endPushOfPerson(fromAccess.sub);
    await auditAuthEvent(fromAccess.sub, "auth.logout", fromAccess.sub, { sessionsEnded: count }, { ipAddress });
    return { userId: fromAccess.sub, revoked: count };
  }
  return { userId: null, revoked: 0 };
}

/* ============================== Password change ============================== */

export async function changePassword(userId: string, currentPassword: string, nextPassword: string, currentSessionId?: string, ipAddress?: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!(await verifyPassword(currentPassword, user.passwordHash))) throw new AppError(422, "Current password is incorrect");
  // The shared policy (utils/password-policy.ts) — length, bcrypt's 72-byte limit, the common-password
  // list, and the email address. Checked before the reuse compare below, which costs a bcrypt round.
  assertPasswordPolicy(nextPassword, { email: user.email });
  // THE POINT OF THE WHOLE FLOW: a new password identical to the current one is not a password
  // change. It mattered most on the first sign-in, where `mustChangePassword` is set precisely
  // because an ADMIN knows the current password — re-entering it cleared the flag and left the
  // account exactly as exposed as before, while the UI reported success.
  //
  // Compared against the STORED HASH, not against the `currentPassword` string: they are the same
  // check here only because the current password was just verified, but a caller reaching this
  // with a stale/absent `currentPassword` (a future admin-side reset path) would still be caught.
  // The cost is one extra bcrypt compare on a route nobody calls in a loop.
  if (await verifyPassword(nextPassword, user.passwordHash)) {
    throw new AppError(422, "Your new password must be different from your current one.");
  }
  // Hashed before the lock, for the same reason as in `resetPassword`.
  const passwordHash = await hashPassword(nextPassword);
  await signInTransaction(ACCOUNT_BUSY, async (tx) => {
    // ONLY WHILE THE PRESENT PASSWORD IS THE ONE THAT WAS CHECKED, and the session is still theirs. Checking and hashing take most of a second: a
    // reset in that time is newer than this, and must not be undone by it.
    await lockActor(tx, { id: userId, sessionId: currentSessionId }, [userId]);
    const now = await tx.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
    if (now?.passwordHash !== user.passwordHash) {
      throw new AppError(409, "Your password was changed a moment ago, so this change was not made. Sign in with the new password, or ask for a reset link.", { code: "PASSWORD_CHANGED" });
    }
    // Choosing their own password clears the "admin knows this password" prompt flag.
    await tx.user.update({ where: { id: userId }, data: { passwordHash, mustChangePassword: false } });
    // A reset link mailed before this change would otherwise still replace the password just chosen.
    await voidOutstandingResetTokens(userId, tx);
    // Revoke every other session — a password change is exactly the moment to assume any
    // other active session might belong to someone who shouldn't have access anymore.
    await tx.session.updateMany({
      where: { userId, revokedAt: null, ...(currentSessionId ? { id: { not: currentSessionId } } : {}) },
      data: { revokedAt: new Date() }
    });
  });
  // This session goes on, so its device would too. Whoever changes a password wants to start again with what is connected to the account.
  await endPushOfPerson(userId);
  await auditAuthEvent(userId, "auth.password_changed", userId, { via: "profile" }, { ipAddress });
  mailPasswordChanged(user, "from your profile");
}

/* ============================== Password reset ============================== */

/**
 * Reset links one address may be sent per hour (audit #5). Counted from `PasswordResetToken` rows —
 * the database is the one store every API replica shares, where an in-memory counter would give
 * each pod its own budget. Welcome links count too: they are the same rows, and a person who was
 * just approved and also asks for three resets inside the hour is not a case worth a fourth mail.
 */
export const RESET_LINKS_PER_ADDRESS_PER_HOUR = 3;

/**
 * True while this workspace refuses password sign-in — "SSO only", or password login switched off.
 * One rule for every password path: `login` refuses, forgot-password sends nothing, and a reset link
 * is refused, because a password nobody can sign in with is not worth setting (SSO audit L3).
 */
async function passwordSignInDisabled(orgId: string): Promise<boolean> {
  const authMethod = await controlPrisma.orgAuthMethod.findUnique({ where: { organizationId: orgId } });
  return Boolean(authMethod && (authMethod.requireSsoOnly || !authMethod.passwordLoginEnabled));
}

/** Always succeeds from the caller's point of view (no user enumeration) — only actually creates a token + sends mail if the email matches a real, active account. */
/** Pauses between tries, in ms: about a minute in all, as long as the longest change of many accounts may take. */
const RESET_LINK_PAUSES = [250, 500, 1000, 2000, 4000, 8000, 16_000, 30_000];
/** Anybody can ask for a link, so a request that finds the account being changed never waits with a connection in its hand: it lets go and comes back.
 *  Nobody waits for it, the answer has been sent. */
async function linkOnceFree(user: { id: string; email: string }, allowed: (tx: Prisma.TransactionClient) => Promise<boolean>): Promise<string | null> {
  for (const pause of RESET_LINK_PAUSES) {
    try {
      return await issueResetTokenFor(user, RESET_TOKEN_TTL_MS, { allowed, wait: false });
    } catch (error) {
      if (!(error instanceof AppError && error.code === "USER_BUSY")) throw error;
      await new Promise((r) => setTimeout(r, randomInt(pause / 2, pause * 2)));
    }
  }
  return issueResetTokenFor(user, RESET_TOKEN_TTL_MS, { allowed, wait: false });
}

export async function requestPasswordReset(email: string, ipAddress?: string): Promise<{ resetUrl: string; user: { id: string; name: string; email: string } } | null> {
  if (await passwordSignInDisabled(requireTenantContext().orgId)) return null;

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || user.deletedAt || user.status !== "ACTIVE") return null;

  // Past the cap the caller still answers its usual 202 — it already has — and simply sends nothing.
  // Counted under the lock, so that several requests at once can't all be the third.
  const underTheCap = async (tx: Prisma.TransactionClient) =>
    (await tx.passwordResetToken.count({ where: { userId: user.id, createdAt: { gt: new Date(Date.now() - 60 * 60 * 1000) } } })) < RESET_LINKS_PER_ADDRESS_PER_HOUR;
  const rawToken = await linkOnceFree(user, underTheCap);
  if (rawToken === null) return null;
  // Whoever asked has no session — the row names the account the link was sent for.
  await auditAuthEvent(undefined, "auth.password_reset_requested", user.id, { email: user.email }, { actorType: "GUEST", actorLabel: "forgot-password form", ipAddress });

  const resetUrl = `${tenantBaseUrl()}/reset-password?token=${encodeURIComponent(rawToken)}`;
  return { resetUrl, user: { id: user.id, name: user.name, email: user.email } };
}

const INVALID_RESET_LINK = "This reset link is invalid or has expired.";

export async function resetPassword(rawToken: string, nextPassword: string, ipAddress?: string): Promise<void> {
  if (!rawToken) throw new AppError(422, "Reset token is required");
  if (await passwordSignInDisabled(requireTenantContext().orgId)) {
    throw new AppError(
      403,
      "This workspace signs in through single sign-on only, so its passwords can't be reset. Use your organization's sign-in button on the sign-in page."
    );
  }

  // One indexed read for a current link, and a draining bcrypt scan only for a legacy-shaped one —
  // see reset-token.service.ts for the format and why the old 500-row scan had to go.
  const match = await findLiveResetToken(rawToken);
  if (!match) throw new AppError(422, INVALID_RESET_LINK);

  // RE-CHECKED AT REDEMPTION, not only when the link was mailed: a welcome link can sit in an
  // inbox for 72 hours, and an account deactivated in that time must not have a password set on it
  // afterwards. Same message as a bad link — the holder learns nothing about the account's state.
  const resetting = await prisma.user.findUnique({
    where: { id: match.userId },
    select: { name: true, email: true, passwordHash: true, status: true, deletedAt: true }
  });
  if (!resetting || resetting.deletedAt || resetting.status !== "ACTIVE") throw new AppError(422, INVALID_RESET_LINK);
  // The same policy as change-password. Before the link is spent, so a refused password leaves it
  // usable for a better one.
  assertPasswordPolicy(nextPassword, { email: resetting.email });

  // Same rule as `changePassword`: re-setting the password you already have is not a reset. Most
  // reset links are sent precisely because someone else set (or may know) the current password,
  // so accepting it back would end the flow having changed nothing. Checked AFTER the token is
  // matched but BEFORE it is burned, so a rejected attempt leaves the link usable for a real one.
  if (await verifyPassword(nextPassword, resetting.passwordHash)) {
    throw new AppError(422, "Your new password must be different from your current one.");
  }

  // Hashed BEFORE the transaction: a cost-12 bcrypt round is ~250 ms, and holding row locks for it
  // would serialise every other write to these rows behind one person's reset.
  const passwordHash = await hashPassword(nextPassword);
  await signInTransaction(ACCOUNT_BUSY, async (tx) => {
    // The account first, as everywhere: a sign-in or a change under way is before this and ends with it, or finds the new password.
    await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${match.userId} FOR UPDATE`;
    const now = await tx.user.findUnique({ where: { id: match.userId }, select: { status: true, deletedAt: true } });
    if (now?.status !== "ACTIVE" || now.deletedAt) throw new AppError(422, INVALID_RESET_LINK);
    // SPENT BY ONE CONDITIONAL UPDATE, and the count is the verdict. Reading `usedAt` and then
    // writing it let two concurrent submissions of the same link both see "unused" and both
    // succeed; only one of them can flip it here.
    const spent = await tx.passwordResetToken.updateMany({ where: { id: match.id, usedAt: null }, data: { usedAt: new Date() } });
    if (spent.count !== 1) throw new AppError(422, INVALID_RESET_LINK);
    // Every OTHER outstanding link for this person dies with it — a second reset mail, or a 72-hour
    // welcome link, must not still work after the password it would replace has been chosen.
    await voidOutstandingResetTokens(match.userId, tx);
    // A password chosen through the emailed link is the person's own — the change-prompt flag
    // (set by admin creation/reset) has served its purpose.
    await tx.user.update({ where: { id: match.userId }, data: { passwordHash, mustChangePassword: false } });
    await tx.session.updateMany({ where: { userId: match.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    // Whoever could read the mail could be the one who used the link. Only investigations ask that.
    await noteSignIn(tx, await byResetLink(tx, match.userId), "RESET_LINK", { ofId: match.userId });
  });
  runInBackground(tellSignInChangedFor(match.userId), "auth");
  // Proving control of the inbox is exactly the recovery a locked-out person is told to use, so it
  // lifts the sign-in lockout too — otherwise a stranger's wrong guesses would keep them out with
  // their brand-new password for the rest of the lock.
  clearFailedLogins(requireTenantContext().orgId, resetting.email);
  // The link holder acted as the account, authenticated only by the link.
  await auditAuthEvent(match.userId, "auth.password_reset_completed", match.userId, {}, { actorType: "GUEST", actorLabel: "reset link", ipAddress });
  mailPasswordChanged(resetting, "with a reset link");
}
