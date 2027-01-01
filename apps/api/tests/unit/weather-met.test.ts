/** The forecast of the Norwegian Meteorological Institute as plain figures: what it says, what is worked out here, and what is left out. */
import { describe, expect, it } from "vitest";
import { MET_NORWAY_URL, OPEN_METEO_URL, weatherContact, weatherPairProblem } from "../../src/config/weather.js";
import { weatherNow } from "../../src/services/weather/forecast.js";
import { codeOfSymbol, offTheHour, readMet, steadman } from "../../src/services/weather/met.js";
import { readingsNow } from "../../src/services/weather/readings.js";
import { isNight, sunTimes } from "../../src/services/weather/sun.js";
import { metBody } from "../helpers/weather-stub.js";

const NOW = Date.parse("2026-07-01T12:20:00Z");
const HOUR = 3_600_000;
const MINUTE = 60_000;
const LONDON = { latitude: 51.5, longitude: -0.1 };
const read = (sky: Parameters<typeof metBody>[1] = {}, now = NOW, place = LONDON) => readMet(metBody(now, sky), place)!;
const readings = (sky: Parameters<typeof metBody>[1] = {}, now = NOW, timeZone = "Europe/London") => {
  const forecast = read(sky, now);
  return readingsNow(forecast, weatherNow(forecast, now)!, now, { timeZone, longitude: LONDON.longitude });
};
const near = (found: number | undefined, expected: string, minutes = 2) => expect(Math.abs(found! - Date.parse(expected)) / MINUTE, `${new Date(found!).toISOString()} for ${expected}`).toBeLessThan(minutes);

describe("reading the answer", () => {
  it("refuses what is no forecast, and leaves out a broken hour", () => {
    for (const wrong of [null, "x", 7, [], {}, { properties: {} }, { properties: { timeseries: "no" } }, { properties: { timeseries: [{ time: "soon" }] } }]) expect(readMet(wrong, LONDON)).toBeNull();
    const body = metBody(NOW);
    const count = readMet(body, LONDON)!.hours.length;
    body.properties.timeseries[1]!.data.instant.details.air_temperature = 900;
    body.properties.timeseries[2]!.time = "soon";
    expect(readMet(body, LONDON)!.hours).toHaveLength(count - 2);
  });
  it.each([
    ["clearsky_day", "clear"], ["fair_night", "clear"], ["partlycloudy_day", "cloud"], ["cloudy", "cloud"], ["fog", "fog"], ["lightrainshowers_day", "rain"], ["heavysleet", "rain"],
    ["snow", "snow"], ["rainandthunder", "storm"], ["lightssnowshowersandthunder_night", "storm"], ["frogs", null]
  ])("%s is %s", (symbol, code) => expect(codeOfSymbol(symbol)).toBe(code));
  it("says whose figures they are, and only the hours with a forecast of their own", () => {
    const forecast = read();
    expect(forecast.source).toBe("met");
    // Later ones stand for six hours.
    expect(forecast.hours).toHaveLength(60);
  });
  it("the sky is that of the hour that runs, the degrees those of the nearer hour", () => {
    const sky = { symbols: { 0: "rain" }, hot: { 1: 30 } };
    expect(weatherNow(read(sky), NOW)).toMatchObject({ code: "rain", temperature: 24, at: Date.parse("2026-07-01T12:00:00Z") });
    expect(weatherNow(read(sky), NOW + 25 * MINUTE)).toMatchObject({ code: "rain", temperature: 30, at: Date.parse("2026-07-01T13:00:00Z") });
    expect(weatherNow(read({ air: 41 }), NOW)).toMatchObject({ code: "heat" });
    expect(weatherNow(read({ wind: 26 }), NOW)).toMatchObject({ code: "storm" });
  });
  it("night is when the sun is down there, whatever the picture is called", () => {
    const night = read({ symbols: { 0: "cloudy", 10: "cloudy" } });
    expect([night.hours[0]!.night, night.hours[10]!.night]).toEqual([false, true]);
    // The sun goes down at 20:21: the hour of 20:00 begins by day, and its second half is night.
    const late = read({}, Date.parse("2026-07-01T20:05:00Z"));
    expect(late.hours[0]!.night).toBe(false);
    expect(["20:15", "20:25"].map((clock) => weatherNow(late, Date.parse(`2026-07-01T${clock}:00Z`))!.night)).toEqual([false, true]);
    const north = read({}, Date.parse("2026-12-21T12:00:00Z"), { latitude: 78.2, longitude: 15.6 });
    expect(weatherNow(north, Date.parse("2026-12-21T12:10:00Z"))!.night).toBe(true);
  });
});

