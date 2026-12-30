/**
 * Route-level permission checks for the 7.x attendance and leave surfaces, through the REAL routers
 * and the REAL services (the data lives in the in-memory tenant of tests/helpers/leave-world.ts):
 *
 *   /api/attendance/late-marks/*        /api/leave/payroll (+ register, lock, unlock)
 *   /api/attendance/absence/*           /api/leave/team/coverage
 *   /api/attendance/ai-summary/*        /api/leave/liability*
 *
 * For each: no session is a 401, the wrong role is a 403, the caller's own scope answers, and a
 * manager asking about another manager's person is refused (or simply never sees them, for the list
 * routes that have no person in the URL). Only identity, plan entitlements, planning settings,
 * audit, events, mail, notifications and the AI layer are mocked: nothing here sends mail or calls
 * a model.
 */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, credit, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

type Row = Record<string, any>;

let world: LeaveWorld = emptyWorld();
let client: Record<string, any> = fakePrisma(world);
let me: { id: string; name: string; email: string; role: string; permissions: string[] } | null = null;
let summaries: Row[] = [];
const aiCalls: unknown[] = [];

vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_t, key: string) => client[key] }) }));
vi.mock("../../src/config/tenant-context.js", async () => ({
  ...(await vi.importActual<typeof import("../../src/config/tenant-context.js")>("../../src/config/tenant-context.js")),
  requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" })
}));
vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    ...actual,
    // No session: the same 401 the real middleware answers for a missing or bad token.
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!me) return next(new AppError(401, "Unauthorized"));
      req.user = { ...me } as never;
      next();
    }
  };
});
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: async () => true,
  getPlanningEntitlements: async () => ({ attendanceEnabled: true, leaveManagementEnabled: true })
}));
vi.mock("../../src/services/planning.service.js", () => ({ getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 }) }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: async () => undefined }));
vi.mock("../../src/services/domain-events.js", () => ({ emitDomainEvent: () => undefined }));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn().mockResolvedValue({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/notify.service.js", async () => ({
  ...(await vi.importActual<typeof import("../../src/services/notify.service.js")>("../../src/services/notify.service.js")),
  dispatchNotification: async () => undefined
}));
vi.mock("../../src/services/workspace-directory.service.js", () => ({ tenantBaseUrl: () => "https://acme.timesphere.test" }));
// The AI layer: switched off, and the weekly-summary writer records instead of calling a model.
vi.mock("../../src/services/ai.service.js", async () => ({
  ...(await vi.importActual<typeof import("../../src/services/ai.service.js")>("../../src/services/ai.service.js")),
  getGlobalAISettings: async () => ({ aiEnabled: false }),
  generateAttendanceWeeklySummary: async (a: unknown) => {
    aiCalls.push(a);
    throw new Error("no model in tests");
  }
}));

