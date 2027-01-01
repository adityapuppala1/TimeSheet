/**
 * Open-Meteo's forecast, asked only with the key of a paid plan (WEATHER_API_KEY): their free address is for non-commercial use
 * (https://open-meteo.com/en/terms).
 */
import type { WeatherCode } from "@timesheet/shared";
import { env } from "../../config/env.js";
import { appVersion } from "../../config/version.js";
import { OPEN_METEO_URL } from "../../config/weather.js";
import { asObject, HOURS_KEPT, listOf, numberIn, skyOf, type Forecast, type ForecastDay, type ForecastHour } from "./forecast.js";
import { HOUR, MINUTE, type Provider } from "./provider.js";

/** Their current figures change every quarter hour. */
export const FRESH_MS = 15 * MINUTE;
/**
 * They count a request with more than 10 variables as variables / 10 calls (their pricing page), and this one asks for 19. The smallest paid
 * plan has about 33 000 a day.
 */
export const CALLS_EACH = 1.9;
export const CALLS_A_DAY = 30_000;
const DAYS_KEPT = 4;

/** Seconds since 1970, as milliseconds. */
const timeOf = (value: unknown): number | null => {
  const seconds = numberIn(value, 1, 4_102_444_800);
  return seconds === null ? null : seconds * 1_000;
};

/** The WMO weather interpretation codes, as Open-Meteo lists them. */
export function codeOfWmo(wmo: unknown): WeatherCode | null {
  if (typeof wmo !== "number" || !Number.isInteger(wmo) || wmo < 0) return null;
  if (wmo <= 1) return "clear";
  if (wmo <= 3) return "cloud";
  if (wmo === 45 || wmo === 48) return "fog";
  if ((wmo >= 51 && wmo <= 67) || (wmo >= 80 && wmo <= 82)) return "rain";
  if ((wmo >= 71 && wmo <= 77) || wmo === 85 || wmo === 86) return "snow";
  return wmo >= 95 && wmo <= 99 ? "storm" : null;
}

function hourOf(entry: Record<string, unknown>): ForecastHour | null {
  const at = timeOf(entry.time);
  const temperature = numberIn(entry.temperature_2m, -95, 70);
  if (at === null || temperature === null) return null;
  const wind = numberIn(entry.wind_speed_10m, 0, 150);
  return {
    at,
    temperature,
    code: skyOf(codeOfWmo(entry.weather_code), temperature, wind),
    night: entry.is_day === 0,
    feelsLike: numberIn(entry.apparent_temperature, -120, 90),
    humidity: numberIn(entry.relative_humidity_2m, 0, 100),
    wind,
    windFrom: numberIn(entry.wind_direction_10m, 0, 360),
    rain: numberIn(entry.precipitation, 0, 500),
    chance: numberIn(entry.precipitation_probability, 0, 100),
    uv: numberIn(entry.uv_index, 0, 30)
  };
}

/** Their lists by name, as one object for each time. */
function rowsOf(block: unknown, most: number): Record<string, unknown>[] {
  const columns = Object.entries(asObject(block));
  return listOf(asObject(block).time)
    .slice(0, most)
    .map((_, i) => Object.fromEntries(columns.map(([name, values]) => [name, listOf(values)[i]])));
}

function dayOf(row: Record<string, unknown>): ForecastDay | null {
  const at = timeOf(row.time);
  if (at === null) return null;
  return { at, high: numberIn(row.temperature_2m_max, -95, 70), low: numberIn(row.temperature_2m_min, -95, 70), uvMax: numberIn(row.uv_index_max, 0, 30) };
}

/** null: not a forecast. One broken hour is left out, not trusted. */
export function readOpenMeteo(body: unknown): Forecast | null {
  const { current, hourly, daily } = asObject(body);
  const hours = rowsOf(hourly, HOURS_KEPT).flatMap((row) => hourOf(row) ?? []);
  if (hours.length === 0) return null;
  const days = rowsOf(daily, DAYS_KEPT);
  return {
    source: "open-meteo",
    current: hourOf(asObject(current)),
    hours: hours.sort((a, b) => a.at - b.at),
    days: days.flatMap((row) => dayOf(row) ?? []),
    sunrises: days.flatMap((row) => timeOf(row.sunrise) ?? []),
    sunsets: days.flatMap((row) => timeOf(row.sunset) ?? [])
  };
}

const ASKED = {
  current: "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,is_day",
  hourly: "temperature_2m,weather_code,wind_speed_10m,precipitation,precipitation_probability,uv_index,is_day",
  daily: "temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max",
  timezone: "auto",
  timeformat: "unixtime",
  wind_speed_unit: "ms",
  forecast_days: "3"
};

export const openMeteo: Provider = {
  source: "open-meteo",
  request: ({ latitude, longitude }) => {
    const url = new URL(env.WEATHER_API_URL.trim() || OPEN_METEO_URL);
    url.search = new URLSearchParams({ latitude: String(latitude), longitude: String(longitude), ...ASKED, apikey: env.WEATHER_API_KEY.trim() }).toString();
    return { url, headers: { "User-Agent": `TimeSphere/${appVersion.version}` } };
  },
  read: readOpenMeteo,
  askAgainAt: (_headers, _place, now) => now + FRESH_MS,
  oldestMs: 3 * HOUR,
  budget: { each: CALLS_EACH, aDay: CALLS_A_DAY },
  // 400 too: that is what a wrong key gets.
  refused: { statuses: [400, 401, 403], check: "WEATHER_API_KEY" },
  // Theirs is often over in a minute, and this silences every workspace: short first, and never long.
  tooMany: { first: MINUTE, most: 15 * MINUTE }
};
