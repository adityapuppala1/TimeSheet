/**
 * HRMS phase 6 (plan 6 Task 5; D10): the pure retention rules (services/hr-retention/retention-rules.ts). No database,
 * no clock: what is due on a day, what is kept until when, the candidate rule, the preview hash and the ISO week key.
 */
import { describe, expect, it } from "vitest";
import {
  hrIsoWeekKey,
  hrPreJoinerRetentionDay,
  hrPreJoinerRetentionPlan,
  hrRetentionCaseState,
  hrRetentionDueSummary,
  hrRetentionHoldInForce,
  hrRetentionPlan,
  hrRetentionPreviewHash
} from "../../src/services/hr-retention/retention-rules.js";

const DOCS = [
  { id: "d-pan", typeYears: 3, typeName: "PAN card copy", restricted: false },
  { id: "d-degree", typeYears: 8, typeName: "Degree certificate", restricted: false },
  { id: "d-med", typeYears: 3, typeName: "Test fitness certificate", restricted: true }
];
const RECORDS = { profile: ["asha"], exits: ["x1"], checklists: ["run:r1", "task:t1"], probation_reviews: ["pr1"] };

describe("items with a time of their own", () => {
  const plan = (until: string | null, today: string) => hrRetentionPlan({ exitDay: "2026-03-31", recordYears: 8, documents: [], records: {}, timed: [{ category: "salary", rowId: "result:1", until, label: "Salary" }] }, today);
  it("are never due before the rest of the record, and later when their own time says so", () => {
    expect(plan(null, "2034-03-30")).toMatchObject({ due: [], nextDueOn: "2034-03-31" });
    expect(plan("2030-03-31", "2034-03-30").due).toEqual([]);
    expect(plan("2030-03-31", "2034-03-31").due).toEqual([{ id: "salary:result:1", category: "salary", rowId: "result:1", label: "Salary", until: "2034-03-31" }]);
    expect(plan("2036-03-31", "2036-03-30")).toMatchObject({ due: [], kept: [{ category: "salary", label: "Salary", until: "2036-03-31", count: 1 }] });
    expect(plan("9999-12-31", "2100-01-01").due).toEqual([]);
  });
});

