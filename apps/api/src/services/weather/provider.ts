/** What the memory (forecast-memory.ts) has to know about a weather service. There are two: met.ts and open-meteo.ts. */
import type { WeatherPlace, WeatherSource } from "@timesheet/shared";
import type { Forecast } from "./forecast.js";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export interface Provider {
  source: WeatherSource;
  /** What to ask for a place on the grid. Nothing about anybody, and never written to a log. */
  request: (place: WeatherPlace) => { url: URL; headers: Record<string, string> };
  /** Their answer. null: not a forecast. */
  read: (body: unknown, place: WeatherPlace) => Forecast | null;
  /** When this place may be asked for again after a good answer. */
  askAgainAt: (headers: Headers, place: WeatherPlace, now: number) => number;
  /** From then on the last forecast is too old to show at all. */
  oldestMs: number;
  /** What one question counts for, and the most in a day. */
  budget?: { each: number; aDay: number };
  /** Statuses that mean "not you", and the setting to look at. */
  refused: { statuses: readonly number[]; check: string };
  /** How long "too many" silences this server: the first time, and at most. */
  tooMany: { first: number; most: number };
}
