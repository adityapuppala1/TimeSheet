/** The memory in front of the weather service and its manners towards it, against a stand-in on this machine. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { env } from "../../src/config/env.js";
import { forecastFor, FORGET_MS, forgetWeather, MOST_BYTES, MOST_PLACES, OLDEST_MS, placesKept, wouldAsk } from "../../src/services/weather/met.js";
import { forecastBody, says, startWeatherStub } from "../helpers/weather-stub.js";

const DELHI = { latitude: 28.61, longitude: 77.21 };
const OSLO = { latitude: 59.91, longitude: 10.75 };
const MINUTE = 60_000;
let stub: Awaited<ReturnType<typeof startWeatherStub>>;
let warned: ReturnType<typeof vi.spyOn>;
const before = { contact: env.WEATHER_CONTACT, url: env.WEATHER_API_URL };
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeAll(async () => {
  stub = await startWeatherStub();
  env.WEATHER_CONTACT = "weather@stub.test";
  env.WEATHER_API_URL = stub.url;
});
afterAll(async () => {
  env.WEATHER_CONTACT = before.contact;
  env.WEATHER_API_URL = before.url;
  await stub.stop();
});
beforeEach(() => {
  // Only the clock: the network keeps its own timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  forgetWeather();
  stub.asked.length = 0;
  stub.answers((res, asked) => says(forecastBody(Date.now()))(res, asked));
  warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.useRealTimers());

it("says who asks, for a rounded place and nothing else", async () => {
  expect(await forecastFor(OSLO)).toHaveLength(40);
  expect(stub.asked[0]!.url).toBe("/forecast?lat=59.91&lon=10.75");
  expect(stub.asked[0]!.headers["user-agent"]).toMatch(/^TimeSphere\/\S+ weather@stub\.test$/);
  expect(stub.asked[0]!.headers.cookie).toBeUndefined();
  expect(placesKept()).toEqual(["59.91,10.75"]);
});

it("asks once for many people at a time, and not again before Expires", async () => {
  await Promise.all(Array.from({ length: 20 }, () => forecastFor(OSLO)));
  later(29 * MINUTE);
  await forecastFor(OSLO);
  expect(stub.asked).toHaveLength(1);
  expect(wouldAsk(OSLO)).toBe(false);
  later(4 * MINUTE);
  expect(wouldAsk(OSLO)).toBe(true);
});

it("asks 'anything new?', and 304 keeps what is there", async () => {
  await forecastFor(OSLO);
  later(40 * MINUTE);
  stub.answers(says("", { status: 304 }));
  expect(await forecastFor(OSLO)).toHaveLength(40);
  await vi.waitFor(() => expect(stub.asked).toHaveLength(2));
  expect(stub.asked[1]!.headers["if-modified-since"]).toBe("Thu, 31 Dec 2026 08:00:00 GMT");
});

it("outside the Nordic area not before three hours, whatever Expires says", async () => {
  await forecastFor(DELHI);
  later(179 * MINUTE);
  expect(wouldAsk(DELHI)).toBe(false);
  later(2 * MINUTE);
  expect(wouldAsk(DELHI)).toBe(true);
});

it("a broken, wrong or huge answer shows nothing and is asked for ever less often", async () => {
  for (const answer of [says("{ not json"), says({ properties: { timeseries: "no" } }), says(`{"a":"${"x".repeat(MOST_BYTES)}"}`), says({}, { status: 500 })]) {
    forgetWeather();
    stub.answers(answer);
    expect(await forecastFor(OSLO)).toBeNull();
    expect(wouldAsk(OSLO)).toBe(false);
    later(11 * MINUTE);
    expect(await forecastFor(OSLO)).toBeNull();
    later(11 * MINUTE);
    expect(wouldAsk(OSLO)).toBe(false);
    later(10 * MINUTE);
    expect(wouldAsk(OSLO)).toBe(true);
  }
});

it("follows no redirect", async () => {
  stub.answers(says("", { status: 302, headers: { location: `${stub.url}/elsewhere` } }));
  expect(await forecastFor(OSLO)).toBeNull();
  expect(stub.asked).toHaveLength(1);
});

it.each([[403, 59], [429, 14]])("after %i nothing at all is asked for a while, and the log names no place", async (status, minutes) => {
  stub.answers(says("", { status }));
  await forecastFor(OSLO);
  later(minutes * MINUTE);
  expect(await forecastFor(DELHI)).toBeNull();
  expect(stub.asked).toHaveLength(1);
  later(2 * MINUTE);
  stub.answers(says(forecastBody(Date.now())));
  expect(await forecastFor(DELHI)).not.toBeNull();
  const log = warned.mock.calls.flat().join(" ");
  expect(log).toContain(String(status));
  expect(log).not.toMatch(/59\.91|10\.75|28\.61/);
});

it("shows the last forecast while the service is away, but never one older than six hours", async () => {
  await forecastFor(OSLO);
  stub.answers(says("", { status: 500 }));
  later(OLDEST_MS - MINUTE);
  expect(await forecastFor(OSLO)).not.toBeNull();
  later(2 * MINUTE);
  expect(await forecastFor(OSLO)).toBeNull();
});

it("does not wait for a slow service: null at first, from the memory afterwards", async () => {
  stub.answers((res, asked) => setTimeout(() => says(forecastBody(Date.now()))(res, asked), 3_000));
  const began = performance.now();
  expect(await forecastFor(OSLO)).toBeNull();
  expect(performance.now() - began).toBeLessThan(2_900);
  await vi.waitFor(async () => expect(await forecastFor(OSLO)).not.toBeNull(), { timeout: 3_000 });
  expect(stub.asked).toHaveLength(1);
}, 10_000);

it("when the memory is full, forgets only a place that may be asked about again, and an office in use stays", async () => {
  const place = (i: number) => ({ latitude: 60 + Math.floor(i / 100) / 10, longitude: (i % 100) / 10 });
  await forecastFor(OSLO);
  stub.answers(says({}, { status: 500 }));
  // Two begin in a second: the others are places without an answer, which may go at once.
  for (let i = 0; i < MOST_PLACES - 1; i += 1) await forecastFor(place(i));
  await forecastFor(place(5_000));
  expect(placesKept()).toHaveLength(MOST_PLACES);
  expect(placesKept()).toContain("59.91,10.75");
  expect(wouldAsk(OSLO)).toBe(false);
});

it("forgets a place that nobody asked for in six hours", async () => {
  await forecastFor(DELHI);
  later(FORGET_MS + MINUTE);
  await forecastFor(OSLO);
  expect(placesKept()).toEqual(["59.91,10.75"]);
});
