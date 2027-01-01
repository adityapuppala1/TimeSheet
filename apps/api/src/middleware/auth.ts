/**
 * WHAT: tenant-side auth middleware — `requireAuth` (verifies the access JWT and attaches
 * `req.user`), plus `requirePermission`/`requireRole`/`requireSuperAdmin` for authorization
 * once `req.user` exists.
 * WHY: every tenant route needs the same three checks (valid token, session not revoked, org
 * claim matches the resolved tenant) — centralizing them here means a controller just declares
 * `requireAuth` and never re-implements token verification itself.
 * HOW: reads the `Authorization: Bearer` header, verifies it against `JWT_ACCESS_SECRET`
 * (utils/security.ts), cross-checks the `org` claim against `tenant-context.ts`'s resolved org,
 * and (if the token carries a session id) confirms that specific Session row hasn't been
 * revoked — this is what makes single-device logout take effect immediately rather than
 * waiting for the access token to expire on its own.
 * WHO calls this: every authenticated route in every controller (`app.ts` doesn't apply it
 * globally — each router opts in), and `requireSuperAdmin` specifically gates admin-only
 * settings endpoints.
 */
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../config/prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { verifyAccessToken } from "../utils/security.js";
import { ShortCache } from "../utils/short-cache.js";
import { isMaintenanceActive } from "../services/maintenance.service.js";
import { getOrgStatus } from "../services/org-status.service.js";
import { workspaceRequiresMfaCached } from "../services/mfa.service.js";
import { AppError } from "./error.js";
import { checkModuleAccess } from "../services/module-access.service.js";
import { cameByPassword } from "../services/session-method.js";

/** Session-id -> last lastSeenAt write, for the liveness throttle below. In-memory is correct
 *  here: losing it on restart merely causes one extra UPDATE per live session, and sharing it
 *  across instances would defeat the point of avoiding writes. */
const lastSeenWrites = new Map<string, number>();
const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;

/**
 * Swept on write, because an entry is worthless the moment it is older than the throttle window
 * — the next request for that session writes regardless — while the map itself kept every
 * session id the process had ever seen, for the life of the process. Long-lived deployments
 * accumulate one entry per session ever authenticated: not a leak, just an unbounded map.
 *
 * No timer, and no per-entry timer least of all: entries are (re)inserted with a constant TTL, so
 * insertion order IS expiry order and the first live key ends the scan. The delete-then-set in
 * the caller is what keeps that invariant true when an existing session is refreshed.
 */
function purgeStaleLastSeen(now: number) {
  for (const [sid, writtenAt] of lastSeenWrites) {
    if (writtenAt + LAST_SEEN_THROTTLE_MS > now) break;
    lastSeenWrites.delete(sid);
  }
}

/** Test-only: the sweep is invisible in any response, so pin it on the size directly. */
export function __lastSeenTrackerSizeForTests() {
  return lastSeenWrites.size;
}

/** Test-only: module state shared by every test in a file. */
export function __resetLastSeenTrackerForTests() {
  lastSeenWrites.clear();
}

export interface RequestUser {
  id: string;
  name: string;
  email: string;
  role: string;
  /** EMPLOYEE or EXTERNAL, read for this request. */
  accountType?: string;
  permissions: string[];
  /** What this person's active role has lost, through "Roles & access" or the plan (module-access.service.ts). Keys of the
   *  shared access catalogue. */
  deniedModules?: readonly string[];
  /** True for an `AgentProfile`'s service identity (V8 phase 3). Present so the agent runtime can
   *  apply the per-agent daily spend ceiling without a second lookup. It is NOT an authorisation
   *  input anywhere: an agent identity can never hold a session at all — `establishSession` refuses
   *  it — so nothing that reads `req.user` will ever see this true. */
  isAgent?: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: RequestUser;
      /** The access token's session id, when present (see utils/security.ts#AccessTokenPayload). */
      sessionId?: string;
      /** True while this PASSWORD session must change the admin-set password first — see
       *  PASSWORD_CHANGE_ALLOWED below. Set by requireAuth. */
      passwordChangeRequired?: boolean;
      /** The workspace requires two-factor and this password session's person has not set it up:
       *  only MFA_SETUP_ALLOWED is reachable. Set by requireAuth. */
      mfaSetupRequired?: boolean;
      /** Signed by the cookie of pictures and videos (services/hr-media/session.ts): the browser asks by itself, so it is no sign that somebody is there. */
      byMediaCookie?: boolean;
    }
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What a super admin may still reach while the workspace is in GRACE, beyond billing.
 *
 * Getting your own data out must never depend on an invoice — that is the difference between a
 * lapsed trial and a hostage situation, and it is the first thing an enterprise procurement review
 * asks about. Deliberately a SHORT list of read/export routes rather than a pattern: every path
 * added here is access granted to a workspace that has not paid, so it should be an explicit
 * decision each time and not something a new route inherits by matching a prefix.
 */
