/** The weather on Home: /api/weather (docs/API.md). */
import type { LocalWeather, WeatherPlace, WeatherSettings } from "@timesheet/shared";
import { api } from "./api";

/** 204: nothing to show. Nor is an answer without coordinates: an older server's, which can be the weather at the office. */
const orNull = ({ status, data }: { status: number; data: LocalWeather | "" }): LocalWeather | null => (status === 204 || !data || !data.coordinates ? null : data);

export const weatherApi = {
  /** Without a position: the server looks up a rough place from the internet address. */
  rough: async () => orNull(await api.post<LocalWeather | "">("/weather", {})),
  /** `place` is rounded already (components/phone/weather/place.ts). In the body, so that it is in no address and no access log. */
  at: async ({ latitude, longitude }: WeatherPlace) => orNull(await api.post<LocalWeather | "">("/weather", { latitude, longitude })),
  settings: async () => (await api.get<WeatherSettings>("/weather/settings")).data,
  saveSettings: async (settings: WeatherSettings) => (await api.put<WeatherSettings>("/weather/settings", settings)).data
};
