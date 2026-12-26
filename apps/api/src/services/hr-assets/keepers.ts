/** Whether somebody runs the asset register without an HR role (programme phase 5 D23). A leaf: the menu and the checklists ask it too. */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";

export const HR_ASSET_SETTINGS_ID = "default";

/** False while the setting is off, or was never saved. */
export async function isHrAssetKeeper(viewer: { id: string }, db: Prisma.TransactionClient = prisma): Promise<boolean> {
  const row = await db.hrAssetSettings.findUnique({ where: { id: HR_ASSET_SETTINGS_ID }, select: { keepersEnabled: true, keeperIds: true } });
  return row !== null && row.keepersEnabled && (row.keeperIds as string[]).includes(viewer.id);
}
