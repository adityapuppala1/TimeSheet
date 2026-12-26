/**
 * Who may do what with the asset register (programme phase 5 D23).
 *
 *   read        hr:view, or a keeper
 *   work        hr:view with hr:manage, or a keeper
 *   configure   a super admin with hr:config (types and settings; the routes check it)
 *   seeCost     hr:view: a keeper neither reads nor writes the purchase cost
 *
 * KEEPERS are people without an HR role, named in the settings, and only while keepersEnabled is on (off by default). They reach the
 * register and nothing else of HR. Somebody without access gets the 404 of an unknown id. The routes have checked that the caller is an
 * active person, so a keeper who left is out at once.
 */
import type { Prisma } from "@prisma/client";
import { canChangeHrSettings, HR_ASSET_ACTION_FROM, HR_ASSET_ACTIONS_WHEN_OFF, hrAssetActions, permissions, type HrAssetAction, type HrAssetStatus } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { getHrAssetSettings, type HrAssetSettings } from "./settings.js";

type Tx = Prisma.TransactionClient;

export const HR_ASSET_ENTITY = "HrAsset";
export const hrAssetNotFound = () => new AppError(404, "This asset was not found.", { code: "HR_ASSET_NOT_FOUND" });
export const hrAssetState = (message = "This is not possible any more. Reload to see where the asset is now.") => new AppError(409, message, { code: "HR_ASSET_STATE" });
export const hrAssetChanged = () => new AppError(409, "Somebody else changed this asset. Reload it, then try again.", { code: "HR_ASSET_CHANGED" });
export const hrAssetHolderInvalid = (message = "Choose an active employee, or a joiner who has accepted.") => new AppError(422, message, { code: "HR_ASSET_HOLDER" });
const forbidden = () => new AppError(403, "You can read the register, but not change it.", { code: "HR_ASSET_FORBIDDEN" });

export interface HrAssetAccess {
  viewer: HrHiringActor;
  settings: HrAssetSettings;
  work: boolean;
  configure: boolean;
  seeCost: boolean;
  keeper: boolean;
  /** The module is on. */
  on: boolean;
}

const isKeeper = (viewer: HrViewer, settings: HrAssetSettings) => settings.keepersEnabled && settings.keeperIds.includes(viewer.id);

/** Whether they may read the register, for a reader who has the settings. */
export const mayReadHrAssets = (viewer: HrViewer, settings: HrAssetSettings): boolean => may(viewer, permissions.HR_VIEW) || isKeeper(viewer, settings);

/** null: no access to the register. */
export async function hrAssetAccessOf(viewer: HrHiringActor): Promise<HrAssetAccess | null> {
  const [settings, on] = await Promise.all([getHrAssetSettings(), isHrmsModuleOn("assets")]);
  const hr = may(viewer, permissions.HR_VIEW);
  const keeper = !hr && isKeeper(viewer, settings);
  if (!hr && !keeper) return null;
  return { viewer, settings, on, keeper, seeCost: hr, work: keeper || may(viewer, permissions.HR_MANAGE), configure: canChangeHrSettings(viewer) };
}

export async function hrAssetReader(viewer: HrHiringActor): Promise<HrAssetAccess> {
  const access = await hrAssetAccessOf(viewer);
  if (!access) throw hrAssetNotFound();
  return access;
}

/** `action` null: anything that is not one of the moves (adding, editing, importing, reminding): needs the module on. */
export async function hrAssetWorker(viewer: HrHiringActor, action: HrAssetAction | null): Promise<HrAssetAccess> {
  const access = await hrAssetReader(viewer);
  if (!access.work) throw forbidden();
  if (!access.on && !(action !== null && HR_ASSET_ACTIONS_WHEN_OFF.includes(action))) await assertHrmsModuleEnabled("assets");
  return access;
}

export function hrAssetCan(access: HrAssetAccess, status: HrAssetStatus): Record<HrAssetAction, boolean> & { remind: boolean } {
  const can = (action: HrAssetAction) => access.work && (access.on || HR_ASSET_ACTIONS_WHEN_OFF.includes(action)) && HR_ASSET_ACTION_FROM[action].includes(status);
  const actions = Object.fromEntries(hrAssetActions.map((a) => [a, can(a)])) as Record<HrAssetAction, boolean>;
  return { ...actions, remind: access.work && access.on && status === "ISSUED" };
}

export type HrAssetRecord = Prisma.HrAssetGetPayload<object>;

/** The asset FOR UPDATE, as the caller saw it. */
export async function lockHrAsset(tx: Tx, id: string, seen: number): Promise<HrAssetRecord> {
  const asset = await holdHrAsset(tx, id);
  if (asset.version !== seen) throw hrAssetChanged();
  return asset;
}
export async function holdHrAsset(tx: Tx, id: string): Promise<HrAssetRecord> {
  await tx.$queryRaw`SELECT id FROM \`HrAsset\` WHERE id = ${id} FOR UPDATE`;
  const asset = await tx.hrAsset.findUnique({ where: { id } });
  if (!asset) throw hrAssetNotFound();
  return asset;
}

export const hrAssetExists = async (id: string) => {
  if ((await prisma.hrAsset.count({ where: { id } })) === 0) throw hrAssetNotFound();
};
