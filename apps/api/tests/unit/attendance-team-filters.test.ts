/**
 * Attendance → Team filters (Department / Manager / Location), sort, group and paging, through the
 * real router and services with prisma mocked by a small `where` evaluator (AND / OR / in / null /
 * not / contains), so the scope-intersection rule is exercised against real query shapes.
 *
 * Under test: filter options scoped per role, filters only narrow (a manager cannot widen with
 * another team's managerId; an employee still gets 403), OR within and AND across dimensions, the
 * "none" buckets, counts and analytics computed over the filtered set, sort orders, paging totals,
 * param validation, and the team calendar (which feeds the CSV) following the filters.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

let actor = { id: "mgr", name: "Max", email: "max@x.io", role: "MANAGER", permissions: [] as string[] };

interface Person {
  id: string;
  name: string;
  email: string;
  managerId: string | null;
  department: string | null;
  siteId: string | null;
  avatarUrl: null;
  timezone: string;
  holidayCalendarId: null;
  status: string;
  deletedAt: null;
  isAgent: boolean;
  accountType: "EMPLOYEE";
  weeklyCapacityHours: null;
  employmentType: null;
  role: { name: string };
}
let people: Person[] = [];
let records: Array<Record<string, unknown>> = [];
const SITES = [
  { id: "s-hq", name: "Head office" },
  { id: "s-pune", name: "Pune" }
];

type Where = Record<string, unknown>;
/** Enough of Prisma's where semantics for the user queries these routes build. */
function matches(row: Record<string, unknown>, where: Where | undefined): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (key === "AND") {
      if (!(cond as Where[]).every((w) => matches(row, w))) return false;
      continue;
    }
    if (key === "OR") {
      if (!(cond as Where[]).some((w) => matches(row, w))) return false;
      continue;
    }
    if (key === "NOT") {
      if (matches(row, cond as Where)) return false;
      continue;
    }
    const value = row[key];
    if (cond === null) {
      if (value !== null && value !== undefined) return false;
    } else if (typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ("in" in c && !(c.in as unknown[]).includes(value)) return false;
      if ("not" in c) {
        if (c.not === null ? value === null || value === undefined : value === c.not) return false;
      }
      if ("contains" in c && !String(value ?? "").toLowerCase().includes(String(c.contains).toLowerCase())) return false;
    } else if (value !== cond) return false;
  }
  return true;
}

function withRelations(p: Person) {
  const manager = people.find((m) => m.id === p.managerId);
  const site = SITES.find((s) => s.id === p.siteId);
  return { ...p, manager: manager ? { id: manager.id, name: manager.name } : null, site: site ?? null };
}

function groupBy(field: keyof Person, where: Where) {
  const counts = new Map<unknown, number>();
  for (const p of people.filter((x) => matches(x as never, where))) counts.set(p[field], (counts.get(p[field]) ?? 0) + 1);
  return [...counts.entries()].map(([value, n]) => ({ [field]: value, _count: { _all: n } }));
}

let settingsRow: Record<string, unknown> = { attendanceEnabled: true, leaveEnabled: true };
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
vi.mock("../../src/services/attendance-shift.service.js", async (orig) => {
  const real = await orig<typeof import("../../src/services/attendance-shift.service.js")>();
  return { ...real, shiftsForUsers: async () => new Map(), shiftsForUsersInRange: async () => new Map(), shiftForUser: async () => null };
});
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    globalAttendanceSettings: { upsert: async () => ({ ...settingsRow }), findUnique: async () => ({ ...settingsRow }) },
    user: {
      findMany: async ({ where }: { where: Where }) => people.filter((p) => matches(p as never, where)).map(withRelations),
      findFirst: async ({ where }: { where: Where }) => people.find((p) => matches(p as never, where)) ?? null,
      findUnique: async ({ where }: { where: { id: string } }) => people.find((p) => p.id === where.id) ?? null,
      groupBy: async ({ by, where }: { by: Array<keyof Person>; where: Where }) => groupBy(by[0], where),
      count: async ({ where }: { where: Where }) => people.filter((p) => matches(p as never, where)).length
    },
    attendanceSite: {
      findMany: async ({ where }: { where?: { id?: { in: string[] } } }) =>
        SITES.filter((s) => !where?.id || where.id.in.includes(s.id)).map((s) => ({ ...s, latitude: 0, longitude: 0, radiusM: 100 }))
    },
    holidayCalendar: { findMany: async () => [], findFirst: async () => null },
    holiday: { findMany: async () => [] },
    holidayOptIn: { findMany: async () => [] },
    attendanceRecord: {
      findMany: async ({ where }: { where: { userId: { in: string[] } } }) => records.filter((r) => where.userId.in.includes(r.userId as string))
    },
    timesheet: { findMany: async () => [] },
    missedDayReason: { findMany: async () => [] },
    attendanceRegularizationRequest: { findMany: async () => [] },
    notification: { findMany: async () => [] },
    auditLog: { findMany: async () => [] },
    leaveRequest: { findMany: async () => [], groupBy: async () => [] },
    leaveType: { findMany: async () => [] },
    leaveBalanceLedger: { groupBy: async () => [] },
    attendanceEvent: { groupBy: async () => [] },
    overtimeClaim: { findMany: async () => [] },
    attendanceGuardDismissal: { findMany: async () => [] },
    attendanceInsightDismissal: { findMany: async () => [] }
  }
}));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getPlanningEntitlements: async () => ({ attendanceEnabled: true, leaveManagementEnabled: true }),
  isPlanningCapabilityAllowed: async () => true
}));
vi.mock("../../src/services/planning.service.js", () => ({ getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 }) }));
vi.mock("../../src/services/user-clock.service.js", () => ({ userClock: async () => ({ today: new Date("2026-11-23T00:00:00Z") }) }));