describe("the readings", () => {
  it("rain is that of the hour that runs, not of the one after it", () => {
    expect(readings({ mm: { 0: 1.2, 1: 0.3 } }).rain).toEqual({ hour: 1.2, six: 1.5 });
  });
  it("say no chance of rain, and no highest UV of the day: it is not given", () => {
    const all = readings();
    expect(all.rain).not.toHaveProperty("chance");
    expect(all).not.toHaveProperty("uvMax");
  });
  it("UV is for a sky without clouds, so it is said only then", () => {
    expect(readings().uv).toBe(5);
    expect(readings({ symbols: { 0: "cloudy" } })).not.toHaveProperty("uv");
    expect(readings({ symbols: { 0: "cloudy" }, air: 40 })).not.toHaveProperty("uv");
  });
  it("feels like is theirs, and worked out when they send none", () => {
    expect(readings({ feels: 21 }).feelsLike).toBe(21);
    // Worked out by hand from the formula.
    expect(steadman(30, 50, 2)).toBeCloseTo(31.6, 0);
    expect(steadman(5, 80, 8)).toBeCloseTo(-2.3, 0);
    expect([steadman(30, null, 2), steadman(30, 50, null)]).toEqual([null, null]);
  });
  it("high and low are those of the rest of the person's day, and said to be that", () => {
    const hot = { 0: 26, 5: 31, 11: 8, 12: 44 };
    // 23:00 UTC is midnight in London in July.
    expect(readings({ hot: { ...hot, 10: 15, 11: 8 } }).today).toEqual({ high: 31, low: 15, rest: true });
    expect(readings({}, Date.parse("2026-06-30T23:10:00Z")).today).toEqual({ high: 24, low: 24 });
    // Nothing worth a line is left of the day.
    expect(readings({}, Date.parse("2026-07-01T21:30:00Z"))).not.toHaveProperty("today");
  });
  it("leave high and low out when the person's clock is not that of the place", () => {
    expect(readings({}, NOW, "Asia/Kolkata")).not.toHaveProperty("today");
    expect(readings({}, NOW, "Nowhere/Atall")).not.toHaveProperty("today");
    expect(readings({}, NOW, "Europe/Madrid")).toHaveProperty("today");
  });
  it("leave out what is missing", () => {
    const body = metBody(NOW);
    for (const { data } of body.properties.timeseries) data.instant.details = { air_temperature: 20 } as never;
    const forecast = readMet(body, LONDON)!;
    expect(Object.keys(readingsNow(forecast, weatherNow(forecast, NOW)!, NOW)).sort()).toEqual(["hours", "rain", "sunrise", "sunset"]);
  });
});

