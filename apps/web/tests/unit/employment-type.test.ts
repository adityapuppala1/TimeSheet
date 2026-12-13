/** 7.0.0 leave policies: a scope in words. */
import { describe, expect, it } from "vitest";
import { scopeSummary } from "../../src/lib/employment-type";

describe("scopeSummary", () => {
  it("reads empty as everyone, and names types and sites", () => {
    expect(scopeSummary([], [])).toBe("Everyone");
    expect(scopeSummary(["FULL_TIME", "CONTRACT"], undefined)).toBe("Full time, Contract");
    expect(scopeSummary([], ["a", "b"])).toBe("2 sites");
    expect(scopeSummary(["INTERN"], ["a"], (id) => (id === "a" ? "Bengaluru" : undefined))).toBe("Intern · Bengaluru");
  });
});

describe("gender scope (7.6: maternity, paternity)", () => {
  it("reads a stored list as words and as the editor's choice", async () => {
    const { genderScopeText, genderScopeValue } = await import("../../src/lib/employment-type");
    expect(genderScopeText([])).toBe("");
    expect(genderScopeText(["FEMALE"])).toBe("Women only");
    expect(genderScopeText(["MALE"])).toBe("Men only");
    expect(genderScopeText(["FEMALE", "OTHER"])).toBe("Women, Other");
    expect(genderScopeValue(undefined)).toBe("ALL");
    expect(genderScopeValue(["FEMALE"])).toBe("FEMALE");
    expect(genderScopeValue(["MALE"])).toBe("MALE");
    expect(genderScopeValue(["OTHER"])).toBe("CUSTOM");
    expect(genderScopeValue(["FEMALE", "MALE"])).toBe("CUSTOM");
  });
});
