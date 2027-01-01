/**
 * The one place that asks a weather service, and its memory. Which service: met.ts, or open-meteo.ts when the server has the key of a plan.
 *
 * A place is asked for on a grid of a tenth of a degree (about 11 km, their worldwide models are hardly finer), so the people of one city
 * share one question. The coordinates and the city on the screen stay the person's own.
 *
 * PRIVACY: a place here is a rounded position and nothing else. No name, no workspace, no person, and no line in the log that names a place.
 * The address that is asked, with the position and the key in it, is never written anywhere.
 *
 * SSRF: the address comes from the server's own settings, never from a request. Redirects are not followed, and an answer is read up to a limit.
 *
 * Every copy of the server has a memory of its own, as with the other short memories here (utils/short-cache.ts).
 */
import type { WeatherPlace } from "@timesheet/shared";
import { env } from "../../config/env.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { forgetBegun, patiently, readJson, TIMEOUT_MS, turn, withinBudget } from "./fetch-limits.js";
import type { Forecast } from "./forecast.js";
import { met } from "./met.js";
import { openMeteo } from "./open-meteo.js";
import { HOUR, MINUTE, type Provider } from "./provider.js";

/** Far above a real answer, which has 5 to 60 kB. */
export const MOST_BYTES = 256 * 1024;
export const MOST_PLACES = 1_000;
/** A place that nobody asked for in this time is forgotten, once the service may be asked about it again. */
export const FORGET_MS = 6 * HOUR;
/** The Norwegian limit is 20 a second for the whole installation, each copy of the server with a count of its own. */
const MOST_A_SECOND = 5;
/** Places that had to go early, with the time until which they may not be asked for. */
const MOST_EARLY = 20_000;

interface Entry {
  forecast: Forecast | null;
  /** When the service gave it, or said that it still holds. */
  confirmedAt: number;
  lastModified: string | null;
  askAgainAt: number;
  fails: number;
  usedAt: number;
  asking: Promise<void> | null;
}

const places = new Map<string, Entry>();
const goneEarly = new Map<string, number>();
/** After "forbidden" or "too many" nothing is asked at all for a while. */
const pause = { until: 0, fails: 0, refused: false };
const said = { spentOut: "", retiring: false };

const providerNow = (): Provider => (env.WEATHER_API_KEY.trim() ? openMeteo : met);

const onGrid = (value: number) => Math.round(value * 10) / 10 + 0;
const cellOf = ({ latitude, longitude }: WeatherPlace): WeatherPlace => ({ latitude: onGrid(latitude), longitude: onGrid(longitude) });
const placeKey = ({ latitude, longitude }: WeatherPlace): string => `${latitude},${longitude}`;

/** Longer after every failure, up to `most`. */
const backOff = (first: number, fails: number, most: number) => Math.min(most, first * 2 ** Math.min(fails, 10));
/** Up to a fifth longer, so that not every place and server comes back in the same second. No secret, so any random number will do. */
// eslint-disable-next-line sonarjs/pseudo-random
const spread = (wait: number) => wait * (1 + Math.random() / 5);

/** Only what may be asked for again: to forget it sooner would mean to ask the service too early. */
const mayForget = (entry: Entry, now: number) => entry.asking === null && now >= entry.askAgainAt;

function forgetUnused(now: number): void {
  for (const [key, entry] of places) if (now - entry.usedAt >= FORGET_MS && mayForget(entry, now)) places.delete(key);
}

/** The map is in the order of use, the longest unused first. One that may be forgotten goes, else the oldest, of which only the time stays. */
function makeRoom(now: number): void {
  if (places.size < MOST_PLACES) return;
  const key = [...places].find(([, entry]) => mayForget(entry, now))?.[0] ?? places.keys().next().value!;
  const { askAgainAt } = places.get(key)!;
  places.delete(key);
  for (const [other, until] of goneEarly) if (now >= until) goneEarly.delete(other);
  if (askAgainAt > now && goneEarly.size < MOST_EARLY) goneEarly.set(key, askAgainAt);
}

function entryOf(key: string, now: number): Entry {
  forgetUnused(now);
  const known = places.get(key);
  if (!known) makeRoom(now);
  const entry = known ?? { forecast: null, confirmedAt: 0, lastModified: null, askAgainAt: goneEarly.get(key) ?? 0, fails: 0, usedAt: now, asking: null };
  entry.usedAt = now;
  places.delete(key);
  places.set(key, entry);
  return entry;
}

const usable = (entry: Entry, now: number) => (entry.forecast !== null && now - entry.confirmedAt < providerNow().oldestMs ? entry.forecast : null);

/** Whether an answer for this place would mean a question to the weather service. */
export function wouldAsk(place: WeatherPlace, now = Date.now()): boolean {
  const key = placeKey(cellOf(place));
  const entry = places.get(key);
  return entry ? entry.asking === null && now >= entry.askAgainAt : now >= (goneEarly.get(key) ?? 0);
}

