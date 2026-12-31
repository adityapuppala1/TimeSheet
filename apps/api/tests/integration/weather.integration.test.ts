/** The weather over HTTP against the real tables: who may switch it on, whose place it is, and that a phone's position stays nowhere. */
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
import { forgetWeather, placesKept } from "../../src/services/weather/met.js";
import { forgetWeatherSettings } from "../../src/services/weather/settings.js";
import { forgetNewPlaces, NEW_PLACES_AN_HOUR, weatherFor } from "../../src/services/weather/weather.service.js";
import { signAccessToken } from "../../src/utils/security.js";
import { app, appClient, closeWorld, ids, inOrg, openWorld, ORG, tenant, type Who } from "../helpers/buddy-world.js";
import { forecastBody, says, startWeatherStub } from "../helpers/weather-stub.js";

app.use("/api/weather", weatherRouter);
app.use("/api/auth", authRouter);
app.use(errorHandler);

const HOUR = 3_600_000;
const OFFICE = { latitude: 59.913868, longitude: 10.752245 };
const ON: WeatherSettings = { enabled: true, office: OFFICE };
const PHONE = { latitude: 17.448378, longitude: 78.391523 };
const before = { contact: env.WEATHER_CONTACT, url: env.WEATHER_API_URL };
const sessions = new Map<Who, string>();
let stub: Awaited<ReturnType<typeof startWeatherStub>>;
let planBefore: { attendanceEnabled: boolean };
let attendanceBefore: { attendanceEnabled: boolean } | null;

async function as(who: Who, method: "get" | "put" | "post", path: string, body?: object) {
  if (!sessions.has(who)) {
    const { id } = await tenant.session.create({ data: { userId: ids[who], refreshHash: "none", expiresAt: new Date(Date.now() + HOUR), lastSeenAt: new Date() }, select: { id: true } });
    sessions.set(who, id);
  }
  const asked = request(app)[method](path).set("Authorization", `Bearer ${signAccessToken(ids[who], sessions.get(who)!, ORG)}`);
  return body ? asked.send(body) : asked;
}
const save = (settings: object, who: Who = "sup") => as(who, "put", "/api/weather/settings", settings);
const look = (who: Who, body: object = {}) => as(who, "post", "/api/weather", body);

beforeAll(async () => {
  await openWorld();
  stub = await startWeatherStub();
  attendanceBefore = await tenant.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { attendanceEnabled: true } });
  planBefore = await controlPrisma.planTierLimit.findUniqueOrThrow({ where: { tier: "TEAM" }, select: { attendanceEnabled: true } });
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { attendanceEnabled: true } });
}, 180_000);
afterAll(async () => {
  env.WEATHER_CONTACT = before.contact;
  env.WEATHER_API_URL = before.url;
  if (attendanceBefore) await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: attendanceBefore });
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: planBefore });
  await tenant.weatherSettings.deleteMany({});
  await stub.stop();
  await closeWorld();
});
beforeEach(async () => {
  env.WEATHER_CONTACT = "weather@stub.test";
  env.WEATHER_API_URL = stub.url;
  await tenant.weatherSettings.deleteMany({});
  forgetWeatherSettings();
  forgetWeather();
  forgetNewPlaces();
  for (const id of Object.values(ids)) weatherLimit.resetKey(`weather:${ORG}:${id}`);
  stub.asked.length = 0;
  stub.answers(says(forecastBody(Date.now())));
});
afterEach(() => vi.restoreAllMocks());

it("is off for everybody, and nothing is asked, until somebody switches it on", async () => {
  expect((await as("sup", "get", "/api/weather/settings")).body).toMatchObject({ enabled: false, office: null, server: { ready: true, problem: null } });
  expect((await as("ana", "get", "/api/auth/me")).body.weather).toBe(false);
  expect([(await look("ana")).status, (await look("ana", PHONE)).status]).toEqual([204, 204]);
  expect(stub.asked).toHaveLength(0);
});

it("only a super admin reads or changes the setting, and only signed-in people get the weather", async () => {
  for (const who of ["ana", "dev"] as const) expect([(await as(who, "get", "/api/weather/settings")).status, (await save(ON, who)).status]).toEqual([403, 403]);
  expect([(await request(app).get("/api/weather/settings")).status, (await request(app).post("/api/weather").send({})).status]).toEqual([401, 401]);
  for (const wrong of [{ enabled: true }, { ...ON, more: 1 }, { enabled: true, office: { latitude: 99, longitude: 0 } }]) expect((await save(wrong)).status).toBeGreaterThanOrEqual(400);
  expect(await tenant.weatherSettings.count()).toBe(0);
});

