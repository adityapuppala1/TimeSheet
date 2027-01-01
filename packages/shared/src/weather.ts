/**
 * WHAT: the shared contract of the weather on the phone Home (server: services/weather/, screens: components/phone/weather/).
 *
 * WHOSE POSITION: the person's own, now: their browser's or phone's when they allow it, else a rough one from their internet address. Never
 * the office's or their home's. It is rounded on the device and again on the server, and kept nowhere but in the memory of both.
 */
import { z } from "zod";

export const WEATHER_CODES = ["clear", "cloud", "rain", "fog", "heat", "snow", "storm"] as const;
export type WeatherCode = (typeof WEATHER_CODES)[number];

/** Who gave the forecast: the Norwegian Meteorological Institute, or Open-Meteo on a paid plan. */
export type WeatherSource = "met" | "open-meteo";

/** Only what the forecast really says, and only what helps. The words are the screen's own (components/phone/weather/words.ts). */
export type WeatherNote =
  /** `at`: when the person's shift ends. */
  | { kind: "RAIN_AT_END" | "SNOW_AT_END"; at: string }
  /** `at`: when the heat ends. */
  | { kind: "HEAT"; at: string }
  /** `at`: when it begins. */
  | { kind: "STORM"; at: string };

/** An hour ahead. */
export interface WeatherHour {
  /** ISO time. */
  at: string;
  code: WeatherCode;
  night: boolean;
  temperature: number;
}

export interface WeatherCity {
  city: string;
  region?: string;
  /** Two letters. */
  country: string;
}

/**
 * What else the forecast says. Every one may be missing. Temperatures are whole degrees Celsius, wind is metres a second, rain is millimetres.
 */
export interface WeatherReadings {
  feelsLike?: number;
  /** Highest and lowest of today where the person is. `rest`: only of what is left of the day, because the forecast begins now. */
  today?: { high: number; low: number; rest?: true };
  /** Relative humidity, percent. */
  humidity?: number;
  /** `from`: degrees the wind comes from, 0 is north. */
  wind?: { speed: number; from?: number };
  /** `hour`: in the next hour. `six`: in the next six hours. `chance`: percent, in the next hour. Snow is counted as water. */
  rain?: { hour: number; six?: number; chance?: number };
  /** UV index now, and the highest of today. Missing under clouds when the service knows it only for a clear sky. */
  uv?: number;
  uvMax?: number;
  /** The next sunrise and the next sunset, as ISO times. Missing near the poles, when the sun does neither. */
  sunrise?: string;
  sunset?: string;
  /** The next hours, up to eight. */
  hours?: WeatherHour[];
}

export interface LocalWeather extends WeatherReadings {
  source: WeatherSource;
  code: WeatherCode;
  /** Degrees Celsius, whole. */
  temperature: number;
  /** The sun is down there. */
  night: boolean;
  note?: WeatherNote;
  /** The time the figures are of, as an ISO time. */
  at: string;
  /** The nearest city. */
  place?: WeatherCity;
  /** The rounded position the weather is of. */
  coordinates: WeatherPlace;
  /** From the internet address, because the device gave no position: only roughly right. */
  approx: boolean;
  /** How far off such a position can be. */
  accuracyKm?: number;
}

export interface WeatherPlace {
  latitude: number;
  longitude: number;
}

/** About 1 km. */
export const PHONE_PLACE_DECIMALS = 2;

/** null: no position on this earth. */
export function roundPlace(latitude: unknown, longitude: unknown, decimals: number): WeatherPlace | null {
  if (typeof latitude !== "number" || typeof longitude !== "number" || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  // + 0 turns -0 into 0, so that one place has one name.
  const round = (value: number) => Number(value.toFixed(decimals)) + 0;
  return { latitude: round(latitude), longitude: round(longitude) };
}

export const weatherSettingsSchema = z.strictObject({ enabled: z.boolean() });
export type WeatherSettings = z.infer<typeof weatherSettingsSchema>;

/**
 * Whom the figures belong to, by who gave them. Both are CC BY 4.0: name them, link the licence, and say that the figures were worked on.
 * Shown in the weather details only, as whose data it is: beside a place, the name of an institute reads like another place.
 */
export const WEATHER_CREDITS: Readonly<Record<WeatherSource, { text: string; url: string }>> = {
  met: { text: "Norwegian Meteorological Institute", url: "https://www.met.no/en/free-meteorological-data" },
  "open-meteo": { text: "Open-Meteo.com", url: "https://open-meteo.com/" }
};
export const WEATHER_LICENCE = { text: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" } as const;
/** The list the city's name comes from (CC BY 4.0). */
export const CITY_CREDIT = { text: "City names from GeoNames (CC BY 4.0)", url: "https://www.geonames.org" } as const;
