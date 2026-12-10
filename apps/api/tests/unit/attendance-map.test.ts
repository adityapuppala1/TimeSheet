/**
 * Attendance → Team → Map: the pure classifier (inside / near / outside / no location), the tile
 * URL validator, the settings schema, and the route's visibility and coordinate gating with prisma
 * mocked — the same people as /team/today, and coordinates for SUPER_ADMIN only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

let actor = { id: "mgr", name: "Max", email: "max@x.io", role: "MANAGER", permissions: [] as string[] };

type Person = { id: string; name: string; email: string; managerId: string | null; avatarUrl: null; siteId: string | null; designation?: string | null };
let people: Person[] = [];
let records: Array<Record<string, unknown>> = [];
let settingsRow: Record<string, unknown> = { attendanceEnabled: true };
const SITE = { id: "s1", name: "Head Office", latitude: 12.9716, longitude: 77.5946, radiusM: 100 };
/** A second site 3 km south of Head Office, for a person whose home is not the reference site. */
const DEPOT = { id: "s2", name: "Depot", latitude: 12.9716 - 3000 / 111_195.08, longitude: 77.5946, radiusM: 150 };
let sites = [SITE];

function matches(p: Person, where: Record<string, unknown>): boolean {
  if (where.id && where.id !== p.id) return false;
  if (where.managerId && where.managerId !== p.managerId) return false;
  return true;
}

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { ...actor } as never;
      next();
    }
  };
});

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    globalAttendanceSettings: { upsert: async () => ({ ...settingsRow }), findUnique: async () => ({ ...settingsRow }) },
    user: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => people.filter((p) => matches(p, where)),
      findUnique: async () => ({ timezone: "UTC", holidayCalendarId: null })
    },
    attendanceSite: { findMany: async () => sites },
    attendanceRecord: { findMany: async ({ where }: { where: { userId: { in: string[] } } }) => records.filter((r) => where.userId.in.includes(r.userId as string)) }
  }
}));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getPlanningEntitlements: async () => ({ attendanceEnabled: true }),
  isPlanningCapabilityAllowed: async () => true
}));
vi.mock("../../src/services/user-clock.service.js", () => ({ userClock: async () => ({ today: new Date("2026-11-23T00:00:00Z") }) }));