it("without a contact it can't be switched on, a workspace that has it on shows none, and it can still be switched off", async () => {
  expect((await save(ON)).status).toBe(200);
  env.WEATHER_CONTACT = "";
  expect(await save(ON)).toMatchObject({ status: 409, body: { code: "WEATHER_NO_CONTACT" } });
  expect((await as("ana", "get", "/api/auth/me")).body.weather).toBe(false);
  expect((await look("ana")).status).toBe(204);
  expect((await as("sup", "get", "/api/weather/settings")).body.server.problem).toContain("WEATHER_CONTACT");
  expect((await save({ ...ON, enabled: false })).status).toBe(200);
  expect(stub.asked).toHaveLength(0);
});

it("the office is rounded before it is kept, and the audit log has no position", async () => {
  expect((await save(ON)).body).toMatchObject({ enabled: true, office: { latitude: 59.91, longitude: 10.75 } });
  expect((await as("ana", "get", "/api/auth/me")).body.weather).toBe(true);
  const written = await tenant.auditLog.findMany({ where: { action: "workspace.weather_updated", actorId: ids.sup } });
  expect(JSON.stringify(written)).toContain("officeSet");
  expect(JSON.stringify(written)).not.toMatch(/59\.9|10\.7/);
  expect((await look("ana")).body).toEqual({ code: "clear", temperature: 24, night: false, at: expect.any(String) });
  expect(stub.asked.map((a) => a.url)).toEqual(["/forecast?lat=59.91&lon=10.75"]);
});

it("each person gets their own site's weather, and never learns of another site", async () => {
  await save(ON);
  const site = await tenant.attendanceSite.create({ data: { name: `Secret lab ${randomUUID().slice(0, 6)}`, latitude: 60.391263, longitude: 5.322054, radiusM: 200 }, select: { id: true, name: true } });
  try {
    await tenant.user.update({ where: { id: ids.ben }, data: { siteId: site.id } });
    const answers = [await look("ben"), await look("ana")];
    expect(stub.asked.map((a) => a.url)).toEqual(["/forecast?lat=60.39&lon=5.32", "/forecast?lat=59.91&lon=10.75"]);
    for (const { body } of answers) expect(JSON.stringify(body)).not.toMatch(/Secret|60\.3|59\.9|5\.32/);
    await tenant.attendanceSite.update({ where: { id: site.id }, data: { enabled: false } });
    await look("ben");
    expect(stub.asked).toHaveLength(2);
  } finally {
    await tenant.user.update({ where: { id: ids.ben }, data: { siteId: null } });
    await tenant.attendanceSite.delete({ where: { id: site.id } });
  }
});

it("a phone's position is rounded, and is in no log, no table, and nowhere beside a person", async () => {
  await save(ON);
  const said: string[] = [];
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...words) => void said.push(words.map(String).join(" ")));
  const audits = await tenant.auditLog.count();
  stub.answers(says("", { status: 500 }));
  expect((await look("ana", PHONE)).status).toBe(204);
  expect(stub.asked.map((a) => a.url)).toEqual(["/forecast?lat=17.4&lon=78.4"]);
  expect(JSON.stringify(stub.asked)).not.toContain(ids.ana);
  expect(placesKept()).toEqual(["17.4,78.4"]);
  expect(said.join("\n")).not.toMatch(/17\.4|78\.[34]/);
  expect(await tenant.auditLog.count()).toBe(audits);
  expect(await tenant.attendanceRecord.count({ where: { userId: ids.ana } })).toBe(0);
  expect(Number((await tenant.weatherSettings.findUniqueOrThrow({ where: { id: "global" } })).latitude)).toBe(59.91);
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
    stub.answers(says(forecastBody(now.getTime(), { symbols: { [hoursFromNow]: "heavyrain" } })));
    return (await tenantContext.run({ orgId: ORG, orgSlug: ORG, client: await appClient() }, () => weatherFor(ids[who], {})))?.note;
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

it("another workspace has its own switch and office", async () => {
  await save(ON);
  await inOrg(async () => expect((await weatherFor(ids.ana, {}))?.code).toBe("clear"));
  // The memory of settings is kept by workspace: the other one reads its own row, here a database that has none.
  await tenant.weatherSettings.deleteMany({});
  await tenantContext.run({ orgId: `${ORG}-other`, orgSlug: "other", client: await appClient() }, async () => expect(await weatherFor(ids.ana, {})).toBeNull());
});
