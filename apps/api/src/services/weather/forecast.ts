/** A forecast as plain figures, the same for both weather services (met.ts, open-meteo.ts), and what they say for a person. Pure: no clock, no network, no database. */
import type { WeatherCode, WeatherNote, WeatherSource } from "@timesheet/shared";

/** One hour of the forecast, or the moment it calls current. */
export interface ForecastHour {
  /** Milliseconds. */
  at: number;
  temperature: number;
  /** null: a number this version does not know, or none. */
  code: WeatherCode | null;
  night: boolean;
  feelsLike: number | null;
  humidity: number | null;
  /** Metres a second. */
  wind: number | null;
  windFrom: number | null;
  /** Millimetres in the hour that ends at `at`. */
  rain: number | null;
  /** Percent. */
  chance: number | null;
  uv: number | null;
}

export interface ForecastDay {
  /** Its midnight there. */
  at: number;
  high: number | null;
  low: number | null;
  uvMax: number | null;
}

export interface Forecast {
  source: WeatherSource;
  /** Figures of this very moment. null: the service has only hours. */
  current: ForecastHour | null;
  hours: ForecastHour[];
  /** By the clock of the place. Empty: the service does not know that clock (readings.ts). */
  days: ForecastDay[];
  /** In order. */
  sunrises: number[];
  sunsets: number[];
}

const HOUR = 3_600_000;
/** Nobody asks for more, and this is what stays in memory. */
export const HOURS_KEPT = 72;
/** Degrees Celsius from which the heat is worth a word. */
export const HOT = 38;
/** Metres a second: storm force. */
export const STORM_WIND = 24.5;
/** How far ahead heat and storm are looked for. */
const AHEAD_MS = 12 * HOUR;

/** + 0 turns -0 into 0. */
export const whole = (value: number): number => Math.round(value) + 0;

export const asObject = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
export const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const numberIn = (value: unknown, low: number, high: number): number | null => (typeof value === "number" && value >= low && value <= high ? value : null);

/** Wind and heat say more than the sky does. */
export function skyOf(code: WeatherCode | null, temperature: number, wind: number | null): WeatherCode | null {
  if (code !== null && (wind ?? 0) >= STORM_WIND) return "storm";
  return temperature >= HOT && (code === "clear" || code === "cloud") ? "heat" : code;
}

/** The entry `at` falls into. */
export function entryAt(hours: readonly ForecastHour[], at: number): ForecastHour | null {
  return hours.find((hour) => hour.at <= at && at - hour.at < HOUR) ?? null;
}

/** Whether the sun is down at `now`, to the minute. Near the poles it may do neither for weeks, from one day to the next: then as the hour says. */
function nightNow({ sunrises, sunsets }: Forecast, hour: ForecastHour, now: number): boolean {
  const last = (times: readonly number[]) => times.filter((time) => time <= now).at(-1) ?? 0;
  const [rise, set] = [last(sunrises), last(sunsets)];
  const night = set > rise;
  const ends = (night ? sunrises : sunsets).some((time) => time > now && time - now < 24 * HOUR);
  return rise === set || !ends ? hour.night : night;
}

/**
 * What is there at `now`: their current figures while they are fresh, else the sky of the hour that runs with the figures of the nearer
 * hour. null: nothing to say.
 */
export function weatherNow(forecast: Forecast, now: number): (ForecastHour & { code: WeatherCode }) | null {
  const { current, hours } = forecast;
  if (current?.code && Math.abs(now - current.at) < HOUR) return { ...current, code: current.code };
  const running = entryAt(hours, now);
  if (!running?.code) return null;
  return { ...(entryAt(hours, now + HOUR / 2) ?? running), code: running.code, night: nightNow(forecast, running, now) };
}

const soon = (hours: readonly ForecastHour[], now: number) => hours.filter((hour) => hour.at > now - HOUR && hour.at <= now + AHEAD_MS);

export function stormNote(hours: readonly ForecastHour[], now: number): WeatherNote | null {
  const first = soon(hours, now).find((hour) => hour.code === "storm");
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

const WET: readonly (WeatherCode | null)[] = ["rain", "snow", "storm"];
/** Whether it is worth asking when the person's shift ends. */
export const wetAhead = (hours: readonly ForecastHour[], now: number): boolean => hours.some((hour) => hour.at > now - HOUR && WET.includes(hour.code));

/** Rain or snow in the hour the shift ends. */
export function endNote(hours: readonly ForecastHour[], now: number, end: number | null): WeatherNote | null {
  if (end === null || end <= now) return null;
  const code = entryAt(hours, end)?.code;
  if (code !== "rain" && code !== "snow") return null;
  return { kind: code === "rain" ? "RAIN_AT_END" : "SNOW_AT_END", at: new Date(end).toISOString() };
}
