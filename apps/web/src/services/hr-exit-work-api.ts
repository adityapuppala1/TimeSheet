/** Client for phase 8 exits: /hr/exits/work, /hr/exits/:id/work, handover, settings and numbers. */
import type { QueryClient } from "@tanstack/react-query";
import type {
  HrClearanceArea,
  HrClearanceClearInput,
  HrClearanceReopenInput,
  HrExitNumbers,
  HrExitSettingsInput,
  HrExitSettingsView,
  HrExitThemes,
  HrExitWork,
  HrExitWorkFilter,
  HrExitWorkList,
  HrHandoverApplyInput,
  HrHandoverApplyResult,
  HrHandoverDraft,
  HrHandoverDraftInput,
  HrHandoverSaveInput,
  HrHandoverView,
  HrMyLeaving,
  HrOrgPerson
} from "@timesheet/shared";
import { saveBlob, readBlobRefusal } from "../lib/download";
import { runInBackground } from "../lib/run-in-background";
import { api } from "./api";

/** Under ["hr","exits"], so the exit module's own refreshes reach these too. */
export const HR_EXIT_WORK_KEY = ["hr", "exits", "work"] as const;
export const hrExitWorkKey = (exitId: string) => [...HR_EXIT_WORK_KEY, "one", exitId] as const;
export const hrHandoverKey = (exitId: string) => [...HR_EXIT_WORK_KEY, "handover", exitId] as const;
export const HR_EXIT_SETTINGS_KEY = ["hr", "exit-settings"] as const;
export const HR_MY_LEAVING_KEY = [...HR_EXIT_WORK_KEY, "me"] as const;
export const HR_EXIT_MINE_KEY = [...HR_EXIT_WORK_KEY, "mine-count"] as const;

const base = "/hr/exits";
const one = (exitId: string) => `${base}/${encodeURIComponent(exitId)}`;
const clearance = (exitId: string, area: HrClearanceArea) => `${one(exitId)}/clearance/${area}`;

export function refreshExitWork(qc: QueryClient): void {
  runInBackground(qc.invalidateQueries({ queryKey: ["hr", "exits"] }));
}

export const hrExitWorkApi = {
  list: async (filter: HrExitWorkFilter, page: number) => (await api.get<HrExitWorkList>(`${base}/work`, { params: { filter, page } })).data,
  work: async (exitId: string) => (await api.get<HrExitWork>(`${one(exitId)}/work`)).data,
  startClearance: async (exitId: string, seen: number) => (await api.post<HrExitWork>(`${one(exitId)}/clearance`, { seen })).data,
  clear: async (exitId: string, area: HrClearanceArea, body: HrClearanceClearInput) => (await api.post<HrExitWork>(`${clearance(exitId, area)}/clear`, body)).data,
  reopen: async (exitId: string, area: HrClearanceArea, body: HrClearanceReopenInput) => (await api.post<HrExitWork>(`${clearance(exitId, area)}/reopen`, body)).data,
  remind: async (exitId: string, area: HrClearanceArea, seen: number) => (await api.post<HrExitWork>(`${clearance(exitId, area)}/remind`, { seen })).data,
  setPaid: async (exitId: string, seen: number, paidOn: string | null) => (await api.put<HrExitWork>(`${one(exitId)}/settlement-paid`, { seen, paidOn })).data,

  handover: async (exitId: string) => (await api.get<HrHandoverView>(`${one(exitId)}/handover`)).data,
  saveHandover: async (exitId: string, body: HrHandoverSaveInput) => (await api.put<HrHandoverView>(`${one(exitId)}/handover`, body)).data,
  people: async (exitId: string, q: string) => (await api.get<{ items: HrOrgPerson[] }>(`${one(exitId)}/handover/people`, { params: { q } })).data.items,
  apply: async (exitId: string, body: HrHandoverApplyInput) => (await api.post<HrHandoverApplyResult>(`${one(exitId)}/handover/apply`, body)).data,
  draft: async (exitId: string, body: HrHandoverDraftInput) => (await api.post<HrHandoverDraft>(`${one(exitId)}/handover/draft`, body)).data,

  myLeaving: async () => (await api.get<HrMyLeaving | null>(`${base}/me/leaving`)).data,

  settings: async () => (await api.get<HrExitSettingsView>(`${base}/settings`)).data,
  saveSettings: async (body: HrExitSettingsInput) => (await api.put<HrExitSettingsView>(`${base}/settings`, body)).data,

  numbers: async (to: string | null) => (await api.get<HrExitNumbers>(`${base}/numbers`, { params: to ? { to } : {} })).data,
  numbersCsv: async (to: string) => {
    try {
      const res = await api.get<Blob>(`${base}/numbers.csv`, { params: { to }, responseType: "blob" });
      saveBlob(res.data, `exit-numbers-${to}.csv`);
    } catch (e) {
      throw await readBlobRefusal(e);
    }
  },
  themes: async (to: string) => (await api.post<HrExitThemes>(`${base}/themes`, { to })).data
};
