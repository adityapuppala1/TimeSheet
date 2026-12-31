/** The weather service's answer as plain figures, and what they say for a person. Pure: no clock, no network, no database. */
import type { WeatherCode, WeatherNote } from "@timesheet/shared";

export interface ForecastHour {
  /** Milliseconds. */
  at: number;
  temperature: number;
  wind: number;
  /** The coming hour. Only the first two or three days have it. */
  next1: string | null;
  next6: string | null;
}

const HOUR = 3_600_000;
/** Nobody asks for more, and this is what stays in memory. */
const HOURS_KEPT = 48;
/** Degrees Celsius from which the heat is worth a word. */
export const HOT = 38;
/** Metres a second: storm force. */
export const STORM_WIND = 24.5;
/** How far ahead heat and storm are looked for. */
const AHEAD_MS = 12 * HOUR;

const asObject = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const numberIn = (value: unknown, low: number, high: number): number | null => (typeof value === "number" && value >= low && value <= high ? value : null);

function symbolOf(block: unknown): string | null {
  const code = asObject(asObject(block).summary).symbol_code;
  return typeof code === "string" && /^[a-z_]{3,60}$/.test(code) ? code : null;
}

function hourOf(entry: unknown): ForecastHour | null {
  const { time, data } = asObject(entry);
  const at = typeof time === "string" ? Date.parse(time) : Number.NaN;
  const { instant, next_1_hours: next1, next_6_hours: next6 } = asObject(data);
  const { air_temperature: air, wind_speed: wind } = asObject(asObject(instant).details);
  const temperature = numberIn(air, -95, 70);
  if (!Number.isFinite(at) || temperature === null) return null;
  return { at, temperature, wind: numberIn(wind, 0, 150) ?? 0, next1: symbolOf(next1), next6: symbolOf(next6) };
}

/** null: not a forecast. One broken hour is left out, not trusted. */
export function readForecast(body: unknown): ForecastHour[] | null {
  const series = asObject(asObject(body).properties).timeseries;
  if (!Array.isArray(series)) return null;
  const hours = series.slice(0, HOURS_KEPT).flatMap((entry) => hourOf(entry) ?? []);
  return hours.length > 0 ? hours.sort((a, b) => a.at - b.at) : null;
}

/** null: a word this version does not know. */
export function codeOf(symbol: string): WeatherCode | null {
  if (symbol.includes("thunder")) return "storm";
  if (symbol.includes("snow")) return "snow";
  if (symbol.includes("rain") || symbol.includes("sleet")) return "rain";
  if (symbol.startsWith("fog")) return "fog";
  if (/^(?:clearsky|fair)/.test(symbol)) return "clear";
  return /^(?:partly)?cloudy/.test(symbol) ? "cloud" : null;
}

/** The entry `at` falls into. */
function entryAt(hours: readonly ForecastHour[], at: number): ForecastHour | null {
  return hours.find((hour) => hour.at <= at && at - hour.at < HOUR) ?? null;
}

function skyOf(hour: ForecastHour): WeatherCode | null {
  const symbol = hour.next1 ?? hour.next6;
  const code = symbol === null ? null : codeOf(symbol);
  if (code !== null && hour.wind >= STORM_WIND) return "storm";
  return hour.temperature >= HOT && (code === "clear" || code === "cloud") ? "heat" : code;
}

export interface Now {
  code: WeatherCode;
  temperature: number;
  night: boolean;
  at: string;
}

export function weatherNow(hours: readonly ForecastHour[], now: number): Now | null {
  const hour = entryAt(hours, now);
  const code = hour ? skyOf(hour) : null;
  if (!hour || !code) return null;
  return { code, temperature: Math.round(hour.temperature) + 0, night: (hour.next1 ?? hour.next6 ?? "").endsWith("_night"), at: new Date(hour.at).toISOString() };
}

const soon = (hours: readonly ForecastHour[], now: number) => hours.filter((hour) => hour.at > now - HOUR && hour.at <= now + AHEAD_MS);

export function stormNote(hours: readonly ForecastHour[], now: number): WeatherNote | null {
  const first = soon(hours, now).find((hour) => skyOf(hour) === "storm" && hour.next1 !== null);
  return first ? { kind: "STORM", at: new Date(first.at).toISOString() } : null;
}

/** Heat that is there now, and until when. */
export function heatNote(hours: readonly ForecastHour[], now: number): WeatherNote | null {
  const ahead = soon(hours, now);
  if (!ahead[0] || ahead[0].temperature < HOT) return null;
  const cooler = ahead.find((hour) => hour.temperature < HOT);
  const until = cooler?.at ?? ahead.at(-1)!.at + HOUR;
  return { kind: "HEAT", at: new Date(until).toISOString() };
}

/** Whether it is worth asking when the person's shift ends. */
export const wetAhead = (hours: readonly ForecastHour[], now: number): boolean =>
  hours.some((hour) => hour.at > now - HOUR && hour.next1 !== null && ["rain", "snow", "storm"].includes(codeOf(hour.next1) ?? ""));

/** Rain or snow in the hour the shift ends, and only from an hourly forecast. */
export function endNote(hours: readonly ForecastHour[], now: number, end: number | null): WeatherNote | null {
  if (end === null || end <= now) return null;
  const symbol = entryAt(hours, end)?.next1;
  const code = symbol ? codeOf(symbol) : null;
  if (code !== "rain" && code !== "snow") return null;
  return { kind: code === "rain" ? "RAIN_AT_END" : "SNOW_AT_END", at: new Date(end).toISOString() };
}
