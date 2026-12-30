/**
 * GET /buddy/private/state: what a browser needs to know before it loads anything of Private chat. Your own devices, whether this browser is one of them,
 * and whether something waits for it. Never how much waits, from whom, or anything about a storage key.
 */
import { BUDDY_PRIVATE_TRIAL_LIMITS, type BuddyPrivateDeviceView, type BuddyPrivateState } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import type { BuddyPrivateCaller } from "../gate.js";
import { somethingWaits } from "./inbox.js";
import { openDevices } from "./open-devices.js";

const DEVICE = { id: true, name: true, state: true, main: true, browserId: true, createdAt: true, lastSeenAt: true } as const;

export async function getPrivateState(me: BuddyPrivateCaller): Promise<BuddyPrivateState> {
  const [person, devices, session] = await Promise.all([
    prisma.buddyPrivatePerson.findUnique({ where: { userId: me.id }, select: { identityKeys: true, identityVersion: true, deviceVersion: true } }),
    prisma.buddyPrivateDevice.findMany({ where: { userId: me.id, ...openDevices() }, orderBy: [{ main: "desc" }, { createdAt: "asc" }, { id: "asc" }], select: DEVICE }),
    prisma.session.findFirst({ where: { id: me.sessionId, userId: me.id }, select: { deviceId: true, rememberMe: true } })
  ]);
  const here = session?.deviceId ? devices.find((device) => device.browserId === session.deviceId) : undefined;
  const waiting = here !== undefined && (await somethingWaits(me.id, here.id));
  return {
    mode: me.mode,
    reason: me.reason,
    trial: me.mode === "TRIAL" && me.trial ? { until: me.trial.until, peopleMax: BUDDY_PRIVATE_TRIAL_LIMITS.peopleMax } : null,
    me: { id: me.id, workspaceId: me.orgId },
    hasIdentity: typeof person?.identityKeys === "string",
    identityVersion: person?.identityVersion ?? 0,
    deviceVersion: person?.deviceVersion ?? 0,
    devices: devices.map((device) => ({
      id: device.id,
      name: device.name,
      state: device.state as BuddyPrivateDeviceView["state"],
      main: device.main,
      createdAt: device.createdAt.toISOString(),
      lastSeenAt: device.lastSeenAt.toISOString()
    })),
    hereId: here?.id ?? null,
    // A sign-in by the company's own page keeps its cookie as well, and has no answer here (auth.service.ts).
    remembered: session !== null && session.rememberMe !== false,
    waiting,
    retentionDays: me.settings.retentionDays,
    now: new Date().toISOString()
  };
}
