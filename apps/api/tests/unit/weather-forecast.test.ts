/** What a forecast says for a person, here in Open-Meteo's shape (the other is in weather-met.test.ts), the server's settings for it, and that they are on every surface a deployment is configured on. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { roundPlace } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { weatherKeyProblem, weatherUrlProblem } from "../../src/config/weather.js";
import { cityNear } from "../../src/services/weather/city.js";
import { endNote, heatNote, stormNote, weatherNow, wetAhead } from "../../src/services/weather/forecast.js";
import { codeOfWmo, readOpenMeteo } from "../../src/services/weather/open-meteo.js";
import { readingsNow } from "../../src/services/weather/readings.js";
import { phonePlaceOf } from "../../src/services/weather/weather.service.js";
import { forecastBody } from "../helpers/weather-stub.js";

const NOW = Date.parse("2026-07-01T12:20:00Z");
const HOUR = 3_600_000;
const hours = (options: Parameters<typeof forecastBody>[1] = {}) => readOpenMeteo(forecastBody(NOW, options))!;
const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), "utf8").replace(/\r\n/g, "\n");

const readings = (forecast = hours(), now = NOW) => readingsNow(forecast, weatherNow(forecast, now)!, now);

describe("reading the answer", () => {
  it("leaves out what is broken and refuses what is no forecast", () => {
    for (const wrong of [null, "x", 7, [], {}, { hourly: {} }, { hourly: { time: "no" } }, { hourly: { time: [] } }, { hourly: { time: ["soon"], temperature_2m: [1] } }]) expect(readOpenMeteo(wrong)).toBeNull();
    const body = forecastBody(NOW);
    body.hourly.temperature_2m[1] = "warm" as never;
    body.hourly.temperature_2m[2] = 900;
    expect(readOpenMeteo(body)!.hours).toHaveLength(70);
  });
  it.each([[0, "clear"], [1, "clear"], [2, "cloud"], [3, "cloud"], [45, "fog"], [48, "fog"], [51, "rain"], [67, "rain"], [82, "rain"], [71, "snow"], [86, "snow"], [95, "storm"], [99, "storm"], [4, null], [100, null], ["0", null]])("WMO %s is %s", (wmo, code) => expect(codeOfWmo(wmo)).toBe(code));
  it("shows their current figures, later the hour of the forecast, and nothing when it ended", () => {
    const forecast = hours({ codes: { 0: 61, 2: 3 }, air: -0.4 });
    expect(weatherNow(forecast, NOW)).toMatchObject({ code: "rain", night: false, at: Date.parse("2026-07-01T12:15:00Z") });
    expect(weatherNow(forecast, NOW + 2 * HOUR)).toMatchObject({ code: "cloud", at: Date.parse("2026-07-01T14:00:00Z") });
    expect(weatherNow(forecast, NOW + 90 * HOUR)).toBeNull();
    expect(weatherNow(hours({ codes: { 0: 4 } }), NOW)).toBeNull();
    expect(weatherNow(hours({ air: 41 }), NOW)).toMatchObject({ code: "heat" });
    expect(weatherNow(hours({ wind: 26 }), NOW)).toMatchObject({ code: "storm" });
  });
});

describe("the readings", () => {
  it("are their figures", () => {
    const full = readings(hours({ rain: 0.4, codes: { 2: 61 }, hot: { 2: 18 } }));
    expect(full).toMatchObject({ feelsLike: 26, today: { high: 30, low: 19 }, humidity: 60, wind: { speed: 3, from: 45 }, rain: { hour: 0.4, six: 2.4, chance: 30 }, uv: 5, uvMax: 8, sunset: "2026-07-01T18:00:00.000Z", sunrise: "2026-07-02T06:00:00.000Z" });
    expect(full.hours).toHaveLength(8);
    expect(full.hours![1]).toEqual({ at: "2026-07-01T14:00:00.000Z", code: "rain", night: false, temperature: 18 });
  });
  it("leave out what is missing", () => {
    const body = forecastBody(NOW);
    const bare = readOpenMeteo({ hourly: { time: body.hourly.time, temperature_2m: body.hourly.temperature_2m, weather_code: body.hourly.weather_code } })!;
    expect(Object.keys(readings(bare))).toEqual(["hours"]);
  });
});

describe("the notes", () => {
  it("rain counts only in the hour the shift ends", () => {
    const rain = hours({ codes: { 5: 63 } }).hours;
    const at = (hour: string) => Date.parse(`2026-07-01T${hour}:00Z`);
    expect(endNote(rain, NOW, at("17:30"))).toEqual({ kind: "RAIN_AT_END", at: "2026-07-01T17:30:00.000Z" });
    expect(endNote(rain, NOW, at("16:59"))).toBeNull();
    expect(endNote(rain, NOW, at("18:00"))).toBeNull();
    expect(endNote(rain, NOW, null)).toBeNull();
    expect(endNote(rain, at("18:30"), at("17:30"))).toBeNull();
    expect(endNote(hours({ codes: { 5: 73 } }).hours, NOW, at("17:30"))).toMatchObject({ kind: "SNOW_AT_END" });
    expect([wetAhead(rain, NOW), wetAhead(hours().hours, NOW)]).toEqual([true, false]);
  });
  it("heat says until when, and only while it is hot; a storm says from when", () => {
    expect(heatNote(hours({ hot: { 0: 39, 1: 41, 2: 38 } }).hours, NOW)).toEqual({ kind: "HEAT", at: "2026-07-01T15:00:00.000Z" });
    expect(heatNote(hours({ hot: { 3: 41 } }).hours, NOW)).toBeNull();
    expect(stormNote(hours({ codes: { 4: 95 } }).hours, NOW)).toEqual({ kind: "STORM", at: "2026-07-01T16:00:00.000Z" });
    expect(stormNote(hours({ codes: { 20: 95 } }).hours, NOW)).toBeNull();
  });
});

describe("a place", () => {
  it("is rounded to about a kilometre, and one place has one name", () => {
    expect(roundPlace(17.44838, 78.39152, 2)).toEqual({ latitude: 17.45, longitude: 78.39 });
    expect(Object.is(roundPlace(-0.001, 0, 2)!.latitude, 0)).toBe(true);
  });
  it("from a phone is refused when it is none, without repeating it", () => {
    for (const wrong of [{ latitude: 91, longitude: 0 }, { latitude: 0, longitude: 181.23456 }, { latitude: "17.4", longitude: 78.4 }, { latitude: 17.4 }, { latitude: Number.NaN, longitude: 1 }, { latitude: null, longitude: null }, { latitude: 1, longitude: 1, name: "x" }, [1, 2], "17,78"]) {
      const refused = (() => { try { phonePlaceOf(wrong); } catch (error) { return error as Error & { statusCode: number }; } })();
      expect(refused?.statusCode).toBe(422);
      expect(JSON.stringify(refused) + refused!.message).not.toMatch(/181|17\.4|91/);
    }
    expect(phonePlaceOf({ latitude: 17.44838, longitude: 78.39152 })).toEqual({ latitude: 17.45, longitude: 78.39 });
    expect([phonePlaceOf({}), phonePlaceOf(undefined)]).toEqual([undefined, undefined]);
  });
});

describe("the server's settings", () => {
  it("the key is a key, or there is none", () => {
    for (const good of ["", undefined, "abc123DEF-456"]) expect(weatherKeyProblem(good)).toBeNull();
    for (const wrong of ["short", "has space here", "a&b=cdefgh"]) expect(weatherKeyProblem(wrong), wrong).toContain("WEATHER_API_KEY");
  });
  it("the address lookup's switch is true, false, 1 or 0", () => {
    const env = read("apps/api/src/config/env.ts");
    expect(env).toContain('"WEATHER_IP_LOOKUP is true, false, 1 or 0."');
  });
  it("the address is https, or this machine", () => {
    for (const good of ["", "https://weather.acme.com/v1/forecast", "http://127.0.0.1:9000/f"]) expect(weatherUrlProblem(good)).toBeNull();
    // Plain http is what has to be refused here.
    // eslint-disable-next-line sonarjs/no-clear-text-protocols
    for (const wrong of ["http://weather.acme.com", "http://169.254.169.254/latest", "file:///etc/passwd", "https://a:b@acme.com", "https://acme.com/?lat=1", "x"]) expect(weatherUrlProblem(wrong), wrong).toContain("WEATHER_API_URL");
  });
  it("are on every surface", () => {
    const NAMES = ["WEATHER_CONTACT", "WEATHER_API_KEY", "WEATHER_API_URL", "WEATHER_IP_LOOKUP"];
    for (const file of ["docker-compose.yml", "docker-compose.external-db.yml"]) for (const name of NAMES) expect(read(file)).toContain(`${name}: \${${name}:-`);
    for (const file of [".env.example", "apps/api/.env.production.example", "apps/api/.env.uat.example"]) for (const name of NAMES) expect(read(file)).toContain(`\n${name}=`);
    const map = read("deploy/helm/timesphere/templates/configmap.yaml");
    for (const name of ["WEATHER_CONTACT:", "WEATHER_API_URL:", "WEATHER_IP_LOOKUP:"]) expect(map).toContain(name);
    // A key belongs in the Secret.
    expect(read("deploy/helm/timesphere/values.yaml")).toContain("WEATHER_API_KEY");
    for (const host of ["api.met.no", "customer-api.open-meteo.com", "get.geojs.io"]) expect(read("docs/DEPLOYMENT.md")).toContain(host);
  });
  it("nothing names Open-Meteo's free service as an address to use", () => {
    const FILES = ["docker-compose.yml", "docker-compose.external-db.yml", ".env.example", "apps/api/.env.production.example", "apps/api/.env.uat.example", "deploy/helm/timesphere/values.yaml", "docs/DEPLOYMENT.md", "docs/API.md", "docs/PRIVACY_AND_COMPLIANCE.md", "mobile/store/listing.md", "packages/shared/src/help-articles.ts", "apps/web/src/pages/settings/WeatherCard.tsx"];
    for (const file of FILES) expect(read(file), file).not.toMatch(/(?<!customer-)api\.open-meteo\.com|free address|company needs/i);
  });
  it("the migration can run twice, touches one table of its own and has room for no person", () => {
    expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), "20270405100000_office_weather")).toBe(true);
    const sql = read("apps/api/prisma/migrations/20270405100000_office_weather/migration.sql");
    expect([...sql.matchAll(/(?:CREATE|ALTER) TABLE (?:IF NOT EXISTS )?`(\w+)`/g)].map((m) => m[1])).toEqual(["WeatherSettings"]);
    expect(sql).not.toContain("`userId`");
  });
});

describe("the city's name", () => {
  it.each([
    ["Hyderabad's centre", 17.4, 78.5, "Hyderabad"],
    ["a suburb of Hyderabad", 17.4, 78.3, "Hyderabad"],
    ["a suburb in the north of it", 17.5, 78.4, "Hyderabad"],
    ["a town of its own", 17.6, 78.1, "Sangāreddi"],
    ["a city beside a far larger one", 28.46, 77.03, "Gurugram"],
    ["Oslo", 59.91, 10.75, "Oslo"]
  ])("%s", async (_what, latitude, longitude, city) => expect((await cityNear({ latitude, longitude }))?.city).toBe(city));

  it("has its region", async () => {
    expect(await cityNear({ latitude: 17.39, longitude: 78.49 })).toEqual({ city: "Hyderabad", region: "Telangana", country: "IN" });
  });

  it("is not made up far from any city, and wraps round the date line", async () => {
    expect(await cityNear({ latitude: -40, longitude: -130 })).toBeUndefined();
    expect(await cityNear({ latitude: 89.9, longitude: 0 })).toBeUndefined();
    expect((await cityNear({ latitude: -18.1, longitude: 178.4 }))?.country).toBe("FJ");
    expect(await cityNear({ latitude: -18.1, longitude: -179.9 })).toBeUndefined();
  });
});

