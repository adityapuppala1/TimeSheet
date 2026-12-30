/** "Roles & access" outside the plain routes: requireAuth itself, lists that serve several modules, tiles and cards. */
import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeTenantClient } from "../helpers/fake-prisma-client.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/maintenance.service.js", () => ({ isMaintenanceActive: async () => false }));
vi.mock("../../src/services/org-status.service.js", () => ({ getOrgStatus: async () => "ACTIVE", forgetOrgStatus: () => undefined }));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [] }));

const { requireAuth } = await import("../../src/middleware/auth.js");
const { signAccessToken } = await import("../../src/utils/security.js");
const { clearModuleRules } = await import("../../src/services/module-access.service.js");
const kinds = await import("../../src/services/module-access-kinds.js");
const { resolveDashboard } = await import("../../src/services/dashboard.service.js");
const { docAccessWhere } = await import("../../src/services/ai-doc-retrieval.service.js");
const { entityWhere } = await import("../../src/services/ai-chat-entity-tools.js");

const ORG = "org-1";
const USER = "11111111-1111-4111-8111-111111111111";
let client: ReturnType<typeof createFakeTenantClient> & Record<string, unknown>;
const run = <T>(fn: () => Promise<T>) => runInTenant(client, fn, ORG);

beforeEach(async () => {
  client = createFakeTenantClient() as never;
  Object.assign(client, { globalNotificationSettings: { findUnique: vi.fn(async () => ({ roleModuleDenies: { leave: ["EMPLOYEE"], "timesheets.approvals": ["MANAGER"] } })) } });
  await run(async () => clearModuleRules());
});

async function request(role: string, originalUrl: string) {
  vi.mocked(client.session.findUnique).mockResolvedValue({ revokedAt: null } as never);
  vi.mocked(client.session.update).mockResolvedValue({} as never);
  vi.mocked(client.user.findUnique).mockResolvedValue({ id: USER, name: "Ada", email: "a@x.test", status: "ACTIVE", deletedAt: null, roleId: role } as never);
  vi.mocked(client.role.findUnique).mockResolvedValue({ name: role, permissions: [{ permission: { key: "timesheets:approve" } }, { permission: { key: "tickets:view" } }] } as never);
  const req = { method: "GET", originalUrl, headers: { authorization: `Bearer ${signAccessToken(USER, `s-${Math.random()}`, ORG)}` } } as unknown as Request;
  await run(() => requireAuth(req, {} as Response, () => undefined));
  return req.user!;
}

describe("requireAuth", () => {
  it("refuses a lost module with the active role, and strips its permission keys elsewhere", async () => {
    await expect(request("EMPLOYEE", "/api/leave/me/requests")).rejects.toMatchObject({ statusCode: 403, code: "MODULE_OFF_FOR_ROLE" });
    expect((await request("EMPLOYEE", "/api/auth/me")).deniedModules).toContain("leave.requests");
    const manager = await request("MANAGER", "/api/leave/me/requests");
    expect(manager.permissions).toEqual(["tickets:view"]);
    expect(await request("SUPER_ADMIN", "/api/leave/me/requests")).toMatchObject({ permissions: ["timesheets:approve", "tickets:view"], deniedModules: [] });
  });
});

describe("requests of several kinds", () => {
  const decide = async (mw: typeof kinds.approvalKindOpen, user: object) => {
    let answer: unknown = "not called";
    await run(async () => mw({ params: { id: "r1" }, user } as never, {} as Response, ((e?: unknown) => (answer = e ?? "open")) as NextFunction));
    return answer;
  };
  it("can't be decided once their module is off, whatever address is used", async () => {
    Object.assign(client, { hrApprovalRequest: { findUnique: async () => ({ kind: "OFFER" }) } });
    expect(await decide(kinds.approvalKindOpen, { id: "u", deniedModules: ["hiring.offers"] })).toMatchObject({ statusCode: 403, code: "MODULE_OFF_FOR_ROLE" });
    expect(await decide(kinds.approvalKindOpen, { id: "u", deniedModules: ["expenses.claims"] })).toBe("open");
    expect(await decide(kinds.approvalKindOpen, { id: "u" })).toBe("open");
  });
  it("stay open to the person who asked", async () => {
    Object.assign(client, { hrChangeRequest: { findUnique: async () => ({ kind: "PAY_RECORD", makerId: "maker" }) } });
    expect(await decide(kinds.hrChangeKindOpen, { id: "checker", deniedModules: ["pay.records"] })).toMatchObject({ statusCode: 403 });
    expect(await decide(kinds.hrChangeKindOpen, { id: "maker", deniedModules: ["pay.records"] })).toBe("open");
  });
});

describe("dashboards and Ask AI", () => {
  it("shows a lost tile as switched off, and reads nothing for it", async () => {
    const tiles = await run(() => resolveDashboard({ widgets: [{ id: "a", type: "OPEN_ITEMS" }], projectIds: ["p"], viewerId: "u", deniedModules: ["tickets.items"] }));
    expect(tiles[0]).toMatchObject({ unavailable: "Switched off for your role" });
  });
  it("finds no ticket or sprint by name, and searches the manual only", async () => {
    const ctx = { req: { user: { id: "u", role: "EMPLOYEE", permissions: [], deniedModules: ["tickets.items", "planning.sprints"] } } };
    expect(await run(() => entityWhere("ticket", ctx))).toBeNull();
    expect(await run(() => entityWhere("sprint", ctx))).toBeNull();
    expect(await run(() => docAccessWhere(ctx))).toMatchObject({ sourceType: "HELP_ARTICLE" });
  });
});
