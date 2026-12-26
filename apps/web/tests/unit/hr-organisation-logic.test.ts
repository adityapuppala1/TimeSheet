/** HRMS programme phase 1: the pure rules behind Organisation, numbering, approval chains, settings sections and My approvals. Invented data only. */
import { describe, expect, it } from "vitest";
import type { HrApprovalChainView, HrDepartmentView, HrNumberSeriesView } from "@timesheet/shared";
import { moveStep, parseChainDraft, toChainDraft } from "../../src/lib/hr-chains";
import { parseSeriesDraft, previewYear, seriesPreview, toSeriesDraft } from "../../src/lib/hr-numbering";
import { departmentTree, mergeSuggestions, parentOptions } from "../../src/lib/hr-organisation";
import { hrSettingsHref } from "../../src/lib/hr-settings-section";
import { approvalFilterTabs, approverSources, servesApprovals, waitingLabel } from "../../src/lib/my-approvals";

const dept = (id: string, name: string, parentId: string | null = null, archived = false): HrDepartmentView => ({ id, name, code: id.toUpperCase(), parentId, head: null, costCentre: null, aliases: [], people: 0, archived });
const all = [dept("s", "Sales"), dept("e", "Engineering"), dept("p", "Platform", "e"), dept("q", "Quality", "p"), dept("o", "Old", "e", true)];

describe("departments", () => {
  it("lists parents before children, by name, hiding archived ones unless asked", () => {
    expect(departmentTree(all, false).map((n) => `${n.depth}:${n.department.name}`)).toEqual(["0:Engineering", "1:Platform", "2:Quality", "0:Sales"]);
    expect(departmentTree(all, true).map((n) => n.department.name)).toContain("Old");
  });
  it("keeps a child visible when its parent is hidden", () => {
    expect(departmentTree([dept("a", "Gone", null, true), dept("b", "Child", "a")], false).map((n) => n.department.name)).toEqual(["Child"]);
  });
  it("never offers a department itself or anything under it as its parent", () => {
    expect(parentOptions(all, "e").map((d) => d.name)).toEqual(["Sales"]);
    expect(parentOptions(all, null).map((d) => d.name)).toEqual(["Engineering", "Platform", "Quality", "Sales"]);
  });
  it("lays an AI suggestion over the same text, whatever its case or spacing", () => {
    const base = [{ kind: "DEPARTMENT" as const, text: "Engg  Team", people: 2, suggestion: null }];
    const found = [{ kind: "DEPARTMENT" as const, text: "engg team", people: 2, suggestion: { id: "e", name: "Engineering", source: "ai" as const } }];
    expect(mergeSuggestions(base, found)[0].suggestion?.id).toBe("e");
    expect(mergeSuggestions(base, null)[0].suggestion).toBeNull();
  });
});

const series: HrNumberSeriesView = { scope: "DEFAULT", enabled: true, prefix: "ACME", separator: "-", yearMode: "YY", includeDepartment: true, digits: 4, nextNumber: 42, resetYearly: false, counterYear: null, updatedAt: null };

