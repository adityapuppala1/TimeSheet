/**
 * Asset settings (programme phase 5 D22 to D27): one versioned row, the contract's defaults while it does not exist, and the types.
 * LOCKS: the settings row and a type row are taken alone, before any asset.
 */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import {
  HR_DEFAULT_ASSET_SETTINGS,
  hrAssetSettingsInputSchema,
  hrAssetTypeArchiveSchema,
  hrAssetTypeSchema,
  hrOrgTextKey,
  type HrAssetSettingsInput,
  type HrAssetSettingsView,
  type HrAssetTypeView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { assertHrOrgPeople, hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { HR_ASSET_SETTINGS_ID } from "./keepers.js";

type Tx = Prisma.TransactionClient;
export type HrAssetSettings = HrAssetSettingsInput & { keepersEnabled: boolean };

const TYPE_ENTITY = "HrAssetType";

const changedMeanwhile = () => new AppError(409, "Somebody else changed these settings. Load the latest, then make your change again.", { code: "HR_ASSET_CHANGED" });
export const hrAssetInvalid = (message: string) => new AppError(422, message, { code: "HR_ASSET_INVALID" });
const typeNotFound = () => new AppError(404, "This type was not found.", { code: "HR_ASSET_NOT_FOUND" });
const nameTaken = () => new AppError(409, "There is a type with this name already. Choose another name.", { code: "HR_ASSET_TYPE_IN_USE" });

/** As stored: only saveHrAssetSettings writes the row, through the shared schema. */
export async function getHrAssetSettings(db: Tx = prisma): Promise<HrAssetSettings> {
  const row = await db.hrAssetSettings.findUnique({ where: { id: HR_ASSET_SETTINGS_ID } });
  if (!row) return { ...HR_DEFAULT_ASSET_SETTINGS, keepersEnabled: false };
  return {
    version: row.version,
    keepersEnabled: row.keepersEnabled,
    keeperIds: row.keeperIds as string[],
    confirmText: row.confirmText,
    warrantyDays: row.warrantyDays,
    currency: row.currency as HrAssetSettingsInput["currency"],
    packs: row.packs as HrAssetSettingsInput["packs"]
  };
}

async function typeViews(db: Tx): Promise<HrAssetTypeView[]> {
  const [types, counts] = await Promise.all([db.hrAssetType.findMany({ orderBy: { name: "asc" } }), db.hrAsset.groupBy({ by: ["typeId", "status"], _count: { _all: true } })]);
  return types.map((t) => {
    const own = counts.filter((c) => c.typeId === t.id);
    return {
      id: t.id,
      name: t.name,
      prefix: t.prefix,
      needsSerial: t.needsSerial,
      archived: t.archivedAt !== null,
      assets: own.reduce((sum, c) => sum + c._count._all, 0),
      inStock: own.find((c) => c.status === "IN_STOCK")?._count._all ?? 0
    };
  });
}

export async function getHrAssetSettingsView(): Promise<HrAssetSettingsView> {
  const settings = await getHrAssetSettings();
  const [types, designations, people] = await Promise.all([
    typeViews(prisma),
    prisma.hrDesignation.findMany({ where: { archivedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    loadHrOrgPeople(prisma, settings.keeperIds)
  ]);
  return { ...settings, types, designations, keepers: settings.keeperIds.flatMap((id) => hrOrgPersonOf(people, id) ?? []) };
}

const SETTING_KEYS = ["keepersEnabled", "keeperIds", "confirmText", "warrantyDays", "currency", "packs"] as const;

/** A pack names designations and types that exist. One that was stored already may stay, though it was archived since. */
async function assertPacks(tx: Tx, input: HrAssetSettings, current: HrAssetSettings): Promise<void> {
  const known = { designations: new Set(current.packs.map((p) => p.designationId)), types: new Set(current.packs.flatMap((p) => p.typeIds)) };
  const designations = [...new Set(input.packs.flatMap((p) => (p.designationId === null || known.designations.has(p.designationId) ? [] : [p.designationId])))];
  const types = [...new Set(input.packs.flatMap((p) => p.typeIds.filter((t) => !known.types.has(t))))];
  const [d, t] = await Promise.all([
    tx.hrDesignation.findMany({ where: { id: { in: designations }, archivedAt: null }, select: { id: true } }),
    tx.hrAssetType.findMany({ where: { id: { in: types }, archivedAt: null }, select: { id: true } })
  ]);
  if (d.length !== designations.length) throw hrAssetInvalid("Choose a designation from the list.");
  if (t.length !== types.length) throw hrAssetInvalid("Choose types from the list.");
}

export async function saveHrAssetSettings(actor: HrHiringActor, body: unknown): Promise<HrAssetSettingsView> {
  const sent = hrAssetSettingsInputSchema.parse(body);
  await assertHrmsModuleEnabled("assets");
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrAssetSettings\` WHERE id = ${HR_ASSET_SETTINGS_ID} FOR UPDATE`;
    const current = await getHrAssetSettings(tx);
    if (current.version !== sent.version) throw changedMeanwhile();
    const input: HrAssetSettings = { ...sent, keepersEnabled: sent.keepersEnabled ?? current.keepersEnabled };
    // By value: MySQL 8 gives a JSON column back with its keys in another order.
    const changed = SETTING_KEYS.filter((k) => !isDeepStrictEqual(input[k], current[k]));
    if (changed.length === 0) return;
    // Only newly named people: a keeper who has left stays shown until HR replaces them, and has no access meanwhile.
    await assertHrOrgPeople(tx, input.keeperIds.filter((id) => !current.keeperIds.includes(id)));
    await assertPacks(tx, input, current);
    const data = { ...input, version: current.version + 1, updatedById: actor.id };
    // The first save of two at once wins the primary key; the other is told that the settings changed.
    if (current.version === 0) await tx.hrAssetSettings.create({ data: { id: HR_ASSET_SETTINGS_ID, ...data }, select: { id: true } });
    else await tx.hrAssetSettings.update({ where: { id: HR_ASSET_SETTINGS_ID }, data, select: { id: true } });
    // Who may work on the register is access: the audit names the keepers by id.
    await auditTx(tx, actor.id, "hr.asset_settings_updated", "HrAssetSettings", HR_ASSET_SETTINGS_ID, { version: data.version, changed, keeperIds: data.keeperIds }, ipOf(actor));
  }, changedMeanwhile);
  return getHrAssetSettingsView();
}

/** `id` null: a new one. */
export async function saveHrAssetType(actor: HrHiringActor, id: string | null, body: unknown): Promise<HrAssetSettingsView> {
  const input = hrAssetTypeSchema.parse(body);
  await assertHrmsModuleEnabled("assets");
  await hrOrgTransaction(async (tx) => {
    const typeId = id ?? randomUUID();
    if (id === null) await tx.hrAssetType.create({ data: { id: typeId, ...input, createdById: actor.id }, select: { id: true } });
    else {
      await tx.$queryRaw`SELECT id FROM \`HrAssetType\` WHERE id = ${id} FOR UPDATE`;
      const { count } = await tx.hrAssetType.updateMany({ where: { id }, data: { ...input, updatedById: actor.id } });
      if (count === 0) throw typeNotFound();
    }
    await auditTx(tx, actor.id, id === null ? "hr.asset_type_added" : "hr.asset_type_updated", TYPE_ENTITY, typeId, { typeId, code: input.prefix }, ipOf(actor));
  }, nameTaken);
  return getHrAssetSettingsView();
}

/** An archived type takes no new assets; what exists stays as it is. */
export async function archiveHrAssetType(actor: HrHiringActor, id: string, body: unknown): Promise<HrAssetSettingsView> {
  const { archived } = hrAssetTypeArchiveSchema.parse(body);
  await assertHrmsModuleEnabled("assets");
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrAssetType\` WHERE id = ${id} FOR UPDATE`;
    const type = await tx.hrAssetType.findUnique({ where: { id }, select: { archivedAt: true } });
    if (!type) throw typeNotFound();
    if ((type.archivedAt !== null) === archived) return;
    await tx.hrAssetType.update({ where: { id }, data: { archivedAt: archived ? new Date() : null, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, archived ? "hr.asset_type_archived" : "hr.asset_type_restored", TYPE_ENTITY, id, { typeId: id }, ipOf(actor));
  });
  return getHrAssetSettingsView();
}

/* ---------- Packs (D27) ---------- */

/** What somebody with this designation text gets: their designation's line, else the line for everybody. Archived types are left out. */
export async function hrAssetPackOf(db: Tx, settings: Pick<HrAssetSettings, "packs">, designation: string | null): Promise<Array<{ id: string; name: string }>> {
  if (settings.packs.length === 0) return [];
  const textKey = hrOrgTextKey(designation);
  const target = textKey === "" ? null : await db.hrOrgText.findFirst({ where: { kind: "DESIGNATION", textKey }, select: { targetId: true } });
  const line = settings.packs.find((p) => p.designationId !== null && p.designationId === target?.targetId) ?? settings.packs.find((p) => p.designationId === null);
  if (!line) return [];
  const types = await db.hrAssetType.findMany({ where: { id: { in: line.typeIds }, archivedAt: null }, select: { id: true, name: true } });
  return line.typeIds.flatMap((id) => types.find((t) => t.id === id) ?? []);
}