const { leaveRouter } = await import("../../src/controllers/leave.controller.js");
const { attendanceRouter } = await import("../../src/controllers/attendance.controller.js");
const { lateMarkRouter } = await import("../../src/controllers/attendance-late-mark.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

function app() {
  const a = express();
  a.use(express.json());
  a.use("/api/leave", leaveRouter);
  a.use("/api/attendance/late-marks", lateMarkRouter);
  a.use("/api/attendance", attendanceRouter);
  a.use(errorHandler);
  return a;
}

function clientFor(w: LeaveWorld): Record<string, any> {
  const c = fakePrisma(w) as Record<string, any>;
  c.notification = { create: async ({ data }: { data: Row }) => w.notifications.push({ ...data, createdAt: new Date() }) };
  c.globalNotificationSettings = {
    upsert: async () => ({ id: "global", emailRoleMutes: null, bccSuperAdminOnAllEmails: false }),
    findUnique: async () => ({ id: "global" })
  };
  c.emailTemplate = { findUnique: async () => null };
  // HRMS plan 7 D2: every /api/leave/payroll* route reads the payroll module once; a fresh workspace has it off, so the
  // routes keep the ADMIN gate these tests pin.
  const hrmsRow = { id: "global", enabled: false, documentsEnabled: false, onboardingEnabled: false, offboardingEnabled: false, payrollEnabled: false, updatedById: null, updatedAt: new Date() };
  c.hrmsSettings = { upsert: async () => hrmsRow, findUnique: async () => hrmsRow };
  c.attendanceShiftAssignment = { findMany: async () => [] };
  c.absenceScoreAlert = { createMany: async ({ data }: { data: Row[] }) => ({ count: data.length }), updateMany: async () => ({ count: 0 }) };
  c.attendanceAiSummary = {
    findFirst: async ({ where }: { where: Row }) => {
      const mine = summaries.filter((s) => s.managerId === where.managerId && s.weekStart.getTime() <= where.weekStart.lte.getTime());
      return mine.sort((a, b) => b.weekStart.getTime() - a.weekStart.getTime())[0] ?? null;
    },
    findUnique: async () => null
  };
  return c;
}

const person = (id: string, extra: Row = {}) => addUser(world, { id, name: `${id} Person`, userRoles: [], department: "Engineering", ...extra });
const as = (id: string | null) => {
  if (!id) {
    me = null;
    return;
  }
  const u = world.users.find((x) => x.id === id)!;
  me = { id, name: u.name, email: u.email, role: u.role.name, permissions: [] };
};

beforeEach(() => {
  world = emptyWorld();
  world.attendanceRecord = [];
  world.attendanceLateMark = [];
  world.attendanceInsightDismissal = [];
  world.payrollMonthLock = [];
  world.payrollMonthSnapshot = [];
  world.missedDayReason = [];
  world.sites = [];
  summaries = [];
  aiCalls.length = 0;
  Object.assign(world.settings, {
    attendanceEnabled: true,
    leaveEnabled: true,
    expectedStartMinute: 600,
    minGroupSize: 3,
    // late marks
    lateMarkEnabled: true,
    lateMarkThreshold: 3,
    lateMarkDeductionDays: 0.5,
    lateMarkRepeat: true,
    lateMarkLeaveTypeId: "type-CL",
    lateMarkEnabledAt: null,
    // absence score
    bradfordEnabled: true,
    bradfordCountUnapproved: false,
    bradfordVisibleToEmployee: false,
    bradfordReviewThreshold: 50,
    bradfordConcernThreshold: 125,
    bradfordSeriousThreshold: 400,
    bradfordReviewLabel: "Review",
    bradfordConcernLabel: "Concern",
    bradfordSeriousLabel: "Serious",
    bradfordBaselineAt: new Date("2026-01-01T00:00:00Z"),
    absencePatternEnabled: false,
    absencePatternWindowDays: 90,
    absencePatternSharePercent: 60,
    absencePatternMinDays: 3,
    // coverage: a group of two, one person off is over
    coverageWarningEnabled: true,
    coverageThresholdPercent: null,
    coverageThresholdPeople: 0,
    coverageGroupBy: "MANAGER",
    coverageMinGroupSize: 2,
    // liability
    leaveLiabilityEnabled: true,
    leaveLapseNoticeFirstDays: 60,
    leaveLapseNoticeSecondDays: 30,
    // payroll lock
    payrollLockEnabled: true,
    // weekly AI summary
    aiAttendanceSummaryEnabled: true
  });
  client = clientFor(world);
  person("super", { role: "SUPER_ADMIN" });
  person("admin", { role: "ADMIN" });
  person("mgr", { role: "MANAGER" });
  person("other-mgr", { role: "MANAGER" });
  person("emp", { managerId: "mgr" });
  person("emp2", { managerId: "mgr" });
  person("peer", { managerId: "other-mgr" });
  person("peer2", { managerId: "other-mgr" });
  addType(world, { code: "CL", name: "Casual leave", annualQuota: 12 });
  for (const u of world.users) credit(world, u.id, "type-CL", 2026, 12, "ACCRUAL", `ACCRUAL:${u.id}:type-CL:2026-01`);
  as(null);
});

const get = (path: string) => request(app()).get(path);
const post = (path: string, body: Row = {}) => request(app()).post(path).send(body);

/* ------------------------------------------------------------------ */

describe("/api/attendance/late-marks", () => {
  const mark = (id: string, userId: string, extra: Row = {}) =>
    world.attendanceLateMark!.push({
      id,
      userId,
      month: "2026-11",
      sequence: 1,
      lateDays: 3,
      days: 0.5,
      status: "PROPOSED",
      needsReview: false,
      leaveTypeId: "type-CL",
      dates: ["2026-11-02", "2026-11-03", "2026-11-04"],
      createdAt: new Date("2026-11-05T00:00:00Z"),
      updatedAt: new Date("2026-11-05T00:00:00Z"),
      ...extra
    });

  it("401 without a session, on every route", async () => {
    for (const r of [get("/api/attendance/late-marks/me"), get("/api/attendance/late-marks"), post("/api/attendance/late-marks/recalculate"), post("/api/attendance/late-marks/lm-1/confirm"), post("/api/attendance/late-marks/lm-1/waive", { reason: "Bus strike that week" }), post("/api/attendance/late-marks/lm-1/reverse", { reason: "Bus strike that week" }), post("/api/attendance/late-marks/lm-1/keep", { reason: "Checked, it stands" })]) {
      expect((await r).status).toBe(401);
    }
  });

  it("the decisions are SUPER_ADMIN only: an admin, a manager and an employee get 403", async () => {
    mark("lm-1", "emp");
    for (const who of ["admin", "mgr", "emp"]) {
      as(who);
      expect((await post("/api/attendance/late-marks/lm-1/confirm")).status).toBe(403);
      expect((await post("/api/attendance/late-marks/lm-1/waive", { reason: "Bus strike that week" })).status).toBe(403);
      expect((await post("/api/attendance/late-marks/lm-1/reverse", { reason: "Bus strike that week" })).status).toBe(403);
      expect((await post("/api/attendance/late-marks/lm-1/keep", { reason: "Checked, it stands" })).status).toBe(403);
      expect((await post("/api/attendance/late-marks/recalculate")).status).toBe(403);
    }
    expect(world.attendanceLateMark![0].status).toBe("PROPOSED");
  });

  it("the Team list is for managers and admins: an employee gets 403, and can still read their own", async () => {
    as("emp");
    expect((await get("/api/attendance/late-marks")).status).toBe(403);
    expect((await get("/api/attendance/late-marks/me")).status).toBe(200);
  });

  it("a manager sees their own reports' proposals and never another manager's", async () => {
    mark("lm-emp", "emp");
    mark("lm-peer", "peer");
    as("mgr");
    const mine = await get("/api/attendance/late-marks");
    expect(mine.status).toBe(200);
    expect(mine.body.items.map((i: Row) => i.id)).toEqual(["lm-emp"]);
    expect(mine.body.canDecide).toBe(false);
    as("other-mgr");
    const theirs = await get("/api/attendance/late-marks");
    expect(theirs.body.items.map((i: Row) => i.id)).toEqual(["lm-peer"]);
    as("super");
    const all = await get("/api/attendance/late-marks");
    expect(all.body.items.map((i: Row) => i.id).sort()).toEqual(["lm-emp", "lm-peer"]);
    expect(all.body.canDecide).toBe(true);
  });
});

/* ------------------------------------------------------------------ */

describe("/api/leave/payroll (+ register, lock, unlock)", () => {
  const routes = () => [
    get("/api/leave/payroll?month=2026-11"),
    get("/api/leave/payroll/register?month=2026-11"),
    get("/api/leave/payroll/lock?month=2026-11"),
    post("/api/leave/payroll/lock", { month: "2026-11" }),
    post("/api/leave/payroll/unlock", { month: "2026-11", reason: "Correcting a missed leave day" })
  ];

  it("401 without a session", async () => {
    for (const r of routes()) expect((await r).status).toBe(401);
  });

  it("403 for a manager, a team lead and an employee, and nothing is locked", async () => {
    person("lead", { role: "TEAM_LEAD" });
    for (const who of ["mgr", "lead", "emp"]) {
      as(who);
      for (const r of routes()) expect((await r).status).toBe(403);
    }
    expect(world.payrollMonthLock).toEqual([]);
  });

  it("an admin reads the report and the lock state of a month", async () => {
    as("admin");
    const report = await get("/api/leave/payroll?month=2026-11");
    expect(report.status).toBe(200);
    expect(report.body.rows.map((r: Row) => r.userId)).toEqual(expect.arrayContaining(["emp", "peer"]));
    const lock = await get("/api/leave/payroll/lock?month=2026-11");
    expect(lock.status).toBe(200);
    expect(lock.body).toMatchObject({ month: "2026-11" });
    const register = await get("/api/leave/payroll/register?month=2026-11");
    expect(register.status).toBe(200);
    expect(register.headers["content-type"]).toMatch(/text\/csv/);
  });
});

/* ------------------------------------------------------------------ */

describe("/api/attendance/absence/*", () => {
  it("401 without a session", async () => {
    for (const r of [get("/api/attendance/absence/me"), get("/api/attendance/absence/team"), get("/api/attendance/absence/people/emp")]) {
      expect((await r).status).toBe(401);
    }
  });

  it("an employee gets 403 for the Team view and for someone else, and their own is off by default", async () => {
    as("emp");
    expect((await get("/api/attendance/absence/team")).status).toBe(403);
    expect((await get("/api/attendance/absence/people/emp2")).status).toBe(403);
    // bradfordVisibleToEmployee is off: their own score is not shown to them either.
    expect((await get("/api/attendance/absence/people/emp")).status).toBe(403);
    expect((await get("/api/attendance/absence/me")).body).toEqual({ enabled: false });
  });

  it("a manager sees their direct reports, one of them by id, and is refused another manager's person", async () => {
    as("mgr");
    const team = await get("/api/attendance/absence/team");
    expect(team.status).toBe(200);
    expect(team.body.people.map((r: Row) => r.userId).sort()).toEqual(["emp", "emp2"]);
    const one = await get("/api/attendance/absence/people/emp");
    expect(one.status).toBe(200);
    expect(one.body.person.userId).toBe("emp");
    expect((await get("/api/attendance/absence/people/peer")).status).toBe(403);
  });
});

/* ------------------------------------------------------------------ */

describe("/api/leave/team/coverage", () => {
  const url = "/api/leave/team/coverage?from=2027-01-04&to=2027-01-08";
  beforeEach(() => {
    // emp is off on Tuesday 5 January 2027: mgr's team of two is over the threshold that day.
    world.leaveRequest.push({
      id: "lr-emp",
      userId: "emp",
      leaveTypeId: "type-CL",
      status: "APPROVED",
      startDate: new Date("2027-01-05T00:00:00Z"),
      endDate: new Date("2027-01-05T00:00:00Z"),
      startHalf: "FULL",
      endHalf: "FULL",
      days: 1,
      createdAt: new Date("2026-12-01T00:00:00Z")
    });
  });

  it("401 without a session, 403 for an employee", async () => {
    expect((await get(url)).status).toBe(401);
    as("emp");
    expect((await get(url)).status).toBe(403);
  });

  it("a manager sees their own team's day; another manager never sees it", async () => {
    as("mgr");
    const mine = await get(url);
    expect(mine.status).toBe(200);
    expect(mine.body.days.map((d: Row) => d.date)).toEqual(["2027-01-05"]);
    as("other-mgr");
    const theirs = await get(url);
    expect(theirs.status).toBe(200);
    expect(theirs.body.days).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */

describe("/api/leave/liability*", () => {
  it("401 without a session", async () => {
    for (const r of [get("/api/leave/liability"), get("/api/leave/liability/export"), get("/api/leave/liability/people/emp")]) {
      expect((await r).status).toBe(401);
    }
  });

  it("an employee: 403 for the report, the export and someone else; their own forecast answers", async () => {
    as("emp");
    expect((await get("/api/leave/liability")).status).toBe(403);
    expect((await get("/api/leave/liability/export")).status).toBe(403);
    expect((await get("/api/leave/liability/people/emp2")).status).toBe(403);
    const own = await get("/api/leave/liability/people/emp");
    expect(own.status).toBe(200);
    expect(own.body.person.userId).toBe("emp");
  });

  it("a manager: their reports only, one by id, refused another manager's person and the export", async () => {
    as("mgr");
    const report = await get("/api/leave/liability");
    expect(report.status).toBe(200);
    expect(report.body.people.map((p: Row) => p.userId).sort()).toEqual(["emp", "emp2"]);
    expect((await get("/api/leave/liability/people/emp")).status).toBe(200);
    expect((await get("/api/leave/liability/people/peer")).status).toBe(403);
    expect((await get("/api/leave/liability/export")).status).toBe(403);
  });

  it("an admin exports the CSV", async () => {
    as("admin");
    const csv = await get("/api/leave/liability/export");
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
  });
});

/* ------------------------------------------------------------------ */

describe("/api/attendance/ai-summary/*", () => {
  const pending = (managerId: string) =>
    summaries.push({ id: `sum-${managerId}`, managerId, weekStart: new Date("2026-11-30T00:00:00Z"), facts: null, text: null, actions: [], source: "TEMPLATE", model: null, generatedAt: null, regeneratedAt: null, lockedUntil: null });

  it("401 without a session", async () => {
    expect((await get("/api/attendance/ai-summary/me")).status).toBe(401);
    expect((await post("/api/attendance/ai-summary/me/regenerate")).status).toBe(401);
  });

  it("an employee gets no card and a 403 on regenerate, with no model call", async () => {
    as("emp");
    expect((await get("/api/attendance/ai-summary/me")).body).toEqual({ enabled: false });
    expect((await post("/api/attendance/ai-summary/me/regenerate")).status).toBe(403);
    expect(aiCalls).toEqual([]);
  });

  it("a manager reads only their own summary; another manager never gets it", async () => {
    pending("mgr");
    as("mgr");
    const mine = await get("/api/attendance/ai-summary/me");
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ enabled: true, hasReports: true });
    expect(mine.body.summary).not.toBeNull();
    as("other-mgr");
    const theirs = await get("/api/attendance/ai-summary/me");
    expect(theirs.status).toBe(200);
    expect(theirs.body.summary).toBeNull();
  });

  it("a manager with nobody reporting to them cannot regenerate (409), with no model call", async () => {
    person("lonely", { role: "MANAGER" });
    as("lonely");
    expect((await post("/api/attendance/ai-summary/me/regenerate")).status).toBe(409);
    expect(aiCalls).toEqual([]);
  });
});
