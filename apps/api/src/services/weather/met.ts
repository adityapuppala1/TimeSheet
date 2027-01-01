/**
 * The Norwegian Meteorological Institute's forecast for any place on earth (Locationforecast 2.0), the service asked without a key.
 *
 * THEIR RULES (https://docs.api.met.no/doc/TermsOfService and the Locationforecast FAQ): say who asks and how to reach them; at most four
 * decimals (we send one); not again before `Expires`, nor sooner than half of the time in which a forecast is renewed, and then with
 * If-Modified-Since; spread the questions, never on the full hour; 203 means that this version ends soon.
 *
 * NOT IN IT, and so worked out here: sunrise, sunset and night (sun.ts), and what it feels like when they send none. The chance of rain is
 * given for the Nordic countries only and the UV index for a sky without clouds only: the first is left out, the second too under clouds.
 */
import type { WeatherCode, WeatherPlace } from "@timesheet/shared";
import { env } from "../../config/env.js";
import { appVersion } from "../../config/version.js";
import { MET_NORWAY_URL, weatherContact } from "../../config/weather.js";
import { asObject, HOURS_KEPT, listOf, numberIn, skyOf, type Forecast, type ForecastHour } from "./forecast.js";
import { HOUR, MINUTE, type Provider } from "./provider.js";
import { isNight, sunTimes } from "./sun.js";

/** null: a word this version does not know. */
export function codeOfSymbol(symbol: string): WeatherCode | null {
  if (symbol.includes("thunder")) return "storm";
  if (symbol.includes("snow")) return "snow";
  if (symbol.includes("rain") || symbol.includes("sleet")) return "rain";
  if (symbol.startsWith("fog")) return "fog";
  if (/^(?:clearsky|fair)/.test(symbol)) return "clear";
  return /^(?:partly)?cloudy/.test(symbol) ? "cloud" : null;
}

/**
 * What it feels like in the shade, in wind: the Australian apparent temperature (Steadman 1994, as the Bureau of Meteorology publishes it).
 * Temperature in degrees Celsius, humidity in percent, wind in metres a second.
 */
export function steadman(temperature: number, humidity: number | null, wind: number | null): number | null {
  if (humidity === null || wind === null) return null;
  const vapour = (humidity / 100) * 6.105 * Math.exp((17.27 * temperature) / (237.7 + temperature));
  return temperature + 0.33 * vapour - 0.7 * wind - 4;
}

/** One entry of their series, and the rain of the hour that begins with it. null: broken, or an entry that stands for six hours. */
function entryOf(entry: unknown, place: WeatherPlace): { hour: ForecastHour; coming: number | null } | null {
  const { time, data } = asObject(entry);
  const { instant, next_1_hours: next } = asObject(data);
  const figures = asObject(asObject(instant).details);
  const at = typeof time === "string" ? Date.parse(time) : Number.NaN;
  const temperature = numberIn(figures.air_temperature, -95, 70);
  const symbol = asObject(asObject(next).summary).symbol_code;
  if (!Number.isFinite(at) || temperature === null || typeof symbol !== "string") return null;
  const code = codeOfSymbol(symbol);
  const humidity = numberIn(figures.relative_humidity, 0, 100);
  const wind = numberIn(figures.wind_speed, 0, 150);
  return {
    hour: {
      at,
      temperature,
      code: skyOf(code, temperature, wind),
      // Not from their word: many, such as "rain", are the same by day and by night.
      night: isNight(place, at),
      feelsLike: numberIn(figures.apparent_air_temperature, -120, 90) ?? steadman(temperature, humidity, wind),
      humidity,
      wind,
      windFrom: numberIn(figures.wind_from_direction, 0, 360),
      rain: null,
      chance: null,
      uv: code === "clear" ? numberIn(figures.ultraviolet_index_clear_sky, 0, 30) : null
    },
    coming: numberIn(asObject(asObject(next).details).precipitation_amount, 0, 500)
  };
}

/** null: not a forecast. One broken hour is left out, not trusted. */
export function readMet(body: unknown, place: WeatherPlace): Forecast | null {
  const entries = listOf(asObject(asObject(body).properties).timeseries)
    .slice(0, HOURS_KEPT)
    .flatMap((entry) => entryOf(entry, place) ?? [])
    .sort((a, b) => a.hour.at - b.hour.at);
  const first = entries[0];
  if (!first) return null;
  // Theirs is the rain of the hour that begins, ours that of the hour that ends.
  const rain = new Map(entries.map(({ hour, coming }) => [hour.at + HOUR, coming]));
  const hours = entries.map(({ hour }) => ({ ...hour, rain: rain.get(hour.at) ?? null }));
  return { source: "met", current: null, hours, days: [], ...sunTimes(place, first.hour.at) };
}

const nordic = ({ latitude, longitude }: WeatherPlace) => latitude >= 54 && latitude <= 72 && longitude >= -25 && longitude <= 32;

/** A moment in the minutes around a full hour moves past them. */
export function offTheHour(at: number): number {
  const into = at % HOUR;
  return into < 2 * MINUTE || into > 59 * MINUTE ? at + 3 * MINUTE : at;
}

function askAgainAt(headers: Headers, place: WeatherPlace, now: number): number {
  const said = Date.parse(headers.get("expires") ?? "");
  const expires = Number.isFinite(said) ? Math.min(said, now + 24 * HOUR) : 0;
  // They renew the Nordic forecast every hour and the others every six, and ask to wait half of that.
  const earliest = Math.max(expires, now + (nordic(place) ? 30 * MINUTE : 3 * HOUR));
  // Not all places and servers in the same minute. No secret, so any random number will do.
  // eslint-disable-next-line sonarjs/pseudo-random
  return offTheHour(earliest + Math.random() * 5 * MINUTE);
}

const userAgent = () => `TimeSphere/${appVersion.version} ${weatherContact(env.WEATHER_CONTACT, env.APP_BASE_URL)}`.trim();

export const met: Provider = {
  source: "met",
  request: ({ latitude, longitude }) => {
    const url = new URL(env.WEATHER_API_URL.trim() || MET_NORWAY_URL);
    url.search = new URLSearchParams({ lat: String(latitude), lon: String(longitude) }).toString();
    return { url, headers: { "User-Agent": userAgent() } };
  },
  read: readMet,
  askAgainAt,
  // Outside the Nordic countries they renew it every six hours.
  oldestMs: 6 * HOUR,
  refused: { statuses: [403], check: "WEATHER_CONTACT" },
  tooMany: { first: 5 * MINUTE, most: HOUR }
};
