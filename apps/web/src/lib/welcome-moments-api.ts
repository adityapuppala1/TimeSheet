/** The designs of holidays on the phone Home, for Settings: /api/attendance/admin/welcome-moments. */
import type { HolidayRecipe, HolidayWelcomeCard, WelcomeMomentsAdmin } from "@timesheet/shared";
import { api } from "../services/api";

export const WELCOME_MOMENTS_KEY = ["attendance-admin", "welcome-moments"] as const;

const BASE = "/attendance/admin/welcome-moments";
const at = (key: string, more = "") => `${BASE}/${encodeURIComponent(key)}${more}`;
const card = async (call: Promise<{ data: HolidayWelcomeCard }>) => (await call).data;

export const welcomeMomentsApi = {
  list: async () => (await api.get<WelcomeMomentsAdmin>(BASE)).data,
  change: (key: string, change: { enabled?: boolean; recipe?: HolidayRecipe }) => card(api.put(at(key), change)),
  putBack: (key: string) => card(api.post(at(key, "/built-in"))),
  createWithAi: (key: string, wish?: string) => card(api.post(at(key, "/ai"), wish ? { wish } : {})),
  createMissing: async () => (await api.post<{ started: number; left: number }>(`${BASE}/ai-missing`)).data,
  useDraft: (key: string, updatedAt: string | null) => card(api.post(at(key, "/draft/use"), { updatedAt })),
  dropDraft: (key: string) => card(api.delete(at(key, "/draft")))
};
