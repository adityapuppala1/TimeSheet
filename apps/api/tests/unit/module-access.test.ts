/** The guard behind "Roles & access" (services/module-access.service.ts), and requireAuth calling it. */
import { permissions, type RoleModuleDenies } from "@timesheet/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tenantRoleGrants } from "../../prisma/seed.js";

const stored: { value: unknown; fail: boolean; plan: string[]; reads: number } = { value: null, fail: false, plan: [], reads: 0 };
/** A workspace per test: a copy of the choices outlives a save, so it would outlive a test too. */
let orgId = 0;
const people: Array<{ id: string; email: string; role: { name: string }; userRoles: { role: { name: string } }[] }> = [];

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    globalNotificationSettings: {
      findUnique: async () => {
        stored.reads += 1;
        if (stored.fail) throw new Error("down");
        return { roleModuleDenies: stored.value };
      }
    },
    user: {
      findMany: async ({ where }: { where: { id?: { in: string[] }; email?: { in: string[] } } }) => people.filter((p) => where.id?.in.includes(p.id) ?? where.email?.in.includes(p.email))
    }
  }
}));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: `org-${orgId}` }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ getSubModuleDenies: async () => stored.plan }));

const access = await import("../../src/services/module-access.service.js");
const { isSubModuleAllowed, assertInPlan } = access;
const grants = tenantRoleGrants();

const setDenies = (value: RoleModuleDenies | unknown) => {
  stored.value = value;
  access.clearModuleRules();
};
const call = (method: string, url: string, role = "EMPLOYEE", held: readonly string[] = grants[role as keyof typeof grants]) => access.checkModuleAccess({ method, originalUrl: url }, role, [...held]);
const codeOf = (promise: Promise<unknown>) => promise.then(() => "open", (e: { code?: string; status?: number }) => e.code);

