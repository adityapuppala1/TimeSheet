/**
 * 7.0.0 policy scopes vs work sites (services/policy-scope-sites.service.ts): an unknown site id in
 * a leave type / calendar scope is refused with 422 on save, and deleting a site strips its id from
 * every scope (an emptied list becomes NULL = everyone).
 */
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; scopeSiteIds: unknown };
let sites: Array<{ id: string }> = [];
let types: Row[] = [];
let calendars: Row[] = [];
type PolicyRow = Row & { kind: "POLICY" | "PRIVACY_NOTICE"; archivedAt: Date | null };
let hrPolicies: PolicyRow[] = [];
const auditRows: Array<Record<string, unknown>> = [];
const lockSql: string[] = [];
/** The order of every write and lock, to pin the lock order (policy rows locked before their audit rows). */
const order: string[] = [];
const table = (rows: () => Row[], name: string) => ({
  findMany: async () => rows().map((r) => ({ ...r })),
  update: async ({ where, data }: { where: { id: string }; data: { scopeSiteIds: unknown } }) => {
    order.push(`${name}:${where.id}`);
    const r = rows().find((x) => x.id === where.id)!;
    r.scopeSiteIds = data.scopeSiteIds;
    return r;
  }
});
const client = {
  attendanceSite: {
    findMany: async ({ where }: { where: { id: { in: string[] } } }) => sites.filter((s) => where.id.in.includes(s.id)),
    // The real delete's ON DELETE SET NULL on User.siteId X-locks that site's User rows: it must come AFTER the policy lock (D15).
    deleteMany: async ({ where }: { where: { id: string } }) => {
      order.push("site-delete");
      const before = sites.length;
      sites = sites.filter((s) => s.id !== where.id);
      return { count: before - sites.length };
    }
  },
  leaveType: table(() => types, "leave"),
  holidayCalendar: table(() => calendars, "calendar"),
  hrCompanyPolicy: {
    update: async ({ where, data }: { where: { id: string }; data: { scopeSiteIds: unknown; archivedAt?: Date } }) => {
      order.push(`update:${where.id}`);
      const r = hrPolicies.find((x) => x.id === where.id)!;
      r.scopeSiteIds = data.scopeSiteIds;
      if (data.archivedAt) r.archivedAt = data.archivedAt;
      return r;
    }
  },
  // The locking SELECT (FOR UPDATE): MariaDB returns the JSON column as text, so one row comes back as a string.
  $queryRaw: async (strings: TemplateStringsArray) => {
    lockSql.push(strings.join("?"));
    order.push("lock");
    return hrPolicies
      .filter((p) => p.kind === "POLICY" && p.scopeSiteIds !== null)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((p) => ({ id: p.id, archivedAt: p.archivedAt, scopeSiteIds: p.id === "pol-both" ? JSON.stringify(p.scopeSiteIds) : p.scopeSiteIds }));
  },
  auditLog: {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      order.push(`audit:${String(data.entityId)}`);
      auditRows.push(data);
      return data;
    }
  }
};
vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_t, key: string) => (client as Record<string, unknown>)[key] }) }));

const svc = await import("../../src/services/policy-scope-sites.service.js");

beforeEach(() => {
  sites = [{ id: "blr" }, { id: "nyc" }];
  types = [{ id: "PL", scopeSiteIds: ["blr", "nyc"] }, { id: "CL", scopeSiteIds: ["blr"] }, { id: "SL", scopeSiteIds: null }];
  calendars = [{ id: "cal-blr", scopeSiteIds: ["blr"] }, { id: "cal-nyc", scopeSiteIds: ["nyc"] }];
  hrPolicies = [];
  auditRows.length = 0;
  lockSql.length = 0;
  order.length = 0;
});

describe("assertKnownScopeSites", () => {
  it("passes known ids and an empty / missing list", async () => {
    await expect(svc.assertKnownScopeSites(["blr", "nyc", "blr"])).resolves.toBeUndefined();
    await expect(svc.assertKnownScopeSites(undefined)).resolves.toBeUndefined();
    await expect(svc.assertKnownScopeSites(null)).resolves.toBeUndefined();
    await expect(svc.assertKnownScopeSites([])).resolves.toBeUndefined();
  });

  it("refuses an unknown id with 422 and names it", async () => {
    await expect(svc.assertKnownScopeSites(["blr", "ghost"])).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining("ghost") });
  });
});