describe("the sun", () => {
  // timeanddate.com and the services' own answers.
  it.each([
    ["London in summer", LONDON, "2026-07-01", "2026-07-01T03:47:00Z", "2026-07-01T20:21:00Z"],
    ["London in winter", LONDON, "2027-01-01", "2027-01-01T08:06:00Z", "2027-01-01T16:02:00Z"],
    ["Hyderabad", { latitude: 17.4, longitude: 78.5 }, "2027-01-01", "2027-01-01T01:16:00Z", "2027-01-01T12:22:00Z"],
    ["Singapore", { latitude: 1.3, longitude: 103.9 }, "2027-01-01", "2026-12-31T23:06:00Z", "2027-01-01T11:09:00Z"],
    ["Los Angeles", { latitude: 34.1, longitude: -118.2 }, "2027-01-01", "2027-01-01T14:58:00Z", "2027-01-02T00:54:00Z"]
  ])("%s", (_what, place, day, rise, set) => {
    const times = sunTimes(place, Date.parse(`${day}T12:00:00Z`));
    const closest = (list: number[], to: string) => [...list].sort((a, b) => Math.abs(a - Date.parse(to)) - Math.abs(b - Date.parse(to)))[0];
    near(closest(times.sunrises, rise), rise);
    near(closest(times.sunsets, set), set);
    expect([isNight(place, Date.parse(rise) - 10 * MINUTE), isNight(place, Date.parse(rise) + 10 * MINUTE)]).toEqual([true, false]);
  });
  it("does neither near the poles, in summer and in winter", () => {
    const north = { latitude: 78.2, longitude: 15.6 };
    for (const day of ["2026-06-21T12:00:00Z", "2026-12-21T12:00:00Z"]) expect(sunTimes(north, Date.parse(day))).toEqual({ sunrises: [], sunsets: [] });
    expect([isNight(north, Date.parse("2026-06-21T00:00:00Z")), isNight(north, Date.parse("2026-12-21T12:00:00Z"))]).toEqual([false, true]);
    for (const latitude of [90, -90]) expect(sunTimes({ latitude, longitude: 0 }, NOW)).toEqual({ sunrises: [], sunsets: [] });
  });
});

describe("who asks, and when", () => {
  it("says the operator's contact, else the address of this installation, in plain letters only", () => {
    const base = "https://hr.acme.example/app?x=1";
    expect(weatherContact(" it@acme.example ", base)).toBe("it@acme.example");
    expect(weatherContact("", base)).toBe("https://hr.acme.example");
    // No header can carry these, and none of them may add a line to one.
    for (const odd of ["büro@acme.example", "контакт", "a\r\nX-Evil: 1", "a\u0000b", "x".repeat(300)]) expect(weatherContact(odd, base), odd).toBe("https://hr.acme.example");
    expect(weatherContact("https://bücher.example/hilfe", base)).toBe("https://xn--bcher-kva.example/hilfe");
    expect(weatherContact("", "https://bücher.example")).toBe("https://xn--bcher-kva.example");
    expect(weatherContact("", "no address ü")).toBe("");
  });
  it("never on the full hour", () => {
    const hour = Date.parse("2026-07-01T12:00:00Z");
    for (const at of [hour - 30_000, hour, hour + 60_000]) expect(offTheHour(at) % HOUR).toBeGreaterThanOrEqual(2 * MINUTE);
    expect(offTheHour(hour + 20 * MINUTE)).toBe(hour + 20 * MINUTE);
  });
  it("refuses at boot an address of the one service with the settings of the other", () => {
    expect(weatherPairProblem(OPEN_METEO_URL, "")).toContain("WEATHER_API_KEY");
    expect(weatherPairProblem("https://customer-api.open-meteo.com/v1/forecast", undefined)).toContain("WEATHER_API_KEY");
    expect(weatherPairProblem(MET_NORWAY_URL, "secret-key-123")).toContain("WEATHER_API_KEY");
    for (const [url, key] of [["", ""], [OPEN_METEO_URL, "secret-key-123"], [MET_NORWAY_URL, ""], ["https://weather.acme.com/x", ""], ["not an address", ""]] as const) expect(weatherPairProblem(url, key)).toBeNull();
  });
});

describe("where the sun stops setting", () => {
  const MURMANSK = { latitude: 68.97, longitude: 33.08 };

  it("the first days of the midnight sun are day, every hour", () => {
    const start = Date.UTC(2027, 4, 18);
    for (let hour = 0; hour < 24 * 8; hour += 1) {
      const now = start + hour * 3_600_000;
      expect(weatherNow(read({}, now, MURMANSK), now)?.night, new Date(now).toISOString()).toBe(isNight(MURMANSK, now));
    }
  });
});
