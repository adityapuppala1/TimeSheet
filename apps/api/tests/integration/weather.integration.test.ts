/** The weather over HTTP against the real tables: who may switch it on, that it is of where the person is and never of an office, and that a position stays nowhere. */
import { randomUUID } from "node:crypto";
import type { WeatherSettings } from "@timesheet/shared";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { env } from "../../src/config/env.js";
import { tenantContext } from "../../src/config/tenant-context.js";
import { authRouter } from "../../src/controllers/auth.controller.js";
import { weatherLimit, weatherRouter } from "../../src/controllers/weather.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { zonedWallTimeToUtc } from "../../src/utils/recipient-time.js";
import { forgetWeather, placesKept } from "../../src/services/weather/forecast-memory.js";
import { forgetAddresses } from "../../src/services/weather/ip-place.js";
import { forgetWeatherSettings } from "../../src/services/weather/settings.js";
import { forgetNewPlaces, NEW_PLACES_AN_HOUR, weatherFor } from "../../src/services/weather/weather.service.js";
import { signAccessToken } from "../../src/utils/security.js";
import { app, appClient, closeWorld, ids, inOrg, openWorld, ORG, tenant, type Who } from "../helpers/buddy-world.js";
import { metBody, roughBody, says, startWeatherStub, type Answer } from "../helpers/weather-stub.js";

app.use("/api/weather", weatherRouter);
app.use("/api/auth", authRouter);
app.use(errorHandler);

const HOUR = 3_600_000;
const ON: WeatherSettings = { enabled: true };
const PHONE = { latitude: 17.448378, longitude: 78.391523 };
const before = { url: env.WEATHER_API_URL, key: env.WEATHER_API_KEY, ip: env.WEATHER_IP_URL, lookup: env.WEATHER_IP_LOOKUP, hops: env.TRUST_PROXY_HOPS };
const sessions = new Map<Who, string>();
let stub: Awaited<ReturnType<typeof startWeatherStub>>;
let planBefore: { attendanceEnabled: boolean };
let attendanceBefore: { attendanceEnabled: boolean } | null;

async function as(who: Who, method: "get" | "put" | "post", path: string, body?: object) {
  if (!sessions.has(who)) {
    const { id } = await tenant.session.create({ data: { userId: ids[who], refreshHash: "none", expiresAt: new Date(Date.now() + HOUR), lastSeenAt: new Date() }, select: { id: true } });
    sessions.set(who, id);
  }
  // Through one proxy, as on a real server: a rough place needs an address of the open internet.
  const asked = request(app)[method](path).set("X-Forwarded-For", "8.8.8.8").set("Authorization", `Bearer ${signAccessToken(ids[who], sessions.get(who)!, ORG)}`);
  return body ? asked.send(body) : asked;
}
const save = (settings: object, who: Who = "sup") => as(who, "put", "/api/weather/settings", settings);
const look = (who: Who, body: object = {}) => as(who, "post", "/api/weather", body);
/** The stand-in plays both services. */
const answers = (forecast: Answer, address: Answer = says(roughBody())) => stub.answers((res, asked) => (asked.url.startsWith("/ip/") ? address : forecast)(res, asked));
const places = () => stub.asked.filter((a) => a.url.startsWith("/forecast")).map((a) => {
  const query = new URL(a.url, stub.url).searchParams;
  return `${query.get("lat")},${query.get("lon")}`;
});

beforeAll(async () => {
  await openWorld();
  stub = await startWeatherStub();
  attendanceBefore = await tenant.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { attendanceEnabled: true } });
  planBefore = await controlPrisma.planTierLimit.findUniqueOrThrow({ where: { tier: "TEAM" }, select: { attendanceEnabled: true } });
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { attendanceEnabled: true } });
}, 180_000);
afterAll(async () => {
  app.set("trust proxy", before.hops);
  Object.assign(env, { TRUST_PROXY_HOPS: before.hops, WEATHER_API_URL: before.url, WEATHER_API_KEY: before.key, WEATHER_IP_URL: before.ip, WEATHER_IP_LOOKUP: before.lookup });
  if (attendanceBefore) await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: attendanceBefore });
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: planBefore });
  await tenant.weatherSettings.deleteMany({});
  await stub.stop();
  await closeWorld();
});
beforeEach(async () => {
  app.set("trust proxy", 1);
  Object.assign(env, { TRUST_PROXY_HOPS: 1, WEATHER_API_URL: stub.url, WEATHER_API_KEY: "", WEATHER_IP_URL: stub.url.replace("/forecast", "/ip/geo"), WEATHER_IP_LOOKUP: "true" });
  await tenant.weatherSettings.deleteMany({});
  forgetWeatherSettings();
  forgetWeather();
  forgetAddresses();
  forgetNewPlaces();
  for (const id of Object.values(ids)) weatherLimit.resetKey(`weather:${ORG}:${id}`);
  stub.asked.length = 0;
  answers(says(metBody(Date.now())));
});
afterEach(() => vi.restoreAllMocks());

