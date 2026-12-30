/** The shared rules behind "Roles & access" (packages/shared/src/access-rules.ts) and the catalogue's own consistency. */
import {
  ACCESS_CATALOGUE,
  ACCESS_LEAVES,
  ACCESS_OPEN_PAGES,
  ACCESS_OUTSIDE_EMAILS,
  ACCESS_ROLES,
  accessEntry,
  accessMenu,
  applyChange,
  applyChangeWithNeeds,
  borrowedPermissions,
  deniedByPlan,
  deniedForRole,
  dependents,
  impact,
  isPageOpen,
  keptPermissions,
  matchAccessPage,
  matchAccessRoute,
  normaliseDenies,
  normalisePlanDenies,
  ownersClosed,
  permissions,
  resolveAccess,
  type RoleModuleDenies
} from "@timesheet/shared";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tenantRoleGrants } from "../../prisma/seed.js";
import { TEMPLATE_VARIABLES } from "../../src/services/template-store.service.js";

const OTHERS = ACCESS_ROLES.filter((r) => r !== "SUPER_ADMIN");
const denyAll = (role: string) => Object.fromEntries(ACCESS_CATALOGUE.filter((e) => !e.parent && !e.alwaysOn).map((e) => [e.key, [role]])) as RoleModuleDenies;

describe("the catalogue", () => {
  it("has unique keys and only links that exist", () => {
    const keys = ACCESS_CATALOGUE.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    const links = ACCESS_CATALOGUE.flatMap((e) => [...e.needs, ...e.worksWith.map((w) => w.key), ...(e.parent ? [e.parent] : [])]);
    expect(links.filter((k) => !keys.includes(k))).toEqual([]);
  });

  it("says something about every row, and why a role can't have it", () => {
    expect(ACCESS_CATALOGUE.filter((e) => !e.title || !e.summary.endsWith(".") || !e.roles.includes("SUPER_ADMIN")).map((e) => e.key)).toEqual([]);
    expect(ACCESS_CATALOGUE.filter((e) => e.roles.length < ACCESS_ROLES.length && !e.notForReason).map((e) => e.key)).toEqual([]);
  });

  it("uses real permission keys, email templates and pages", () => {
    const known = new Set<string>(Object.values(permissions));
    expect(ACCESS_CATALOGUE.flatMap((e) => e.permissions).filter((p) => !known.has(p))).toEqual([]);
    const named = [...new Set([...ACCESS_CATALOGUE.flatMap((e) => e.emails), ...ACCESS_OUTSIDE_EMAILS])];
    expect(named.filter((t) => !(t in TEMPLATE_VARIABLES))).toEqual([]);
    const app = readFileSync(path.resolve(import.meta.dirname, "../../../web/src/App.tsx"), "utf8");
    const pages = [...ACCESS_CATALOGUE.flatMap((e) => e.pages), ...ACCESS_OPEN_PAGES].map((p) => p.replace(/^\/app\/?/, "").split("/*")[0]);
    expect(pages.filter((p) => p && !app.includes(`"${p}`) && !app.includes(`/${p.split("/").at(-1)}`) && !app.includes(`"${p.split("/").at(-1)}`))).toEqual([]);
  });

  it("offers a module to every role whose standard permissions open it", () => {
    const grants = tenantRoleGrants();
    const missing = ACCESS_LEAVES.filter((e) => e.permissions.length > 0).flatMap((e) =>
      ACCESS_ROLES.filter((role) => !e.roles.includes(role) && e.permissions.every((p) => grants[role].includes(p))).map((role) => `${role} ${e.key}`)
    );
    expect(missing).toEqual([]);
  });
});

describe("what only named people can open", () => {
  const named = ACCESS_LEAVES.filter((e) => e.byName);
  const menuOf = (role: (typeof ACCESS_ROLES)[number]) => accessMenu(resolveAccess({ role }), (a) => a).flatMap((g) => g.items.map((i) => i.key));

  it("says so for the other roles, and leaves it out of their menu", () => {
    const cells = resolveAccess({ role: "MANAGER" });
    expect(cells["assets.register"]).toEqual({ state: "on", reason: "Only for the people named as keepers in Equipment settings.", because: null });
    expect(cells["expenses.pay"].reason).toMatch(/named in Expense settings/);
    expect(menuOf("MANAGER").filter((key) => named.some((e) => e.key === key))).toEqual([]);
    // Even HR admins have to be named for the salary.
    expect(menuOf("HR_ADMIN").filter((key) => key === "salary.runs" || key === "salary.setup")).toEqual([]);
    // Without a page of its own (outside services are on the job, the application and the offer) it has no line in the menu.
    expect(menuOf("HR_ADMIN")).toEqual(expect.arrayContaining(named.filter((e) => e.pages.length > 0 && e.byName!.roles.includes("HR_ADMIN")).map((e) => e.key)));
  });

  it("can still be switched off for them", () => {
    for (const entry of named) {
      expect(entry.byName!.roles.every((role) => entry.roles.includes(role))).toBe(true);
      expect(resolveAccess({ role: "MANAGER", denies: { [entry.key]: ["MANAGER"] } })[entry.key].state).toBe("off");
    }
  });

  it("offers Security insights to everybody, as its page and its routes do", () => {
    expect(menuOf("EMPLOYEE")).toContain("reports.security");
  });
});