beforeEach(() => {
  Object.assign(stored, { value: null, fail: false, plan: [], reads: 0 });
  people.length = 0;
  orgId += 1;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("the guard", () => {
  it("changes nothing while nothing is switched off, and reads once for many requests", async () => {
    for (const role of Object.keys(grants)) {
      const held = grants[role as keyof typeof grants];
      expect(await call("GET", "/api/tickets", role)).toEqual({ permissions: held, deniedModules: [] });
      expect(await call("GET", "/api/not-a-route", role)).toEqual({ permissions: held, deniedModules: [] });
    }
    expect(stored.reads).toBe(1);
  });

  it("gives everybody a list of their own: changing it changes nobody else's", async () => {
    const kept = ["tickets:view"];
    for (const denies of [null, { leave: ["EMPLOYEE"] }]) {
      setDenies(denies);
      const { permissions: mine } = await access.checkModuleAccess({ method: "GET", originalUrl: "/api/tickets" }, "EMPLOYEE", kept);
      mine.push("users:manage");
      expect(kept).toEqual(["tickets:view"]);
    }
  });

  it("refuses the routes of a module that is off for the role, and only for that role", async () => {
    setDenies({ leave: ["EMPLOYEE"] });
    await expect(call("GET", "/api/leave/me/requests")).rejects.toMatchObject({ statusCode: 403, code: "MODULE_OFF_FOR_ROLE", message: expect.stringContaining("Your role can't use") });
    expect(await codeOf(call("GET", "/api/leave/me/requests", "MANAGER"))).toBe("open");
    expect(await codeOf(call("GET", "/api/tickets"))).toBe("open");
    expect(await codeOf(call("GET", "/api/leave/me/requests", "SUPER_ADMIN"))).toBe("open");
  });

  it.each([
    ["GET", "/API/Leave/ME/requests"],
    ["GET", "//api//leave///me/requests"],
    ["GET", "/api/leave/me/requests/"],
    ["GET", "/api/leave/me/requests?x=/api/auth/me"],
    ["GET", "/api/leave/me/requests#/api/auth/me"],
    ["GET", "/api/leave/me%2Frequests"],
    ["GET", "/api/leave/%6De/requests"],
    ["HEAD", "/api/leave/me/requests"],
    ["OPTIONS", "/api/leave/me/requests"],
    ["PATCH", "/api/leave/me/requests"],
    ["GET", "/api/leave/../auth/me"],
    ["GET", "/api/leave;x=1/me/requests"],
    ["GET", "/api/%6Ceave/me/requests"]
  ])("is not fooled by %s %s", async (method, url) => {
    setDenies({ leave: ["EMPLOYEE"] });
    expect(await codeOf(call(method, url))).toBe("MODULE_OFF_FOR_ROLE");
  });

  it("reads the address Express matched, mount point included", async () => {
    setDenies({ leave: ["EMPLOYEE"] });
    const check = (req: { baseUrl: string; path: string }) => codeOf(access.checkModuleAccess({ method: "GET", originalUrl: "/api/auth/me", ...req }, "EMPLOYEE", []));
    expect(await check({ baseUrl: "/api/leave", path: "/me/requests" })).toBe("MODULE_OFF_FOR_ROLE");
    expect(await check({ baseUrl: "/api/auth", path: "/me" })).toBe("open");
  });

  it("takes the permission keys of the module along", async () => {
    setDenies({ "timesheets.approvals": ["MANAGER"] });
    const result = await call("GET", "/api/tickets", "MANAGER");
    expect(result.permissions).not.toContain(permissions.TIMESHEETS_APPROVE);
    expect(result.permissions).toContain(permissions.TICKETS_VIEW);
    expect(result.deniedModules).toContain("timesheets.approvals");
  });

  it("does not lend the case desk's permissions to the shared Ask HR route", async () => {
    setDenies({ "helpdesk.desk": ["HR"] });
    const shared = await call("GET", "/api/hr/help/cases/abc", "HR");
    const other = await call("GET", "/api/hr/people", "HR");
    expect(other.permissions.filter((p) => !shared.permissions.includes(p))).not.toEqual([]);
  });

  it("leaves the plan's own answer for a module the plan leaves out, super admins included", async () => {
    stored.plan = ["leave"];
    expect(await codeOf(call("GET", "/api/leave/me/requests"))).toBe("MODULE_NOT_IN_PLAN");
    expect(await codeOf(call("GET", "/api/leave/me/requests", "SUPER_ADMIN"))).toBe("MODULE_NOT_IN_PLAN");
    expect(await codeOf(call("GET", "/api/settings/role-access", "SUPER_ADMIN"))).toBe("open");
  });
});

describe("choices that can't be read", () => {
  it("answers for the doors nobody signs in at, by the plan alone", async () => {
    stored.plan = ["hiring.jobs"];
    expect(await isSubModuleAllowed("hiring.jobs")).toBe(false);
    // It needs jobs.
    expect(await isSubModuleAllowed("hiring.candidates")).toBe(false);
    expect(await isSubModuleAllowed("tickets.requests")).toBe(true);
    await expect(assertInPlan("hiring.jobs")).rejects.toMatchObject({ statusCode: 403, code: "MODULE_NOT_IN_PLAN" });
    await expect(assertInPlan("tickets.items")).resolves.toBeUndefined();
  });

  it("closes one unreadable row for everybody but super admins", async () => {
    setDenies({ leave: "nonsense" });
    expect(await codeOf(call("GET", "/api/leave/me/requests"))).toBe("MODULE_OFF_FOR_ROLE");
    expect(await codeOf(call("GET", "/api/tickets"))).toBe("open");
    expect(await codeOf(call("GET", "/api/leave/me/requests", "SUPER_ADMIN"))).toBe("open");
  });

  it("locks nobody out over an unreadable column", async () => {
    setDenies("nonsense");
    expect(await codeOf(call("GET", "/api/leave/me/requests"))).toBe("open");
    expect((await access.getModuleRules()).unreadable).toBe(true);
  });

  it("answers 503 when nothing can be read, but lets super admins in", async () => {
    stored.fail = true;
    await expect(call("GET", "/api/tickets")).rejects.toMatchObject({ statusCode: 503, code: "ACCESS_CHECK_UNAVAILABLE" });
    expect(await codeOf(call("GET", "/api/tickets", "SUPER_ADMIN"))).toBe("open");
  });

  it("keeps the last good copy when a later read fails", async () => {
    setDenies({ leave: ["EMPLOYEE"] });
    await call("GET", "/api/tickets");
    stored.fail = true;
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    expect(await codeOf(call("GET", "/api/leave/me/requests"))).toBe("MODULE_OFF_FOR_ROLE");
    expect(await codeOf(call("GET", "/api/tickets"))).toBe("open");
  });
});

describe("after a save", () => {
  it("applies the new choices to the very next request", async () => {
    expect(await codeOf(call("GET", "/api/leave/me/requests"))).toBe("open");
    setDenies({ leave: ["EMPLOYEE"] });
    expect(await codeOf(call("GET", "/api/leave/me/requests"))).toBe("MODULE_OFF_FOR_ROLE");
  });

  it("keeps the choices before it, not a 503 for everybody, while the database can't be read, and reads again each time", async () => {
    setDenies({ leave: ["EMPLOYEE"] });
    await call("GET", "/api/tickets");
    setDenies({ leave: ["EMPLOYEE"], tickets: ["EMPLOYEE"] });
    stored.fail = true;
    expect(await codeOf(call("GET", "/api/leave/me/requests"))).toBe("MODULE_OFF_FOR_ROLE");
    expect(await codeOf(call("GET", "/api/tickets"))).toBe("open");
    stored.fail = false;
    expect(await codeOf(call("GET", "/api/tickets"))).toBe("MODULE_OFF_FOR_ROLE");
  });

  it("does not keep a read that began before it", async () => {
    const early = access.getModuleRules();
    setDenies({ leave: ["EMPLOYEE"] });
    await early;
    const readsBefore = stored.reads;
    await call("GET", "/api/tickets");
    expect(stored.reads).toBe(readsBefore + 1);
  });
});

describe("an AI teammate's own account", () => {
  it("loses nothing to a choice about employees, and what the plan leaves out all the same", async () => {
    setDenies({ tickets: ["EMPLOYEE"] });
    stored.plan = ["leave"];
    const held = [...grants.EMPLOYEE];
    const person = await access.accessOf("EMPLOYEE", held);
    const agent = await access.accessOf("EMPLOYEE", held, true);
    expect(person.deniedModules).toContain("tickets.items");
    expect(agent.permissions).toContain(permissions.TICKETS_VIEW);
    expect(agent.deniedModules).not.toContain("tickets.items");
    expect(agent.deniedModules).toContain("leave.requests");
  });
});

describe("approvers of new requests", () => {
  it("leaves out somebody who lost the module in every role they hold", async () => {
    setDenies({ "leave.approvals": ["MANAGER"] });
    people.push(
      { id: "m", email: "m@x.test", role: { name: "MANAGER" }, userRoles: [] },
      { id: "both", email: "b@x.test", role: { name: "MANAGER" }, userRoles: [{ role: { name: "SUPER_ADMIN" } }] }
    );
    expect(await access.approverWithModule("m", "leave.approvals")).toBeNull();
    expect(await access.approverWithModule("m", "leave.wfh")).toBe("m");
    expect(await access.approverWithModule("both", "leave.approvals")).toBe("both");
    expect(await access.approverWithModule(null, "leave.approvals")).toBeNull();
    stored.fail = true;
    orgId += 1;
    expect(await access.approverWithModule("m", "leave.approvals")).toBe("m");
  });
});

describe("notices and mail", () => {
  const person = (id: string, ...roles: string[]) => people.push({ id, email: `${id}@x.test`, role: { name: roles[0] }, userRoles: roles.map((name) => ({ role: { name } })) });

  it("holds a notice back only when every role the person holds has lost the module", async () => {
    setDenies({ leave: ["EMPLOYEE"] });
    person("one", "EMPLOYEE");
    person("two", "EMPLOYEE", "MANAGER");
    expect(await access.keepReachable(["one", "two"], { link: "/app/attendance/leave" })).toEqual(["two"]);
    expect(await access.keepReachable(["one", "two"], { link: "/app/tickets" })).toEqual(["one", "two"]);
    expect(await access.keepReachable(["one"], { link: null })).toEqual(["one"]);
  });

  it("never holds back mail to people outside, sign-in mail or unknown templates", async () => {
    setDenies({ leave: ["EMPLOYEE"], hiring: ["EMPLOYEE"] });
    person("one", "EMPLOYEE");
    for (const template of ["account.password_changed", "not.a.template"]) expect(await access.isMailHeldBack(["one@x.test"], template)).toBe(false);
    expect(await access.isMailHeldBack(["candidate@else.test"], "leave.requested")).toBe(false);
  });

  it("lets a notice through when the choices can't be read", async () => {
    stored.fail = true;
    expect(await access.isNoticeHeldBack(["EMPLOYEE"], { link: "/app/attendance/leave" })).toBe(false);
  });
});
