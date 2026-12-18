/** Pure helpers behind the round 2 HR screens: policy waiting days and the template timeline words. */
import { describe, expect, it } from "vitest";
import { offsetLabel, ownerMix, runDateLabel, runTitle } from "../../src/lib/hr-checklists";
import { policyDaysWaiting, policyWaitingText, policyWaitingTone } from "../../src/lib/hr-policies";

const NOW = new Date("2027-01-15T12:00:00Z");

describe("policy waiting", () => {
  it("counts whole days, never negative, null when unknown", () => {
    expect(policyDaysWaiting("2027-01-15T01:00:00Z", NOW)).toBe(0);
    expect(policyDaysWaiting("2027-01-03T12:00:00Z", NOW)).toBe(12);
    expect(policyDaysWaiting("2027-02-01T00:00:00Z", NOW)).toBe(0);
    expect(policyDaysWaiting(null, NOW)).toBeNull();
    expect(policyDaysWaiting("not a date", NOW)).toBeNull();
  });
  it("words and tone", () => {
    expect([null, 0, 1, 12].map((d) => policyWaitingText(d))).toEqual([null, "Waiting since today", "Waiting 1 day", "Waiting 12 days"]);
    expect([null, 3, 7, 13, 14].map((d) => policyWaitingTone(d))).toEqual(["neutral", "neutral", "warning", "warning", "danger"]);
  });
});

describe("template timeline words", () => {
  it("offsets", () => {
    expect([-3, -1, 0, 1, 5].map(offsetLabel)).toEqual(["3 days before", "1 day before", "On the day", "1 day after", "5 days after"]);
  });
  it("owner mix is most tasks first, ties by role name", () => {
    expect(ownerMix([{ ownerRole: "IT" }, { ownerRole: "HR" }, { ownerRole: "IT" }, { ownerRole: "FINANCE" }])).toEqual([
      { role: "IT", count: 2 },
      { role: "FINANCE", count: 1 },
      { role: "HR", count: 1 }
    ]);
  });
});

describe("checklist run wording by kind", () => {
  it("titles an exit run as an exit, never a joining one", () => {
    expect([runTitle("ONBOARDING"), runTitle("OFFBOARDING"), runTitle("PAYROLL")]).toEqual(["Joining checklist", "Exit checklist", "Payroll checklist"]);
  });
  it("labels the anchor date by kind", () => {
    expect(runDateLabel("OFFBOARDING", { preJoiner: false })).toBe("Last working day");
    expect(runDateLabel("ONBOARDING", { preJoiner: false })).toBe("Join date");
    expect(runDateLabel("ONBOARDING", { preJoiner: true })).toBe("Planned join date");
  });
});
