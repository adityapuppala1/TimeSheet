/** A stand-in for both weather services and for the address lookup on this machine. No test ever calls the real ones. */
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const HOURS = 72;

export interface Asked {
  url: string;
  headers: IncomingHttpHeaders;
}
export type Answer = (res: ServerResponse, asked: Asked) => void;

interface Sky {
  /** WMO codes by hours from now, 0 is the hour that runs. */
  codes?: Record<number, number>;
  air?: number;
  hot?: Record<number, number>;
  wind?: number;
  rain?: number;
}

const columns = <T extends Record<string, unknown>>(rows: T[]) => Object.fromEntries(Object.keys(rows[0]!).map((name) => [name, rows.map((row) => row[name])])) as { [K in keyof T]: T[K][] };

/** Open-Meteo's answer with `timeformat=unixtime`, of a place whose clock is UTC. */
export function forecastBody(from: number, { codes = {}, air = 24, hot = {}, wind = 3, rain = 0 }: Sky = {}) {
  const start = Math.floor(from / HOUR) * HOUR;
  const hour = (i: number) => ({
    time: (start + i * HOUR) / 1_000,
    temperature_2m: hot[i] ?? air,
    apparent_temperature: (hot[i] ?? air) + 2,
    relative_humidity_2m: 60,
    weather_code: codes[i] ?? 0,
    wind_speed_10m: wind,
    wind_direction_10m: 45,
    precipitation: rain,
    precipitation_probability: 30,
    uv_index: 5.4,
    is_day: 1
  });
  const midnight = Math.floor(from / DAY) * DAY;
  const days = [0, 1, 2].map((n) => ({
    time: (midnight + n * DAY) / 1_000,
    temperature_2m_max: air + 6,
    temperature_2m_min: air - 5,
    sunrise: (midnight + n * DAY + 6 * HOUR) / 1_000,
    sunset: (midnight + n * DAY + 18 * HOUR) / 1_000,
    uv_index_max: 8.2
  }));
  const now = Math.floor(from / (HOUR / 4)) * (HOUR / 4);
  return { timezone: "UTC", utc_offset_seconds: 0, current: { ...hour(0), time: now / 1_000 }, hourly: columns(Array.from({ length: HOURS }, (_, i) => hour(i))), daily: columns(days) };
}

interface MetSky {
  /** Their words for the sky, by hours from now, 0 is the hour that runs. */
  symbols?: Record<number, string>;
  air?: number;
  hot?: Record<number, number>;
  wind?: number;
  /** Rain of the hour that begins then. */
  mm?: Record<number, number>;
  feels?: number;
}

/** The Norwegian Meteorological Institute's answer: 60 hours one by one, then every sixth. */
export function metBody(from: number, { symbols = {}, air = 24, hot = {}, wind = 3, mm = {}, feels }: MetSky = {}) {
  const start = Math.floor(from / HOUR) * HOUR;
  const entry = (i: number, hourly: boolean) => ({
    time: new Date(start + i * HOUR).toISOString().replace(".000", ""),
    data: {
      instant: { details: { air_temperature: hot[i] ?? air, relative_humidity: 60, wind_speed: wind, wind_from_direction: 45, ultraviolet_index_clear_sky: 5.4, ...(feels === undefined ? {} : { apparent_air_temperature: feels }) } },
      ...(hourly ? { next_1_hours: { summary: { symbol_code: symbols[i] ?? "clearsky_day" }, details: { precipitation_amount: mm[i] ?? 0 } } } : {}),
      next_6_hours: { summary: { symbol_code: "cloudy" }, details: {} }
    }
  });
  const timeseries = [...Array.from({ length: 60 }, (_, i) => entry(i, true)), ...Array.from({ length: 6 }, (_, i) => entry(60 + i * 6, false))];
  return { type: "Feature", properties: { meta: { updated_at: new Date(start).toISOString() }, timeseries } };
}

/** What GeoJS says about an address. */
export const roughBody = (more: Record<string, unknown> = {}) => ({ ip: "203.0.113.7", latitude: "17.3850", longitude: "78.4867", city: "Hyderabad", region: "Telangana", country_code: "IN", accuracy: 20, ...more });

export const says =
  (body: unknown, { status = 200, headers = {} }: { status?: number; headers?: Record<string, string> } = {}): Answer =>
  (res) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };

export async function startWeatherStub() {
  const asked: Asked[] = [];
  let answer: Answer = says(metBody(Date.now()));
  const server = createServer((req, res) => {
    const one = { url: req.url ?? "", headers: req.headers };
    asked.push(one);
    answer(res, one);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/forecast`,
    asked,
    answers: (next: Answer) => {
      answer = next;
    },
    stop: () => {
      server.closeAllConnections();
      return new Promise((done) => server.close(done));
    }
  };
}
