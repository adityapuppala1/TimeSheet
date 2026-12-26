/**
 * The one exception to "nobody decides their own request": a super admin with nobody else to ask (leave.service.ts).
 * It leaves its own audit action, tells the other administrators and HR admins, and shows in the queue it is decided from.
 * Also here: requests that wait for the pool are announced to people who hold the role, whichever role they act as.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, credit, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

let world: LeaveWorld = emptyWorld();
let client: Record<string, any> = fakePrisma(world);
let wfh: Array<Record<string, any>> = [];
const audits: Array<{ actor?: string; action: string; id?: string; meta: Record<string, unknown> }> = [];
const told: Array<{ userId: string; category: string; title: string; body?: string }> = [];
const inApp: Array<{ userIds: string[]; category: string; title: string; body: string }> = [];

vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_t, key: string) => client[key] }) }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: async () => true, getSubModuleDenies: async () => [], getPlanningEntitlements: async () => ({ attendanceEnabled: true, leaveManagementEnabled: true }) }));
vi.mock("../../src/services/planning.service.js", () => ({ getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 }) }));
vi.mock("../../src/services/audit.service.js", () => ({
  audit: async (actor: string | undefined, action: string, _e: string, id?: string, meta?: Record<string, unknown>) => void audits.push({ actor, action, id, meta: meta ?? {} })
}));
vi.mock("../../src/services/domain-events.js", () => ({ emitDomainEvent: () => undefined }));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: async (args: { userId: string; category: string; title: string }) => void told.push(args),
  dispatchInAppToMany: async (args: { userIds: string[]; category: string; title: string; body: string }) => {
    inApp.push(args);
    return args.userIds.length;
  }
}));
vi.mock("../../src/services/attendance-ingest.service.js", async (orig) => ({
  ...(await orig<typeof import("../../src/services/attendance-ingest.service.js")>()),
  ingestPunch: async () => ({ eventId: "ev-1", status: "ACCEPTED", reason: null, recordId: "rec-1", created: false })
}));

const { clearModuleRules } = await import("../../src/services/module-access.service.js");
const leave = await import("../../src/services/leave.service.js");
const compOff = await import("../../src/services/comp-off.service.js");
const overtime = await import("../../src/services/attendance-overtime.service.js");
const regularization = await import("../../src/services/attendance-regularization.service.js");
const workFromHome = await import("../../src/services/work-from-home.service.js");

// Monday 2026-11-23.
const NOW = new Date("2026-11-23T10:00:00Z");
const SUPER = { id: "super", role: "SUPER_ADMIN", name: "Sam" };
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const audited = (action: string) => audits.filter((a) => a.action === action);
/** Somebody else who can decide, acting as another role right now. */
const holdSuperAdmin = (id: string) => (world.users.find((u) => u.id === id)!.userRoles = [{ role: { name: "SUPER_ADMIN" } }]);

beforeEach(() => {
  world = emptyWorld();
  client = fakePrisma(world);
  wfh = [];
  client.attendanceRecord = { findUnique: async () => null, findMany: async () => [] };
  client.attendanceShiftAssignment = { findMany: async () => [] };
  client.attendanceSource = { findMany: async () => [] };
  client.holidayCalendar = { ...client.holidayCalendar, findMany: async () => [] };
  client.workFromHomeRequest = {
    findMany: async ({ where }: any) => wfh.filter((r) => (!where.userId?.not || r.userId !== where.userId.not) && (!where.status || r.status === where.status || where.status.in?.includes(r.status))),
    findUnique: async ({ where }: any) => wfh.find((r) => r.id === where.id) ?? null,
    findUniqueOrThrow: async ({ where }: any) => wfh.find((r) => r.id === where.id)!,
    updateMany: async ({ where, data }: any) => {
      const hits = wfh.filter((r) => r.id === where.id && r.status === where.status);
      hits.forEach((r) => Object.assign(r, data));
      return { count: hits.length };
    }
  };
  client.globalNotificationSettings = { findUnique: async () => ({ roleModuleDenies: null }) };
  clearModuleRules();
  audits.length = told.length = inApp.length = 0;
  Object.assign(world.settings, {
    attendanceEnabled: true,
    leaveApprovalFallback: "SUPER_ADMINS",
    overtimeEnabled: true,
    overtimeRequireApproval: true,
    overtimeDailyThresholdHours: 0,
    overtimeWeeklyThresholdHours: 0,
    regularizationEnabled: true,
    regularizationMaxDaysBack: 7,
    regularizationMonthlyCap: 3,
    wfhEnabled: true,
    wfhDaysPerQuarter: 6
  });
  addUser(world, { id: "super", role: "SUPER_ADMIN" });
  addUser(world, { id: "admin", role: "ADMIN" });
  addUser(world, { id: "hana", role: "HR_ADMIN" });
  addUser(world, { id: "emp", role: "EMPLOYEE" });
  addType(world, { code: "CO", annualQuota: 0 });
  addType(world, { code: "PL", annualQuota: 12 });
  credit(world, "super", "type-PL", 2026, 12);
});

