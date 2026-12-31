/**
 * Which devices may get a push now. Asked right before every push, also before one is tried again: a sign-out, a closed account or a new password
 * counts from the next push on, whichever of the many places wrote it.
 *
 * A device counts when all of this is true: subscribed with the key this server has now; its session is neither ended, nor over, nor unused for longer than the
 * workspace's servers allow, nor one that ends with the browser; the account is open, a person's, and waits neither for a new password nor for two-factor sign-in
 * to be set up; the workspace itself is open.
 */
import { controlPrisma } from "../../config/control-prisma.js";
import { onControlChange } from "../../config/control-change-hook.js";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { ShortCache } from "../../utils/short-cache.js";
import { workspaceRequiresMfaCached } from "../mfa.service.js";
import { ACTIVE_PERSON_WHERE } from "../people-visibility.service.js";
import { cameByPassword } from "../session-method.js";
import { pushKeys } from "./keys.js";

const DEVICE = { id: true, userId: true, sessionId: true, channel: true, addressEnc: true, lastSentAt: true, failingSince: true } as const;
export interface PushDeviceRow {
  id: string;
  userId: string;
  sessionId: string;
  channel: string;
  addressEnc: string;
  lastSentAt: Date | null;
  failingSince: Date | null;
}

const states = new ShortCache<boolean>();
onControlChange(() => states.clear());
/** Locked after a trial, or suspended: signing in leads to the bill only, so there is no news to open. */
const workspaceIsOpen = (): Promise<boolean> => {
  const { orgId } = requireTenantContext();
  return states.get(orgId, async () => (await controlPrisma.organization.findUnique({ where: { id: orgId }, select: { status: true } }))?.status === "ACTIVE");
};

/** Signed in without "Remember me": closing the browser is meant to end it, and the server never hears of that. Pushes would go on to whoever uses this computer
 *  next. null, a sign-in with SSO or an old one, outlives the browser. */
export const endsWithBrowser = (session: { rememberMe: boolean | null }): boolean => session.rememberMe === false;

/** Of these sessions, the ones whose owner is still signed in, also when the browser is closed. */
export async function livingSessions(ids: readonly string[], now: Date): Promise<Map<string, { userId: string; authMethod: string | null }>> {
  const rows = await prisma.session.findMany({
    where: { id: { in: [...new Set(ids)] }, revokedAt: null, expiresAt: { gt: now } },
    select: { id: true, userId: true, authMethod: true, rememberMe: true, lastSeenAt: true, createdAt: true }
  });
  // The same rule as auth.service.ts, refuseIdleSession.
  const idleMs = env.SESSION_IDLE_TIMEOUT_MINUTES * 60_000;
  const inUse = (s: { lastSeenAt: Date | null; createdAt: Date }): boolean => idleMs <= 0 || now.getTime() - (s.lastSeenAt ?? s.createdAt).getTime() <= idleMs;
  return new Map(rows.filter((s) => inUse(s) && !endsWithBrowser(s)).map((s) => [s.id, { userId: s.userId, authMethod: s.authMethod }]));
}

export async function devicesNow(where: { userIds: readonly string[] } | { deviceId: string }, now = new Date()): Promise<PushDeviceRow[]> {
  const keys = pushKeys();
  if (!keys) return [];
  // First what almost everybody has none of.
  const rows = await prisma.pushDevice.findMany({ where: { keyId: keys.keyId, ...("deviceId" in where ? { id: where.deviceId } : { userId: { in: [...where.userIds] } }) }, select: DEVICE });
  if (rows.length === 0 || !(await workspaceIsOpen())) return [];
  const [sessions, people, needsMfa] = await Promise.all([
    livingSessions(rows.map((r) => r.sessionId), now),
    prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] }, ...ACTIVE_PERSON_WHERE }, select: { id: true, mustChangePassword: true, mfaEnabled: true } }),
    workspaceRequiresMfaCached(requireTenantContext().orgId)
  ]);
  const held = new Map(people.map((p) => [p.id, p.mustChangePassword || (needsMfa && !p.mfaEnabled)]));
  return rows.filter((row) => {
    const session = sessions.get(row.sessionId);
    if (!session || session.userId !== row.userId || !held.has(row.userId)) return false;
    // middleware/auth.ts lets such a session open one page only: the new password, or setting up two-factor.
    return !(held.get(row.userId) && cameByPassword(session.authMethod));
  });
}

/** For tests. */
export const forgetPushWorkspaces = (): void => states.reset();
