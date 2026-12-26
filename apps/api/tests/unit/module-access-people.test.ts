/** "Roles & access" for people who are not at the screen: who may judge whom, who gets a case, and whose workflow may go on. */
import { HR_DEFAULT_HELPDESK_SETTINGS, type RoleModuleDenies } from "@timesheet/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tenantRoleGrants } from "../../prisma/seed.js";

type Person = { id: string; role: string; also?: string[]; managerId?: string | null; isAgent?: boolean };
const state: { org: number; denies: RoleModuleDenies; people: Person[]; plan: string[] } = { org: 0, denies: {}, people: [], plan: [] };
const grants = tenantRoleGrants();
const holds = (p: Person, key: string) => [p.role, ...(p.also ?? [])].some((role) => (grants[role as keyof typeof grants] as readonly string[]).includes(key));
const row = (p: Person) => ({
  id: p.id, name: p.id, email: `${p.id}@x.test`, managerId: p.managerId ?? null, status: "ACTIVE", deletedAt: null, isAgent: p.isAgent ?? false,
  role: { name: p.role, permissions: [] }, userRoles: (p.also ?? []).map((name) => ({ role: { name } }))
});

/** Reads the few shapes these services ask with: ids, "holds one of these roles", "holds this permission", OR and AND. */
function fits(p: Person, where: any): boolean {
  if (!where) return true;
  const text = JSON.stringify(where.OR ?? where.role ?? null);
  if (where.AND) return [where.AND].flat().every((w: any) => fits(p, w)) && fits(p, { ...where, AND: undefined });
  if (typeof where.id === "string" && where.id !== p.id) return false;
  if (where.id?.in && !where.id.in.includes(p.id)) return false;
  if (where.id?.not === p.id) return false;
  if (where.OR?.some((w: any) => w.AND || w.id || w.OR)) return where.OR.some((w: any) => fits(p, w));
  const key = /"key":"([a-z_:]+)"/.exec(text)?.[1];
  if (key) return holds(p, key);
  const names = /"in":(\[[^\]]*\])/.exec(text)?.[1];
  return names ? [p.role, ...(p.also ?? [])].some((r) => (JSON.parse(names) as string[]).includes(r)) : true;
}
const settings = { id: "global", leaveApprovalFallback: "ADMINS" };
const prisma = {
  globalAttendanceSettings: { findUnique: async () => settings, upsert: async () => settings },
  globalNotificationSettings: { findUnique: async () => ({ roleModuleDenies: state.denies }) },
  user: {
    findMany: async ({ where, take }: any = {}) => state.people.filter((p) => fits(p, where)).slice(0, take).map(row),
    findFirst: async ({ where }: any) => state.people.filter((p) => fits(p, where)).map(row)[0] ?? null
  }
};
vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_target, key: string) => (prisma as Record<string, unknown>)[key] }) }));
vi.mock("../../src/config/tenant-context.js", async (original) => ({ ...(await original<object>()), requireTenantContext: () => ({ orgId: `org-${state.org}` }) }));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => state.plan }));

const { moduleLostForRun } = await import("../../src/services/module-access.service.js");
const { decisionRefusal, loadApprovalAuthority, loadApprovers } = await import("../../src/services/timesheet-approval-scope.service.js");
const { ownerFor, queueAudience } = await import("../../src/services/hr-helpdesk/access.js");
const { ownRequestsUndecided } = await import("../../src/services/role-access-undecided.js");

const workspace = (people: Person[], denies: RoleModuleDenies = {}) => Object.assign(state, { org: state.org + 1, people, denies, plan: [] });
beforeEach(() => void workspace([]));

