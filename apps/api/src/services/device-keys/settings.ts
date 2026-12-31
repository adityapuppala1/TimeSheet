/** The workspace's switch, and whether it takes such keys at all. Off, or single sign-on only: every key waits, and none is deleted. */
import { DEVICE_KEY_CODES, deviceKeySettingsSchema, type DeviceKeySettings } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { audit } from "../audit.service.js";
import { passwordSignInRefused } from "../password-sign-in.js";

const ID = "global";

/** No row: on. Nobody has a key until they add one. */
export async function readDeviceKeySettings(db: Pick<Prisma.TransactionClient, "deviceKeySettings"> = prisma): Promise<DeviceKeySettings> {
  const row = await db.deviceKeySettings.findUnique({ where: { id: ID }, select: { enabled: true } });
  return { enabled: row?.enabled !== false };
}

export async function saveDeviceKeySettings(actor: { id: string; ip?: string }, body: unknown): Promise<DeviceKeySettings> {
  const { enabled } = deviceKeySettingsSchema.parse(body);
  const row = { enabled, updatedById: actor.id };
  const save = () => prisma.deviceKeySettings.upsert({ where: { id: ID }, create: { id: ID, ...row }, update: row, select: { id: true } });
  // Two at once on a new workspace: the second one finds the row of the first.
  await save().catch((error: unknown) => (isUniqueViolation(error) ? save() : Promise.reject(error)));
  await audit(actor.id, "workspace.device_keys_updated", "DeviceKeySettings", ID, { enabled }, { ipAddress: actor.ip });
  return { enabled };
}

export const switchedOff = () => new AppError(403, "Signing in with fingerprint or face is switched off for this workspace. Use your password.", { code: DEVICE_KEY_CODES.OFF });

/** What stands against such keys in the whole workspace. */
export async function workspaceRefusal(orgId: string): Promise<AppError | null> {
  if (await passwordSignInRefused(orgId)) {
    return new AppError(403, "This workspace signs in through single sign-on only, so fingerprint or face can't be used here. Use your organization's sign-in button.", { code: DEVICE_KEY_CODES.SSO_ONLY });
  }
  return (await readDeviceKeySettings()).enabled ? null : switchedOff();
}
export async function assertWorkspaceTakesKeys(orgId: string): Promise<void> {
  const refusal = await workspaceRefusal(orgId);
  if (refusal) throw refusal;
}
