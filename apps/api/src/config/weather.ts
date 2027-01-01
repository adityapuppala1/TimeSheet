/**
 * The weather's addresses and its server settings, checked at boot (env.ts). No imports from services.
 *
 * Two services, one at a time. Without a key the Norwegian Meteorological Institute is asked: the whole world, free for paid apps too (CC BY
 * 4.0, https://docs.api.met.no/doc/FAQ). With WEATHER_API_KEY, the key of a paid plan, it is Open-Meteo. Their free address is for
 * non-commercial use only (https://open-meteo.com/en/terms), so nothing is ever sent to them without a key.
 */
export const MET_NORWAY_URL = "https://api.met.no/weatherapi/locationforecast/2.0/complete";
export const OPEN_METEO_URL = "https://customer-api.open-meteo.com/v1/forecast";
/** A rough place for an internet address, without a key, also for business use (https://www.geojs.io/docs/faq/). They keep no access log. */
export const GEOJS_URL = "https://get.geojs.io/v1/ip/geo";

export function weatherKeyProblem(raw: string | undefined): string | null {
  const value = raw?.trim();
  return !value || /^[\w-]{8,200}$/.test(value) ? null : "WEATHER_API_KEY must be the key as Open-Meteo gives it: letters, digits and dashes.";
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** https, or a program on this very machine for a trial. */
export function weatherUrlProblem(raw: string | undefined, name = "WEATHER_API_URL"): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const wrong = `${name} must be an https:// address without a name, password or question mark.`;
  if (!URL.canParse(value)) return wrong;
  const url = new URL(value);
  const safe = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  return safe && !url.username && !url.password && !url.search && !url.hash ? null : wrong;
}

const isOf = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** The address of one service with the settings of the other: Open-Meteo without a key, or the key sent to somebody else. */
export function weatherPairProblem(rawUrl: string | undefined, rawKey: string | undefined): string | null {
  const url = rawUrl?.trim() ?? "";
  if (!URL.canParse(url)) return null;
  const host = new URL(url).hostname;
  const key = Boolean(rawKey?.trim());
  if (!key && isOf(host, "open-meteo.com")) return "WEATHER_API_URL is Open-Meteo's, which needs the WEATHER_API_KEY of a paid plan. Leave it empty to use the free service.";
  if (key && isOf(host, "met.no")) return "WEATHER_API_KEY is for Open-Meteo, but WEATHER_API_URL is that of the Norwegian Meteorological Institute. Leave one of them empty.";
  return null;
}

const plainAscii = (value: string) => (/^[\x20-\x7E]{1,200}$/.test(value) ? value : "");

/**
 * Whom the weather service can write to about this server: WEATHER_CONTACT, else the address of this installation. It stands in a header, so
 * only printable ASCII; an address with other letters is written the way browsers send it. "": neither can be said that way.
 */
export function weatherContact(contact: string, appBaseUrl: string): string {
  const own = contact.trim();
  const asUrl = /^https?:/i.test(own) && URL.canParse(own) ? new URL(own).href : own;
  return plainAscii(asUrl) || (URL.canParse(appBaseUrl) ? plainAscii(new URL(appBaseUrl).origin) : "");
}