describe("one's own hours", () => {
  const staff: Person[] = [{ id: "owner", role: "SUPER_ADMIN" }, { id: "mia", role: "MANAGER", managerId: "owner" }, { id: "eli", role: "EMPLOYEE", managerId: "mia" }];

  it("stay somebody else's to decide when Approve time is taken from everybody else", async () => {
    workspace(staff);
    expect((await loadApprovalAuthority("owner")).soleApprover).toBe(false);
    workspace(staff, { "timesheets.approvals": ["MANAGER"] });
    expect((await loadApprovers()).map((a) => a.id)).toEqual(["owner"]);
    const authority = await loadApprovalAuthority("owner");
    expect(authority).toMatchObject({ soleApprover: false, excludedAuthorIds: ["owner"] });
    expect(decisionRefusal(authority, "owner")).toContain("own timesheet");
    expect(decisionRefusal(authority, "eli")).toBeNull();
  });

  it("are still theirs where nobody else ever held the right", async () => {
    workspace([staff[0], { ...staff[2], managerId: "owner" }], { "timesheets.approvals": ["MANAGER"] });
    expect((await loadApprovalAuthority("owner")).soleApprover).toBe(true);
  });
});

describe("the preview names whose own requests would wait", () => {
  const staff: Person[] = [{ id: "owner", role: "SUPER_ADMIN" }, { id: "ada", role: "ADMIN", managerId: "owner" }, { id: "eli", role: "EMPLOYEE", managerId: "ada" }];
  const yes = () => true;
  const without = (role: string) => (r: string) => r !== role;

  it.each(["timesheets.approvals", "leave.approvals", "leave.comp_off", "leave.wfh", "attendance.overtime", "attendance.team"])("%s", async (key) => {
    workspace(staff);
    expect(await ownRequestsUndecided([key], yes, without("ADMIN"))).toEqual([{ key, title: expect.any(String), people: [expect.objectContaining({ id: "owner", name: "owner" })] }]);
    expect(await ownRequestsUndecided([key], yes, yes)).toEqual([]);
    workspace([...staff, { id: "second", role: "SUPER_ADMIN" }]);
    expect(await ownRequestsUndecided([key], yes, without("ADMIN"))).toEqual([]);
  });

  it("counts a super admin's own manager, and nobody who always decided alone", async () => {
    workspace([{ id: "owner", role: "SUPER_ADMIN", managerId: "mia" }, { id: "mia", role: "MANAGER" }]);
    expect((await ownRequestsUndecided(["leave.approvals"], yes, without("MANAGER")))[0].people).toEqual([{ id: "owner", name: "owner" }]);
    workspace([{ id: "owner", role: "SUPER_ADMIN" }, { id: "eli", role: "EMPLOYEE" }]);
    expect(await ownRequestsUndecided(["leave.approvals", "timesheets.approvals"], yes, without("MANAGER"))).toEqual([]);
  });
});

describe("the owner of an HR case category", () => {
  const category = { id: "pay", name: "Pay", ownerId: "hal", handlerIds: ["hana"], escalateToId: null } as never;
  it("gets the case, or nobody does while their roles have lost HR cases, and the other handlers hear of it", async () => {
    expect(HR_DEFAULT_HELPDESK_SETTINGS.categories.length).toBeGreaterThan(0);
    const people: Person[] = [{ id: "hal", role: "HR" }, { id: "hana", role: "HR_ADMIN" }];
    workspace(people);
    expect(await ownerFor(prisma as never, category, "eli")).toBe("hal");
    workspace(people, { "helpdesk.desk": ["HR"] });
    expect(await ownerFor(prisma as never, category, "eli")).toBeNull();
    expect(await queueAudience(prisma as never, category, "eli")).toEqual(["hana"]);
  });
});

describe("whoever built a workflow", () => {
  it("keeps it running through any role they hold, not only the one they work in", async () => {
    workspace([{ id: "both", role: "MANAGER", also: ["SUPER_ADMIN"] }, { id: "one", role: "MANAGER" }, { id: "bot", role: "EMPLOYEE", isAgent: true }], { "ai.workflows": ["MANAGER", "EMPLOYEE"] });
    expect(await moduleLostForRun("both", ["ai.workflows"])).toBeNull();
    expect(await moduleLostForRun("one", ["ai.workflows"])).toBe('Skipped: one can\'t use "AI: Workflows" any more. A super admin can switch it on under Roles & access.');
    expect(await moduleLostForRun("bot", ["ai.workflows"])).toBeNull();
    state.plan = ["ai.workflows"];
    state.org += 1;
    for (const id of ["both", "bot"]) expect(await moduleLostForRun(id, ["ai.workflows"]), id).toContain("not in your plan");
  });
});
