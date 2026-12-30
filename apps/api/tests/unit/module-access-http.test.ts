/** "Roles & access" as a browser meets it: real requests through the mounted app, with a small fake database behind them. */
import type { NextFunction, Request, Response } from "express";
import request from "supertest";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tenantRoleGrants } from "../../prisma/seed.js";
import { createFakeTenantClient } from "../helpers/fake-prisma-client.js";

const state = vi.hoisted(() => ({ org: 0, client: {} as Record<string, unknown>, plan: [] as string[] }));
const everyModule = { entitled: {}, enabled: { helpdesk: true, performance: true, hiring: true }, documentStorageMb: 0 };
vi.mock("../../src/middleware/tenant.js", async (original) => {
  const { tenantContext } = await import("../../src/config/tenant-context.js");
  return { ...(await original<object>()), resolveTenant: (_req: Request, _res: Response, next: NextFunction) => tenantContext.run({ orgId: `org-${state.org}`, orgSlug: "test-org", client: state.client as never }, () => next()) };
});
vi.mock("../../src/services/maintenance.service.js", async (original) => ({ ...(await original<object>()), isMaintenanceActive: async () => false }));
vi.mock("../../src/services/org-status.service.js", () => ({ getOrgStatus: async () => "ACTIVE", forgetOrgStatus: () => undefined }));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => state.plan }));
vi.mock("../../src/services/hrms-settings.service.js", async (original) => ({ ...(await original<object>()), isHrmsModuleOn: async () => true, assertHrmsModuleEnabled: async () => everyModule, getHrmsStatus: async () => everyModule, getHrmsStatusCached: async () => everyModule }));

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const grants = tenantRoleGrants();
let app: Parameters<typeof request>[0];
let token = () => "";
beforeAll(async () => {
  app = (await import("../../src/app.js")).app as never;
  const { signAccessToken } = await import("../../src/utils/security.js");
  token = () => signAccessToken(ME, `s-${state.org}-${Math.random()}`, `org-${state.org}`);
}, 120_000);

let theCase: Record<string, unknown> | null = null;
/** A new workspace with these choices; the caller works in `role`. */
function workspace(role: string, denies: object | null) {
  state.org += 1;
  const client = createFakeTenantClient() as never as Record<string, Record<string, ReturnType<typeof vi.fn>>>;
  const permissions = grants[role as keyof typeof grants].map((key) => ({ permission: { key } }));
  client.session.findUnique.mockResolvedValue({ revokedAt: null });
  client.session.update.mockResolvedValue({});
  client.user.findUnique.mockResolvedValue({ id: ME, name: "Ada", email: "ada@x.test", status: "ACTIVE", deletedAt: null, roleId: role });
  client.role.findUnique.mockResolvedValue({ name: role, permissions });
  client.user.count = vi.fn(async () => 1);
  client.user.findMany.mockResolvedValue([{ id: OTHER, name: "Bo", email: "bo@x.test", status: "ACTIVE", avatarUrl: null, bio: null, role: { name: "EMPLOYEE" } }]);
  Object.assign(client, {
    globalNotificationSettings: { findUnique: vi.fn(async () => ({ roleModuleDenies: denies })) },
    faceEnrollment: { findUnique: vi.fn(async () => null) },
    hrCase: { findUnique: vi.fn(async () => theCase) },
    hrHelpdeskSettings: { findUnique: vi.fn(async () => null) }
  });
  state.client = client;
  return client;
}
const send = (method: "get" | "post" | "put" | "delete", path: string) => request(app)[method](path).set("authorization", `Bearer ${token()}`);