const { attendanceRouter } = await import("../../src/controllers/attendance.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { classifyPunch, roundDistance, coarseDistance, mayReadCoordinates, toMapRow, NEAR_MARGIN_M } = await import("../../src/services/attendance-map.service.js");
const { haversineM } = await import("../../src/services/attendance-site.service.js");
const { tileUrlProblem, tileOrigin } = await import("../../src/utils/tile-url.js");
const { attendanceSettingsBody } = await import("../../src/services/attendance-settings.service.js");

function app() {
  const a = express();
  a.use(express.json());
  a.use("/att", attendanceRouter);
  a.use(errorHandler);
  return a;
}

/** A point `m` metres due north of the site centre (1° of latitude ≈ 111,195 m on this sphere). */
const north = (m: number) => ({ lat: SITE.latitude + m / 111_195.08, lng: SITE.longitude });
const person = (id: string, managerId: string | null, siteId: string | null = null): Person => ({ id, name: id.toUpperCase(), email: `${id}@x.io`, managerId, avatarUrl: null, siteId });

beforeEach(() => {
  actor = { id: "mgr", name: "Max", email: "max@x.io", role: "MANAGER", permissions: [] };
  people = [{ ...person("r1", "mgr", "s1"), designation: "Field Engineer" }, { ...person("r2", "mgr"), designation: "   " }, person("x1", "other")];
  const p = north(320 + 100);
  records = [
    { userId: "r1", punchInAt: new Date("2026-11-23T04:00:00Z"), source: "WEB", lat: p.lat, lng: p.lng, accuracyM: 20, sourceRef: null },
    { userId: "x1", punchInAt: new Date("2026-11-23T04:00:00Z"), source: "WEB", lat: SITE.latitude, lng: SITE.longitude, accuracyM: 5, sourceRef: null }
  ];
  settingsRow = { attendanceEnabled: true, streetMapEnabled: false };
  sites = [SITE];
});

describe("haversineM", () => {
  it("is zero for the same point and symmetric", () => {
    const a = { lat: 12.97, lng: 77.59 };
    const b = { lat: 13.0, lng: 77.6 };
    expect(haversineM(a, a)).toBe(0);
    expect(haversineM(a, b)).toBeCloseTo(haversineM(b, a), 6);
  });
  it("measures a degree of latitude as about 111 km and survives the antimeridian", () => {
    expect(haversineM({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111_195, -1);
    expect(haversineM({ lat: 0, lng: 179.9995 }, { lat: 0, lng: -179.9995 })).toBeLessThan(120);
  });
});

describe("classifyPunch", () => {
  const sites = [SITE];
  it("no point is NO_LOCATION; no site is NO_SITE", () => {
    expect(classifyPunch(null, null, sites).status).toBe("NO_LOCATION");
    expect(classifyPunch(north(0), 5, []).status).toBe("NO_SITE");
  });
  it("the boundary counts as inside", () => {
    expect(classifyPunch(north(99.9), null, sites).status).toBe("INSIDE");
    const p = north(100);
    const exact = { ...SITE, radiusM: haversineM(p, { lat: SITE.latitude, lng: SITE.longitude }) };
    expect(classifyPunch(p, null, [exact]).status).toBe("INSIDE");
  });
  it("just outside, within the fixed margin, is NEAR", () => {
    expect(classifyPunch(north(100 + NEAR_MARGIN_M - 1), null, sites).status).toBe("NEAR");
    expect(classifyPunch(north(100 + NEAR_MARGIN_M + 2), null, sites).status).toBe("OUTSIDE");
  });
  it("a poor fix whose error circle reaches the fence is NEAR", () => {
    expect(classifyPunch(north(300), 250, sites).status).toBe("NEAR");
    expect(classifyPunch(north(300), 150, sites).status).toBe("OUTSIDE");
  });
  it("caps the accuracy so ±2 km is not near everything", () => {
    expect(classifyPunch(north(1_000), 2_000, sites).status).toBe("OUTSIDE");
  });
  it("picks the nearest containing site, else the site with the nearest edge", () => {
    const big = { id: "s2", name: "Campus", latitude: SITE.latitude - 0.01, longitude: SITE.longitude, radiusM: 5_000 };
    expect(classifyPunch(north(50), null, [big, SITE]).site?.id).toBe("s1");
    const far = { id: "s3", name: "Depot", latitude: SITE.latitude + 0.05, longitude: SITE.longitude, radiusM: 4_000 };
    const c = classifyPunch(north(2_000), null, [SITE, far]);
    expect(c.site?.id).toBe("s3");
  });
  it("rounds distances to 5 m", () => {
    expect(roundDistance(322.4)).toBe(320);
    expect(roundDistance(323)).toBe(325);
  });
  it("coarsens distances for viewers without coordinates: 50 m steps, 500 m past 1 km", () => {
    expect([0, 24, 26, 320, 974, 1000, 1240, 1260, 3420].map(coarseDistance)).toEqual([0, 0, 50, 300, 950, 1000, 1000, 1500, 3500]);
  });

  it("keeps a coarse row consistent with its status, so the schematic never contradicts it", () => {
    const at = (m: number) => ({ punchInAt: new Date(), source: "WEB" as const, lat: north(m).lat, lng: north(m).lng, accuracyM: 5, sourceRef: null });
    const who = { id: "p", name: "P", avatarUrl: null, siteId: null };
    // Inside, 90 m from the centre of a 100 m site: never placed past the fence.
    expect(toMapRow(who, at(90), [SITE], false)).toMatchObject({ status: "INSIDE", distanceM: 100, outsideByM: 0 });
    // Just outside: at least one step outside, never "0 m outside".
    expect(toMapRow(who, at(110), [SITE], false)).toMatchObject({ status: "NEAR", distanceM: 150, outsideByM: 50 });
    // The exact figures are what a coordinate viewer gets.
    expect(toMapRow(who, at(110), [SITE], true)).toMatchObject({ distanceM: 110, outsideByM: 10 });
  });

  it("only super admins read coordinates", () => {
    expect(mayReadCoordinates("SUPER_ADMIN")).toBe(true);
    for (const r of ["ADMIN", "MANAGER", "TEAM_LEAD", "EMPLOYEE"]) expect(mayReadCoordinates(r)).toBe(false);
  });
});

describe("tileUrlProblem", () => {
  it("accepts OSM-style templates", () => {
    expect(tileUrlProblem("https://tile.openstreetmap.org/{z}/{x}/{y}.png")).toBeNull();
    expect(tileUrlProblem("https://{s}.tiles.example.com/{z}/{x}/{y}{r}.png?style=light")).toBeNull();
  });
  it.each([
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- the test proves an http:// template is REFUSED
    ["http://tile.openstreetmap.org/{z}/{x}/{y}.png", "https"],
    ["https://tile.example.com/{z}/{x}.png", "{z}, {x} and {y}"],
    ["https://user:pw@tile.example.com/{z}/{x}/{y}.png", "user name"],
    ["https://tile.example.com/{z}/{x}/{y}.png?apikey=abc", "key or token"],
    ["https://tile.example.com/{z}/{x}/{y}.png?access_token=abc", "key or token"],
    ["https://tile.example.com/{z}/{x}/{y}/{foo}.png", "Unknown placeholder"],
    // eslint-disable-next-line sonarjs/code-eval -- a string the validator must refuse; nothing evaluates it
    ["javascript:alert(1)//{z}/{x}/{y}", "https"],
    ["https://tile example.com/{z}/{x}/{y}.png", "spaces"]
  ])("refuses %s", (url, why) => {
    expect(tileUrlProblem(url)).toContain(why);
  });
  it("names the CSP origin", () => {
    expect(tileOrigin("https://tile.openstreetmap.org/{z}/{x}/{y}.png")).toBe("https://tile.openstreetmap.org");
    expect(tileOrigin("https://{s}.tiles.example.com/{z}/{x}/{y}.png")).toBe("https://*.tiles.example.com");
  });
});

describe("settings schema", () => {
  it("accepts the street-map keys and null to reset", () => {
    expect(attendanceSettingsBody.safeParse({ streetMapEnabled: true, streetMapTileUrl: null, streetMapAttribution: null }).success).toBe(true);
    expect(attendanceSettingsBody.safeParse({ streetMapTileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png" }).success).toBe(true);
  });
  it("refuses a bad template, markup in the attribution and a non-boolean switch", () => {
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- the test proves an http:// template is REFUSED
    expect(attendanceSettingsBody.safeParse({ streetMapTileUrl: "http://x.io/{z}/{x}/{y}" }).success).toBe(false);
    expect(attendanceSettingsBody.safeParse({ streetMapAttribution: "<script>x</script>" }).success).toBe(false);
    expect(attendanceSettingsBody.safeParse({ streetMapEnabled: "yes" }).success).toBe(false);
  });
});

describe("GET /team/map", () => {
  it("an employee is refused", async () => {
    actor = { ...actor, id: "r1", role: "EMPLOYEE" };
    expect((await request(app()).get("/att/team/map?date=2026-11-23")).status).toBe(403);
  });

  it("a manager sees only direct reports, with status and distance but no coordinate", async () => {
    const res = await request(app()).get("/att/team/map?date=2026-11-23");
    expect(res.status).toBe(200);
    expect(res.body.coordinates).toBe(false);
    expect(res.body.people.map((p: { user: { id: string } }) => p.user.id).sort()).toEqual(["r1", "r2"]);
    const r1 = res.body.people.find((p: { user: { id: string } }) => p.user.id === "r1");
    // Coarse for a manager: 320 m outside reads as 300 m, and the distance follows from it (100 + 300).
    expect(r1).toMatchObject({ status: "OUTSIDE", site: { name: "Head Office" }, distanceM: 400, outsideByM: 300, accuracyM: 20, homeSite: { id: "s1", distanceM: 400 } });
    expect(res.body.people.find((p: { user: { id: string } }) => p.user.id === "r2").status).toBe("NO_LOCATION");
    expect(JSON.stringify(res.body)).not.toMatch(/"lat"|"lng"|position/);
    expect(res.body.streetMap).toBeNull();
  });

  it("each person carries their job title (User.designation); blank or unset is null", async () => {
    const res = await request(app()).get("/att/team/map?date=2026-11-23");
    const byId = (id: string) => res.body.people.find((p: { user: { id: string } }) => p.user.id === id);
    expect(byId("r1").user).toEqual({ id: "r1", name: "R1", avatarUrl: null, jobTitle: "Field Engineer" });
    expect(byId("r2").user.jobTitle).toBeNull();
    actor = { ...actor, id: "adm", role: "ADMIN" };
    const all = await request(app()).get("/att/team/map?date=2026-11-23");
    expect(all.body.people.find((p: { user: { id: string } }) => p.user.id === "x1").user.jobTitle).toBeNull();
  });

  it("a manager cannot reach another team's person by id", async () => {
    const res = await request(app()).get("/att/team/map?date=2026-11-23&userId=x1");
    expect(res.status).toBe(200);
    expect(res.body.people).toEqual([]);
  });

  it("an admin sees everyone but still no coordinate", async () => {
    actor = { ...actor, id: "adm", role: "ADMIN" };
    const res = await request(app()).get("/att/team/map?date=2026-11-23");
    expect(res.body.people).toHaveLength(3);
    expect(JSON.stringify(res.body.people)).not.toMatch(/position/);
  });

  it("a super admin gets coordinates, and the street map only when it is switched on", async () => {
    actor = { ...actor, id: "boss", role: "SUPER_ADMIN" };
    let res = await request(app()).get("/att/team/map?date=2026-11-23");
    expect(res.body.coordinates).toBe(true);
    expect(res.body.people.find((p: { user: { id: string } }) => p.user.id === "x1").position).toEqual({ lat: SITE.latitude, lng: SITE.longitude });
    expect(res.body.streetMap).toBeNull();
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- an invalid stored template, which must never be served
    settingsRow = { attendanceEnabled: true, streetMapEnabled: true, streetMapTileUrl: "http://bad/{z}/{x}/{y}" };
    res = await request(app()).get("/att/team/map?date=2026-11-23");
    // An invalid stored template falls back to OSM rather than being served.
    expect(res.body.streetMap).toEqual({ tileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", attribution: "© OpenStreetMap contributors" });
  });

  it("a manager gets no second distance when the home site is not the reference site", async () => {
    // Two distances from two known centres (both sites are in the response) intersect at the punch.
    sites = [SITE, DEPOT];
    people[0] = { ...people[0], siteId: "s2" };
    const res = await request(app()).get("/att/team/map?date=2026-11-23");
    const r1 = res.body.people.find((p: { user: { id: string } }) => p.user.id === "r1");
    expect(r1.site).toEqual({ id: "s1", name: "Head Office" });
    expect(r1.homeSite).toEqual({ id: "s2", name: "Depot", distanceM: null });
    expect(r1.distanceM).toBe(400);
  });

  it("a super admin still gets both distances to 5 m, the home site's included", async () => {
    actor = { ...actor, id: "boss", role: "SUPER_ADMIN" };
    sites = [SITE, DEPOT];
    people[0] = { ...people[0], siteId: "s2" };
    const res = await request(app()).get("/att/team/map?date=2026-11-23");
    const r1 = res.body.people.find((p: { user: { id: string } }) => p.user.id === "r1");
    expect(r1).toMatchObject({ distanceM: 420, outsideByM: 320, homeSite: { id: "s2", distanceM: 3420 } });
    expect(r1.position).toBeDefined();
  });

  it("a cleared coordinate (retention) reads as NO_LOCATION", async () => {
    records[0] = { ...records[0], lat: null, lng: null, accuracyM: null };
    const res = await request(app()).get("/att/team/map?date=2026-11-23");
    expect(res.body.people.find((p: { user: { id: string } }) => p.user.id === "r1")).toMatchObject({ status: "NO_LOCATION", distanceM: null, accuracyM: null });
  });
});
