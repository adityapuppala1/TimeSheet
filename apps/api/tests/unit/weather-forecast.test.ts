/** What the forecast says for a person, the server's settings for it, and that they are on every surface a deployment is configured on. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { roundPlace } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { weatherContactProblem, weatherUrlProblem } from "../../src/config/weather.js";
import { codeOf, endNote, heatNote, readForecast, stormNote, weatherNow, wetAhead } from "../../src/services/weather/forecast.js";
import { phonePlaceOf } from "../../src/services/weather/weather.service.js";
import { forecastBody } from "../helpers/weather-stub.js";

const NOW = Date.parse("2026-07-01T12:20:00Z");
const HOUR = 3_600_000;
const hours = (options: Parameters<typeof forecastBody>[1] = {}) => readForecast(forecastBody(NOW, options))!;
const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), "utf8").replace(/\r\n/g, "\n");

describe("reading the answer", () => {
  it("leaves out what is broken and refuses what is no forecast", () => {
    for (const wrong of [null, "x", 7, [], {}, { properties: {} }, { properties: { timeseries: {} } }, { properties: { timeseries: [] } }, { properties: { timeseries: [{ time: "soon", data: {} }] } }]) expect(readForecast(wrong)).toBeNull();
    const body = forecastBody(NOW);
    body.properties.timeseries[1]!.data.instant.details.air_temperature = "warm" as never;
    body.properties.timeseries[2]!.data.instant.details.air_temperature = 900;
    expect(readForecast(body)).toHaveLength(38);
  });
  it.each([["clearsky_day", "clear"], ["fair_night", "clear"], ["partlycloudy_day", "cloud"], ["cloudy", "cloud"], ["lightrainshowers_day", "rain"], ["sleet", "rain"], ["heavysnow", "snow"], ["snowandthunder", "storm"], ["rainandthunder", "storm"], ["fog", "fog"], ["frogs", null]])("%s is %s", (symbol, code) => expect(codeOf(symbol)).toBe(code));
  it("shows the hour that runs, and nothing when the forecast ended or its word is new", () => {
    expect(weatherNow(hours({ symbols: { 0: "fair_night" }, air: -0.4 }), NOW)).toEqual({ code: "clear", temperature: 0, night: true, at: "2026-07-01T12:00:00.000Z" });
    expect(weatherNow(hours(), NOW + 90 * HOUR)).toBeNull();
    expect(weatherNow(hours({ symbols: { 0: "meteors" } }), NOW)).toBeNull();
    expect(weatherNow(hours({ hot: { 0: 41 } }), NOW)).toMatchObject({ code: "heat", temperature: 41 });
    expect(weatherNow(hours({ wind: 26 }), NOW)).toMatchObject({ code: "storm" });
  });
});

describe("the notes", () => {
  it("rain counts only in the hour the shift ends", () => {
    const rain = hours({ symbols: { 5: "rain" } });
    const at = (hour: string) => Date.parse(`2026-07-01T${hour}:00Z`);
    expect(endNote(rain, NOW, at("17:30"))).toEqual({ kind: "RAIN_AT_END", at: "2026-07-01T17:30:00.000Z" });
    expect(endNote(rain, NOW, at("16:59"))).toBeNull();
    expect(endNote(rain, NOW, at("18:00"))).toBeNull();
    expect(endNote(rain, NOW, null)).toBeNull();
    expect(endNote(rain, at("18:30"), at("17:30"))).toBeNull();
    expect(endNote(hours({ symbols: { 5: "snow" } }), NOW, at("17:30"))).toMatchObject({ kind: "SNOW_AT_END" });
    expect([wetAhead(rain, NOW), wetAhead(hours(), NOW)]).toEqual([true, false]);
  });
  it("heat says until when, and only while it is hot; a storm says from when", () => {
    expect(heatNote(hours({ hot: { 0: 39, 1: 41, 2: 38 } }), NOW)).toEqual({ kind: "HEAT", at: "2026-07-01T15:00:00.000Z" });
    expect(heatNote(hours({ hot: { 3: 41 } }), NOW)).toBeNull();
    expect(stormNote(hours({ symbols: { 4: "heavyrainandthunder" } }), NOW)).toEqual({ kind: "STORM", at: "2026-07-01T16:00:00.000Z" });
    expect(stormNote(hours({ symbols: { 20: "heavyrainandthunder" } }), NOW)).toBeNull();
  });
});

describe("a place", () => {
  it("is rounded, and one place has one name", () => {
    expect(roundPlace(17.44838, 78.39152, 1)).toEqual({ latitude: 17.4, longitude: 78.4 });
    expect(Object.is(roundPlace(-0.01, 0, 1)!.latitude, 0)).toBe(true);
  });
  it("from a phone is refused when it is none, without repeating it", () => {
    for (const wrong of [{ latitude: 91, longitude: 0 }, { latitude: 0, longitude: 181.23456 }, { latitude: "17.4", longitude: 78.4 }, { latitude: 17.4 }, { latitude: Number.NaN, longitude: 1 }, { latitude: null, longitude: null }, { latitude: 1, longitude: 1, name: "x" }, [1, 2], "17,78"]) {
      const refused = (() => { try { phonePlaceOf(wrong); } catch (error) { return error as Error & { statusCode: number }; } })();
      expect(refused?.statusCode).toBe(422);
      expect(JSON.stringify(refused) + refused!.message).not.toMatch(/181|17\.4|91/);
    }
    expect(phonePlaceOf({ latitude: 17.44838, longitude: 78.39152 })).toEqual({ latitude: 17.4, longitude: 78.4 });
    expect([phonePlaceOf({}), phonePlaceOf(undefined)]).toEqual([undefined, undefined]);
  });
});

describe("the server's settings", () => {
  it("the contact is a real address or website, or there is none", () => {
    for (const good of ["", undefined, "it@acme.co.in", "https://acme.com/contact"]) expect(weatherContactProblem(good)).toBeNull();
    for (const wrong of ["acme", "http://acme.com", "it@example.com", "noreply@timesheet.local", "https://localhost", "it@acme.com\r\nX: y", "https://acme.com/ä", "https://a:b@acme.com"]) expect(weatherContactProblem(wrong), wrong).toContain("WEATHER_CONTACT");
  });
  it("the address is https, or this machine", () => {
    for (const good of ["", "https://weather.acme.com/compact", "http://127.0.0.1:9000/f"]) expect(weatherUrlProblem(good)).toBeNull();
    for (const wrong of ["http://weather.acme.com", "http://169.254.169.254/latest", "file:///etc/passwd", "https://a:b@acme.com", "https://acme.com/?lat=1", "x"]) expect(weatherUrlProblem(wrong), wrong).toContain("WEATHER_API_URL");
  });
  it("are on every surface, and no contact is made up", () => {
    for (const file of ["docker-compose.yml", "docker-compose.external-db.yml"]) for (const name of ["WEATHER_CONTACT", "WEATHER_API_URL"]) expect(read(file)).toContain(`${name}: \${${name}:-}`);
    for (const file of [".env.example", "apps/api/.env.production.example", "apps/api/.env.uat.example"]) expect(read(file)).toMatch(/^WEATHER_CONTACT=""$/m);
    const map = read("deploy/helm/timesphere/templates/configmap.yaml");
    for (const name of ["WEATHER_CONTACT:", "WEATHER_API_URL:"]) expect(map).toContain(name);
    expect(read("deploy/helm/timesphere/values.yaml")).toMatch(/^weather:\n[\s\S]*?^ {2}contact: ""$/m);
    expect(read("docs/DEPLOYMENT.md")).toContain("api.met.no");
  });
  it("the migration can run twice, touches one table of its own and has room for no person", () => {
    expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), "20270405100000_office_weather")).toBe(true);
    const sql = read("apps/api/prisma/migrations/20270405100000_office_weather/migration.sql");
    expect([...sql.matchAll(/(?:CREATE|ALTER) TABLE (?:IF NOT EXISTS )?`(\w+)`/g)].map((m) => m[1])).toEqual(["WeatherSettings"]);
    expect(sql).not.toContain("`userId`");
  });
});
