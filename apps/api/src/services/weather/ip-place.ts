/**
 * A rough place for somebody whose device gave no position: from their internet address, asked of GeoJS by THIS server, so that the browser
 * talks to no further company. It is often the city of the internet provider, and the screens call it approximate.
 *
 * Only an address of the open internet that surely is the person's. A private one (same office, VPN, a gateway that hides the caller) or one
 * with more proxies before it than TRUST_PROXY_HOPS says gives no place: the server's own city would be somebody else's. Kept in memory
 * for an hour at most; never in the database, a log or the audit log. WEATHER_IP_LOOKUP=false (or 0) switches it off.
 */
import { isIP } from "node:net";
import { roundPlace, PHONE_PLACE_DECIMALS, type WeatherCity, type WeatherPlace } from "@timesheet/shared";
import { env } from "../../config/env.js";
import { appVersion } from "../../config/version.js";
import { GEOJS_URL } from "../../config/weather.js";
import { isBlockedAddress } from "../../utils/egress.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { patiently, readJson, TIMEOUT_MS, turn } from "./fetch-limits.js";

const MINUTE = 60_000;
const KEPT_MS = 60 * MINUTE;
const FAILED_MS = 5 * MINUTE;
const MOST_KEPT = 1_000;
const MOST_BYTES = 16 * 1024;
const MOST_A_SECOND = 3;

export interface RoughPlace {
  place: WeatherPlace;
  city: WeatherCity;
  accuracyKm?: number;
}

interface Entry {
  found: RoughPlace | null;
  until: number;
  asking: Promise<void> | null;
  timer?: NodeJS.Timeout;
}

const addresses = new Map<string, Entry>();

const plainOf = (address: string) => address.trim().replace(/^::ffff:(?=\d+\.)/i, "").replace(/^([\d.]+):\d+$/, "$1"); // Some gateways add the port.
const isPublic = (address: string) => isIP(address) !== 0 && !isBlockedAddress(address);

/** What a proxy leaves behind in a request. */
export type ViaHeaders = Readonly<Record<string, string | string[] | undefined>>;

/** A proxy that the server was not told about: then the address is the proxy's, not the person's. */
function unknownProxy(headers: ViaHeaders): boolean {
  const chain = [headers["x-forwarded-for"]].flat().join(",").split(",").filter((one) => one.trim());
  if (chain.length > env.TRUST_PROXY_HOPS) return true;
  return env.TRUST_PROXY_HOPS === 0 && Boolean(headers["x-real-ip"] ?? headers.forwarded);
}

/** The address to ask about: the person's own, or none. */
export function lookupKey(address: string | undefined, headers: ViaHeaders = {}): string | null {
  const plain = plainOf(address ?? "");
  return isPublic(plain) && !unknownProxy(headers) ? plain : null;
}

const textOf = (value: unknown): string | undefined => (typeof value === "string" && /^[\p{L}\p{M}\p{N} .,'’()-]{1,60}$/u.test(value) ? value : undefined);

/** null: no city, or no position. A country alone would put somebody in the middle of it. */
export function readRough(body: unknown): RoughPlace | null {
  const { latitude, longitude, city, region, country_code: country, accuracy } = (body ?? {}) as Record<string, unknown>;
  const number = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? Number(value) : value);
  const place = roundPlace(number(latitude), number(longitude), PHONE_PLACE_DECIMALS);
  const name = textOf(city);
  if (!place || !name || typeof country !== "string" || !/^[A-Z]{2}$/.test(country)) return null;
  const within = textOf(region);
  return {
    place,
    city: { city: name, ...(within && within !== name ? { region: within } : {}), country },
    ...(typeof accuracy === "number" && accuracy > 0 && accuracy < 20_000 ? { accuracyKm: Math.round(accuracy) } : {})
  };
}

async function ask(entry: Entry, key: string): Promise<void> {
  const base = (env.WEATHER_IP_URL.trim() || GEOJS_URL).replace(/\/$/, "");
  const url = `${base}/${encodeURIComponent(key)}.json`;
  try {
    const response = await fetch(url, { headers: { "User-Agent": `TimeSphere/${appVersion.version}`, Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    entry.found = response.status === 200 ? readRough(await readJson(response, MOST_BYTES)) : null;
    if (!response.bodyUsed) await response.body?.cancel();
  } catch {
    // Not in the log: it would name the address.
    entry.found = null;
  }
  entry.until = Date.now() + (entry.found ? KEPT_MS : FAILED_MS);
}

function forget(key: string): void {
  clearTimeout(addresses.get(key)?.timer);
  addresses.delete(key);
}

/** The entry of an address, a new one after its time: an old answer is never given again. */
function entryOf(key: string, now: number): Entry {
  const known = addresses.get(key);
  if (known && (known.asking !== null || now < known.until || known.until === 0)) return known;
  forget(key);
  // The oldest goes first.
  if (addresses.size >= MOST_KEPT) forget(addresses.keys().next().value!);
  const entry: Entry = { found: null, until: 0, asking: null };
  addresses.set(key, entry);
  return entry;
}

async function askInTurn(entry: Entry, key: string): Promise<void> {
  if (!(await turn("address", MOST_A_SECOND))) return;
  await ask(entry, key);
  // The address itself goes too, also when nobody asks again.
  entry.timer = setTimeout(() => {
    if (addresses.get(key) === entry) addresses.delete(key);
  }, entry.until - Date.now()).unref();
}

const switchedOff = () => ["false", "0"].includes(env.WEATHER_IP_LOOKUP.trim().toLowerCase());

/** null: switched off, not known who asks, not found, or the lookup does not answer. Never throws. */
export async function roughPlaceOf(address: string | undefined, headers: ViaHeaders = {}): Promise<RoughPlace | null> {
  if (switchedOff()) return null;
  const key = lookupKey(address, headers);
  if (key === null) return null;
  const entry = entryOf(key, Date.now());
  if (entry.asking === null && entry.until === 0) {
    entry.asking = askInTurn(entry, key).finally(() => {
      entry.asking = null;
    });
    runInBackground(entry.asking, "weather address");
  }
  if (entry.asking) await patiently(entry.asking);
  return entry.found;
}

/** For tests. */
export function forgetAddresses(): void {
  for (const key of [...addresses.keys()]) forget(key);
}
/** For tests. */
export const addressesKept = (): number => addresses.size;
