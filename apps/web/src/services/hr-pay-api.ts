/**
 * Client for phase 8 pay records: /hr/pay/*. Amounts leave the server on a few routes only and are kept out of the
 * cache: every query that holds them uses PAY_QUERY, so it is dropped on leaving. No pay in a URL.
 */
import type {
  HrMyPay,
  HrPayAccess,
  HrPayBulkInput,
  HrPayBulkSaved,
  HrPayChangeInput,
  HrPayLineFilter,
  HrPayLineSaved,
  HrPayListFilter,
  HrPayLoadInput,
  HrPayLoadResult,
  HrPayPeople,
  HrPayProposalInput,
  HrPayRemoveInput,
  HrPayRoundCreateInput,
  HrPayRoundLines,
  HrPayRoundList,
  HrPayRoundSaveInput,
  HrPayRoundStatus,
  HrPayRoundSubmitInput,
  HrPayRoundView,
  HrPayExportCheck,
  HrPaySettingsInput,
  HrPaySettingsView,
  HrPersonPay
} from "@timesheet/shared";
import { readBlobRefusal, saveBlob } from "../lib/download";
import { api } from "./api";

export const HR_PAY_KEY = ["hr", "pay"] as const;
export const HR_PAY_ACCESS_KEY = ["hr", "pay-access"] as const;
export const HR_PAY_SETTINGS_KEY = ["hr", "pay-settings"] as const;
/** For every query that holds an amount. */
export const PAY_QUERY = { gcTime: 0, staleTime: 0, retry: false, refetchOnWindowFocus: false } as const;

const base = "/hr/pay";
const person = (userId: string) => `${base}/people/${encodeURIComponent(userId)}`;
const round = (id: string) => `${base}/rounds/${encodeURIComponent(id)}`;
const line = (id: string, lineId: string) => `${round(id)}/lines/${encodeURIComponent(lineId)}`;

export const hrPayApi = {
  access: async () => (await api.get<HrPayAccess>(`${base}/access`)).data,
  mine: async () => (await api.get<HrMyPay>(`${base}/me`)).data,
  settings: async () => (await api.get<HrPaySettingsView>(`${base}/settings`)).data,
  saveSettings: async (body: HrPaySettingsInput) => (await api.put<HrPaySettingsView>(`${base}/settings`, body)).data,

  people: async (params: { filter: HrPayListFilter; q?: string; departmentId?: string; page: number }) => (await api.get<HrPayPeople>(`${base}/people`, { params })).data,
  person: async (userId: string) => (await api.get<HrPersonPay>(person(userId))).data,
  change: async (userId: string, body: HrPayChangeInput) => (await api.post<HrPersonPay>(`${person(userId)}/changes`, body)).data,
  remove: async (userId: string, body: HrPayRemoveInput) => (await api.post<HrPersonPay>(`${person(userId)}/removals`, body)).data,

  rounds: async (params: { status?: HrPayRoundStatus; page: number }) => (await api.get<HrPayRoundList>(`${base}/rounds`, { params })).data,
  createRound: async (body: HrPayRoundCreateInput) => (await api.post<HrPayRoundView>(`${base}/rounds`, body)).data,
  round: async (id: string) => (await api.get<HrPayRoundView>(round(id))).data,
  lines: async (id: string, params: { filter: HrPayLineFilter; q?: string; page: number }) => (await api.get<HrPayRoundLines>(`${round(id)}/lines`, { params })).data,
  saveRound: async (id: string, body: HrPayRoundSaveInput) => (await api.put<HrPayRoundView>(round(id), body)).data,
  ask: async (id: string, seen: number) => (await api.post<HrPayRoundView>(`${round(id)}/ask`, { seen })).data,
  cancel: async (id: string, seen: number) => (await api.post<HrPayRoundView>(`${round(id)}/cancel`, { seen })).data,
  submit: async (id: string, body: HrPayRoundSubmitInput) => (await api.post<HrPayRoundView>(`${round(id)}/submit`, body)).data,
  load: async (id: string, body: HrPayLoadInput) => (await api.post<HrPayLoadResult>(`${round(id)}/load`, body)).data,
  saveLine: async (id: string, lineId: string, body: HrPayProposalInput) => (await api.put<HrPayLineSaved>(line(id, lineId), body)).data,
  saveLines: async (id: string, body: HrPayBulkInput) => (await api.post<HrPayBulkSaved>(`${round(id)}/lines/bulk`, body)).data,
  refreshLine: async (id: string, lineId: string, seen: number) => (await api.post<HrPayLineSaved>(`${line(id, lineId)}/refresh`, { seen })).data,
  exportLines: async (id: string) => {
    try {
      const res = await api.get<Blob>(`${round(id)}/lines.csv`, { responseType: "blob" });
      saveBlob(res.data, "pay-review.csv");
    } catch (e) {
      throw await readBlobRefusal(e);
    }
  },
  exportCheck: async (month: string) => (await api.get<HrPayExportCheck>(`${base}/export-check`, { params: { month } })).data
};
