/** The workspace's switch for push notifications, and what each person chose. */
import { PUSH_DEFAULT_CHOICES, pushChoicesSchema, pushOutsideHours, pushSettingsSchema, type PushChoices, type PushSettingsView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { ShortCache } from "../../utils/short-cache.js";
import { audit } from "../audit.service.js";
import { pushKeyProblem, pushKeys } from "./keys.js";

const ID = "global";

/** Asked for every notification that is written. Switched off here counts at once, and on another server within seconds. */
const switches = new ShortCache<boolean>();

/** The server has a key, and the workspace has them on. */
export async function pushIsOn(): Promise<boolean> {
  if (!pushKeys()) return false;
  return switches.get(requireTenantContext().orgId, async () => (await prisma.pushSettings.findUnique({ where: { id: ID }, select: { enabled: true } }))?.enabled === true);
}

export async function getPushSettings(): Promise<PushSettingsView> {
  const [row, devices, people] = await Promise.all([
    prisma.pushSettings.findUnique({ where: { id: ID }, select: { enabled: true } }),
    prisma.pushDevice.count(),
    prisma.pushDevice.findMany({ distinct: ["userId"], select: { userId: true } })
  ]);
  const problem = pushKeyProblem();
  return { enabled: row?.enabled === true, server: { ready: problem === null, problem }, people: people.length, devices };
}

export async function savePushSettings(actor: { id: string; ip?: string }, body: unknown): Promise<PushSettingsView> {
  const { enabled } = pushSettingsSchema.parse(body);
  const problem = pushKeyProblem();
  // Switching off always works.
  if (enabled && problem !== null) throw new AppError(409, problem, { code: "PUSH_NO_KEY" });
  const save = () => prisma.pushSettings.upsert({ where: { id: ID }, create: { id: ID, enabled, updatedById: actor.id }, update: { enabled, updatedById: actor.id }, select: { id: true } });
  // Two at once on a new workspace: the second one finds the row of the first.
  await save().catch((error: unknown) => (isUniqueViolation(error) ? save() : Promise.reject(error)));
  switches.forget(requireTenantContext().orgId);
  await audit(actor.id, enabled ? "push.switched_on" : "push.switched_off", "PushSettings", ID, undefined, { ipAddress: actor.ip });
  return getPushSettings();
}

const COLUMNS = { userId: true, chat: true, tickets: true, time: true, other: true, showNames: true, outsideHours: true } as const;

export async function pushChoicesOf(userIds: readonly string[]): Promise<Map<string, PushChoices>> {
  const rows = await prisma.pushPersonChoice.findMany({ where: { userId: { in: [...userIds] } }, select: COLUMNS });
  const found = new Map(rows.map(({ userId, outsideHours, ...rest }) => [userId, { ...rest, outsideHours: pushOutsideHours.find((o) => o === outsideHours) ?? "HOLD" }] as const));
  return new Map(userIds.map((id) => [id, found.get(id) ?? { ...PUSH_DEFAULT_CHOICES }]));
}

export async function changePushChoices(userId: string, body: unknown): Promise<PushChoices> {
  const change = pushChoicesSchema.parse(body);
  const save = () => prisma.pushPersonChoice.upsert({ where: { userId }, create: { userId, ...change }, update: change, select: { userId: true } });
  await save().catch((error: unknown) => (isUniqueViolation(error) ? save() : Promise.reject(error)));
  return (await pushChoicesOf([userId])).get(userId)!;
}

/** For tests. */
export const forgetPushSwitch = (): void => switches.reset();