beforeEach(() => {
  state.plan = [];
  theCase = null;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("a module that is off, over HTTP", () => {
  it.each([
    ["EMPLOYEE", "leave", "get", "/api/leave/me/requests"],
    ["EMPLOYEE", "hiring.my_interviews", "get", "/api/hr/hiring/interviews/x/pack"],
    ["EMPLOYEE", "hiring.my_interviews", "get", "/api/hr/hiring/interviews/x/resume"],
    ["EMPLOYEE", "hiring.my_interviews", "put", "/api/hr/hiring/interviews/x/scorecard"],
    ["MANAGER", "performance.team", "put", "/api/hr/performance/entries/x/review"],
    ["MANAGER", "performance.team", "post", "/api/hr/performance/entries/x/goals/decision"],
    ["EMPLOYEE", "performance.mine", "put", "/api/hr/performance/entries/x/self"],
    ["EMPLOYEE", "performance.mine", "post", "/api/hr/performance/entries/x/self/submit"]
  ] as const)("%s without %s: %s %s answers 403", async (role, key, method, path) => {
    workspace(role, { [key]: [role] });
    const res = await send(method, path);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("MODULE_OFF_FOR_ROLE");
    workspace(role, null);
    expect((await send(method, path)).body.code).not.toBe("MODULE_OFF_FOR_ROLE");
    state.plan = [key];
    workspace(role, null);
    expect((await send(method, path)).body.code).toBe("MODULE_NOT_IN_PLAN");
  });

  it("takes no new case for HR without Ask HR, by role or by plan", async () => {
    const ask = async () => (await send("post", "/api/hr/help/cases").field("data", JSON.stringify({ categoryId: "pay", subject: "My payslip", details: "It is wrong.", priority: "NORMAL", forPersonId: null }))).body.code;
    workspace("EMPLOYEE", null);
    expect(await ask()).not.toBe("MODULE_OFF_FOR_ROLE");
    workspace("EMPLOYEE", { "helpdesk.ask": ["EMPLOYEE"] });
    expect(await ask()).toBe("MODULE_OFF_FOR_ROLE");
    state.plan = ["helpdesk.ask"];
    workspace("EMPLOYEE", null);
    expect(await ask()).toBe("MODULE_NOT_IN_PLAN");
  });

  it("closes both sides of an HR case with their own switch", async () => {
    const row = { id: "c1", personId: ME, assigneeId: OTHER, categoryId: "none", erasedAt: null };
    theCase = row;
    workspace("HR_ADMIN", { "helpdesk.ask": ["HR_ADMIN"] });
    expect((await send("get", "/api/hr/help/cases/c1")).body.code).toBe("MODULE_OFF_FOR_ROLE");
    theCase = { ...row, personId: OTHER, assigneeId: ME };
    workspace("HR_ADMIN", { "helpdesk.desk": ["HR_ADMIN"] });
    const desk = await send("get", "/api/hr/help/cases/c1");
    expect([403, 404]).toContain(desk.status);
  });

  it("keeps other people's face pictures and data from an admin without the face check, never one's own", async () => {
    workspace("ADMIN", { face: ["ADMIN"] });
    for (const method of ["get", "delete"] as const) {
      const path = method === "get" ? "/api/face/image/enrollment" : "/api/face/enrollment";
      expect((await send(method, `${path}/${OTHER}`)).body.code, method).toBe("MODULE_OFF_FOR_ROLE");
      expect((await send(method, `${path}/${ME}`)).status, method).toBe(404);
    }
    workspace("ADMIN", null);
    expect((await send("get", `/api/face/image/enrollment/${OTHER}`)).status).toBe(404);
    expect((await send("delete", `/api/face/enrollment/${OTHER}`)).status).toBe(404);
  });

  it("does not open the list of entries for Timesheet reports alone, whose pages have routes of their own", async () => {
    workspace("MANAGER", { "timesheets.log": ["MANAGER"], "timesheets.approvals": ["MANAGER"] });
    expect((await send("get", "/api/timesheets")).body.code).toBe("MODULE_OFF_FOR_ROLE");
    expect((await send("get", "/api/reports/timesheets")).body.code).not.toBe("MODULE_OFF_FOR_ROLE");
  });

  it("keeps a manager's waiting approvals with Timesheet approvals, not with Tickets", async () => {
    const off = async (denies: object, path: string) => {
      workspace("MANAGER", denies).user.findMany.mockResolvedValue([]);
      return (await send("get", path)).body?.code === "MODULE_OFF_FOR_ROLE";
    };
    for (const path of ["/api/team/escalations", "/api/team/sla-summary"]) {
      expect(await off({ tickets: ["MANAGER"] }, path), path).toBe(false);
      expect(await off({ "timesheets.approvals": ["MANAGER"] }, path), path).toBe(true);
    }
  });

  it("keeps the day's own hours on the home page with Log time, not with Reports", async () => {
    workspace("MANAGER", { reports: ["MANAGER"] });
    expect((await send("get", "/api/reports/daily-status")).body.code).not.toBe("MODULE_OFF_FOR_ROLE");
    expect((await send("get", "/api/reports/timesheets")).body.code).toBe("MODULE_OFF_FOR_ROLE");
    workspace("MANAGER", { "timesheets.log": ["MANAGER"] });
    expect((await send("get", "/api/reports/daily-status")).body.code).toBe("MODULE_OFF_FOR_ROLE");
  });

  it("lists a manager's people without hours when they can't approve time", async () => {
    const client = workspace("MANAGER", { "timesheets.approvals": ["MANAGER"] });
    const res = await send("get", "/api/team/reports");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([expect.objectContaining({ id: OTHER, stats: null })]);
    expect(client.timesheet.groupBy).not.toHaveBeenCalled();
  });

  it("applies a change on the next request, and is never open without a sign-in", async () => {
    const client = workspace("EMPLOYEE", null);
    expect((await send("get", "/api/leave/me/requests")).body.code).not.toBe("MODULE_OFF_FOR_ROLE");
    client.globalNotificationSettings.findUnique.mockResolvedValue({ roleModuleDenies: { leave: ["EMPLOYEE"] } });
    const { clearModuleRules } = await import("../../src/services/module-access.service.js");
    const { tenantContext } = await import("../../src/config/tenant-context.js");
    tenantContext.run({ orgId: `org-${state.org}`, orgSlug: "test-org", client: client as never }, clearModuleRules);
    expect((await send("get", "/api/leave/me/requests")).body.code).toBe("MODULE_OFF_FOR_ROLE");
    expect((await request(app).get("/api/leave/me/requests")).status).toBe(401);
  });
});