function bad(provider: Provider, entry: Entry, response: Response | null, now: number): void {
  entry.askAgainAt = now + spread(backOff(2 * MINUTE, entry.fails, HOUR));
  entry.fails += 1;
  const status = response?.status ?? 0;
  const refused = provider.refused.statuses.includes(status);
  if (!refused && status !== 429) return;
  const asked = Number(response?.headers.get("retry-after")) * 1_000;
  const { first, most } = refused ? { first: HOUR, most: 24 * HOUR } : provider.tooMany;
  const longest = refused ? most : HOUR;
  const askedWait = Number.isFinite(asked) ? Math.min(asked, longest) : 0;
  // Questions that were already on their way when the first refusal came: the same refusal, not another one. Only "forbidden" after "too many" says more.
  const during = now < pause.until;
  if (during && (pause.refused || !refused)) {
    pause.until = Math.max(pause.until, now + askedWait);
    return;
  }
  const fails = during ? pause.fails - 1 : pause.fails;
  const wait = Math.max(backOff(first, fails, most), askedWait);
  Object.assign(pause, { until: Math.max(pause.until, now + wait), fails: fails + 1, refused });
  const hint = refused ? ` Check ${provider.refused.check}.` : "";
  console.warn(`[weather] the weather service answered ${status}. Nothing is asked for ${Math.round(wait / MINUTE)} minutes.${hint}`);
}

/** Once: it stays so until somebody updates this server. */
function sayRetiring(status: number): void {
  if (status !== 203 || said.retiring) return;
  said.retiring = true;
  console.warn("[weather] the weather service says that this version of its forecast ends soon (203). Update this server.");
}

/** The forecast of a good answer, or null. 304: the one we have still holds. */
async function forecastIn(provider: Provider, entry: Entry, cell: WeatherPlace, response: Response): Promise<Forecast | null> {
  if (response.status === 304) return entry.forecast;
  if (response.status !== 200 && response.status !== 203) return null;
  return provider.read(await readJson(response, MOST_BYTES), cell);
}

async function ask(provider: Provider, entry: Entry, cell: WeatherPlace): Promise<void> {
  const { url, headers } = provider.request(cell);
  if (entry.forecast && entry.lastModified) headers["If-Modified-Since"] = entry.lastModified;
  let response: Response | null = null;
  try {
    response = await fetch(url, { headers: { ...headers, Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    sayRetiring(response.status);
    const forecast = await forecastIn(provider, entry, cell, response);
    const now = Date.now();
    if (!forecast) {
      if (!response.bodyUsed) await response.body?.cancel();
      return bad(provider, entry, response, now);
    }
    if (response.status !== 304) entry.lastModified = response.headers.get("last-modified");
    Object.assign(entry, { forecast, confirmedAt: now, fails: 0, askAgainAt: provider.askAgainAt(response.headers, cell, now) });
    // One that was on its way when the pause began does not end it.
    if (now >= pause.until) pause.fails = 0;
  } catch {
    // Not in the log: what went wrong can name the address, and with it the place.
    bad(provider, entry, response, Date.now());
  }
}

/** Counts this question for today, or says no, and once a day why. */
function withinDay({ budget }: Provider, now: number): boolean {
  if (!budget || withinBudget("forecast", budget.each, budget.aDay, now)) return true;
  const day = new Date(now).toISOString().slice(0, 10);
  if (said.spentOut !== day) console.warn("[weather] today's budget of questions to the weather service is used up.");
  said.spentOut = day;
  return false;
}

/** In the queue of this second, and within the day. */
async function askInTurn(entry: Entry, cell: WeatherPlace, started: () => void): Promise<void> {
  if (!(await turn("forecast", MOST_A_SECOND))) return;
  const provider = providerNow();
  const now = Date.now();
  if (now < pause.until || !withinDay(provider, now)) return;
  started();
  await ask(provider, entry, cell);
}

/**
 * The forecast for a place, or null. Never throws, and never waits for a slow service longer than a moment.
 * `started` is called when this call makes the server ask the service.
 */
export async function forecastFor(place: WeatherPlace, started: () => void = () => {}): Promise<Forecast | null> {
  const now = Date.now();
  const cell = cellOf(place);
  const entry = entryOf(placeKey(cell), now);
  if (entry.asking === null && now >= entry.askAgainAt && now >= pause.until) {
    entry.asking = askInTurn(entry, cell, started).finally(() => {
      entry.asking = null;
    });
    runInBackground(entry.asking, "weather");
  }
  const kept = usable(entry, now);
  if (kept || !entry.asking) return kept;
  await patiently(entry.asking);
  return usable(entry, Date.now());
}

/** For tests. */
export function forgetWeather(): void {
  places.clear();
  goneEarly.clear();
  Object.assign(pause, { until: 0, fails: 0, refused: false });
  Object.assign(said, { spentOut: "", retiring: false });
  forgetBegun();
}
/** For tests: the names of the places in memory. */
export const placesKept = (): string[] => [...places.keys()];