const GRACE_EXPORT_PATHS = ["/api/reports/"] as const;

/**
 * What EVERY member may still reach in GRACE, beyond `/auth/*`: exactly one read, matched exactly.
 *
 * `/billing/standing` is the workspace's status and the names of the admins who can renew it — the
 * only useful thing the /plan-lapsed page can tell somebody who cannot pay ("ask Priya"). Without it
 * that page could say only "ask an admin", to people who may not know who that is. It reveals nothing
 * a member could not already see in the team directory.
 */
const GRACE_OPEN_PATHS = new Set(["/api/billing/standing"]);

/**
 * What a session held by the mustChangePassword gate may still reach (security audit #11): exactly
 * what the SPA's forced change-password screen needs, and nothing else — the profile it renders
 * from, the change itself, the heartbeat that tells an open tab it was signed out, and the two
 * sign-outs. (`/auth/refresh` and `/auth/logout` do not run requireAuth at all.)
 *
 * Exact paths, not prefixes, for the reason GRACE_EXPORT_PATHS gives: every entry is access granted
 * to somebody using a password another person knows.
 */
const PASSWORD_CHANGE_ALLOWED = new Set([
  "/api/auth/me",
  "/api/auth/change-password",
  "/api/auth/heartbeat",
  "/api/auth/logout",
  "/api/auth/logout-all"
]);

/**
 * What a session held at two-factor setup may reach: the profile it renders from, the setup itself,
 * the heartbeat and the sign-outs. Exact paths, for the reason PASSWORD_CHANGE_ALLOWED gives.
 */
const MFA_SETUP_ALLOWED = new Set([
  "/api/auth/me",
  "/api/auth/mfa",
  "/api/auth/mfa/setup",
  "/api/auth/mfa/confirm",
  "/api/auth/heartbeat",
  "/api/auth/logout",
  "/api/auth/logout-all"
]);

/** Records whether this session is held by the mustChangePassword gate, and refuses anything the
 *  forced change screen does not need while it is. `req.originalUrl` for the same reason the billing
 *  gate below uses it: this middleware is mounted per-router. */
function holdAtPasswordChange(req: Request, required: boolean): void {
  req.passwordChangeRequired = required;
  if (required && !PASSWORD_CHANGE_ALLOWED.has(req.originalUrl.split("?")[0])) {
    throw new AppError(403, "Choose a new password before you continue — the current one was set by an administrator.", {
      code: "PASSWORD_CHANGE_REQUIRED"
    });
  }
}

/**
 * What each role is called and may do. The same few answers for everybody, and by far the largest part of what signing in used to read.
 * WHICH role somebody has is not here: it is read with their account on every request, so taking a role away counts at once.
 * Nothing in the running app changes what a role may do, only the seed at an update does (tests/unit/auth-role-cache.test.ts), and every
 * server follows that within 5 seconds.
 */
export const rolesKept = new ShortCache<{ name: string; permissions: string[] }>();
async function readRole(id: string): Promise<{ name: string; permissions: string[] }> {
  const role = await prisma.role.findUnique({ where: { id }, select: { name: true, permissions: { select: { permission: { select: { key: true } } } } } });
  if (!role) throw new AppError(401, "Invalid session");
  return { name: role.name, permissions: role.permissions.map((p) => p.permission.key) };
}

