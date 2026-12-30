/** The workspace's setting for the phone design: on or off, the look people start with, and whether it holds for everybody. */
import { DEFAULT_PHONE_LOOK, PHONE_DESIGN_OFF, isPhoneLook, phoneDesignSchema, type PhoneDesign } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { isUniqueViolation } from "../utils/unique-index.js";
import { audit } from "./audit.service.js";

const ID = "global";

export async function readPhoneDesign(): Promise<PhoneDesign> {
  const row = await prisma.phoneDesignSettings.findUnique({ where: { id: ID }, select: { enabled: true, look: true, fixed: true } });
  if (!row) return { ...PHONE_DESIGN_OFF };
  return { enabled: row.enabled, look: isPhoneLook(row.look) ? row.look : DEFAULT_PHONE_LOOK, fixed: row.fixed };
}

export async function savePhoneDesign(actor: { id: string; ip?: string }, body: unknown): Promise<PhoneDesign> {
  const design = phoneDesignSchema.parse(body);
  const save = () => prisma.phoneDesignSettings.upsert({ where: { id: ID }, create: { id: ID, ...design, updatedById: actor.id }, update: { ...design, updatedById: actor.id }, select: { id: true } });
  // Two at once on a new workspace: the second one finds the row of the first.
  await save().catch((error: unknown) => (isUniqueViolation(error) ? save() : Promise.reject(error)));
  await audit(actor.id, "workspace.phone_design_updated", "PhoneDesignSettings", ID, design, { ipAddress: actor.ip });
  return design;
}
