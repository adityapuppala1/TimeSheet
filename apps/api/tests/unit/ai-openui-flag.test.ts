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
    for (const name of ["Stack", "Kpi", "BarChart", "LineChart", "DataTable", "Callout", "ActionBar", "ApprovalCard", "FormField"]) {
      expect(block).toContain(name + "(");
    }
  });

  it("tells the model to use only numbers from tool results", () => {
    expect(buildOpenUiCataloguePrompt()).toMatch(/comes from a tool result/);
  });
});