/** Only what is asked below. The account itself is read on every request, never kept. */
const ACCOUNT = { id: true, name: true, email: true, status: true, deletedAt: true, roleId: true, accountType: true, isAgent: true, mustChangePassword: true, mfaEnabled: true } as const;

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new AppError(401, "Authentication required");

  let payload: { sub?: unknown; sid?: unknown; org?: unknown };
  try {
    payload = verifyAccessToken(token);
  } catch {
    throw new AppError(401, "Session expired");
  }

  // Validate sub is a UUID before sending to Prisma — otherwise a forged token
  // with `sub: "garbage"` triggers a Prisma error → uncaught 500 leak.
  if (typeof payload.sub !== "string" || !UUID_RE.test(payload.sub)) {
    throw new AppError(401, "Invalid session");
  }

  // Cross-check the token's org claim against whichever tenant this request actually
  // resolved to (middleware/tenant.ts, already run by this point). Every org currently
  // shares one JWT_ACCESS_SECRET, so without this check a token minted under one org would
  // still verify successfully if presented against another — in practice `sub` almost
  // certainly wouldn't resolve to a real user in a different org's database (UUIDs are
  // effectively globally unique), but this makes that failure explicit and immediate rather
  // than relying on that coincidence. Tokens minted before this claim existed have no `org`
  // and skip the check, same backward-compatibility pattern as the `sid` check below.
  if (typeof payload.org === "string" && payload.org !== requireTenantContext().orgId) {
    throw new AppError(401, "Session does not belong to this workspace");
  }

  // Access tokens minted after the session-management hardening pass carry a `sid` claim,
  // so a single-device logout (which revokes that one Session row) takes effect immediately
  // instead of waiting up to ACCESS_TOKEN_TTL for the token to expire on its own. Tokens
  // issued before this change simply have no `sid` and skip this extra check.
  // The session and the account are asked for together, and the session is judged first.
  const sid = typeof payload.sid === "string" ? payload.sid : null;
  const [session, user] = await Promise.all([
    sid === null ? null : prisma.session.findUnique({ where: { id: sid }, select: { revokedAt: true, authMethod: true } }),
    prisma.user.findUnique({ where: { id: payload.sub }, select: ACCOUNT })
  ]);
  let establishedBy: string | null = null;
  if (sid !== null) {
    if (!session || session.revokedAt) throw new AppError(401, "Session revoked");
    req.sessionId = sid;
    requireTenantContext().session = { userId: payload.sub, id: sid };
    establishedBy = session.authMethod ?? null;
  }

  if (!user || user.deletedAt || user.status !== "ACTIVE") throw new AppError(401, "Invalid session");
  const role = await rolesKept.get(`${requireTenantContext().orgId}:${user.roleId}`, () => readRole(user.roleId));

  // MAINTENANCE GATE — one choke point covers every authenticated route, which is exactly why it
  // lives here instead of as a router-level middleware someone forgets to mount on the next
  // controller. SUPER_ADMIN passes: someone has to do the maintenance and switch it back off.
  // 503 with a machine-readable code, not 401: the client must distinguish "your session is bad"
  // (clear tokens, try to log in) from "the workspace is closed" (show the maintenance page) —
  // and the check is CACHED (5s TTL in maintenance.service.ts), costing this hot path a Map
  // lookup, not a query.
  if (role.name !== "SUPER_ADMIN" && (await isMaintenanceActive())) {
    throw new AppError(503, "This workspace is undergoing scheduled maintenance.", { code: "MAINTENANCE" });
  }

  /*
   * BILLING GATE — a workspace in GRACE: the trial ended, or a renewal failed, and nobody has paid.
   *
   * Placed beside the maintenance gate for the same reason it is here: this is the one function
   * every authenticated route funnels through, so a check here cannot be forgotten by the next
   * controller somebody adds. It is the ONLY thing standing between a lapsed workspace and full
   * access — `resolveActiveOrgBySlug` deliberately lets GRACE through so that sign-in still works.
   *
   * WHAT IT LEAVES OPEN, AND WHY EACH ONE:
   *  - A SUPER_ADMIN, on `/billing/*`: the person who can pay must be able to reach the page that
   *    takes payment. Refusing them is how a lapsed trial becomes a lost sale on the day the
   *    customer decided to buy.
   *  - A SUPER_ADMIN, on the report/export routes: getting your own data out must never depend on
   *    an invoice. It is the difference between a lapsed trial and a hostage situation, and it is
   *    what an enterprise procurement review asks about.
   *  - `/auth/*` for everyone, because this runs after a session exists and refusing logout would
   *    strand people in a session they cannot end.
   *  - `/billing/standing` for everyone — who can renew, for the /plan-lapsed page (GRACE_OPEN_PATHS).
   *
   * /plan-lapsed is built from exactly these routes and nothing else, which is what lets a lapsed
   * workspace pay without entering the app shell — whose own reads (the notifications bell, the
   * project sidebar) are refused here, and whose 402s send the browser back to /plan-lapsed.
   *
   * Everything else, for everyone including super admins, gets a machine-readable 402 so the client
   * can render the "trial ended" screen rather than treating it as a broken session.
   */
  const orgStatus = await getOrgStatus(requireTenantContext().orgId);
  if (orgStatus === "GRACE") {
    // `req.originalUrl`, NOT `req.path`. This middleware is mounted per-router
    // (`billingRouter.use(requireAuth)`), so by the time it runs Express has already stripped the
    // mount point: `req.path` for GET /api/billing/status is "/status". Matching on "/billing/"
    // therefore never fired, and the first live run of this gate refused a super admin access to
    // the billing page — the exact door GRACE exists to keep open. Caught by driving a real
    // workspace through it, not by any unit test, because the bug is in Express's path semantics
    // rather than in the logic.
    const path = req.originalUrl.split("?")[0];
    const alwaysOpen = path.startsWith("/api/auth/") || GRACE_OPEN_PATHS.has(path);
    const payOrExport = role.name === "SUPER_ADMIN" && (path.startsWith("/api/billing/") || GRACE_EXPORT_PATHS.some((p) => path.startsWith(p)));
    if (!alwaysOpen && !payOrExport) {
      throw new AppError(402, "This workspace's plan has lapsed. A workspace admin can restore access from Billing.", { code: "PLAN_LAPSED" });
    }
  }

  /*
   * THE mustChangePassword GATE (security audit #11). An admin created or reset this account, so
   * the admin knows its password — and until the person chooses their own, a PASSWORD session may
   * reach only the forced change-password screen. It used to be "a prompt, never a gate", while the
   * Help manual promised the change was required at first sign-in.
   *
   * Only for sessions established BY PASSWORD, or by a phone's key that was added with it (services/session-method.ts): an SSO or LDAP sign-in never used the admin's
   * password, and a session from before sessions recorded their method (NULL) is left alone rather
   * than guessed at — the gate applies from that person's next password sign-in. Checked after the
   * maintenance and billing gates, so their answers still take precedence.
   */
  holdAtPasswordChange(req, Boolean(user.mustChangePassword) && cameByPassword(establishedBy));

  // THE TWO-FACTOR SETUP GATE — the workspace requires two-factor (OrgAuthMethod.requireMfa) and this
  // person signed in with a password but has not set it up. Same shape as the gate above, after it
  // (a new password first, then the second factor), and only for PASSWORD sessions: an SSO sign-in's
  // second factor is the identity provider's. The policy read is cached (mfa.service.ts).
  const mfaSetupRequired =
    cameByPassword(establishedBy) && !user.mfaEnabled && (await workspaceRequiresMfaCached(requireTenantContext().orgId));
  req.mfaSetupRequired = mfaSetupRequired;
  if (mfaSetupRequired && !req.passwordChangeRequired && !MFA_SETUP_ALLOWED.has(req.originalUrl.split("?")[0])) {
    throw new AppError(403, "Set up two-factor sign-in before you continue — this workspace requires it.", { code: "MFA_SETUP_REQUIRED" });
  }

  // Throttled liveness stamp — what makes the admin's "who is online right now?" panel honest.
  // At most one UPDATE per session per 5 minutes, tracked in-memory: unconditionally writing
  // would add a database write to EVERY api call, and per-request precision buys nothing for a
  // 15-minute online window. Fire-and-forget — liveness bookkeeping must never fail a request.
  if (sid !== null && !req.byMediaCookie) {
    const now = Date.now();
    const last = lastSeenWrites.get(sid) ?? 0;
    if (now - last > LAST_SEEN_THROTTLE_MS) {
      purgeStaleLastSeen(now);
      lastSeenWrites.delete(sid);
      lastSeenWrites.set(sid, now);
      void prisma.session.update({ where: { id: sid }, data: { lastSeenAt: new Date() } }).catch(() => {
        lastSeenWrites.delete(sid); // let the next request retry rather than sticking silent
      });
    }
  }

  // "ROLES & ACCESS": refuses a module the ACTIVE role has lost (403 MODULE_OFF_FOR_ROLE), the plan leaves out or an external account may not open, and takes
  // the permission keys that go with it. One cached read per workspace (services/module-access.service.ts).
  const access = await checkModuleAccess(req, role.name, role.permissions, user.accountType);

  req.user = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: role.name,
    accountType: user.accountType,
    ...(user.isAgent ? { isAgent: true } : {}),
    permissions: access.permissions,
    deniedModules: access.deniedModules
  };
  next();
}

export function requirePermission(permission: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user?.permissions.includes(permission)) throw new AppError(403, "Forbidden");
    next();
  };
}

export function requireRole(allowed: string[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user || !allowed.includes(req.user.role)) throw new AppError(403, "Forbidden");
    next();
  };
}

export const requireSuperAdmin = requireRole(["SUPER_ADMIN"]);
