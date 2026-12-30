/** GET, preview and save of "Roles & access" (services/role-access.service.ts). */
import { ACCESS_CATALOGUE, roles } from "@timesheet/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const row: { value: unknown } = { value: null };
const audits: unknown[][] = [];
const mails: Array<Record<string, unknown>> = [];
const notices: unknown[][] = [];
const chain: { fallbackId: string | null } = { fallbackId: null };
const waiting: Array<{ user: { managerId: string | null } }> = [];
const staff = [
  { id: "sa1", name: "Ada", email: "ada@x.test", role: { name: "SUPER_ADMIN" }, userRoles: [{ role: { name: "SUPER_ADMIN" } }] },
  { id: "sa2", name: "Bo", email: "bo@x.test", role: { name: "SUPER_ADMIN" }, userRoles: [] },
  { id: "m1", name: "Cy", email: "cy@x.test", role: { name: "MANAGER" }, userRoles: [{ role: { name: "EMPLOYEE" } }] }
];

const roleWhere = (where: Record<string, unknown>) => (where.role as { name?: string } | undefined)?.name;
const prisma = {
  globalNotificationSettings: {
    findUnique: async () => ({ roleModuleDenies: row.value }),
    update: async ({ data }: { data: { roleModuleDenies: unknown } }) => {
      row.value = typeof data.roleModuleDenies === "object" && !Array.isArray(data.roleModuleDenies) && Object.getPrototypeOf(data.roleModuleDenies) === Object.prototype ? data.roleModuleDenies : null;
    }
  },
  user: {
    findFirst: async ({ where }: { where: { id: string } }) => staff.find((p) => p.id === where.id) ?? null,
    findMany: async ({ where }: { where: Record<string, unknown> }) => {
      if (where.OR || where.AND) return staff.filter((p) => p.id === "sa2");
      return staff.filter((p) => !roleWhere(where) || p.role.name === roleWhere(where));
    }
  },
  hrExit: { findMany: async () => [] },
  hrApprovalRequest: { findMany: async () => [] },
  hrApprovalChain: { findFirst: async () => (chain.fallbackId ? { fallbackId: chain.fallbackId } : null) },
  timesheet: { findMany: async () => waiting },
  $queryRaw: async () => [],
  $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)
};

vi.mock("../../src/config/prisma.js", () => ({ prisma }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ getPlanningEntitlements: async () => ({ leaveManagementEnabled: false, maxPeople: 5 }), getSubModuleDenies: async () => [] }));
vi.mock("../../src/services/planning.service.js", () => ({ getEffectivePlanning: async () => ({ effective: {} }) }));
vi.mock("../../src/services/attendance-settings.service.js", async (original) => ({ ...(await original<object>()), getAttendanceSettings: async () => ({ attendanceEnabled: false }) }));
vi.mock("../../src/services/hrms-settings.service.js", () => ({ getHrmsStatus: async () => ({ enabled: { core: true } }) }));
vi.mock("../../src/services/change.service.js", () => ({ getChangeSettings: async () => ({ enableChangeManagement: true }) }));
vi.mock("../../src/services/buddy/settings.js", () => ({ readBuddySwitches: async () => ({ buddyChat: false, buddyFiles: false, buddyAi: false, buddyInvestigations: false, buddyPrivate: false }) }));
vi.mock("../../src/services/face.service.js", () => ({ getFaceSettings: async () => ({ enabled: true }) }));
vi.mock("../../src/services/ai.service.js", () => ({ getGlobalAISettings: async () => ({ aiEnabled: true }) }));
vi.mock("../../src/services/admin-notices.js", () => ({ tellRoleHolders: async (...args: unknown[]) => void notices.push(args) }));
vi.mock("../../src/services/audit.service.js", () => ({ auditTx: async (_tx: unknown, ...args: unknown[]) => void audits.push(args) }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: async (mail: Record<string, unknown>) => void mails.push(mail), getGlobalNotificationSettings: async () => ({}) }));
const background: Promise<unknown>[] = [];
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => void background.push(p) }));

const { newRequestRoutes, notCountedWork } = await import("../../src/services/role-access-approvals.js");
const { getRoleAccess, previewRoleAccess, saveRoleAccess } = await import("../../src/services/role-access.service.js");
const actor = { id: "sa1", name: "Ada" };

beforeEach(() => {
  row.value = null;
  chain.fallbackId = null;
  for (const list of [audits, mails, notices, waiting, background]) list.length = 0;
});

describe("reading", () => {
  it("gives a state for every row and role, the plan, the switches and the people", async () => {
    const view = await getRoleAccess();
    expect(Object.keys(view.states)).toEqual([...roles]);
    for (const role of roles) expect(Object.keys(view.states[role]).length).toBe(ACCESS_CATALOGUE.length);
    expect(view.denies).toEqual({});
    expect(view.unreadable).toBe(false);
    expect(view.people.MANAGER).toEqual({ active: 1, held: 1 });
    expect(view.people.EMPLOYEE).toEqual({ active: 0, held: 1 });
    expect(view.states.EMPLOYEE["attendance.punch"].state).toBe("module_off");
    expect(view.states.SUPER_ADMIN.timesheets.state).toBe("always_on");
  });
});

