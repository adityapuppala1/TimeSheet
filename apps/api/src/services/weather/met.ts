/**
 * The one place that talks to the weather service, and its memory.
 *
 * THEIR RULES (https://api.met.no/doc/TermsOfService): say who we are; not again before `Expires`, and then with If-Modified-Since; at most
 * every three hours outside the Nordic area; slow down when told to.
 *
 * PRIVACY: a place here is a rounded position and nothing else. No name, no workspace, no person, and no line in the log that names a place.
 *
 * SSRF: the address comes from the server's own settings, never from a request. Redirects are not followed, and an answer is read up to a limit.
 *
 * Every copy of the server has a memory of its own, as with the other short memories here (utils/short-cache.ts).
 */
import type { WeatherPlace } from "@timesheet/shared";
import { env } from "../../config/env.js";
import { appVersion } from "../../config/version.js";
import { MET_NORWAY_URL } from "../../config/weather.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { readForecast, type ForecastHour } from "./forecast.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TIMEOUT_MS = 4_000;
/** Nobody's Home waits longer than this. The question goes on and fills the memory. */
const PATIENCE_MS = 2_500;
/** Far above a real answer, which has about 40 kB. */
export const MOST_BYTES = 512 * 1024;
export const OLDEST_MS = 6 * HOUR;
export const MOST_PLACES = 1_000;
/** A place that nobody asked for in this time is forgotten, once the service may be asked about it again. */
export const FORGET_MS = 6 * HOUR;
/** Their limit is 20 a second for the whole application, and the Helm chart allows ten copies of this server, each with a count of its own. */
const MOST_A_SECOND = 2;

interface Entry {
  hours: ForecastHour[] | null;
  /** When the service last said that this is its forecast. */
  confirmedAt: number;
  lastModified: string | null;
  askAgainAt: number;
  fails: number;
  usedAt: number;
  asking: Promise<void> | null;
}

const places = new Map<string, Entry>();
/** After "forbidden" or "too many" nothing is asked at all for a while. */
const pause = { until: 0, fails: 0 };
let begun: number[] = [];

export const placeKey = ({ latitude, longitude }: WeatherPlace): string => `${latitude},${longitude}`;

const nordic = ({ latitude, longitude }: WeatherPlace) => latitude >= 54 && latitude <= 72 && longitude >= -25 && longitude <= 32;

/** Longer after every failure, up to `most`. */
const backOff = (first: number, fails: number, most: number) => Math.min(most, first * 2 ** Math.min(fails, 10));

/** Only what is past its `Expires`: to forget it sooner would mean to ask the service too early. */
const mayForget = (entry: Entry, now: number) => entry.asking === null && now >= entry.askAgainAt;

function forgetUnused(now: number): void {
  for (const [key, entry] of places) if (now - entry.usedAt >= FORGET_MS && mayForget(entry, now)) places.delete(key);
}

/** The map is in the order of use, the longest unused first. false: it is full of places that may not be forgotten yet. */
function makeRoom(now: number): boolean {
  if (places.size < MOST_PLACES) return true;
  for (const [key, entry] of places) if (mayForget(entry, now)) return places.delete(key);
  return false;
}

function entryOf(key: string, now: number): Entry | null {
  forgetUnused(now);
  const known = places.get(key);
  if (!known && !makeRoom(now)) return null;
  const entry = known ?? { hours: null, confirmedAt: 0, lastModified: null, askAgainAt: 0, fails: 0, usedAt: now, asking: null };
  entry.usedAt = now;
  places.delete(key);
  places.set(key, entry);
  return entry;
}

const usable = (entry: Entry, now: number) => (entry.hours !== null && now - entry.confirmedAt < OLDEST_MS ? entry.hours : null);

/** Whether an answer for this place would mean a question to the weather service. */
export function wouldAsk(place: WeatherPlace, now = Date.now()): boolean {
  const entry = places.get(placeKey(place));
  return !entry || (entry.asking === null && now >= entry.askAgainAt);
}

function mayBegin(now: number): boolean {
  begun = begun.filter((at) => now - at < 1_000);
  if (now < pause.until || begun.length >= MOST_A_SECOND) return false;
  begun.push(now);
  return true;
}

