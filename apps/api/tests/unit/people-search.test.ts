/**
 * HRMS round 3, phase 5: GET /api/team/people-search's service (services/people-search.service.ts). An in-memory user table
 * behind a mocked prisma; the where/select the service builds are honoured here, so the allowlist and filters are real.
 * Invented names only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const db = vi.hoisted(() => ({ users: [] as Row[], calls: [] as Row[] }));

function matches(u: Row, where: Row): boolean {
  for (const [k, v] of Object.entries(where)) {
    if (k === "OR") {
      if (!(v as Row[]).some((w) => matches(u, w))) return false;
    } else if (k === "NOT") {
      if (matches(u, v as Row)) return false;
    } else if (v && typeof v === "object" && "contains" in v) {
      if (!String(u[k] ?? "").toLowerCase().includes(String(v.contains).toLowerCase())) return false;
    } else if (v && typeof v === "object" && "endsWith" in v) {
      if (!String(u[k] ?? "").endsWith(v.endsWith)) return false;
    } else if (v && typeof v === "object" && "in" in v) {
      if (!(v.in as unknown[]).includes(u[k])) return false;
    } else if (u[k] !== v) return false;
  }
  return true;
}

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    user: {
      findMany: vi.fn(async (args: Row) => {
        db.calls.push(args);
        const rows = db.users.filter((u) => matches(u, args.where)).slice(0, args.take ?? Infinity);
        return rows.map((u) => Object.fromEntries(Object.keys(args.select).map((k) => [k, u[k]])));
      })
    }
  }
}));

const { searchPeople, PEOPLE_SEARCH_MAX } = await import("../../src/services/people-search.service.js");

const person = (id: string, over: Row = {}): Row => ({
  id,
  name: `${id} Test`,
  email: `${id}@work.test`,
  avatarUrl: null,
  designation: "Engineer",
  department: "Engineering",
  managerId: null,
  status: "ACTIVE",
  deletedAt: null,
  isAgent: false,
  accountType: "EMPLOYEE",
  phoneNumber: "+1 555 0100",
  personalEmail: `${id}@home.test`,
  salary: 100,
  ...over
});

beforeEach(() => {
  db.calls.length = 0;
  db.users = [
    person("Ceo"),
    person("Vp", { managerId: "Ceo" }),
    person("Mia", { managerId: "Vp", designation: "Designer", department: "Design" }),
    person("Gone", { status: "INACTIVE" }),
    person("Deleted", { deletedAt: new Date() }),
    person("Bot", { isAgent: true }),
    person("Intake", { accountType: "SYSTEM", email: "intake@system.local" })
  ];
});

describe("searchPeople", () => {
  it("returns only the allowlisted public fields, with the work email and reporting line", async () => {
    const [mia] = await searchPeople("mia");
    expect(mia).toEqual({
      id: "Mia",
      name: "Mia Test",
      workEmail: "Mia@work.test",
      avatarUrl: null,
      designation: "Designer",
      department: "Design",
      manager: { id: "Vp", name: "Vp Test" },
      reportingLine: [
        { id: "Ceo", name: "Ceo Test" },
        { id: "Vp", name: "Vp Test" }
      ]
    });
    const json = JSON.stringify(mia);
    for (const leak of ["home.test", "555", "salary", "phone", "personalEmail", "status", "role"]) expect(json, leak).not.toContain(leak);
    // The select itself never asks for personal data.
    for (const call of db.calls) expect(Object.keys(call.select).sort()).not.toEqual(expect.arrayContaining(["personalEmail"]));
    expect(Object.keys(db.calls[0].select).sort()).toEqual(["avatarUrl", "department", "designation", "email", "id", "managerId", "name"]);
  });

  it("never returns inactive, deleted, agent or system accounts", async () => {
    const names = (await searchPeople("test")).map((p) => p.id);
    expect(names.sort()).toEqual(["Ceo", "Mia", "Vp"]);
    expect(await searchPeople("system.local")).toEqual([]);
  });

  it("needs two characters and caps the results", async () => {
    expect(await searchPeople("m")).toEqual([]);
    expect(await searchPeople("  ")).toEqual([]);
    expect(await searchPeople(undefined)).toEqual([]);
    expect(db.calls).toHaveLength(0);
    db.users = Array.from({ length: 30 }, (_, i) => person(`P${i}`));
    expect(await searchPeople("test")).toHaveLength(PEOPLE_SEARCH_MAX);
  });

  it("a reporting-line loop stops instead of spinning, and an inactive manager ends the line", async () => {
    db.users = [person("A", { managerId: "B" }), person("B", { managerId: "A" }), person("C", { managerId: "Gone" }), person("Gone", { status: "INACTIVE" })];
    const out = await searchPeople("test");
    expect(out.find((p) => p.id === "A")!.reportingLine).toEqual([{ id: "B", name: "B Test" }]);
    expect(out.find((p) => p.id === "C")!.manager).toBeNull();
  });
});