describe("nothing stored", () => {
  it.each([...ACCESS_ROLES])("leaves %s exactly as today", (role) => {
    for (const nothing of [null, undefined, {}]) {
      const denied = deniedForRole(role, nothing);
      expect(denied.size).toBe(0);
      expect(keptPermissions(tenantRoleGrants()[role], denied, role)).toEqual(tenantRoleGrants()[role]);
      expect(Object.values(resolveAccess({ role, denies: nothing })).filter((c) => c.state === "off" || c.state === "partly")).toEqual([]);
    }
  });
});

describe("what a denied module closes", () => {
  const deniable = ACCESS_LEAVES.filter((e) => !e.alwaysOn);

  it.each([...OTHERS])("every module of %s closes its own routes", (role) => {
    for (const entry of deniable.filter((e) => e.roles.includes(role))) {
      const denied = deniedForRole(role, { [entry.key]: [role] });
      expect(denied.has(entry.key)).toBe(true);
      for (const rule of entry.api) {
        const [method, route] = rule.includes(" ") ? rule.split(" ") : ["GET", rule];
        const match = matchAccessRoute(method === "WRITE" ? "POST" : method, `/api${route.replaceAll("*", "abc")}`);
        const offered = match!.owners.filter((o) => accessEntry(o)!.roles.includes(role));
        if (match!.open === null && offered.length === 1 && offered[0] === entry.key) expect(ownersClosed(match!.owners, denied, role), rule).toBe(true);
      }
    }
  });

  it("denies the sub-modules of a denied module and what needs it, with the reason", () => {
    const denied = deniedForRole("EMPLOYEE", { tickets: ["EMPLOYEE"] });
    expect(denied.has("tickets.items")).toBe(true);
    const cells = resolveAccess({ role: "EMPLOYEE", denies: { tickets: ["EMPLOYEE"] } });
    const chained = [...denied].filter(([, because]) => because !== null);
    expect(chained.length).toBeGreaterThan(0);
    for (const [key] of chained) if (cells[key].state === "off" && cells[key].because) expect(cells[key].reason).toMatch(/^Needs .*, which is off\.$/);
  });

  it("closes a shared route only when all of its modules are off, and lends no permission of the closed one", () => {
    const match = matchAccessRoute("GET", "/api/hr/help/cases/abc")!;
    expect(match.owners.length).toBeGreaterThan(1);
    const one = deniedForRole("HR", { "helpdesk.desk": ["HR"] });
    expect(ownersClosed(match.owners, one, "HR")).toBe(false);
    expect(borrowedPermissions(match, one).length).toBeGreaterThan(0);
    expect(ownersClosed(match.owners, deniedForRole("HR", { helpdesk: ["HR"] }), "HR")).toBe(true);
  });

  it("takes a permission key only with the last module that uses it", () => {
    const held = tenantRoleGrants().MANAGER;
    const kept = keptPermissions(held, deniedForRole("MANAGER", { "timesheets.approvals": ["MANAGER"] }), "MANAGER");
    expect(held).toContain("timesheets:approve");
    expect(kept).not.toContain("timesheets:approve");
    expect(kept).toContain("timesheets:write");
  });

  it("closes pages with their module, and leaves unknown pages to themselves", () => {
    const denied = deniedForRole("EMPLOYEE", { leave: ["EMPLOYEE"] });
    expect(matchAccessPage("/app/attendance/leave")).not.toBeNull();
    expect(isPageOpen("/app/attendance/leave?tab=mine", denied, "EMPLOYEE")).toBe(false);
    expect(isPageOpen("/app/profile", denied, "EMPLOYEE")).toBe(true);
    expect(isPageOpen("/app/nothing-here", denied, "EMPLOYEE")).toBe(true);
  });
});