describe("preview", () => {
  it("says what stops, who is affected, what is waiting and which menu is left, and saves nothing", async () => {
    waiting.push({ user: { managerId: "m1" } }, { user: { managerId: "m1" } }, { user: { managerId: "sa2" } });
    const preview = await previewRoleAccess({ denies: { "timesheets.approvals": ["MANAGER"] } });
    expect(preview.roles).toHaveLength(1);
    const [manager] = preview.roles;
    expect(manager).toMatchObject({ role: "MANAGER", people: 1, starts: [], mustAlsoSwitchOn: [] });
    expect(manager.stops[0]).toEqual({ key: "timesheets.approvals", because: null });
    expect(manager.openApprovals).toEqual([{ key: "timesheets.approvals", title: expect.any(String), count: 2, people: 1 }]);
    const pages = manager.menu.flatMap((g) => g.items.map((i) => i.key));
    expect(pages).not.toContain("timesheets.approvals");
    expect(pages.length).toBeGreaterThan(0);
    expect(row.value).toBeNull();
    expect(audits).toEqual([]);
  });
  it("shows one role on request even when nothing changes for it", async () => {
    expect((await previewRoleAccess({ denies: {}, role: "EMPLOYEE" })).roles.map((r) => r.role)).toEqual(["EMPLOYEE"]);
  });
  it("refuses unknown fields", async () => {
    await expect(previewRoleAccess({ denies: {}, extra: 1 })).rejects.toThrow();
  });
});

describe("saving", () => {
  it("stores, audits what went on and off per role, and tells the other super admins", async () => {
    const { version } = await getRoleAccess();
    const saved = await saveRoleAccess(actor, { denies: { leave: ["EMPLOYEE", "HR"] }, version });
    await Promise.all(background);
    expect(row.value).toEqual({ leave: ["HR", "EMPLOYEE"] });
    expect(saved.version).not.toBe(version);
    expect(audits).toEqual([["sa1", "settings.role_access_changed", "GlobalNotificationSettings", "global", { changes: [{ role: "HR", off: ["leave"], on: [] }, { role: "EMPLOYEE", off: ["leave"], on: [] }] }]]);
    expect(notices).toHaveLength(1);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "bo@x.test", templateKey: "account.role_access_changed" });

    // Back to standard is a save without the role.
    await saveRoleAccess(actor, { denies: {}, version: saved.version });
    expect(row.value).toBeNull();
    expect(audits[1][4]).toEqual({ changes: [{ role: "HR", off: [], on: ["leave"] }, { role: "EMPLOYEE", off: [], on: ["leave"] }] });
  });
  it("answers 409 when somebody saved in between, and keeps theirs", async () => {
    const { version } = await getRoleAccess();
    row.value = { tickets: ["HR"] };
    await expect(saveRoleAccess(actor, { denies: { leave: ["HR"] }, version })).rejects.toMatchObject({ statusCode: 409, code: "ROLE_ACCESS_CHANGED" });
    expect(row.value).toEqual({ tickets: ["HR"] });
    expect(audits).toEqual([]);
  });
  it.each([[{ leave: ["SUPER_ADMIN"] }], [{ "own.account": ["HR"] }], [{ nope: ["HR"] }], [{ leave: ["WIZARD"] }], [["leave"]], [undefined]])("refuses %j", async (denies) => {
    const { version } = await getRoleAccess();
    await expect(saveRoleAccess(actor, { denies, version })).rejects.toMatchObject({ statusCode: 400, code: "ROLE_ACCESS_INVALID" });
    expect(row.value).toBeNull();
  });
  it("writes no audit row when nothing changed", async () => {
    const { version } = await getRoleAccess();
    await saveRoleAccess(actor, { denies: {}, version });
    expect(audits).toEqual([]);
  });
});

describe("what the preview says about new requests", () => {
  const manager = async (denies: object) => (await previewRoleAccess({ denies, role: "MANAGER" })).roles.find((r) => r.role === "MANAGER")!;

  it("names who decides instead, and what it can't count", async () => {
    const seen = await manager({ "timesheets.approvals": ["MANAGER"], "performance.team": ["MANAGER"], "exits.work": ["MANAGER"] });
    expect(seen.newRequests.map((r) => [r.key, r.goesTo])).toEqual(expect.arrayContaining([["timesheets.approvals", "OTHERS"]]));
    for (const row of [...seen.newRequests, ...seen.notCounted]) expect(row.title).toBeTruthy();
  });
  it("says nothing when nothing stops", async () => {
    expect(await manager({})).toMatchObject({ newRequests: [], notCounted: [] });
  });
  it("sends leave to the admins who still have it, else to super admins", async () => {
    const left = (has: boolean) => newRequestRoutes(["leave.approvals"], () => has);
    expect((await left(true))[0]).toMatchObject({ key: "leave.approvals", goesTo: "OTHERS", who: "Admins and super admins decide new requests." });
    expect((await left(false))[0].who).toBe("Super admins decide new requests.");
  });
  it("warns when an approval chain can end up with nobody", async () => {
    expect((await newRequestRoutes(["expenses.claims"], () => true))[0].goesTo).toBe("NOBODY");
    chain.fallbackId = "m1";
    expect((await newRequestRoutes(["expenses.claims"], () => true))[0].goesTo).toBe("OTHERS");
    expect((await newRequestRoutes(["expenses.claims"], () => false))[0].goesTo).toBe("NOBODY");
    expect((await newRequestRoutes(["performance.team"], () => true))[0].goesTo).toBe("NOBODY");
  });
  it("names every kind of work it can't count", () => {
    const keys = ["performance.team", "pay.team", "pay.reviews", "probation", "attendance.late_marks", "hiring.my_interviews", "helpdesk.desk", "exits.work", "onboarding.checklists", "expenses.pay"];
    expect(notCountedWork([...keys, "tickets.items"]).map((n) => n.key)).toEqual(keys);
  });
});
