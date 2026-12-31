/** A stand-in for the weather service on this machine. No test ever calls the real one. */
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const HOUR = 3_600_000;

export interface Asked {
  url: string;
  headers: IncomingHttpHeaders;
}
export type Answer = (res: ServerResponse, asked: Asked) => void;

/** `symbols`: by hours from now, 0 is the hour that runs. */
export function forecastBody(from: number, { symbols = {}, air = 24, hot = {}, wind = 3 }: { symbols?: Record<number, string>; air?: number; hot?: Record<number, number>; wind?: number } = {}) {
  const start = Math.floor(from / HOUR) * HOUR;
  const timeseries = Array.from({ length: 40 }, (_, i) => ({
    time: new Date(start + i * HOUR).toISOString().replace(".000", ""),
    data: {
      instant: { details: { air_temperature: hot[i] ?? air, wind_speed: wind } },
      next_1_hours: { summary: { symbol_code: symbols[i] ?? "clearsky_day" }, details: {} },
      next_6_hours: { summary: { symbol_code: "cloudy" }, details: {} }
    }
  }));
  return { type: "Feature", properties: { meta: { updated_at: new Date(start).toISOString() }, timeseries } };
}

export const says =
  (body: unknown, { status = 200, expiresIn = 30 * 60_000, headers = {} }: { status?: number; expiresIn?: number; headers?: Record<string, string> } = {}): Answer =>
  (res) => {
    res.writeHead(status, { "content-type": "application/json", expires: new Date(Date.now() + expiresIn).toUTCString(), "last-modified": "Thu, 31 Dec 2026 08:00:00 GMT", ...headers });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };

export async function startWeatherStub() {
  const asked: Asked[] = [];
  let answer: Answer = says(forecastBody(Date.now()));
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