it("is off for everybody, and nothing is asked, until somebody switches it on", async () => {
  expect((await as("sup", "get", "/api/weather/settings")).body).toEqual({ enabled: false });
  expect((await as("ana", "get", "/api/auth/me")).body.weather).toBe(false);
  expect([(await look("ana")).status, (await look("ana", PHONE)).status]).toEqual([204, 204]);
  expect(stub.asked).toHaveLength(0);
});

it("only a super admin reads or changes the setting, and only signed-in people get the weather", async () => {
  for (const who of ["ana", "dev"] as const) expect([(await as(who, "get", "/api/weather/settings")).status, (await save(ON, who)).status]).toEqual([403, 403]);
  expect([(await request(app).get("/api/weather/settings")).status, (await request(app).post("/api/weather").send({})).status]).toEqual([401, 401]);
  for (const wrong of [{}, { ...ON, more: 1 }, { enabled: true, office: { latitude: 9, longitude: 0 } }]) expect((await save(wrong)).status).toBeGreaterThanOrEqual(400);
  expect(await tenant.weatherSettings.count()).toBe(0);
});

it("switching it on keeps no position, and drops the office of an earlier version", async () => {
  await tenant.weatherSettings.create({ data: { id: "global", enabled: false, latitude: 59.91, longitude: 10.75, updatedById: ids.sup } });
  expect((await save(ON)).body).toEqual({ enabled: true });
  expect((await as("ana", "get", "/api/auth/me")).body.weather).toBe(true);
  expect(await tenant.weatherSettings.findUniqueOrThrow({ where: { id: "global" }, select: { latitude: true, longitude: true } })).toEqual({ latitude: null, longitude: null });
});

it("without a position it is a rough place from the internet address, said to be approximate. Never an office", async () => {
  await save(ON);
  const site = await tenant.attendanceSite.create({ data: { name: `Secret lab ${randomUUID().slice(0, 6)}`, latitude: 60.391263, longitude: 5.322054, radiusM: 200 }, select: { id: true } });
  try {
    await tenant.user.update({ where: { id: ids.ben }, data: { siteId: site.id } });
    const { body } = await look("ben");
    expect(body).toMatchObject({ approx: true, accuracyKm: 20, coordinates: { latitude: 17.39, longitude: 78.49 }, place: { city: "Hyderabad", region: "Telangana", country: "IN" } });
    expect(places()).toEqual(["17.4,78.5"]);
    expect(stub.asked.map((a) => a.url.split("?")[0])).toEqual(["/ip/geo/8.8.8.8.json", "/forecast"]);
  } finally {
    await tenant.user.update({ where: { id: ids.ben }, data: { siteId: null } });
    await tenant.attendanceSite.delete({ where: { id: site.id } });
  }
});

it("with the lookup off, or not answering, there is no weather without a position", async () => {
  await save(ON);
  answers(says(metBody(Date.now())), says("", { status: 500 }));
  expect((await look("ana")).status).toBe(204);
  forgetAddresses();
  env.WEATHER_IP_LOOKUP = "false";
  stub.asked.length = 0;
  expect((await look("ana")).status).toBe(204);
  expect(stub.asked).toHaveLength(0);
});

it("with a position: the weather there, with its coordinates, and no address lookup", async () => {
  await save(ON);
  const { body } = await look("ana", PHONE);
  expect(body).toMatchObject({ source: "met", code: "clear", temperature: 24, approx: false, feelsLike: 24, humidity: 60, coordinates: { latitude: 17.45, longitude: 78.39 }, place: { region: "Telangana", country: "IN" } });
  expect(stub.asked.map((a) => a.url.split("?")[0])).toEqual(["/forecast"]);
});

it("high and low of the rest of the day are on the person's own clock, and missing when that is not the clock of the place", async () => {
  await save(ON);
  // Noon in Hyderabad, and eight in the evening in Auckland.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-07-01T06:30:00Z") });
  const today = async (timezone: string) => {
    await tenant.user.update({ where: { id: ids.ana }, data: { timezone } });
    return (await tenantContext.run({ orgId: ORG, orgSlug: ORG, client: await appClient() }, () => weatherFor(ids.ana, PHONE, undefined)))?.today;
  };
  try {
    answers(says(metBody(Date.now(), { hot: { 2: 33, 9: 19, 20: 41 } })));
    expect(await today("Asia/Kolkata")).toEqual({ high: 33, low: 19, rest: true });
    expect(await today("Pacific/Auckland")).toBeUndefined();
  } finally {
    vi.useRealTimers();
    await tenant.user.update({ where: { id: ids.ana }, data: { timezone: null } });
  }
});

