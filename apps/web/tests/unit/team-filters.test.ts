import { describe, expect, it } from "vitest";
import { activeFilterCount, groupKeyOf, readTeamFilters, runsByGroup, toFilterParams, writeTeamFilters } from "../../src/lib/team-filters";

describe("team filter URL state", () => {
  it("round-trips through the query string and leaves other keys alone", () => {
    const base = new URLSearchParams("view=insights");
    const next = writeTeamFilters(base, { dept: ["Sales", "__none__"], mgr: ["m1"], site: [], sort: "site", dir: "desc", group: "manager" });
    expect(next.get("view")).toBe("insights");
    expect(next.getAll("dept")).toEqual(["Sales", "__none__"]);
    expect(readTeamFilters(next)).toEqual({ dept: ["Sales", "__none__"], mgr: ["m1"], site: [], sort: "site", dir: "desc", group: "manager" });
  });

  it("drops defaults and ignores unknown or oversized values", () => {
    const state = readTeamFilters(new URLSearchParams(`sort=salary&group=role&dir=up&dept=${"x".repeat(81)}&dept=A&dept=A`));
    expect(state).toEqual({ dept: ["A"], mgr: [], site: [], sort: "name", dir: "asc", group: "none" });
    expect(writeTeamFilters(new URLSearchParams(), state).toString()).toBe("dept=A");
  });

  it("only sends non-empty filter lists to the server", () => {
    const state = readTeamFilters(new URLSearchParams("site=s1&site=s2"));
    expect(toFilterParams(state)).toEqual({ siteIds: ["s1", "s2"] });
    expect(activeFilterCount(state)).toBe(2);
  });
});

describe("grouping helpers", () => {
  it("keys groups like the server, with a none bucket", () => {
    expect(groupKeyOf("department", { department: " Sales " })).toEqual({ key: "sales", label: "Sales" });
    expect(groupKeyOf("manager", { manager: null })).toEqual({ key: "__none__", label: "No manager" });
    expect(groupKeyOf("site", { site: { id: "s1", name: "Pune" } })).toEqual({ key: "s1", label: "Pune" });
  });

  it("splits a sorted page into consecutive runs", () => {
    const rows = [{ d: "A" }, { d: "A" }, { d: "B" }, { d: null }];
    const runs = runsByGroup(rows, "department", (r) => ({ department: r.d }));
    expect(runs.map((r) => [r.label, r.rows.length])).toEqual([["A", 2], ["B", 1], ["No department", 1]]);
    expect(runsByGroup(rows, "none", () => ({}))).toHaveLength(1);
  });
});
