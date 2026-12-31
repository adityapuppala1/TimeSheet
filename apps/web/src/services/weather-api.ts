/** The weather on the phone Home: /api/weather (docs/API.md). */
import type { OfficeWeather, WeatherPlace, WeatherSettings, WeatherSettingsView } from "@timesheet/shared";
import { api } from "./api";

/** 204: nothing to show. */
const orNull = ({ status, data }: { status: number; data: OfficeWeather | "" }): OfficeWeather | null => (status === 204 || !data ? null : data);

export const weatherApi = {
  office: async () => orNull(await api.post<OfficeWeather | "">("/weather", {})),
  /** `place` is rounded already (components/phone/weather/place.ts). In the body, so that it is in no address and no access log. */
  at: async ({ latitude, longitude }: WeatherPlace) => orNull(await api.post<OfficeWeather | "">("/weather", { latitude, longitude })),
  settings: async () => (await api.get<WeatherSettingsView>("/weather/settings")).data,
  saveSettings: async (settings: WeatherSettings) => (await api.put<WeatherSettingsView>("/weather/settings", settings)).data
};
