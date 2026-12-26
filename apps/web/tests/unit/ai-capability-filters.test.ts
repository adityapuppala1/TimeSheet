/** The AI tab's search, chips, status filter, sort and summary figures. */
import { describe, expect, it } from "vitest";
import {
  countByArea,
  filterCapabilities,
  filterFromParams,
  groupByArea,
  hasFailures,
  isOn,
  matchesSearch,
  summarise,
  usageLine,
  type CapabilityFilter,
  type CapabilityStatus
} from "../../src/components/ai-settings/capability-filters";
import { CATALOGUE } from "./ai-capability-fixtures";

const ALL: CapabilityFilter = { search: "", area: "all", status: "all", sort: "area" };
const ids = (filter: Partial<CapabilityFilter>) => filterCapabilities(CATALOGUE, { ...ALL, ...filter }).map((c) => c.capability);
const byId = (id: string) => CATALOGUE.find((c) => c.capability === id)!;

describe("filterCapabilities", () => {
  it("orders by area when grouping", () => {
    expect(ids({})).toEqual(["triage", "schedule_adjustment", "standup", "attendance_insights", "hr_policy_answers", "hr_job_description"]);
  });

  it.each<[CapabilityStatus, string[]]>([
    ["on", ["triage", "schedule_adjustment", "attendance_insights", "hr_policy_answers"]],
    ["off", ["standup", "hr_job_description"]],
    ["alone", ["triage"]],
    ["outside", ["triage"]],
    ["failing", ["standup"]],
    ["unused", ["attendance_insights", "hr_policy_answers", "hr_job_description"]],
    ["locked", ["hr_job_description"]]
  ])("status %s", (status, expected) => {
    expect(ids({ status })).toEqual(expected);
  });

  it("searches every word across title, what it reads, the area and option names", () => {
    expect(ids({ search: "ticket text" })).toEqual(["triage"]);
    expect(ids({ search: "hiring draft" })).toEqual(["hr_job_description"]);
    expect(matchesSearch(byId("attendance_insights"), "managers")).toBe(true);
    expect(ids({ search: "nothing like this" })).toEqual([]);
  });

  it("sorts by use, cost, failures and name", () => {
    expect(ids({ sort: "used" })[0]).toBe("triage");
    expect(ids({ sort: "cost" })[0]).toBe("triage");
    expect(ids({ sort: "failures" })[0]).toBe("standup");
    expect(ids({ sort: "name" })[0]).toBe("hr_policy_answers");
  });

  it("counts chips without the area filter, and groups in display order", () => {
    const counts = countByArea(CATALOGUE, { ...ALL, area: "hiring", status: "off" });
    expect([...counts]).toEqual([["reports", 1], ["hiring", 1]]);
    expect(groupByArea(CATALOGUE).map((g) => g.area.id)).toEqual(["tickets", "planning", "reports", "attendance", "people", "hiring"]);
  });
});

describe("figures", () => {
  it("adds up the tiles; a capability without a switch is not counted as one", () => {
    const s = summarise(CATALOGUE);
    expect(s).toMatchObject({ switchable: 5, on: 3, alone: 1, calls30d: 42, attention: 1 });
    expect(s.costUsd30d).toBeCloseTo(1.504);
  });

  it("counts a locked capability that is still on as needing attention", () => {
    expect(summarise([{ ...byId("hr_policy_answers"), lockedReason: "Plan." }]).attention).toBe(1);
  });

  it("is on when any option is on", () => {
    const row = byId("attendance_insights");
    expect(isOn({ ...row, enabled: false })).toBe(true);
    expect(isOn({ ...row, options: row.options.map((o) => ({ ...o, enabled: false })) })).toBe(false);
  });

  it("words the usage line", () => {
    expect(usageLine(byId("hr_policy_answers").usage!)).toBe("Never used");
    expect(usageLine(byId("standup").usage!)).toBe("2 calls in 30 days · 1 failed · under $0.01 · last used 1 Dec 2026");
  });

  it("counts calls logged under another capability once, and says with which", () => {
    const usage = { ...byId("triage").usage!, sharedWith: "Ticket triage" };
    expect(summarise([...CATALOGUE, { ...byId("triage"), capability: "email_intake", usage }])).toMatchObject({ calls30d: 42 });
    expect(usageLine(usage)).toContain("counted together with Ticket triage");
  });

  it("one that never calls a model has no figures, no failures, and sorts after the unused", () => {
    expect(byId("schedule_adjustment").usage).toBeNull();
    expect(ids({ sort: "used" }).at(-1)).toBe("schedule_adjustment");
    expect(hasFailures(byId("schedule_adjustment"))).toBe(false);
  });

  it("ignores unknown values in the address", () => {
    expect(filterFromParams(new URLSearchParams("area=nope&status=toString&sort=x&q=hi"))).toEqual({ ...ALL, search: "hi" });
  });
});

describe("a capability with no switch of its own", () => {
  it("is off when the server says so, and is not counted in the switches", () => {
    const row = { ...CATALOGUE.find((c) => c.capability === "schedule_adjustment")!, enabled: false };
    expect(isOn(row)).toBe(false);
    expect(summarise([row])).toMatchObject({ switchable: 0, on: 0 });
  });
});