it("a position is rounded to about 1 km, and is in no log, no table, and nowhere beside a person", async () => {
  await save(ON);
  const said: string[] = [];
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...words) => {
    said.push(words.map(String).join(" "));
  });
  const audits = await tenant.auditLog.count();
  answers(says("", { status: 500 }));
  expect((await look("ana", PHONE)).status).toBe(204);
  expect(places()).toEqual(["17.5,78.4"]);
  expect(JSON.stringify(stub.asked)).not.toContain(ids.ana);
  expect(JSON.stringify(stub.asked)).not.toMatch(/17\.448|78\.39/);
  expect(placesKept()).toEqual(["17.5,78.4"]);
  expect(said.join("\n")).not.toMatch(/17\.4|78\.3/);
  expect(await tenant.auditLog.count()).toBe(audits);
  expect(await tenant.attendanceRecord.count({ where: { userId: ids.ana } })).toBe(0);
  expect((await tenant.weatherSettings.findUniqueOrThrow({ where: { id: "global" } })).latitude).toBeNull();
});

it("refuses what is no position, without repeating it", async () => {
  await save(ON);
  for (const wrong of [{ latitude: 91.5, longitude: 1 }, { latitude: "17.4", longitude: 1 }, { latitude: 17.4 }, { ...PHONE, userId: ids.ben }]) {
    const { status, text } = await look("ana", wrong);
    expect(status).toBe(422);
    expect(text).not.toMatch(/91\.5|17\.4/);
  }
  expect(stub.asked).toHaveLength(0);
});

it("lets one person ask for only a few new places in an hour. Known places and other people are not held up", async () => {
  await save(ON);
  const place = (n: number) => ({ latitude: 60 + n / 10, longitude: 11 });
  // Four a second are asked at most; the rest answers 204 and counts all the same.
  const first = [];
  for (let n = 0; n < NEW_PLACES_AN_HOUR; n++) first.push((await look("ana", place(n))).status);
  expect(first.every((status) => status === 200 || status === 204)).toBe(true);
  expect(await look("ana", place(20))).toMatchObject({ status: 429, body: { code: "WEATHER_TOO_MANY_PLACES" } });
  expect((await look("ana", place(0))).status).toBe(200);
  expect((await look("ana")).status).not.toBe(429);
  expect((await look("ben", place(21))).status).not.toBe(429);
});

it.each(["Asia/Kolkata", "America/Los_Angeles", "Pacific/Auckland"])("rain when the shift ends, on the person's own clock in %s", async (timeZone) => {
  await save(ON);
  const day = "2026-07-01";
  const end = zonedWallTimeToUtc(day, 17, 30, timeZone, "UTC");
  const now = new Date(end.getTime() - 5 * HOUR);
  await tenant.globalAttendanceSettings.upsert({ where: { id: "global" }, update: { attendanceEnabled: true }, create: { id: "global", attendanceEnabled: true } });
  await tenant.user.update({ where: { id: ids.cara }, data: { timezone: timeZone } });
  const shift = await tenant.attendanceShift.create({ data: { name: `Day ${randomUUID().slice(0, 6)}`, startMinute: 540, endMinute: 1050, breakMinutes: 60, graceMinutes: 0, workingDays: [0, 1, 2, 3, 4, 5, 6] }, select: { id: true } });
  vi.useFakeTimers({ toFake: ["Date"], now });
  const at = async (hoursFromNow: number, who: Who = "cara") => {
    forgetWeather();
    forgetAddresses();
    answers(says(metBody(now.getTime(), { symbols: { [hoursFromNow]: "heavyrain" } })));
    return (await tenantContext.run({ orgId: ORG, orgSlug: ORG, client: await appClient() }, () => weatherFor(ids[who], {}, "8.8.8.8")))?.note;
  };
  try {
    // Nobody knows yet when they finish.
    expect(await at(5)).toBeUndefined();
    await tenant.attendanceShiftAssignment.create({ data: { shiftId: shift.id, userId: ids.cara, effectiveFrom: new Date("2026-06-01T00:00:00Z") }, select: { id: true } });
    expect(await at(5)).toEqual({ kind: "RAIN_AT_END", at: end.toISOString() });
    expect(await at(3)).toBeUndefined();
    // Somebody without a shift hears nothing of hers.
    expect(await at(5, "ana")).toBeUndefined();
  } finally {
    vi.useRealTimers();
    await tenant.attendanceShiftAssignment.deleteMany({ where: { shiftId: shift.id } });
    await tenant.attendanceShift.delete({ where: { id: shift.id } });
    await tenant.user.update({ where: { id: ids.cara }, data: { timezone: null } });
  }
});

it("another workspace has its own switch", async () => {
  await save(ON);
  await inOrg(async () => expect((await weatherFor(ids.ana, {}, "8.8.8.8"))?.code).toBe("clear"));
  // The memory of settings is kept by workspace: the other one reads its own row, here a database that has none.
  await tenant.weatherSettings.deleteMany({});
  await tenantContext.run({ orgId: `${ORG}-other`, orgSlug: "other", client: await appClient() }, async () => expect(await weatherFor(ids.ana, {}, "8.8.8.8")).toBeNull());
});
