/** Client for HRMS programme phase 5, Assets: /hr/assets/*. Contract: packages/shared/src/hrms-assets.ts. */
import type {
  HrAssetAction,
  HrAssetCreateInput,
  HrAssetIssueInput,
  HrAssetImportInput,
  HrAssetImportResult,
  HrAssetList,
  HrAssetListView,
  HrAssetMoveInput,
  HrAssetReserveInput,
  HrAssetReturnInput,
  HrAssetSettingsInput,
  HrAssetSettingsView,
  HrAssetTypeInput,
  HrAssetUpdateInput,
  HrAssetView,
  HrMyAssets,
  HrPersonAssets
} from "@timesheet/shared";
import { api } from "./api";

export const HR_ASSETS_KEY = ["hr", "assets"] as const;
export const HR_ASSET_SETTINGS_KEY = ["hr", "asset-settings"] as const;

const root = "/hr/assets";
const asset = (id: string) => `${root}/${encodeURIComponent(id)}`;

export interface AssetFilters {
  view: HrAssetListView;
  typeId?: string;
  siteId?: string;
  q?: string;
}

export interface AssetHolderChoice {
  userId: string | null;
  preJoinerId: string | null;
  name: string;
  detail: string;
}

export const hrAssetsApi = {
  list: async (params: AssetFilters & { page: number }) => (await api.get<HrAssetList>(root, { params })).data,
  exportCsv: async (params: AssetFilters) => (await api.get<Blob>(`${root}/export.csv`, { params, responseType: "blob" })).data,
  settings: async () => (await api.get<HrAssetSettingsView>(`${root}/settings`)).data,
  saveSettings: async (input: HrAssetSettingsInput) => (await api.put<HrAssetSettingsView>(`${root}/settings`, input)).data,
  addType: async (input: HrAssetTypeInput) => (await api.post<HrAssetSettingsView>(`${root}/types`, input)).data,
  updateType: async (id: string, input: HrAssetTypeInput) => (await api.put<HrAssetSettingsView>(`${root}/types/${encodeURIComponent(id)}`, input)).data,
  archiveType: async (id: string, archived: boolean) => (await api.post<HrAssetSettingsView>(`${root}/types/${encodeURIComponent(id)}/archive`, { archived })).data,

  create: async (input: HrAssetCreateInput) => (await api.post<HrAssetView>(root, input)).data,
  import: async (input: HrAssetImportInput) => (await api.post<HrAssetImportResult>(`${root}/import`, input)).data,
  get: async (id: string) => (await api.get<HrAssetView>(asset(id))).data,
  update: async (id: string, input: HrAssetUpdateInput) => (await api.put<HrAssetView>(asset(id), input)).data,
  remove: async (id: string, seen: number) => {
    await api.delete(asset(id), { data: { seen } });
  },
  reserve: async (id: string, input: HrAssetReserveInput) => (await api.post<HrAssetView>(`${asset(id)}/reserve`, input)).data,
  issue: async (id: string, input: HrAssetIssueInput) => (await api.post<HrAssetView>(`${asset(id)}/issue`, input)).data,
  takeBack: async (id: string, input: HrAssetReturnInput) => (await api.post<HrAssetView>(`${asset(id)}/return`, input)).data,
  move: async (id: string, action: Extract<HrAssetAction, "release" | "repair" | "restock" | "lose" | "retire">, input: HrAssetMoveInput) => (await api.post<HrAssetView>(`${asset(id)}/${action}`, input)).data,
  remind: async (id: string) => (await api.post<HrAssetView>(`${asset(id)}/remind`, {})).data,

  holders: async (q: string) => (await api.get<{ items: AssetHolderChoice[] }>(`${root}/holders`, { params: { q } })).data.items,
  forPerson: async (userId: string) => (await api.get<HrPersonAssets>(`${root}/people/${encodeURIComponent(userId)}`)).data,
  forJoiner: async (id: string) => (await api.get<HrPersonAssets>(`${root}/joiners/${encodeURIComponent(id)}`)).data,
  mine: async () => (await api.get<HrMyAssets>(`${root}/mine`)).data,
  confirm: async (issueId: string, input: { ok: boolean; note: string }) => (await api.post<HrMyAssets>(`${root}/mine/${encodeURIComponent(issueId)}/confirm`, input)).data
};
