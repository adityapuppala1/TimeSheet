/** "Roles & access": GET, preview and PUT /api/settings/role-access (docs/API.md). Super admins only. */
import type { RoleAccessPreview, RoleAccessView, RoleModuleDenies, RoleName } from "@timesheet/shared";
import { api } from "./api";

export const ROLE_ACCESS_KEY = ["settings", "role-access"] as const;

export const roleAccessApi = {
  get: async () => (await api.get<RoleAccessView>("/settings/role-access")).data,
  /** Saves nothing: what the draft would do, for every role it changes and for `role`. */
  preview: async (denies: RoleModuleDenies, role?: RoleName) => (await api.post<RoleAccessPreview>("/settings/role-access/preview", { denies, role })).data,
  /** `version` is the one the draft was made from. 409 ROLE_ACCESS_CHANGED when somebody saved since. */
  save: async (denies: RoleModuleDenies, version: string) => (await api.put<RoleAccessView>("/settings/role-access", { denies, version })).data
};
