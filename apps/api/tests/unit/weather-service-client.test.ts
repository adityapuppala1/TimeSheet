/** The memory in front of the two weather services and the address lookup, and how they are asked, against a stand-in on this machine. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env.js";
import { forgetBegun, mayBegin, withinBudget } from "../../src/services/weather/fetch-limits.js";
import { addressesKept, forgetAddresses, lookupKey, roughPlaceOf } from "../../src/services/weather/ip-place.js";
import { FORGET_MS, forecastFor, forgetWeather, MOST_BYTES, MOST_PLACES, placesKept, wouldAsk } from "../../src/services/weather/forecast-memory.js";
import { CALLS_A_DAY, CALLS_EACH, FRESH_MS } from "../../src/services/weather/open-meteo.js";
import { forecastBody, metBody, roughBody, says, startWeatherStub } from "../helpers/weather-stub.js";

const DELHI = { latitude: 28.61, longitude: 77.21 };
const OSLO = { latitude: 59.91, longitude: 10.75 };
const KEY = "secret-key-123";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
let stub: Awaited<ReturnType<typeof startWeatherStub>>;
let warned: ReturnType<typeof vi.spyOn>;
const before = { contact: env.WEATHER_CONTACT, key: env.WEATHER_API_KEY, url: env.WEATHER_API_URL, ip: env.WEATHER_IP_URL, lookup: env.WEATHER_IP_LOOKUP };
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeAll(async () => {
  stub = await startWeatherStub();
  env.WEATHER_API_URL = stub.url;
  env.WEATHER_IP_URL = stub.url.replace("/forecast", "/ip/geo");
});
afterAll(async () => {
  Object.assign(env, { WEATHER_CONTACT: before.contact, WEATHER_API_KEY: before.key, WEATHER_API_URL: before.url, WEATHER_IP_URL: before.ip, WEATHER_IP_LOOKUP: before.lookup });
  await stub.stop();
});
beforeEach(() => {
  // Only the clock: the network keeps its own timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  env.WEATHER_API_KEY = "";
  env.WEATHER_CONTACT = "it@acme.example";
  env.WEATHER_IP_LOOKUP = "true";
  forgetWeather();
  forgetAddresses();
  stub.asked.length = 0;
  // Each service in its own shape: a question in the wrong one gets no forecast.
  stub.answers((res, asked) => says(asked.url.includes("latitude=") ? forecastBody(Date.now()) : metBody(Date.now()))(res, asked));
  warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.useRealTimers());

const askedFor = (i = 0) => new URL(stub.asked[i]!.url, stub.url).searchParams;

it("without a key asks the Norwegian institute for a rounded place, says who asks, and nothing about anybody", async () => {
  const forecast = (await forecastFor(OSLO))!;
  expect([forecast.source, forecast.hours.length]).toEqual(["met", 60]);
  expect(Object.fromEntries(askedFor())).toEqual({ lat: "59.9", lon: "10.8" });
  expect(stub.asked[0]!.headers["user-agent"]).toMatch(/^TimeSphere\/\S+ it@acme\.example$/);
  expect(stub.asked[0]!.headers.cookie).toBeUndefined();
  expect(placesKept()).toEqual(["59.9,10.8"]);
});

it("a contact that no header can carry breaks nothing: the address of this installation stands there", async () => {
  env.WEATHER_CONTACT = "büro@acme.example\r\nX-Evil: 1";
  expect(await forecastFor(OSLO)).not.toBeNull();
  expect(stub.asked[0]!.headers["user-agent"]).toMatch(/^TimeSphere\/\S+ https?:\/\/[\x21-\x7e]+$/);
  expect(stub.asked[0]!.headers["x-evil"]).toBeUndefined();
});

it("asks on a grid of a tenth of a degree, so the people of one city share a question", async () => {
  await forecastFor({ latitude: 17.39, longitude: 78.49 });
  await forecastFor({ latitude: 17.44, longitude: 78.52 });
  expect(stub.asked).toHaveLength(1);
  expect([askedFor().get("lat"), askedFor().get("lon")]).toEqual(["17.4", "78.5"]);
});

describe("the Norwegian rules", () => {
  const good = (expiresIn: number, more: Record<string, string> = {}) => says(metBody(Date.now()), { headers: { expires: new Date(Date.now() + expiresIn).toUTCString(), "last-modified": "Thu, 31 Dec 2026 08:00:00 GMT", ...more } });

  it("never asks again before Expires", async () => {
    stub.answers(good(5 * HOUR));
    await forecastFor(DELHI);
    later(5 * HOUR - MINUTE);
    expect(wouldAsk(DELHI)).toBe(false);
    expect(await forecastFor(DELHI)).not.toBeNull();
    expect(stub.asked).toHaveLength(1);
    // Up to five minutes later, and never on the full hour.
    later(10 * MINUTE);
    expect(wouldAsk(DELHI)).toBe(true);
  });
  it("waits three hours, half an hour in the Nordic countries, when Expires is sooner or already over", async () => {
    stub.answers(good(-MINUTE));
    await forecastFor(DELHI);
    await forecastFor(OSLO);
    later(29 * MINUTE);
    expect([wouldAsk(DELHI), wouldAsk(OSLO)]).toEqual([false, false]);
    later(10 * MINUTE);
    expect([wouldAsk(DELHI), wouldAsk(OSLO)]).toEqual([false, true]);
    later(140 * MINUTE);
    expect(wouldAsk(DELHI)).toBe(false);
    later(10 * MINUTE);
    expect(wouldAsk(DELHI)).toBe(true);
  });
  it("then asks whether it changed, and keeps the forecast on \"no\"", async () => {
    stub.answers(good(MINUTE));
    const first = await forecastFor(OSLO);
    later(40 * MINUTE);
    stub.answers(says("", { status: 304, headers: { expires: new Date(Date.now() + 2 * HOUR).toUTCString() } }));
    await forecastFor(OSLO);
    await vi.waitFor(() => expect(stub.asked).toHaveLength(2));
    await vi.waitFor(() => expect(wouldAsk(OSLO)).toBe(false));
    expect([stub.asked[0]!.headers["if-modified-since"], stub.asked[1]!.headers["if-modified-since"]]).toEqual([undefined, "Thu, 31 Dec 2026 08:00:00 GMT"]);
    later(HOUR);
    expect([wouldAsk(OSLO), await forecastFor(OSLO)]).toEqual([false, first]);
    // And the next question still says which one we have.
    later(80 * MINUTE);
    await forecastFor(OSLO);
    await vi.waitFor(() => expect(stub.asked[2]?.headers["if-modified-since"]).toBe("Thu, 31 Dec 2026 08:00:00 GMT"));
  });
  it("a 304 for a forecast that is not here is none", async () => {
    stub.answers(says("", { status: 304 }));
    expect(await forecastFor(OSLO)).toBeNull();
  });
  it("203 is a forecast, and said once: that version ends soon", async () => {
    stub.answers(says(metBody(Date.now()), { status: 203 }));
    expect([await forecastFor(OSLO), await forecastFor(DELHI)]).not.toContain(null);
    expect(warned.mock.calls.flat().filter((line) => String(line).includes("203"))).toHaveLength(1);
  });
});

describe("with the key of a paid plan", () => {
  beforeEach(() => {
    env.WEATHER_API_KEY = KEY;
  });
  it("asks Open-Meteo, for little", async () => {
    const forecast = (await forecastFor(OSLO))!;
    expect([forecast.source, forecast.hours.length]).toEqual(["open-meteo", 72]);
    expect([askedFor().get("latitude"), askedFor().get("longitude"), askedFor().get("timezone"), askedFor().get("apikey")]).toEqual(["59.9", "10.8", "auto", KEY]);
    expect(stub.asked[0]!.headers["user-agent"]).toMatch(/^TimeSphere\/\S+$/);
    const variables = ["current", "hourly", "daily"].flatMap((name) => askedFor().get(name)!.split(","));
    expect(variables.length / 10).toBe(CALLS_EACH);
  });
  it("not again for a quarter of an hour, and shows none older than three hours", async () => {
    await forecastFor(OSLO);
    later(FRESH_MS - MINUTE);
    expect(wouldAsk(OSLO)).toBe(false);
    later(2 * MINUTE);
    expect(wouldAsk(OSLO)).toBe(true);
    stub.answers(says("", { status: 500 }));
    later(2.5 * HOUR);
    expect(await forecastFor(OSLO)).not.toBeNull();
    later(HOUR);
    expect(await forecastFor(OSLO)).toBeNull();
  });
  it("a refusal names neither the key nor the place", async () => {
    stub.answers(says({ error: true }, { status: 400 }));
    expect(await forecastFor(OSLO)).toBeNull();
    const log = warned.mock.calls.flat().join(" ");
    expect(log).toContain("WEATHER_API_KEY");
    expect(log).not.toMatch(/secret|59\.9|10\.[78]/);
  });
  it("stops at the day's budget, says so once, and asks again the next day", async () => {
    expect(withinBudget("forecast", CALLS_A_DAY - 1, CALLS_A_DAY, Date.now())).toBe(true);
    expect(await forecastFor(OSLO)).toBeNull();
    expect(await forecastFor(DELHI)).toBeNull();
    expect(stub.asked).toHaveLength(0);
    expect(warned.mock.calls).toHaveLength(1);
    later(24 * HOUR);
    expect(await forecastFor(OSLO)).not.toBeNull();
  });
  it("\"too many\" never silences the server for longer than a quarter of an hour", async () => {
    stub.answers(says("", { status: 429 }));
    for (let i = 0; i < 8; i += 1) {
      await forecastFor({ latitude: 30 + i, longitude: 70 });
      later(16 * MINUTE);
    }
    expect(stub.asked).toHaveLength(8);
  });
});

it("says when it asks, and not for an answer from memory", async () => {
  const started = vi.fn();
  await forecastFor(OSLO, started);
  await forecastFor(OSLO, started);
  expect(started).toHaveBeenCalledTimes(1);
});

it("waits a moment for its turn when many places ask in one second", async () => {
  const many = Array.from({ length: 8 }, (_, i) => forecastFor({ latitude: 20 + i, longitude: 70 }));
  // Only the clock is faked: the second ends while they wait.
  await new Promise((done) => setTimeout(done, 300));
  later(1_100);
  for (const forecast of await Promise.all(many)) expect(forecast).not.toBeNull();
  expect(stub.asked).toHaveLength(8);
});

it("asks once for many people at a time", async () => {
  await Promise.all(Array.from({ length: 20 }, () => forecastFor(OSLO)));
  expect(stub.asked).toHaveLength(1);
});

it("a broken, wrong or huge answer shows nothing and is asked for ever less often", async () => {
  for (const answer of [says("{ not json"), says({ properties: "no" }), says(`{"a":"${"x".repeat(MOST_BYTES)}"}`), says({}, { status: 500 })]) {
    forgetWeather();
    stub.answers(answer);
    expect(await forecastFor(OSLO)).toBeNull();
    expect(wouldAsk(OSLO)).toBe(false);
    later(3 * MINUTE);
    expect(await forecastFor(OSLO)).toBeNull();
    later(3 * MINUTE);
    expect(wouldAsk(OSLO)).toBe(false);
    later(2 * MINUTE);
    expect(wouldAsk(OSLO)).toBe(true);
  }
});

it("follows no redirect", async () => {
  stub.answers(says("", { status: 302, headers: { location: `${stub.url}/elsewhere` } }));
  expect(await forecastFor(OSLO)).toBeNull();
  expect(stub.asked).toHaveLength(1);
});

it.each([[403, 59], [429, 4]])("after %i nothing at all is asked for a while, and the log names no place", async (status, minutes) => {
  stub.answers(says("", { status }));
  await forecastFor(OSLO);
  later(minutes * MINUTE);
  expect(await forecastFor(DELHI)).toBeNull();
  expect(stub.asked).toHaveLength(1);
  later(2 * MINUTE);
  forgetBegun();
  stub.answers(says(metBody(Date.now())));
  expect(await forecastFor(DELHI)).not.toBeNull();
  const log = warned.mock.calls.flat().join(" ");
  expect(log).toContain(String(status));
  expect(log).not.toMatch(/59\.9|10\.8|28\.6/);
});

it.each([[403, 61], [429, 6]])("many refusals with %i at the same moment are one: the wait doesn't grow with each", async (status, minutes) => {
  stub.answers(says("", { status }));
  await Promise.all([OSLO, DELHI, { latitude: 1, longitude: 1 }, { latitude: 2, longitude: 2 }].map((place) => forecastFor(place)));
  expect(stub.asked).toHaveLength(4);
  expect(warned).toHaveBeenCalledTimes(1);
  later(minutes * MINUTE);
  forgetBegun();
  stub.answers(says(metBody(Date.now())));
  expect(await forecastFor({ latitude: 3, longitude: 3 })).not.toBeNull();
});

describe("answers that arrive during a pause", () => {
  /** The first question gets "too many" at once, the second this answer a little later. */
  const lateAnswer = async (late: ReturnType<typeof says>) => {
    let asked = 0;
    stub.answers((res, one) => {
      asked += 1;
      if (asked === 1) says("", { status: 429 })(res, one);
      else setTimeout(() => late(res, one), 150);
    });
    await Promise.all([forecastFor(OSLO), forecastFor(DELHI)]);
    forgetBegun();
  };
  const waits = () => warned.mock.calls.flat().map(String);

  it("\"forbidden\" after \"too many\" still gives its own longer pause, and its hint", async () => {
    await lateAnswer(says("", { status: 403 }));
    expect(waits()).toHaveLength(2);
    expect(waits()[1]).toMatch(/403.* 60 minutes.*Check /);
    later(55 * MINUTE);
    expect(await forecastFor({ latitude: 1, longitude: 1 })).toBeNull();
    expect(stub.asked).toHaveLength(2);
  });
  it("a good one is kept, and the next \"too many\" still waits longer than the first", async () => {
    await lateAnswer(says(metBody(Date.now())));
    expect(await forecastFor(DELHI)).not.toBeNull();
    later(6 * MINUTE);
    stub.answers(says("", { status: 429 }));
    await forecastFor({ latitude: 1, longitude: 1 });
    const minutes = waits().map((line) => Number(/for (\d+) minutes/.exec(line)![1]));
    expect(minutes).toHaveLength(2);
    expect(minutes[1]).toBeGreaterThan(minutes[0]!);
  });
});