describe("removeSiteFromScopes", () => {
  it("strips the id everywhere and turns an emptied list into NULL", async () => {
    expect(await svc.removeSiteFromScopes("blr")).toBe(3);
    expect(types.find((t) => t.id === "PL")!.scopeSiteIds).toEqual(["nyc"]);
    expect(types.find((t) => t.id === "CL")!.scopeSiteIds).toBe(Prisma.DbNull);
    expect(types.find((t) => t.id === "SL")!.scopeSiteIds).toBeNull();
    expect(calendars.find((c) => c.id === "cal-blr")!.scopeSiteIds).toBe(Prisma.DbNull);
    expect(calendars.find((c) => c.id === "cal-nyc")!.scopeSiteIds).toEqual(["nyc"]);
  });

  it("deleting a site removes it from HrCompanyPolicy.scopeSiteIds; a policy with other sites only loses the id, audited hr.policy_updated (ids only)", async () => {
    hrPolicies = [
      { id: "pol-both", kind: "POLICY", archivedAt: null, scopeSiteIds: ["blr", "nyc"] },
      { id: "pol-all", kind: "POLICY", archivedAt: null, scopeSiteIds: null },
      { id: "notice", kind: "PRIVACY_NOTICE", archivedAt: null, scopeSiteIds: null }
    ];
    types = [];
    calendars = [];
    // Policy scopes store lower-cased ids; a delete by an id in another case still strips it.
    expect(await svc.removeSiteFromScopes("BLR", undefined, "admin-1")).toBe(1);
    const both = hrPolicies.find((p) => p.id === "pol-both")!;
    expect(both.scopeSiteIds).toEqual(["nyc"]);
    expect(both.archivedAt).toBeNull();
    expect(hrPolicies.find((p) => p.id === "pol-all")!.scopeSiteIds).toBeNull();
    expect(auditRows).toEqual([
      {
        actorId: "admin-1",
        action: "hr.policy_updated",
        entity: "HrCompanyPolicy",
        entityId: "pol-both",
        metadata: { policyId: "pol-both", siteId: "BLR", fields: ["scope"], reason: "site_removed" }
      }
    ]);
    // The scoped POLICY rows are read by a locking SELECT, before any update or audit row.
    expect(lockSql).toHaveLength(1);
    expect(lockSql[0]).toMatch(/FROM `HrCompanyPolicy` WHERE kind = 'POLICY' AND scopeSiteIds IS NOT NULL ORDER BY id FOR UPDATE/);
    expect(order).toEqual(["lock", "update:pol-both", "audit:pol-both"]);
  });

  it("a policy whose last site is deleted is archived in the same transaction (never widened to everyone), audited hr.policy_archived", async () => {
    hrPolicies = [
      { id: "pol-blr", kind: "POLICY", archivedAt: null, scopeSiteIds: ["blr"] },
      { id: "pol-old", kind: "POLICY", archivedAt: new Date("2026-01-01T00:00:00Z"), scopeSiteIds: ["blr"] }
    ];
    types = [];
    calendars = [];
    expect(await svc.removeSiteFromScopes("blr", undefined, "admin-1")).toBe(2);
    const archived = hrPolicies.find((p) => p.id === "pol-blr")!;
    // The remaining (empty) list, and archived: asked of nobody, rather than "everyone" (an empty list's meaning).
    expect(archived.scopeSiteIds).toEqual([]);
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(auditRows[0]).toEqual({
      actorId: "admin-1",
      action: "hr.policy_archived",
      entity: "HrCompanyPolicy",
      entityId: "pol-blr",
      metadata: { policyId: "pol-blr", siteId: "blr", reason: "site_removed" }
    });
    // An already-archived policy keeps its archive date and is audited as a scope change only.
    const old = hrPolicies.find((p) => p.id === "pol-old")!;
    expect(old.archivedAt).toEqual(new Date("2026-01-01T00:00:00Z"));
    expect(old.scopeSiteIds).toEqual([]);
    expect(auditRows[1]).toMatchObject({ action: "hr.policy_updated", entityId: "pol-old", metadata: { fields: ["scope"] } });
    // Ids only: no title, description or name in any audit row.
    expect(JSON.stringify(auditRows)).not.toMatch(/title|description|name/i);
  });

  it("changes nothing for a site no scope names", async () => {
    expect(await svc.removeSiteFromScopes("tokyo")).toBe(0);
  });
});

describe("deleteSiteAndScopes (the site delete's transaction)", () => {
  it("locks the policy rows BEFORE deleting the site (whose User.siteId SET NULL locks User rows): policy before User, as publish and accept", async () => {
    hrPolicies = [{ id: "pol-blr", kind: "POLICY", archivedAt: null, scopeSiteIds: ["blr"] }];
    types = [{ id: "CL", scopeSiteIds: ["blr"] }];
    calendars = [];
    expect(await svc.deleteSiteAndScopes("blr", undefined, "admin-1")).toBe(1);
    expect(order).toEqual(["lock", "site-delete", "leave:CL", "update:pol-blr", "audit:pol-blr"]);
    expect(sites.map((s) => s.id)).toEqual(["nyc"]);
    // The leave-type cleanup keeps its behaviour: an emptied list is NULL (everyone); the policy is archived.
    expect(types[0].scopeSiteIds).toBe(Prisma.DbNull);
    expect(hrPolicies[0]).toMatchObject({ scopeSiteIds: [] });
    expect(hrPolicies[0].archivedAt).toBeInstanceOf(Date);
  });

  it("an unknown site deletes and changes nothing (0), after the same lock", async () => {
    hrPolicies = [{ id: "pol-blr", kind: "POLICY", archivedAt: null, scopeSiteIds: ["blr"] }];
    expect(await svc.deleteSiteAndScopes("tokyo", undefined, "admin-1")).toBe(0);
    expect(order).toEqual(["lock", "site-delete"]);
    expect(hrPolicies[0].archivedAt).toBeNull();
    expect(auditRows).toEqual([]);
  });
});