interface Case {
  name: string;
  action: string;
  ask: (userId: string) => Promise<string>;
  queue: () => Promise<{ total: number; items: Array<{ id: string; soleDecider?: boolean }> }>;
  decide: (id: string) => Promise<unknown>;
}

const CASES: Case[] = [
  {
    name: "leave",
    action: "leave.self_decided",
    ask: async (userId) => (await leave.applyLeave({ userId, leaveTypeCode: "PL", startDate: "2026-11-30", endDate: "2026-11-30", source: "WEB", actorId: userId, now: NOW })).request.id,
    queue: () => leave.listInbox(SUPER),
    decide: (requestId) => leave.decideLeave({ actor: SUPER, requestId, decision: "APPROVE", now: NOW })
  },
  {
    name: "comp-off",
    action: "compoff.self_decided",
    ask: async (userId) => {
      world.timesheet.push({ id: `ts-${userId}`, userId, workDate: day("2026-11-21"), totalHours: 8, status: "SUBMITTED", deletedAt: null });
      return (await compOff.requestCompOff({ userId, workDate: "2026-11-21", now: NOW })).id;
    },
    queue: () => compOff.listCompOffInbox(SUPER, NOW),
    decide: (requestId) => compOff.decideCompOff({ actor: SUPER, requestId, decision: "APPROVE", now: NOW })
  },
  {
    name: "overtime",
    action: "attendance.overtime_self_decided",
    ask: async (userId) => {
      world.timesheet.push({ id: `ts-${userId}`, userId, workDate: day("2026-11-17"), totalHours: 12, status: "APPROVED", deletedAt: null });
      return (await overtime.requestOvertimeClaim({ userId, weekStart: "2026-11-16", now: NOW })).id;
    },
    queue: () => overtime.listOvertimeInbox(SUPER, NOW),
    decide: (requestId) => overtime.decideOvertimeClaim({ actor: SUPER, requestId, decision: "APPROVE", now: NOW })
  },
  {
    name: "attendance correction",
    action: "attendance.regularization_self_decided",
    ask: async (userId) =>
      (await regularization.requestRegularization({ userId, workDate: "2026-11-20", punchInAt: "2026-11-20T09:00:00Z", punchOutAt: "2026-11-20T17:30:00Z", reason: "The badge reader was down", now: NOW })).id,
    queue: () => regularization.listRegularizationInbox(SUPER, NOW),
    decide: (requestId) => regularization.decideRegularization({ actor: SUPER, requestId, decision: "APPROVE", now: NOW })
  },
  {
    name: "work from home",
    action: "attendance.wfh_self_decided",
    ask: async (userId) => {
      const user = world.users.find((u) => u.id === userId);
      wfh.push({ id: `wfh-${userId}`, userId, user, approverId: null, status: "PENDING", startDate: day("2026-11-25"), endDate: day("2026-11-25"), days: 1, dayKeys: ["2026-11-25"], quarter: "2026-Q4", reason: "Plumber", createdAt: NOW });
      return `wfh-${userId}`;
    },
    queue: () => workFromHome.listWfhInbox(SUPER, NOW),
    decide: (requestId) => workFromHome.decideWfh({ actor: SUPER, requestId, decision: "APPROVE", now: NOW })
  }
];