it("shows the last forecast while the service is away, but never one older than six hours", async () => {
  await forecastFor(OSLO);
  stub.answers(says("", { status: 500 }));
  later(6 * HOUR - MINUTE);
  expect(await forecastFor(OSLO)).not.toBeNull();
  later(2 * MINUTE);
  expect(await forecastFor(OSLO)).toBeNull();
});

it("does not wait for a slow service: null at first, from the memory afterwards", async () => {
  stub.answers((res, asked) => setTimeout(() => says(metBody(Date.now()))(res, asked), 3_000));
  const began = performance.now();
  expect(await forecastFor(OSLO)).toBeNull();
  expect(performance.now() - began).toBeLessThan(2_900);
  await vi.waitFor(async () => expect(await forecastFor(OSLO)).not.toBeNull(), { timeout: 3_000 });
  expect(stub.asked).toHaveLength(1);
}, 10_000);

it("when the memory is full, the oldest place goes and a new one still gets its answer. One in use stays", async () => {
  const place = (i: number) => ({ latitude: 60 + Math.floor(i / 100) / 10, longitude: (i % 100) / 10 });
  // One question, and then "too many": after it the places are kept and nothing is asked.
  await forecastFor(DELHI);
  stub.answers(says("", { status: 429 }));
  await forecastFor(OSLO);
  for (let i = 0; i < MOST_PLACES - 2; i += 1) await forecastFor(place(i));
  await forecastFor(OSLO);
  await forecastFor(place(5_000));
  expect(placesKept()).toHaveLength(MOST_PLACES);
  expect(placesKept()).toContain("59.9,10.8");
  expect(placesKept()).not.toContain("60,0");
  expect(placesKept().at(-1)).toBe("65,0");
});

