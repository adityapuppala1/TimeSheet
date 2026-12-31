/** The server's side of "Sign in with fingerprint or face": packages/shared/src/device-keys.ts says what it answers. The phone's side is lib/phone-key.ts. */
import type { DeviceKeyKind, DeviceKeyOptions, DeviceKeySettings, DeviceKeysView, DeviceKeyView } from "@timesheet/shared";
import { api, type LoginResponse } from "./api";

interface Signed {
  keyId: string;
  challenge: string;
  signature: string;
}

/** `token`: of a sign-in that the sign-in page has not entered yet, because storing it leads into the app at once (RedirectIfAuthenticated). */
const as = (token?: string) => (token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);

export const deviceKeysApi = {
  list: async (token?: string) => (await api.get<DeviceKeysView>("/auth/device-keys", as(token))).data,
  addOptions: async (password: string, code?: string, token?: string) => (await api.post<DeviceKeyOptions>("/auth/device-keys/options", { password, ...(code ? { code } : {}) }, as(token))).data,
  add: async (key: Signed & { kind: DeviceKeyKind; publicKey: string; name: string }, token?: string) => (await api.post<DeviceKeyView>("/auth/device-keys", key, as(token))).data,
  remove: async (id: string) => {
    await api.delete(`/auth/device-keys/${id}`);
  },
  signInOptions: async (keyId: string) => (await api.post<DeviceKeyOptions>("/auth/login/device-key/options", { keyId })).data,
  signIn: async (signed: Signed & { rememberMe: boolean }) => (await api.post<LoginResponse>("/auth/login/device-key", signed)).data,
  settings: async () => (await api.get<DeviceKeySettings>("/auth/device-keys/settings")).data,
  saveSettings: async (settings: DeviceKeySettings) => (await api.put<DeviceKeySettings>("/auth/device-keys/settings", settings)).data
};
