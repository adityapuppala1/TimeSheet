/** Push notifications on a device: /api/push (docs/API.md). */
import type { PushCheckAnswer, PushChoices, PushChoicesInput, PushDeviceInput, PushSettingsInput, PushSettingsView, PushView } from "@timesheet/shared";
import { api } from "./api";

export const PUSH_KEY = ["push"] as const;
export const PUSH_SETTINGS_KEY = ["push", "settings"] as const;

export const pushApi = {
  view: async () => (await api.get<PushView>("/push")).data,
  add: async (device: PushDeviceInput) => (await api.post<{ id: string }>("/push/devices", device)).data,
  check: async (endpoint: string) => (await api.post<PushCheckAnswer>("/push/devices/check", { endpoint })).data,
  remove: async (id: string) => {
    await api.delete(`/push/devices/${id}`);
  },
  test: async (id: string) => {
    await api.post(`/push/devices/${id}/test`);
  },
  saveChoices: async (body: PushChoicesInput) => (await api.put<PushChoices>("/push/choices", body)).data,
  settings: async () => (await api.get<PushSettingsView>("/push/settings")).data,
  saveSettings: async (change: PushSettingsInput) => (await api.put<PushSettingsView>("/push/settings", change)).data,
  /** The page a push leads to, and marks the notification as read. */
  openNotification: async (id: string) => (await api.post<{ link: string | null }>(`/notifications/${id}/open`)).data
};