describe("numbering", () => {
  it("previews the next code and the one after it", () => {
    expect(seriesPreview(toSeriesDraft(series), 2027)).toBe("ACME-27-DEPT-0042");
    expect(seriesPreview(toSeriesDraft(series), 2027, 1)).toBe("ACME-27-DEPT-0043");
    expect(seriesPreview({ ...toSeriesDraft(series), nextNumber: "x" }, 2027)).toBeNull();
  });
  it("shows the yearly restart as the server will do it, unless HR sets a number now", () => {
    const d = toSeriesDraft({ ...series, resetYearly: true, counterYear: 2026 });
    expect(seriesPreview(d, 2026)).toBe("ACME-26-DEPT-0042");
    expect(seriesPreview(d, 2027)).toBe("ACME-27-DEPT-0001");
    expect(seriesPreview({ ...d, nextNumber: "50" }, 2027)).toBe("ACME-27-DEPT-0050");
    expect(previewYear({ ...d, counterYear: 2027 }, 2026)).toBe(2027);
    expect(previewYear({ ...d, resetYearly: false, counterYear: 2027 }, 2026)).toBe(2026);
    expect(parseSeriesDraft(d).input).toMatchObject({ nextNumber: 42, loadedNextNumber: 42 });
  });
  it("uses the shared rules to refuse a bad series", () => {
    expect(parseSeriesDraft({ ...toSeriesDraft(series), yearMode: "NONE", resetYearly: true }).errors.resetYearly).toBe("Include the joining year to restart numbering each year.");
    expect(parseSeriesDraft({ ...toSeriesDraft(series), digits: "3", nextNumber: "1000" }).errors.nextNumber).toBeTruthy();
    expect(parseSeriesDraft(toSeriesDraft(series)).input?.nextNumber).toBe(42);
  });
});

const chain: HrApprovalChainView = { kind: "REQUISITION", steps: [{ approver: "REPORTING_MANAGER", personId: null, condition: "ALWAYS", escalateAfterDays: 2, person: null }], fallback: null, configured: false, inUse: false, updatedAt: null };

describe("approval chains", () => {
  it("moves a step within the list only", () => {
    expect(moveStep([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(moveStep([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(moveStep([1, 2, 3], 2, 1)).toEqual([1, 2, 3]);
  });
  it("needs a fallback person, a person on a named step and 1 to 30 days", () => {
    const draft = toChainDraft(chain);
    expect(parseChainDraft(draft).problem).toBe("Choose who decides when a step finds nobody.");
    const withFallback = { ...draft, fallback: { id: "u1", name: "Anita Test" } };
    expect(parseChainDraft({ ...withFallback, steps: [{ ...draft.steps[0], approver: "PERSON" }] }).problem).toBe("Step 1: Choose a person for this step.");
    expect(parseChainDraft({ ...withFallback, steps: [{ ...draft.steps[0], days: "45" }] }).problem).toBe("Step 1: Enter 1 to 30 days.");
    expect(parseChainDraft(withFallback).input).toEqual({ steps: [{ approver: "REPORTING_MANAGER", personId: null, condition: "ALWAYS", escalateAfterDays: 2 }], fallbackId: "u1" });
  });
});

describe("settings sections and My approvals", () => {
  it("points HR settings links at Workspace settings, and AI in People at the AI tab", () => {
    expect(hrSettingsHref()).toBe("/app/settings?tab=people");
    expect(hrSettingsHref("chains")).toBe("/app/settings?tab=people&section=chains");
    expect(hrSettingsHref("ai")).toBe("/app/settings?tab=ai&section=capabilities&area=people");
  });

  it("lets each person call only the inboxes they may use", () => {
    expect(approverSources({ role: "TEAM_LEAD", permissions: [] })).toEqual({ timesheets: false, team: true, hr: false });
    expect(approverSources({ role: "HR", permissions: ["hr:approve", "hr:view"] }).hr).toBe(true);
    expect(approverSources({ role: "HR", permissions: ["hr:approve"] }).hr).toBe(false);
    expect(servesApprovals({ role: "EMPLOYEE", permissions: [] })).toBe(false);
    expect(servesApprovals(null)).toBe(false);
  });
  it("reads waiting time and counts the tabs", () => {
    const now = new Date("2027-01-10T12:00:00Z");
    expect(waitingLabel("2027-01-10T09:00:00Z", now)).toBe("Today");
    expect(waitingLabel("2027-01-08T09:00:00Z", now)).toBe("2 days");
    expect(waitingLabel(null, now)).toBe("-");
    expect(approvalFilterTabs([{ type: "leave", count: 2 }, { type: "hr", count: 1 }]).map((t) => [t.value, t.count])).toEqual([["all", 3], ["leave", 2], ["hr", 1]]);
  });
});
