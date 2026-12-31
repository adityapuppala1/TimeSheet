/**
 * WHAT: the shared contract of the weather on the phone Home (server: services/weather/, screens: components/phone/weather/).
 *
 * WHOSE POSITION: the phone's, when the person chose that and tapped to allow it, else that of their work site or of the office. A phone's
 * position is rounded on the phone, again on the server, and kept nowhere but in the memory of both.
 */
import { z } from "zod";

export const WEATHER_CODES = ["clear", "cloud", "rain", "fog", "heat", "snow", "storm"] as const;
export type WeatherCode = (typeof WEATHER_CODES)[number];

/** Only what the forecast really says, and only what helps. The words are the screen's own (components/phone/weather/words.ts). */
export type WeatherNote =
  /** `at`: when the person's shift ends. */
  | { kind: "RAIN_AT_END" | "SNOW_AT_END"; at: string }
  /** `at`: when the heat ends. */
  | { kind: "HEAT"; at: string }
  /** `at`: when it begins. */
  | { kind: "STORM"; at: string };

export interface OfficeWeather {
  code: WeatherCode;
  /** Degrees Celsius, whole. */
  temperature: number;
  /** The sun is down there. */
  night: boolean;
  note?: WeatherNote;
  /** The hour of the forecast this is, as an ISO time. */
  at: string;
}

export interface WeatherPlace {
  latitude: number;
  longitude: number;
}

/** About 11 km. */
export const PHONE_PLACE_DECIMALS = 1;
/** About 1 km. */
export const OFFICE_PLACE_DECIMALS = 2;

/** null: no position on this earth. */
export function roundPlace(latitude: unknown, longitude: unknown, decimals: number): WeatherPlace | null {
  if (typeof latitude !== "number" || typeof longitude !== "number" || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  // + 0 turns -0 into 0, so that one place has one name.
  const round = (value: number) => Number(value.toFixed(decimals)) + 0;
  return { latitude: round(latitude), longitude: round(longitude) };
}

export const weatherSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  /** For people without a work site of their own. */
  office: z.strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).nullable()
});
export type WeatherSettings = z.infer<typeof weatherSettingsSchema>;

export interface WeatherSettingsView extends WeatherSettings {
  server: { ready: boolean; problem: string | null };
  /** The work sites that are switched on, to take the office's position from. */
  sites: (WeatherPlace & { id: string; name: string })[];
}

/** Whom the data belongs to. Their licence wants this beside the weather. */
export const WEATHER_CREDIT = { text: "Data from MET Norway", url: "https://www.met.no/en" } as const;