describe.each(CASES)("a super admin's own request: $name", ({ ask, queue, decide, action }) => {
  it("shows in the queue, marked, while nobody else could decide it", async () => {
    const [own, other] = [await ask("super"), await ask("emp")];
    const { total, items } = await queue();
    expect(total).toBe(2);
    expect(items.find((i) => i.id === own)?.soleDecider).toBe(true);
    expect(items.find((i) => i.id === other)?.soleDecider).toBeUndefined();
  });

  it("stays out of the queue, and is refused, once another active person holds the role", async () => {
    const own = await ask("super");
    holdSuperAdmin("emp");
    expect((await queue()).items).toEqual([]);
    await expect(decide(own)).rejects.toMatchObject({ statusCode: 403 });
    expect(audited(action)).toEqual([]);
  });

  it("deciding it leaves its own audit row and tells the other administrators and HR admins in the app", async () => {
    const own = await ask("super");
    await decide(own);
    expect(audited(action)).toEqual([{ actor: "super", action, id: own, meta: { decision: "APPROVED" } }]);
    expect(inApp).toHaveLength(1);
    expect(inApp[0].category).toBe("admin.notice");
    expect([...inApp[0].userIds].sort()).toEqual(["admin", "hana"]);
    // Nothing of the request itself: no day, no reason.
    expect(`${inApp[0].title} ${inApp[0].body}`).not.toMatch(/2026|Plumber|badge/i);
  });

  it("deciding somebody else's leaves neither", async () => {
    await decide(await ask("emp"));
    expect(audited(action)).toEqual([]);
    expect(inApp).toEqual([]);
  });
});

describe("who hears that a request waits for the pool", () => {
  it.each(CASES.filter((c) => c.name !== "work from home"))("a super admin who acts as another role is told too: $name", async ({ ask }) => {
    world.users.find((u) => u.id === "super")!.status = "INACTIVE";
    holdSuperAdmin("hana");
    await ask("emp");
    await vi.waitFor(() => expect(told.map((t) => t.userId)).toEqual(["hana"]));
  });
});

describe("adjusting your own leave balance", () => {
  const body = { userId: "super", leaveTypeId: "type-PL", delta: 2, reason: "Carried over by mistake" } as never;

  it("is refused while another super admin or HR admin is there, whichever role they act as", async () => {
    await expect(leave.adjustBalance(SUPER, body)).rejects.toMatchObject({ statusCode: 403, code: "LEAVE_ADJUST_SELF" });
    world.users.find((u) => u.id === "hana")!.status = "INACTIVE";
    holdSuperAdmin("emp");
    await expect(leave.adjustBalance(SUPER, body)).rejects.toMatchObject({ code: "LEAVE_ADJUST_SELF" });
    expect(audits).toEqual([]);
  });

  it("is allowed with nobody else to ask, under its own audit action, and the administrators are told", async () => {
    world.users.find((u) => u.id === "hana")!.status = "INACTIVE";
    const row = await leave.adjustBalance(SUPER, body);
    expect(audits).toEqual([{ actor: "super", action: "leave.own_balance_adjusted", id: row.id, meta: { userId: "super", leaveTypeId: "type-PL", leaveYear: row.leaveYear } }]);
    expect(inApp.map((n) => n.userIds)).toEqual([["admin"]]);
    // Somebody else's balance stays the ordinary action.
    await leave.adjustBalance(SUPER, { ...(body as object), userId: "emp" } as never);
    expect(audited("leave.balance_adjusted")).toHaveLength(1);
  });
});

describe('a manager who lost the module ("Roles & access")', () => {
  const lose = (...keys: string[]) => {
    client.globalNotificationSettings = { findUnique: async () => ({ roleModuleDenies: Object.fromEntries(keys.map((k) => [k, ["MANAGER"]])) }) };
    clearModuleRules();
  };
  const REQUESTS = ["leave.approvals", "leave.comp_off", "leave.wfh", "attendance.overtime", "attendance.team"];

  it.each(CASES)("never makes the super admin the judge of their own request: $name", async ({ ask, queue, decide }) => {
    addUser(world, { id: "mia", role: "MANAGER" });
    world.users.find((u) => u.id === "super")!.managerId = "mia";
    for (const u of world.users) u.userRoles ??= [];
    lose(...REQUESTS);
    const own = await ask("super");
    expect((await queue()).items).toEqual([]);
    await expect(decide(own)).rejects.toMatchObject({ statusCode: 403 });
    // Switched on again, it is the manager's: the request still names them (work from home is made without a name here).
    lose();
    if (!own.startsWith("wfh")) await expect(decide(own)).rejects.toMatchObject({ statusCode: 403 });
  });
});
