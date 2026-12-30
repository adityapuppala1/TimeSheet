import { describe, expect, it } from "vitest";
import { employmentsOf, isFromBefore, sharesDay } from "../../src/services/hr-salary/employments.js";

describe("which employment something belongs to", () => {
  it("asks by the day, also inside one month", () => {
    expect(isFromBefore("2026-05", null, "2026-06-25")).toBe(true);
    expect(isFromBefore("2026-06", "2026-06-10", "2026-06-25")).toBe(true);
    // Paid after leaving, in the month they came back.
    expect(isFromBefore("2026-07", "2026-06-17", "2026-07-20")).toBe(true);
    expect(isFromBefore("2026-06", null, "2026-06-25")).toBe(false);
    expect(isFromBefore("2026-06", "2026-06-28", "2026-06-25")).toBe(false);
    expect(isFromBefore("2026-07", null, "2026-06-25")).toBe(false);
  });
  it("gives each last day the joining day of its own employment, or says that it isn't known", () => {
    expect(employmentsOf(["2020-01-01", "2020-01-01", "2026-06-08"], ["2026-07-20", "2026-04-17", "2026-04-17"])).toEqual([{ from: "2020-01-01", to: "2026-04-17" }, { from: "2026-06-08", to: "2026-07-20" }]);
    expect(employmentsOf(["2020-01-01"], ["2026-04-17", "2026-07-20"])).toEqual([{ from: "2020-01-01", to: "2026-04-17" }, { from: null, to: "2026-07-20" }]);
    expect(employmentsOf([], [])).toEqual([]);
  });
  it("finds days in both, and of an employment without a first day only what is certain", () => {
    const e = { from: "2026-04-10", to: "2026-06-17" };
    expect(sharesDay({ from: "2026-06-18", to: "2026-08-08" }, e)).toBe(false);
    expect(sharesDay({ from: "2026-04-01", to: "2026-04-09" }, e)).toBe(false);
    expect(sharesDay({ from: "2026-06-17", to: "2026-08-08" }, e)).toBe(true);
    expect(sharesDay({ from: "2026-04-01", to: "2026-04-10" }, e)).toBe(true);
    expect(sharesDay({ from: "2026-04-01", to: "2026-05-31" }, { from: null, to: "2026-06-17" })).toBe(false);
    expect(sharesDay({ from: "2026-04-01", to: "2026-06-30" }, { from: null, to: "2026-06-17" })).toBe(true);
  });
});