describe("super admins and what is always on", () => {
  it("never takes anything from a super admin", () => {
    const stored = Object.fromEntries(ACCESS_CATALOGUE.map((e) => [e.key, ["SUPER_ADMIN"]])) as RoleModuleDenies;
    expect(deniedForRole("SUPER_ADMIN", stored).size).toBe(0);
    const { denies, problems } = normaliseDenies(stored);
    expect(denies).toEqual({});
    expect(problems.length).toBeGreaterThan(30);
  });

  it.each([...OTHERS])("keeps the always-on parts for %s with everything else off", (role) => {
    const denied = deniedForRole(role, denyAll(role));
    expect(ACCESS_CATALOGUE.filter((e) => e.alwaysOn && denied.has(e.key))).toEqual([]);
    for (const [method, route] of [["GET", "/auth/me"], ["POST", "/auth/logout"], ["GET", "/notifications"], ["GET", "/hr/profile/me"], ["POST", "/hr/policies/abc/acknowledge"], ["GET", "/hr/private-cases"], ["GET", "/hr/pay/me"], ["POST", "/hr/exits/me"]] as const) {
      const match = matchAccessRoute(method, `/api${route}`);
      expect(match, route).not.toBeNull();
      expect(match!.open !== null || !ownersClosed(match!.owners, denied, role), route).toBe(true);
    }
  });

  it("never lets a plan take the settings or the always-on parts", () => {
    expect(normalisePlanDenies(["settings.workspace", "users", "own.account", "leave", "nope"])).toEqual({ keys: ["leave"], problems: expect.arrayContaining([expect.stringContaining("nope")]) });
    expect([...deniedByPlan(["settings", "own", "leave"]).keys()].some((k) => k.startsWith("settings") || k.startsWith("own"))).toBe(false);
  });
});

describe("a stored or sent map", () => {
  it("names what it can't use and keeps the rest", () => {
    const read = normaliseDenies({ leave: ["EMPLOYEE", "WIZARD"], nope: ["HR"], "own.account": ["HR"], tickets: ["SUPER_ADMIN"] });
    expect(read.denies).toEqual({ leave: ["EMPLOYEE"] });
    expect(read.problems).toHaveLength(4);
  });
  it("closes one unreadable row for everybody but super admins, and nothing for an unreadable column", () => {
    expect(normaliseDenies({ leave: "yes" }).denies.leave).toEqual(OTHERS);
    expect(normaliseDenies("text")).toMatchObject({ denies: {}, malformed: true });
    expect(normaliseDenies(["leave"])).toMatchObject({ denies: {}, malformed: true });
  });
  it("is not fooled by inherited names", () => {
    expect(normaliseDenies(JSON.parse('{"__proto__":["HR"],"constructor":["HR"]}')).denies).toEqual({});
  });
});

describe("changes", () => {
  it("switches one part on inside a module that is off, and leaves the others off", () => {
    const next = applyChange({ leave: ["EMPLOYEE", "HR"] }, "EMPLOYEE", { key: "leave.requests", on: true });
    expect(next.leave).toEqual(["HR"]);
    expect(next["leave.requests"]).toBeUndefined();
    expect(next["leave.wfh"]).toEqual(["EMPLOYEE"]);
  });
  it("does nothing for super admins and always-on parts", () => {
    expect(applyChange({}, "SUPER_ADMIN", { key: "leave", on: false })).toEqual({});
    expect(applyChange({}, "HR", { key: "own.account", on: false })).toEqual({});
  });
  it("tells what else stops, and what must be switched on too", () => {
    const entry = ACCESS_LEAVES.find((e) => !e.alwaysOn && e.needs.some((n) => !accessEntry(n)!.alwaysOn && n.split(".")[0] !== e.key.split(".")[0]))!;
    const need = entry.needs.find((n) => !accessEntry(n)!.alwaysOn && n.split(".")[0] !== entry.key.split(".")[0])!;
    const role = entry.roles.find((r) => r !== "SUPER_ADMIN" && accessEntry(need)!.roles.includes(r))!;
    expect(dependents(need).needsIt).toContain(entry.key);
    expect(impact(role, { key: need, on: false }, {}).alsoStops.map((s) => s.key)).toContain(entry.key);
    const off = applyChange(applyChange({}, role, { key: need, on: false }), role, { key: entry.key, on: false });
    expect(impact(role, { key: entry.key, on: true }, off).mustAlsoSwitchOn).toContain(need);
    expect(deniedForRole(role, applyChangeWithNeeds(off, role, { key: entry.key, on: true })).has(entry.key)).toBe(false);
  });
});

