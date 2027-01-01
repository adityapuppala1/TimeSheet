/** The figures beside the weather as words and pictures, for the banner, the phone's line and the details. A figure the forecast lacks is left out. */
import type { LocalWeather } from "@timesheet/shared";
import { CloudRain, Droplets, Snowflake, Sun, Sunrise, Sunset, Thermometer, Wind, type LucideIcon } from "lucide-react";

export interface Fact {
  key: "feels" | "humidity" | "wind" | "rain" | "uv" | "sunrise" | "sunset";
  label: string;
  value: string;
  /** For the details only. */
  more?: string;
  icon: LucideIcon;
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
const COMPASS_WORDS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"] as const;
const pointOf = (degrees: number) => Math.round(degrees / 45) % 8;

export function uvWord(uv: number): string {
  if (uv < 3) return "Low";
  if (uv < 6) return "Moderate";
  if (uv < 8) return "High";
  return uv < 11 ? "Very high" : "Extreme";
}

const amount = (mm: number) => `${mm.toLocaleString(undefined, { maximumFractionDigits: mm < 10 ? 1 : 0 })} mm`;

/** On the clock of where the person is now (the device's), unless a zone is named. */
export function clockIn(iso: string, timeZone?: string | null): string {
  const time = (zone?: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: zone });
  try {
    return time(timeZone ?? undefined);
  } catch {
    return time();
  }
}

export function feelsFact({ feelsLike }: LocalWeather): Fact | null {
  return feelsLike === undefined ? null : { key: "feels", label: "Feels like", value: `${feelsLike}°`, icon: Thermometer };
}

export function humidityFact({ humidity }: LocalWeather): Fact | null {
  return humidity === undefined ? null : { key: "humidity", label: "Humidity", value: `${humidity}%`, icon: Droplets };
}

/** km/h, from the service's metres a second. */
export function windFact({ wind }: LocalWeather): Fact | null {
  if (!wind) return null;
  const speed = Math.round(wind.speed * 3.6);
  if (speed === 0) return { key: "wind", label: "Wind", value: "Calm", icon: Wind };
  const point = wind.from === undefined ? null : pointOf(wind.from);
  return {
    key: "wind",
    label: "Wind",
    value: point === null ? `${speed} km/h` : `${speed} km/h ${COMPASS[point]}`,
    more: point === null ? undefined : `From the ${COMPASS_WORDS[point]}`,
    icon: Wind
  };
}

export function rainFact({ rain, code }: LocalWeather): Fact | null {
  if (!rain) return null;
  const snow = code === "snow";
  const more = [rain.chance === undefined ? "" : `${rain.chance}% chance`, rain.six === undefined ? "" : `${amount(rain.six)} in 6 hours`].filter(Boolean);
  return {
    key: "rain",
    label: snow ? "Snow, next hour" : "Rain, next hour",
    value: amount(rain.hour),
    more: more.length > 0 ? more.join(", ") : undefined,
    icon: snow ? Snowflake : CloudRain
  };
}

/** At night there is no UV to speak of. */
export function uvFact({ uv, uvMax, night }: LocalWeather): Fact | null {
  if (uv === undefined || (night && uv === 0)) return null;
  return { key: "uv", label: "UV", value: `${uv} ${uvWord(uv)}`, more: uvMax === undefined ? undefined : `Highest today ${uvMax}`, icon: Sun };
}

/** Sunrise and sunset that are still to come, the nearer one first. */
export function sunFacts({ sunrise, sunset }: LocalWeather, now: number): Fact[] {
  const all = [
    { key: "sunrise" as const, label: "Sunrise", at: sunrise, icon: Sunrise },
    { key: "sunset" as const, label: "Sunset", at: sunset, icon: Sunset }
  ];
  return all
    .flatMap(({ at, ...one }) => (at && Date.parse(at) > now ? [{ ...one, at }] : []))
    .sort((a, b) => a.at.localeCompare(b.at))
    .map(({ at, ...one }) => ({ ...one, value: clockIn(at) }));
}

const known = (facts: (Fact | null | undefined)[]): Fact[] => facts.filter((fact): fact is Fact => Boolean(fact));

/** The line of the computer's banner, most important first: what has no room drops from the end. */
export const bannerFacts = (weather: LocalWeather, now: number): Fact[] => known([humidityFact(weather), windFact(weather), rainFact(weather), sunFacts(weather, now)[0], uvFact(weather)]);

/** The small line of the phone. */
export const lineFacts = (weather: LocalWeather): Fact[] => known([feelsFact(weather), humidityFact(weather), windFact(weather)]);

export const detailFacts = (weather: LocalWeather, now: number): Fact[] =>
  known([feelsFact(weather), humidityFact(weather), windFact(weather), rainFact(weather), uvFact(weather), ...sunFacts(weather, now)]);

/** A forecast that begins now knows only what is left of the day, and says so. */
export const todayText = ({ high, low, rest }: NonNullable<LocalWeather["today"]>): string => `${rest ? "Rest of today" : "Today"}: high ${high}°, low ${low}°`;

/** "Hyderabad, Telangana". A place without a name says that it is the person's own. */
export function placeName({ place }: LocalWeather): string {
  if (!place) return "Where you are";
  return place.region ? `${place.city}, ${place.region}` : place.city;
}

const degreesOf = (value: number, [plus, minus]: readonly [string, string]) => `${Math.abs(value).toFixed(2)}° ${value < 0 ? minus : plus}`;

/** "17.39° N, 78.49° E", and "approx." for a place from the internet address. */
export function coordinatesText({ coordinates, approx }: LocalWeather): string {
  // An answer of an older server, still kept by an open page, has none. Home draws without them.
  if (!coordinates) return "";
  const text = `${degreesOf(coordinates.latitude, ["N", "S"])}, ${degreesOf(coordinates.longitude, ["E", "W"])}`;
  return approx ? `${text} · approx.` : text;
}

export const detailsTitle = ({ place }: LocalWeather): string => (place ? `Weather in ${place.city}` : "Weather where you are");
