/** The figures beside the weather, from a forecast of either service. What the forecast lacks is missing here too. Pure. */
import type { WeatherHour, WeatherReadings } from "@timesheet/shared";
import { dateKeyToUtc, startOfZonedDayUtc, zonedParts } from "../../utils/recipient-time.js";
import { entryAt, whole, type Forecast, type ForecastDay, type ForecastHour } from "./forecast.js";

const HOUR = 3_600_000;
const HOURS_AHEAD = 8;

const windOf = ({ wind, windFrom }: ForecastHour): WeatherReadings["wind"] => {
  if (wind === null) return undefined;
  return windFrom === null ? { speed: wind } : { speed: wind, from: Math.round(windFrom) % 360 };
};

const tenth = (value: number) => Math.round(value * 10) / 10;

/** Their rain of an hour is that of the hour which ENDS then, so the coming hour is the first one after now. */
function rainOf(ahead: readonly ForecastHour[]): WeatherReadings["rain"] {
  const first = ahead[0];
  if (!first || first.rain === null) return undefined;
  const six = tenth(ahead.slice(0, 6).reduce((sum, hour) => sum + (hour.rain ?? 0), 0));
  return { hour: first.rain, six, ...(first.chance === null ? {} : { chance: Math.round(first.chance) }) };
}

/** The person's own clock, and how far east they are. */
export interface LocalClock {
  timeZone: string;
  longitude: number;
}

/** So far can a country's clock be from the sun (western China has the most, about three hours). */
const MOST_OFF_SUN_MS = 3.5 * HOUR;
/** With less of the day left there is no high and low worth a line. */
const LEAST_LEFT = 3;

/** The day of `now` on that clock. null: no such zone, or one that cannot be that of the place (a traveller whose profile still has the old one). */
function dayOn({ timeZone, longitude }: LocalClock, now: number): { from: number; to: number } | null {
  const parts = zonedParts(new Date(now), timeZone);
  if (parts.timeZone !== timeZone) return null;
  const from = startOfZonedDayUtc(new Date(now), timeZone).getTime();
  const ahead = dateKeyToUtc(parts.dateKey).getTime() - from;
  const off = Math.abs(ahead - (longitude / 15) * HOUR) % (24 * HOUR);
  if (Math.min(off, 24 * HOUR - off) > MOST_OFF_SUN_MS) return null;
  // 25.5 hours on is the next day, also when the clocks change.
  return { from, to: startOfZonedDayUtc(new Date(from + 25.5 * HOUR), timeZone).getTime() };
}

/** From the hours, for a service without days. Its forecast begins with the hour that runs, so this is what is left of the day, and says so. */
function restOfToday(hours: readonly ForecastHour[], now: number, clock: LocalClock | undefined): WeatherReadings["today"] {
  const day = clock ? dayOn(clock, now) : null;
  if (!day) return undefined;
  const left = hours.filter((hour) => hour.at > now - HOUR && hour.at >= day.from && hour.at < day.to).map((hour) => hour.temperature);
  if (left.length < LEAST_LEFT || !hours.some((hour) => hour.at >= day.to)) return undefined;
  return { high: whole(Math.max(...left)), low: whole(Math.min(...left)), ...(now - day.from < HOUR ? {} : { rest: true as const }) };
}

function todayOf(day: ForecastDay | undefined): WeatherReadings["today"] {
  return day && day.high !== null && day.low !== null ? { high: whole(day.high), low: whole(day.low) } : undefined;
}

/** The next time of these, within a day and a half. */
function nextOf(times: readonly number[], now: number): string | undefined {
  const at = times.find((time) => time > now && time - now < 36 * HOUR);
  return at === undefined ? undefined : new Date(at).toISOString();
}

const hoursOf = (ahead: readonly ForecastHour[]): WeatherHour[] =>
  ahead.slice(0, HOURS_AHEAD).flatMap((hour) => (hour.code ? [{ at: new Date(hour.at).toISOString(), code: hour.code, night: hour.night, temperature: whole(hour.temperature) }] : []));

/** `clock`: used only for a service that does not know the clock of the place. */
export function readingsNow(forecast: Forecast, moment: ForecastHour, now: number, clock?: LocalClock): WeatherReadings {
  const ahead = forecast.hours.filter((hour) => hour.at > now);
  // The last day that has begun there.
  const day = forecast.days.filter((one) => one.at <= now).at(-1);
  // Of the hour that runs, as the sky on the screen is.
  const uv = entryAt(forecast.hours, now)?.uv ?? null;
  const readings: WeatherReadings = {
    feelsLike: moment.feelsLike === null ? undefined : whole(moment.feelsLike),
    today: forecast.days.length > 0 ? todayOf(day) : restOfToday(forecast.hours, now, clock),
    humidity: moment.humidity === null ? undefined : Math.round(moment.humidity),
    wind: windOf(moment),
    rain: rainOf(ahead),
    uv: uv === null ? undefined : Math.round(uv),
    uvMax: day?.uvMax === null || day?.uvMax === undefined ? undefined : Math.round(day.uvMax),
    sunrise: nextOf(forecast.sunrises, now),
    sunset: nextOf(forecast.sunsets, now),
    hours: hoursOf(ahead)
  };
  return Object.fromEntries(Object.entries(readings).filter(([, value]) => value !== undefined));
}