describe("hrRetentionPlan (D10)", () => {
  it("a 2026-03-31 exit with 8 years: the profile is due on 2034-03-31; a 3-year document type on 2029-03-31; nextDueOn is the earliest", () => {
    const input = { exitDay: "2026-03-31", recordYears: 8, documents: DOCS, records: RECORDS };
    const before = hrRetentionPlan(input, "2029-03-30");
    expect(before.due).toEqual([]);
    expect(before.nextDueOn).toBe("2029-03-31");
    expect(before.kept).toEqual([
      { category: "documents", label: "PAN card copy", until: "2029-03-31", count: 1 },
      { category: "documents", label: "Restricted documents", until: "2029-03-31", count: 1 },
      { category: "profile", label: "HR profile and personal details", until: "2034-03-31", count: 1 },
      { category: "documents", label: "Degree certificate", until: "2034-03-31", count: 1 },
      { category: "exits", label: "Exit reason, interview, and notes of the clearance and handover", until: "2034-03-31", count: 1 },
      { category: "checklists", label: "Checklist notes", until: "2034-03-31", count: 2 },
      { category: "probation_reviews", label: "Probation reviews", until: "2034-03-31", count: 1 }
    ]);

    const threeYears = hrRetentionPlan(input, "2029-03-31");
    expect(threeYears.due.map((i) => i.id)).toEqual(["documents:d-med", "documents:d-pan"]);
    // A restricted type is never named, in the due list either.
    expect(hrRetentionDueSummary(threeYears.due)).toEqual([
      { category: "documents", label: "Restricted documents", count: 1 },
      { category: "documents", label: "PAN card copy", count: 1 }
    ]);
    expect(threeYears.nextDueOn).toBe("2029-03-31");

    const all = hrRetentionPlan(input, "2034-03-31");
    expect(all.kept).toEqual([]);
    expect(all.due).toHaveLength(8);
    expect(hrRetentionPlan({ ...input, documents: [], records: {} }, "2040-01-01")).toEqual({ due: [], kept: [], nextDueOn: null });
  });

  it("29 February rolls to 1 March (hrRetentionUntil)", () => {
    const plan = hrRetentionPlan({ exitDay: "2028-02-29", recordYears: 1, documents: [], records: { profile: ["asha"] } }, "2029-02-28");
    expect(plan.due).toEqual([]);
    expect(plan.nextDueOn).toBe("2029-03-01");
    expect(hrRetentionPlan({ exitDay: "2028-02-29", recordYears: 1, documents: [], records: { profile: ["asha"] } }, "2029-03-01").due).toHaveLength(1);
  });

  it("candidates: WITHDRAWN 180 days after withdrawal; OFFERED or ACCEPTED 180 days after the planned join date; JOINED never alone", () => {
    expect(hrPreJoinerRetentionDay({ status: "WITHDRAWN", withdrawnOn: "2026-01-10", plannedJoinDate: "2026-02-01" })).toBe("2026-07-09");
    expect(hrPreJoinerRetentionDay({ status: "WITHDRAWN", withdrawnOn: null, plannedJoinDate: "2026-02-01" })).toBeNull();
    expect(hrPreJoinerRetentionDay({ status: "OFFERED", withdrawnOn: null, plannedJoinDate: "2026-02-01" })).toBe("2026-07-31");
    expect(hrPreJoinerRetentionDay({ status: "ACCEPTED", withdrawnOn: null, plannedJoinDate: "2026-02-01" })).toBe("2026-07-31");
    expect(hrPreJoinerRetentionDay({ status: "JOINED", withdrawnOn: null, plannedJoinDate: "2026-02-01" })).toBeNull();
    // Every candidate item, documents of any type included, falls due on the one day.
    const plan = hrPreJoinerRetentionPlan({ retentionDay: "2026-07-09", documents: DOCS, records: { pre_joiner: ["pj1"] } }, "2026-07-09");
    expect(plan.due.map((i) => i.id).sort()).toEqual(["documents:d-degree", "documents:d-med", "documents:d-pan", "pre_joiner:pj1"]);
    expect(hrPreJoinerRetentionPlan({ retentionDay: "2026-07-09", documents: DOCS, records: {} }, "2026-07-08").due).toEqual([]);
  });

  it("the preview hash is order-independent and changes when one due item changes", () => {
    const a = hrRetentionPreviewHash(["documents:d1", "profile:asha", "exits:x1"]);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(hrRetentionPreviewHash(["exits:x1", "documents:d1", "profile:asha"])).toBe(a);
    expect(hrRetentionPreviewHash(["exits:x1", "documents:d2", "profile:asha"])).not.toBe(a);
    expect(hrRetentionPreviewHash(["exits:x1", "documents:d1", "profile:asha", "documents:d3"])).not.toBe(a);
    expect(hrRetentionPreviewHash([])).toMatch(/^[0-9a-f]{64}$/);
  });

  it("case state, hold in force and the ISO week", () => {
    expect(hrRetentionCaseState({ status: "OPEN", nextDueOn: "2026-12-15" }, "2026-12-15")).toBe("due");
    expect(hrRetentionCaseState({ status: "OPEN", nextDueOn: "2026-12-16" }, "2026-12-15")).toBe("coming_up");
    expect(hrRetentionCaseState({ status: "HELD", nextDueOn: "2026-01-01" }, "2026-12-15")).toBe("held");
    expect(hrRetentionHoldInForce({ status: "HELD", holdUntil: null }, "2026-12-15")).toBe(true);
    expect(hrRetentionHoldInForce({ status: "HELD", holdUntil: "2026-12-15" }, "2026-12-15")).toBe(true);
    expect(hrRetentionHoldInForce({ status: "HELD", holdUntil: "2026-12-14" }, "2026-12-15")).toBe(false);
    expect(hrRetentionHoldInForce({ status: "OPEN", holdUntil: null }, "2026-12-15")).toBe(false);
    expect(hrIsoWeekKey("2026-12-15")).toBe("2026-W51");
    expect(hrIsoWeekKey("2027-01-01")).toBe("2026-W53");
    expect(hrIsoWeekKey("2027-01-04")).toBe("2027-W01");
  });
});
