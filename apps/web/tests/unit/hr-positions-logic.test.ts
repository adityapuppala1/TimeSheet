/** HRMS programme phase 2: the pure rules of positions, the headcount plan and requisitions. Invented data only. */
import { describe, expect, it } from "vitest";
import type { HrHeadcountPlanView, HrHiringAccess, HrOrgChartNode, HrPositionView, HrRequisitionOptions } from "@timesheet/shared";
import { chartTree, planChanges, positionTag, toPositionDraft } from "../../src/lib/hr-positions";
import { addSkills, emptyRequisitionDraft, hiringMenuVisible, parseRequisitionDraft, pathInput, withPosition } from "../../src/lib/hr-requisitions";

const access = (over: Partial<HrHiringAccess>): HrHiringAccess => ({ hiring: true, positions: true, canRaise: false, seesAll: false, hasAny: false, waiting: 0, ...over });

describe("hiring menu", () => {
  it("shows with hiring on to whoever can raise or see one, and with it off only to those who have one", () => {
    expect(hiringMenuVisible(undefined)).toBe(false);
    expect(hiringMenuVisible(access({}))).toBe(false);
    for (const key of ["canRaise", "seesAll", "hasAny"] as const) expect(hiringMenuVisible(access({ [key]: true }))).toBe(true);
    expect(hiringMenuVisible(access({ hiring: false, canRaise: true, seesAll: true }))).toBe(false);
    expect(hiringMenuVisible(access({ hiring: false, hasAny: true }))).toBe(true);
  });
});

describe("requisition draft", () => {
  const positions: HrRequisitionOptions["positions"] = [{ id: "p1", code: "POS-0001", title: "Engineer", departmentId: "d1", siteId: "s1", employmentType: "CONTRACT", budgeted: true, vacantDays: 3, replaces: { id: "u2", name: "Kay Test", avatarUrl: null, active: false } }];
  it("fills from a chosen position", () => {
    expect(withPosition(emptyRequisitionDraft(null), positions, "p1")).toMatchObject({ title: "Engineer", departmentId: "d1", siteId: "s1", employmentType: "CONTRACT", openings: "1", reason: "REPLACEMENT", replaces: { id: "u2", name: "Kay Test" } });
  });
  it("takes back who the previous position replaced, but not a person chosen by hand", () => {
    const both = [...positions, { ...positions[0], id: "p2", replaces: null }];
    const first = withPosition(emptyRequisitionDraft(null), both, "p1");
    for (const next of ["p2", ""]) expect(withPosition(first, both, next)).toMatchObject({ positionId: next, reason: "NEW", replaces: null });
    const byHand = { ...first, replaces: { id: "u9", name: "Lee Test" } };
    expect(withPosition(byHand, both, "p2")).toMatchObject({ reason: "REPLACEMENT", replaces: { id: "u9" } });
  });
  it("leaves an inherited grade empty, so editing does not fix it", () => {
    const view = { grade: { id: "g1", name: "L2" }, title: "Engineer", department: { id: "d1", name: "E" }, designation: { id: "x", name: "E" } } as HrPositionView;
    expect(toPositionDraft({ ...view, gradeInherited: true }).gradeId).toBe("");
    expect(toPositionDraft({ ...view, gradeInherited: false }).gradeId).toBe("g1");
  });
  it("says what is missing in plain words", () => {
    const { input, errors } = parseRequisitionDraft({ ...emptyRequisitionDraft(null), reason: "REPLACEMENT" });
    expect(input).toBeNull();
    expect(errors).toMatchObject({ departmentId: "Choose a department.", skills: "Add at least one must-have skill.", replacesId: "Choose who this replaces.", hiringManagerId: "Choose the hiring manager." });
    expect(pathInput(emptyRequisitionDraft(null))).toBeNull();
  });
  it("adds skills from commas without repeats", () => {
    expect(addSkills(["SQL"], "sql, Node, ,API design")).toEqual(["SQL", "Node", "API design"]);
  });
});

describe("positions and plan", () => {
  it("words the status", () => {
    expect(positionTag({ status: "OPEN", vacant: true, vacantDays: 24 }).label).toBe("Vacant 24 days");
    expect(positionTag({ status: "OPEN", vacant: true, vacantDays: null }).label).toBe("Vacant");
    expect(positionTag({ status: "OPEN", vacant: false, vacantDays: null }).label).toBe("Filled");
    expect(positionTag({ status: "PENDING", vacant: false, vacantDays: null }).label).toBe("Waiting for approval");
  });
  it("sends only changed cells and refuses bad ones", () => {
    const view: HrHeadcountPlanView = { year: 2027, canEdit: true, rows: [{ departmentId: "d1", name: "Eng", parentId: null, approved: [4, null, null, null], people: 3, openings: 1 }] };
    expect(planChanges(view, { "d1:1": "4", "d1:2": "6" }).cells).toEqual([{ departmentId: "d1", quarter: 2, approved: 6 }]);
    expect(planChanges(view, { "d1:1": "" }).cells).toEqual([{ departmentId: "d1", quarter: 1, approved: null }]);
    expect(planChanges(view, { "d1:3": "-1" }).errors).toEqual({ "d1:3": "Enter 0 or more." });
  });
  it("builds a tree that loses nobody to a missing parent or a loop", () => {
    const node = (id: string, parentId: string | null): HrOrgChartNode => ({ id, parentId, title: id, department: "Eng", holder: null });
    const roots = chartTree([node("a", null), node("b", "a"), node("c", "gone"), node("x", "y"), node("y", "x")]);
    expect(roots.map((r) => r.node.id)).toEqual(["a", "c", "x"]);
    expect(roots[0].children.map((r) => r.node.id)).toEqual(["b"]);
    expect(roots[2].children.map((r) => r.node.id)).toEqual(["y"]);
  });
});
