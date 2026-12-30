/** Buddy Chat: GET and PUT /api/buddy/settings, POST /api/buddy/settings/approvers and GET /api/buddy/dashboard (super admins) and GET /api/buddy/status (docs/API.md). */
import type { BuddyDashboard, BuddyDashboardDays, BuddySettingsSave, BuddySettingsView, BuddyStatus } from "@timesheet/shared";
import type { AxiosRequestConfig } from "axios";
import { api } from "./api";

export const BUDDY_SETTINGS_KEY = ["buddy", "settings"] as const;
export const BUDDY_DASHBOARD_KEY = ["buddy", "dashboard"] as const;
export const BUDDY_STATUS_KEY = ["buddy", "status"] as const;

export const buddyApi = {
  status: async () => (await api.get<BuddyStatus>("/buddy/status")).data,
  settings: async () => (await api.get<BuddySettingsView>("/buddy/settings")).data,
  dashboard: async (days: BuddyDashboardDays) => (await api.get<BuddyDashboard>("/buddy/dashboard", { params: { days } })).data,
  /** The whole form, with the version it was read with. 409 BUDDY_SETTINGS_CHANGED when somebody saved since. */
  save: async (body: BuddySettingsSave) => (await api.put<BuddySettingsView>("/buddy/settings", body)).data,
  /** About the open proposal of approvers, with the hash of what was read. `_retry`: never sent a second time by itself, not even after a 401. */
  decideApprovers: async (body: { decision: "CONFIRMED" | "REFUSED"; hash: string }) => (await api.post<BuddySettingsView>("/buddy/settings/approvers", body, { _retry: true } as AxiosRequestConfig)).data
};