async function readBody(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength;
    if (size > MOST_BYTES) {
      await reader.cancel();
      return null;
    }
    parts.push(next.value);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

function good(entry: Entry, response: Response, place: WeatherPlace, now: number): void {
  const said = Date.parse(response.headers.get("expires") ?? "");
  // A little later than allowed, so that not every server comes at the same second. No secret, so any random number will do.
  // eslint-disable-next-line sonarjs/pseudo-random
  const expires = Math.min(Number.isFinite(said) ? said : now + 30 * MINUTE, now + 24 * HOUR) + Math.random() * 2 * MINUTE;
  entry.askAgainAt = Math.max(expires, now + (nordic(place) ? 5 * MINUTE : 3 * HOUR));
  entry.confirmedAt = now;
  entry.fails = 0;
  pause.fails = 0;
}

function bad(entry: Entry, response: Response | null, now: number): void {
  entry.askAgainAt = now + backOff(10 * MINUTE, entry.fails, 6 * HOUR);
  entry.fails += 1;
  const status = response?.status ?? 0;
  if (status !== 403 && status !== 429) return;
  const asked = Number(response?.headers.get("retry-after")) * 1_000;
  const wait = Math.max(status === 403 ? backOff(HOUR, pause.fails, 24 * HOUR) : backOff(15 * MINUTE, pause.fails, 6 * HOUR), Number.isFinite(asked) ? Math.min(asked, 24 * HOUR) : 0);
  pause.until = now + wait;
  pause.fails += 1;
  console.warn(`[weather] the weather service answered ${status}. Nothing is asked for ${Math.round(wait / MINUTE)} minutes.${status === 403 ? " Check WEATHER_CONTACT." : ""}`);
}

async function ask(entry: Entry, place: WeatherPlace): Promise<void> {
  const url = new URL(env.WEATHER_API_URL.trim() || MET_NORWAY_URL);
  url.searchParams.set("lat", String(place.latitude));
  url.searchParams.set("lon", String(place.longitude));
  const headers: Record<string, string> = { "User-Agent": `TimeSphere/${appVersion.version} ${env.WEATHER_CONTACT.trim()}`, Accept: "application/json" };
  if (entry.hours && entry.lastModified) headers["If-Modified-Since"] = entry.lastModified;
  let response: Response | null = null;
  try {
    response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 203) console.warn("[weather] the weather service says that this version of its forecast ends soon (203).");
    if (response.status === 304 && entry.hours) return good(entry, response, place, Date.now());
    const hours = response.status === 200 || response.status === 203 ? readForecast(await readBody(response)) : null;
    if (!hours) {
      if (!response.bodyUsed) await response.body?.cancel();
      return bad(entry, response, Date.now());
    }
    entry.hours = hours;
    entry.lastModified = response.headers.get("last-modified");
    good(entry, response, place, Date.now());
  } catch {
    // Not in the log: what went wrong can name the address, and with it the place.
    bad(entry, response, Date.now());
  }
}

/** The forecast for a rounded place, or null. Never throws, and never waits for a slow service longer than a moment. */
export async function forecastFor(place: WeatherPlace): Promise<ForecastHour[] | null> {
  const now = Date.now();
  const entry = entryOf(placeKey(place), now);
  if (!entry) return null;
  if (entry.asking === null && now >= entry.askAgainAt && mayBegin(now)) {
    entry.asking = ask(entry, place).finally(() => {
      entry.asking = null;
    });
    runInBackground(entry.asking, "weather");
  }
  const kept = usable(entry, now);
  if (kept || !entry.asking) return kept;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([entry.asking, new Promise((done) => (timer = setTimeout(done, PATIENCE_MS)))]);
  clearTimeout(timer);
  return usable(entry, Date.now());
}

/** For tests. */
export function forgetWeather(): void {
  places.clear();
  pause.until = 0;
  pause.fails = 0;
  begun = [];
}
/** For tests: the names of the places in memory. */
export const placesKept = (): string[] => [...places.keys()];