const { attendanceRouter } = await import("../../src/controllers/attendance.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const filters = await import("../../src/services/attendance-team-filters.service.js");

function app() {
  const a = express();
  a.use(express.json());
  a.use("/att", attendanceRouter);
  a.use(errorHandler);
  return a;
}

function person(id: string, managerId: string | null, department: string | null, siteId: string | null, name = id.toUpperCase()): Person {
  return {
    id,
    name,
    email: `${id}@x.io`,
    managerId,
    department,
    siteId,
    avatarUrl: null,
    timezone: "UTC",
    holidayCalendarId: null,
    status: "ACTIVE",
    deletedAt: null,
    isAgent: false,
    accountType: "EMPLOYEE",
    weeklyCapacityHours: null,
    employmentType: null,
    role: { name: "EMPLOYEE" }
  };
}

function punch(userId: string, at: string) {
  return { userId, workDate: new Date("2026-11-23T00:00:00Z"), punchInAt: new Date(at), punchOutAt: null, source: "WEB", lat: null, lng: null, ip: null, accuracyM: null, faceAttemptId: null, flagged: false, siteLabel: null, sourceRef: null };
}

const DATE = "2026-11-23"; // a Monday

beforeEach(() => {
  actor = { id: "mgr", name: "Max", email: "max@x.io", role: "MANAGER", permissions: [] };
  settingsRow = { attendanceEnabled: true, leaveEnabled: true };
  people = [
    person("mgr", null, "Engineering", "s-hq", "Max"),
    person("other", null, "Sales", "s-hq", "Olga"),
    person("r1", "mgr", "Engineering", "s-hq", "Asha"),
    person("r2", "mgr", "Sales", "s-pune", "Bala"),
    person("r3", "mgr", null, null, "Chen"),
    person("r4", "mgr", "", "s-pune", "Dev"),
    person("x1", "other", "Engineering", "s-hq", "Xena"),
    person("x2", "other", "Sales", null, "Yuri")
  ];
  records = [punch("r1", "2026-11-23T09:30:00Z"), punch("r2", "2026-11-23T08:00:00Z"), punch("x1", "2026-11-23T10:30:00Z")];
});

const ids = (rows: Array<{ user: { id: string } }>) => rows.map((r) => r.user.id);

describe("parseTeamFilters / withTeamFilters (pure)", () => {
  it("accepts repeated keys and the axios [] form, dedupes, and rejects bad input", () => {
    expect(filters.parseTeamFilters({ departments: ["A", "A", "B"], "managerIds[]": "m1" })).toEqual({ departments: ["A", "B"], managerIds: ["m1"], siteIds: [] });
    expect(() => filters.parseTeamFilters({ departments: ["x".repeat(81)] })).toThrow();
    expect(() => filters.parseTeamFilters({ siteIds: Array.from({ length: 51 }, (_, i) => `s${i}`) })).toThrow();
    expect(() => filters.parseTeamFilters({ managerIds: [{ evil: true }] })).toThrow();
  });

  it("leaves the scope untouched with no filters and ANDs it on otherwise", () => {
    const scope = { managerId: "mgr" };
    expect(filters.withTeamFilters(scope, { departments: [], managerIds: [], siteIds: [] })).toBe(scope);
    const w = filters.withTeamFilters(scope, { departments: ["Eng"], managerIds: [], siteIds: [filters.NONE_KEY] });
    expect(w).toEqual({ AND: [scope, { department: { in: ["Eng"] } }, { siteId: null }] });
  });

  it("filtersKey is order-insensitive and short", () => {
    const a = filters.filtersKey({ departments: ["B", "a"], managerIds: [], siteIds: [] });
    expect(a).toBe(filters.filtersKey({ departments: ["A", "b"], managerIds: [], siteIds: [] }));
    expect(a).toMatch(/^f:[0-9a-f]{16}$/);
  });
});

describe("GET /team/filter-options", () => {
  it("manager: only their direct reports' departments, managers and sites, with none buckets", async () => {
    const res = await request(app()).get("/att/team/filter-options");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(4);
    expect(res.body.departments).toEqual([
      { value: "Engineering", label: "Engineering", count: 1 },
      { value: "Sales", label: "Sales", count: 1 },
      { value: filters.NONE_KEY, label: "No department", count: 2 }
    ]);
    expect(res.body.managers).toEqual([{ value: "mgr", label: "Max", count: 4 }]);
    expect(res.body.sites.map((s: { label: string; count: number }) => [s.label, s.count])).toEqual([
      ["Head office", 1],
      ["Pune", 2],
      ["No site", 1]
    ]);
  });

  it("admin: everyone", async () => {
    actor = { ...actor, id: "adm", role: "ADMIN" };
    const res = await request(app()).get("/att/team/filter-options");
    expect(res.body.total).toBe(8);
    expect(res.body.managers.map((m: { label: string }) => m.label)).toEqual(["Max", "Olga", "No manager"]);
  });

  it("employee: 403", async () => {
    actor = { ...actor, id: "r1", role: "EMPLOYEE" };
    expect((await request(app()).get("/att/team/filter-options")).status).toBe(403);
  });
});

describe("GET /team/today with filters", () => {
  it("a manager passing another team's managerId gets nobody, never the other team", async () => {
    const res = await request(app()).get(`/att/team/today?date=${DATE}&managerIds=other`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
    expect(res.body.rows).toEqual([]);
  });

  it("employee stays 403 whatever the filters", async () => {
    actor = { ...actor, id: "r1", role: "EMPLOYEE" };
    expect((await request(app()).get(`/att/team/today?date=${DATE}&departments=Engineering`)).status).toBe(403);
  });

  it("ORs within a dimension and ANDs across them", async () => {
    actor = { ...actor, id: "adm", role: "ADMIN" };
    const or = await request(app()).get(`/att/team/today?date=${DATE}&departments=Engineering&departments=Sales`);
    expect(ids(or.body.rows).sort()).toEqual(["mgr", "other", "r1", "r2", "x1", "x2"]);
    const and = await request(app()).get(`/att/team/today?date=${DATE}&departments=Engineering&managerIds=other`);
    expect(ids(and.body.rows)).toEqual(["x1"]);
  });

  it("the none buckets match null and blank values", async () => {
    const dept = await request(app()).get(`/att/team/today?date=${DATE}&departments=${filters.NONE_KEY}`);
    expect(ids(dept.body.rows).sort()).toEqual(["r3", "r4"]);
    const site = await request(app()).get(`/att/team/today?date=${DATE}&siteIds[]=${filters.NONE_KEY}&siteIds[]=s-hq`);
    expect(ids(site.body.rows).sort()).toEqual(["r1", "r3"]);
  });

  it("status counts and late are computed over the filtered set", async () => {
    settingsRow = { ...settingsRow, latenessEnabled: true, expectedStartMinute: 540 };
    const all = await request(app()).get(`/att/team/today?date=${DATE}`);
    expect(all.body.summary.PRESENT).toBe(2);
    expect(all.body.late).toBe(1);
    const eng = await request(app()).get(`/att/team/today?date=${DATE}&departments=Engineering`);
    expect(eng.body.total).toBe(1);
    expect(eng.body.summary.PRESENT).toBe(1);
    expect(eng.body.late).toBe(1);
    const sales = await request(app()).get(`/att/team/today?date=${DATE}&departments=Sales`);
    expect(sales.body.late).toBe(0);
    const lateOnly = await request(app()).get(`/att/team/today?date=${DATE}&late=1`);
    expect(ids(lateOnly.body.rows)).toEqual(["r1"]);
  });

  it("sorts by name, department, site, punch and status, both ways, missing values last", async () => {
    const get = async (q: string) => ids((await request(app()).get(`/att/team/today?date=${DATE}&${q}`)).body.rows);
    expect(await get("sort=name")).toEqual(["r1", "r2", "r3", "r4"]);
    expect(await get("sort=name&dir=desc")).toEqual(["r4", "r3", "r2", "r1"]);
    expect(await get("sort=department")).toEqual(["r1", "r2", "r3", "r4"]);
    expect(await get("sort=department&dir=desc")).toEqual(["r2", "r1", "r3", "r4"]);
    expect(await get("sort=site")).toEqual(["r1", "r2", "r4", "r3"]);
    expect(await get("sort=punch")).toEqual(["r2", "r1", "r3", "r4"]);
    expect((await get("sort=status")).slice(0, 2)).toEqual(["r3", "r4"]);
  });

  it("pages with a server total and group subtotals over every filtered person", async () => {
    const res = await request(app()).get(`/att/team/today?date=${DATE}&group=site&pageSize=2&page=1`);
    expect(res.body.total).toBe(4);
    expect(res.body.rows).toHaveLength(2);
    expect(res.body.groups).toEqual([
      expect.objectContaining({ key: "s-hq", label: "Head office", people: 1, present: 1 }),
      expect.objectContaining({ key: "s-pune", label: "Pune", people: 2, present: 1 }),
      expect.objectContaining({ key: filters.NONE_KEY, label: "No site", people: 1, present: 0 })
    ]);
    const page2 = await request(app()).get(`/att/team/today?date=${DATE}&group=site&pageSize=2&page=2`);
    expect(ids(page2.body.rows)).toEqual(["r4", "r3"]);
  });

  it("rows carry department, manager and site", async () => {
    const res = await request(app()).get(`/att/team/today?date=${DATE}&departments=Sales`);
    expect(res.body.rows[0].user).toMatchObject({ department: "Sales", manager: { id: "mgr", name: "Max" }, site: { id: "s-pune", name: "Pune" } });
  });

  it("rejects bad sort, group and filter params with 422", async () => {
    expect((await request(app()).get(`/att/team/today?sort=salary`)).status).toBe(422);
    expect((await request(app()).get(`/att/team/today?group=role`)).status).toBe(422);
    expect((await request(app()).get(`/att/team/today?departments=${"x".repeat(81)}`)).status).toBe(422);
  });
});

describe("other Team reads follow the filters", () => {
  it("map: only the filtered people, still inside the scope", async () => {
    const res = await request(app()).get(`/att/team/map?date=${DATE}&siteIds=s-pune`);
    expect(res.status).toBe(200);
    expect(res.body.people.map((p: { user: { id: string } }) => p.user.id).sort()).toEqual(["r2", "r4"]);
    const widen = await request(app()).get(`/att/team/map?date=${DATE}&managerIds=other`);
    expect(widen.body.people).toEqual([]);
  });

  it("team calendar (scope=team, the CSV's source): filtered, paged, totals over everyone, never widened", async () => {
    const res = await request(app()).get(`/att/day-grid?from=${DATE}&to=${DATE}&punches=1&scope=team&departments=Engineering&departments=Sales&pageSize=1`);
    expect(res.status).toBe(200);
    expect(res.body.team.total).toBe(2);
    expect(res.body.people).toHaveLength(1);
    expect(res.body.people[0].org).toMatchObject({ department: "Engineering", manager: { id: "mgr", name: "Max" }, site: { id: "s-hq", name: "Head office" } });
    expect(res.body.team.totals).toMatchObject({ people: 2, present: 2, absent: 0 });
    const widen = await request(app()).get(`/att/day-grid?from=${DATE}&to=${DATE}&scope=team&managerIds=other`);
    expect(widen.body.team.total).toBe(0);
    actor = { ...actor, id: "r1", role: "EMPLOYEE" };
    expect((await request(app()).get(`/att/day-grid?from=${DATE}&to=${DATE}&scope=team`)).status).toBe(403);
  });

  it("team calendar groups by manager with subtotals", async () => {
    actor = { ...actor, id: "adm", role: "ADMIN" };
    const res = await request(app()).get(`/att/day-grid?from=${DATE}&to=${DATE}&punches=1&scope=team&group=manager&departments=Engineering`);
    expect(res.body.team.groups.map((g: { label: string; people: number; present: number }) => [g.label, g.people, g.present])).toEqual([
      ["Max", 1, 1],
      ["Olga", 1, 1],
      ["No manager", 1, 0]
    ]);
  });

  it("Insights analytics are computed over the filtered people", async () => {
    const all = await request(app()).get(`/att/analytics/team?from=${DATE}&to=${DATE}`);
    expect(all.status).toBe(200);
    expect(all.body.people).toHaveLength(4);
    const eng = await request(app()).get(`/att/analytics/team?from=${DATE}&to=${DATE}&departments=Engineering`);
    expect(eng.body.people.map((p: { name: string }) => p.name)).toEqual(["Asha"]);
    const widen = await request(app()).get(`/att/analytics/team?from=${DATE}&to=${DATE}&managerIds=other`);
    expect(widen.body.people).toEqual([]);
  });
});
