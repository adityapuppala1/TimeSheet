/**
 * Every signed-in route of the app must be known to the access catalogue: covered by a sub-module, or open on purpose with a
 * reason. A new route that is neither fails here, so nobody can add a page that "Roles & access" can't switch off by accident.
 */
import { ACCESS_CATALOGUE, ACCESS_LEAVES, ACCESS_OPEN_ROUTES, borrowedPermissions, deniedByPlan, deniedForRole, matchAccessRoute, ownersClosed } from "@timesheet/shared";
import { beforeAll, describe, expect, it } from "vitest";
import { OPEN_ROUTES, STAYS_OPEN, WITHOUT_SIGN_IN } from "../helpers/access-pinned-routes.js";
import { recordMounts, walkRoutes, type WalkedRoute } from "../helpers/route-walk.js";

let routes: WalkedRoute[] = [];
let unguarded: WalkedRoute[] = [];
beforeAll(async () => {
  recordMounts();
  const { app } = await import("../../src/app.js");
  const all = walkRoutes(app as never);
  routes = all.filter((r) => r.authed);
  unguarded = all.filter((r) => !r.authed);
}, 120_000);

const match = (r: WalkedRoute) => matchAccessRoute(r.method, r.path.replace(/:[^/.]+/g, "some-id"));
const named = (list: WalkedRoute[]) => list.map((r) => `${r.method} ${r.path}`).sort();

/** The routes of `key` that stay open for a role that lost only that sub-module. */
function leftOpen(key: string, role: string): string[] {
  const denied = deniedForRole(role as never, { [key]: [role as never] });
  return named(
    routes.filter((r) => {
      const m = match(r);
      return m !== null && !m.open && m.owners.includes(key) && !ownersClosed(m.owners, denied, role as never);
    })
  );
}

describe("the access catalogue and the registered routes", () => {
  it("knows every signed-in route", () => {
    expect(routes.length).toBeGreaterThan(1200);
    const unknown = routes.filter((r) => !match(r)).map((r) => `${r.method} ${r.path}`);
    expect(unknown, "add an API rule in packages/shared/src/access-catalogue.ts, or list the route as open with a reason").toEqual([]);
  });

  it("has no rule that no route uses", () => {
    const used = new Set(routes.flatMap((r) => [...(match(r)?.owners ?? []), match(r)?.open ?? ""]));
    expect(ACCESS_LEAVES.filter((e) => e.api.length > 0 && !used.has(e.key)).map((e) => e.key)).toEqual([]);
    expect(ACCESS_OPEN_ROUTES.filter((o) => !used.has(o.reason)).map((o) => o.rule)).toEqual([]);
  });

  it("opens exactly the pinned routes for everybody", () => {
    expect(named(routes.filter((r) => match(r)?.open)), "a new open route needs a line in tests/helpers/access-pinned-routes.ts").toEqual([...OPEN_ROUTES].sort());
  });

  it("does not open what lies below an open route", () => {
    for (const [method, path] of [["GET", "/api/projects/some-id/members"], ["GET", "/api/inbox/brief/more"], ["GET", "/api/face/image/enrollment/some-id/more"], ["DELETE", "/api/inbox/some-id"]]) {
      expect(matchAccessRoute(method, path)?.open ?? null, `${method} ${path}`).toBeNull();
    }
  });

  it("has exactly the pinned routes without a sign-in", () => {
    expect(named(unguarded), "a route without requireAuth needs a line in tests/helpers/access-pinned-routes.ts").toEqual([...WITHOUT_SIGN_IN].sort());
  });

  /** One switch at a time: a route that stays open although its module went off is a switch that does nothing, unless the code
   *  behind it tells the two sides apart. */
  it("leaves only the pinned shared routes open when one sub-module goes off", () => {
    const found = new Map<string, Set<string>>();
    for (const e of ACCESS_LEAVES.filter((leaf) => !leaf.alwaysOn)) {
      for (const role of e.roles.filter((r) => r !== "SUPER_ADMIN")) for (const route of leftOpen(e.key, role)) found.set(route, (found.get(route) ?? new Set()).add(e.key));
    }
    const pinned = STAYS_OPEN.flatMap((s) => s.routes.map((route) => [route, [...s.openWithout].sort()] as const));
    const asList = (rows: Iterable<readonly [string, Iterable<string>]>) => [...rows].map(([route, keys]) => `${route} without ${[...keys].sort().join(", ")}`).sort();
    expect(asList(found)).toEqual(asList(pinned));
    for (const s of STAYS_OPEN) {
      expect(s.why.length).toBeGreaterThan(20);
      for (const route of s.routes) {
        const [method, path] = route.split(" ");
        expect([...matchAccessRoute(method, path.replace(/:[^/.]+/g, "some-id"))!.owners].sort(), route).toEqual([...s.owners].sort());
      }
    }
  });

  it("closes both sides of the four switches that once did nothing", () => {
    const closes = (key: string, role: string, method: string, path: string) => {
      const m = matchAccessRoute(method, path)!;
      expect(ownersClosed(m.owners, deniedForRole(role as never, { [key]: [role as never] }), role as never), `${key} ${path}`).toBe(true);
      expect(ownersClosed(m.owners, deniedByPlan([key]), role as never), `plan without ${key} ${path}`).toBe(true);
    };
    for (const end of ["pack", "resume"]) closes("hiring.my_interviews", "EMPLOYEE", "GET", `/api/hr/hiring/interviews/x/${end}`);
    closes("hiring.my_interviews", "EMPLOYEE", "PUT", "/api/hr/hiring/interviews/x/scorecard");
    for (const [method, end] of [["PUT", "entries/x/review"], ["POST", "entries/x/review/submit"], ["POST", "entries/x/goals/decision"], ["POST", "entries/x/goals/changes/y/decision"]]) closes("performance.team", "MANAGER", method, `/api/hr/performance/${end}`);
    for (const [method, end] of [["PUT", "entries/x/self"], ["POST", "entries/x/self/submit"]]) closes("performance.mine", "EMPLOYEE", method, `/api/hr/performance/${end}`);
  });

  it("lends no permission of a module that is off to a shared route", () => {
    for (const s of STAYS_OPEN) {
      for (const key of s.openWithout) {
        const [method, path] = s.routes[0].split(" ");
        const m = matchAccessRoute(method, path.replace(/:[^/.]+/g, "some-id"))!;
        const own = ACCESS_CATALOGUE.find((e) => e.key === key)!.permissions.filter((p) => !m.owners.some((o) => o !== key && ACCESS_CATALOGUE.find((e) => e.key === o)!.permissions.includes(p)));
        const borrowed = borrowedPermissions(m, new Set([key]) as never);
        expect(own.filter((p) => !borrowed.includes(p)), `${key} ${path}`).toEqual([]);
      }
    }
  });

  it("never gives a module rules of its own when it has sub-modules", () => {
    const parents = new Set(ACCESS_CATALOGUE.map((e) => e.parent));
    expect(ACCESS_CATALOGUE.filter((e) => parents.has(e.key) && (e.api.length || e.pages.length || e.permissions.length)).map((e) => e.key)).toEqual([]);
  });
});