it("a place that had to go before its time is not asked for before its time", async () => {
  await forecastFor(DELHI);
  for (let i = 0; i < MOST_PLACES; i += 1) {
    later(210);
    await forecastFor({ latitude: Math.floor(i / 100) / 10, longitude: (i % 100) / 10 });
  }
  expect(placesKept()).not.toContain("28.6,77.2");
  expect(stub.asked).toHaveLength(MOST_PLACES + 1);
  expect([wouldAsk(DELHI), await forecastFor(DELHI)]).toEqual([false, null]);
  later(4 * HOUR);
  expect(wouldAsk(DELHI)).toBe(true);
}, 60_000);

it("forgets a place that nobody asked for in six hours", async () => {
  await forecastFor(DELHI);
  later(FORGET_MS + MINUTE);
  await forecastFor(OSLO);
  expect(placesKept()).toEqual(["59.9,10.8"]);
});

describe("a rough place from the internet address", () => {
  it("asks about nobody when a proxy stands in between that the server was not told about", async () => {
    const hops = env.TRUST_PROXY_HOPS;
    try {
      env.TRUST_PROXY_HOPS = 0;
      // The proxy itself has an address of the open internet.
      for (const headers of [{ "x-forwarded-for": "8.8.4.4" }, { "x-real-ip": "8.8.4.4" }, { forwarded: "for=8.8.4.4" }]) expect(lookupKey("8.8.8.8", headers)).toBeNull();
      for (const headers of [{ "x-forwarded-for": "8.8.8.8" }, { "x-forwarded-for": "192.168.0.9" }, { "x-real-ip": "8.8.8.8" }, { forwarded: "for=8.8.8.8" }]) expect(lookupKey("172.18.0.2", headers)).toBeNull();
      expect(await roughPlaceOf("172.18.0.2", { "x-forwarded-for": "8.8.8.8" })).toBeNull();
      expect(stub.asked).toHaveLength(0);
      env.TRUST_PROXY_HOPS = 1;
      expect(lookupKey("8.8.8.8", { "x-forwarded-for": "8.8.8.8", "x-real-ip": "8.8.8.8" })).toBe("8.8.8.8");
      expect(lookupKey("8.8.8.8:51000", { "x-forwarded-for": "8.8.8.8:51000" })).toBe("8.8.8.8");
      expect(lookupKey("8.8.8.8", { "x-forwarded-for": "8.8.4.4, 8.8.8.8" })).toBeNull();
      for (const hidden of ["192.168.0.9", "172.18.0.1", "100.101.1.2"]) expect(lookupKey(hidden, { "x-forwarded-for": hidden })).toBeNull();
      expect(lookupKey("10.0.0.2", { "x-forwarded-for": "8.8.8.8, 10.0.0.9" })).toBeNull();
    } finally {
      env.TRUST_PROXY_HOPS = hops;
    }
  });

  it("forgets an address after an hour, and never gives the old answer again", async () => {
    stub.answers(says(roughBody()));
    await roughPlaceOf("8.8.8.8");
    expect(addressesKept()).toBe(1);
    later(61 * MINUTE);
    stub.answers(says("", { status: 500 }));
    expect(await roughPlaceOf("8.8.8.8")).toBeNull();
    // Also when no question can be asked about it now.
    forgetAddresses();
    forgetBegun();
    stub.answers(says(roughBody()));
    await roughPlaceOf("8.8.8.8");
    later(61 * MINUTE);
    while (mayBegin("address", 3, Date.now()));
    expect(await roughPlaceOf("8.8.8.8")).toBeNull();
  }, 10_000);

  it.each(["false", "0", " FALSE "])("is off with %s", async (value) => {
    env.WEATHER_IP_LOOKUP = value;
    expect(await roughPlaceOf("8.8.8.8")).toBeNull();
    expect(stub.asked).toHaveLength(0);
  });

  it("asks about the person's address, and about nobody for a private one", () => {
    expect(lookupKey("203.0.113.7")).toBeNull();
    expect(lookupKey("8.8.8.8")).toBe("8.8.8.8");
    expect(lookupKey("::ffff:8.8.8.8")).toBe("8.8.8.8");
    for (const hidden of ["127.0.0.1", "::1", "10.1.2.3", "192.168.0.4", "fd00::1", "not an address", undefined, "8.8.8.8/../x"]) expect(lookupKey(hidden), String(hidden)).toBeNull();
  });

  it("is rounded, asked once an hour, and needs a city", async () => {
    stub.answers(says(roughBody()));
    const found = await roughPlaceOf("8.8.8.8");
    expect(found).toEqual({ place: { latitude: 17.39, longitude: 78.49 }, city: { city: "Hyderabad", region: "Telangana", country: "IN" }, accuracyKm: 20 });
    await roughPlaceOf("8.8.8.8");
    expect(stub.asked.map((a) => a.url)).toEqual(["/ip/geo/8.8.8.8.json"]);
    later(61 * MINUTE);
    await roughPlaceOf("8.8.8.8");
    expect(stub.asked).toHaveLength(2);
    forgetAddresses();
    forgetBegun();
    stub.answers(says(roughBody({ city: "" })));
    expect(await roughPlaceOf("8.8.8.8")).toBeNull();
    expect(stub.asked).toHaveLength(3);
  });

  it("gives nothing when it fails or is switched off, and logs no address", async () => {
    stub.answers(says("{ nope"));
    expect(await roughPlaceOf("8.8.8.8")).toBeNull();
    env.WEATHER_IP_LOOKUP = "false";
    forgetAddresses();
    stub.asked.length = 0;
    expect(await roughPlaceOf("8.8.8.8")).toBeNull();
    expect(stub.asked).toHaveLength(0);
    expect(warned.mock.calls.flat().join(" ")).not.toContain("8.8.8.8");
  });
});
