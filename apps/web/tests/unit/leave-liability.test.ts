import { describe, expect, it } from "vitest";
import {
  carryRuleText,
  figureText,
  groupRows,
  isDateKey,
  lapseLine,
  lastDayText,
  liabilityFilename,
  monthBars,
  monthText,
  shortDate,
  suppressedText,
  totalsLine
} from "../../src/lib/leave-liability";

describe("leave liability wording", () => {
  it("formats dates and months without a timezone shift", () => {
    expect(shortDate("2026-12-31")).toBe("31 Dec 2026");
    expect(shortDate("2027-03-31")).toBe("31 Mar 2027");
    expect(monthText("2026-01")).toBe("Jan 2026");
  });

  it("describes the carry-forward rule", () => {
    expect(carryRuleText({ kind: "CAP", max: 5 })).toBe("Up to 5 days carry forward");
    expect(carryRuleText({ kind: "CAP", max: 1 })).toBe("Up to 1 day carry forward");
    expect(carryRuleText({ kind: "NONE" })).toBe("Nothing carries forward");
  });

  it("writes the employee line for carry and lapse, lapse only, carry only, nothing and debt", () => {
    const end = "2026-12-31";
    expect(lapseLine({ carryForward: 5, lapse: 7, debt: false, projectedYearEnd: 12 }, end)).toBe("By 31 Dec 2026: 5 days will carry forward, 7 days will lapse if not used.");
    expect(lapseLine({ carryForward: 0, lapse: 2.5, debt: false, projectedYearEnd: 2.5 }, end)).toBe("By 31 Dec 2026: 2.5 days will lapse if not used. Nothing carries forward.");
    expect(lapseLine({ carryForward: 3, lapse: 0, debt: false, projectedYearEnd: 3 }, end)).toBe("By 31 Dec 2026: 3 days will carry forward. Nothing will lapse.");
    expect(lapseLine({ carryForward: 0, lapse: 0, debt: false, projectedYearEnd: 0 }, end)).toBeNull();
    expect(lapseLine({ carryForward: -1.5, lapse: 0, debt: true, projectedYearEnd: -1.5 }, end)).toBe("By 31 Dec 2026: 1.5 days owed will carry into next year.");
  });

  it("says the last day to start leave, or that it has passed", () => {
    expect(lastDayText(null, "2026-12-01")).toBeNull();
    expect(lastDayText("2026-12-15", "2026-12-01")).toBe("Start leave by 15 Dec 2026 to use them all.");
    expect(lastDayText("2026-11-20", "2026-12-01")).toBe("There are fewer working days left than days that will lapse.");
  });

  it("hides suppressed figures and keeps real zeros", () => {
    expect(figureText(4, true)).toBe("—");
    expect(figureText(undefined, false)).toBe("—");
    expect(figureText(0, false)).toBe("0");
    expect(figureText(2.345, false)).toBe("2.35");
    expect(suppressedText(5)).toContain("fewer than 5 people");
  });

  it("orders groups by lapse with the hidden ones last", () => {
    const rows = groupRows([
      { key: "a", label: "Alpha", suppressed: true },
      { key: "b", label: "Beta", suppressed: false, lapse: 2 },
      { key: "c", label: "Gamma", suppressed: false, lapse: 9 },
      { key: "d", label: "Delta", suppressed: false, lapse: 2 }
    ]);
    expect(rows.map((r) => r.key)).toEqual(["c", "b", "d", "a"]);
  });

  it("sums up the totals in one sentence", () => {
    expect(totalsLine({ people: 12, balance: 80, projectedYearEnd: 95, carryForward: 40, lapse: 15.5 })).toBe(
      "12 people hold 80 days of paid leave today; by the year end 40 days would carry forward and 15.5 days would lapse."
    );
  });

  it("scales the month bars against the largest month and never below zero", () => {
    const bars = monthBars([
      { month: "2026-10", accrued: 10, available: 5, wouldLapse: 0 },
      { month: "2026-11", accrued: 11, available: 10, wouldLapse: 5 },
      { month: "2026-12", accrued: 12, available: -2, wouldLapse: 0 }
    ]);
    expect(bars.map((b) => [b.pct, b.lapsePct])).toEqual([
      [50, 0],
      [100, 50],
      [0, 0]
    ]);
    expect(monthBars([])).toEqual([]);
  });

  it("names the export file and checks date keys", () => {
    expect(liabilityFilename(null, false)).toBe("leave-liability-today.csv");
    expect(liabilityFilename("2026-12-31", true)).toBe("leave-liability-2026-12-31-filtered.csv");
    expect(isDateKey("2026-12-31")).toBe(true);
    expect(isDateKey("2026-12")).toBe(false);
    expect(isDateKey("2026-13-45")).toBe(false);
  });
});
