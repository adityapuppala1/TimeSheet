/** The OpenUI catalogue reaches the Ask AI prompt only when the workspace flag is on. */
import { describe, expect, it } from "vitest";
import { buildOpenUiCataloguePrompt, openUiPromptBlock } from "../../src/services/ai-openui.service.js";

describe("openUiPromptBlock", () => {
  it("is empty unless the flag is exactly true", () => {
    expect(openUiPromptBlock({ openUiEnabled: false })).toBe("");
    expect(openUiPromptBlock({ openUiEnabled: null })).toBe("");
    expect(openUiPromptBlock({})).toBe("");
  });

  it("returns the catalogue when enabled", () => {
    const block = openUiPromptBlock({ openUiEnabled: true });
    expect(block).toBe(buildOpenUiCataloguePrompt());
    for (const name of ["Stack", "Kpi", "BarChart", "LineChart", "DataTable", "Callout", "ActionBar"]) {
      expect(block).toContain(name + "(");
    }
  });

  it("leaves approval widgets out unless a tool returns typed timesheet/leave ids", () => {
    const trimmed = openUiPromptBlock({ openUiEnabled: true });
    for (const absent of ["ApprovalCard(", "FormField(", '"approve"', '"reject"', '"submit_form"', '"submit_timesheet"', "approve, reject and submit_timesheet"]) {
      expect(trimmed).not.toContain(absent);
    }
    expect(trimmed).toContain('"open_ticket"');
    // The hook round B's my_approvals tool flips.
    const full = openUiPromptBlock({ openUiEnabled: true }, { approvals: true });
    for (const present of ["ApprovalCard(", "FormField(", '"approve"', "approve, reject and submit_timesheet"]) {
      expect(full).toContain(present);
    }
    expect(trimmed.length).toBeLessThan(full.length);
  });

  it("tells the model to use only numbers from tool results", () => {
    expect(buildOpenUiCataloguePrompt()).toMatch(/comes from a tool result/);
  });
});
