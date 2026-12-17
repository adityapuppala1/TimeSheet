import { describe, expect, it } from "vitest";
import { atRiskHeader, hasNoData, isTooLate, nameMatches, peopleHeader, peopleTotals, sortRows, tooLateCount, tooLateNote } from "../../src/lib/insight-tables";

describe("insight tables", () => {
  it("matches names case-insensitively", () => {
    expect(nameMatches("Asha Rao", " ASHA ")).toBe(true);
    expect(nameMatches("Asha Rao", "")).toBe(true);
    expect(nameMatches("Asha Rao", "zed")).toBe(false);
  });

  it("sorts with nulls last in both directions and stays stable", () => {
    const rows = [
      { n: "a", v: null },
      { n: "b", v: 2 },
      { n: "c", v: 1 },
      { n: "d", v: null }
    ];
    expect(sortRows(rows, (r) => r.v, "asc").map((r) => r.n)).toEqual(["c", "b", "a", "d"]);
    expect(sortRows(rows, (r) => r.v, "desc").map((r) => r.n)).toEqual(["b", "c", "a", "d"]);
    expect(sortRows([{ n: "bob" }, { n: "Al" }], (r) => r.n, "asc").map((r) => r.n)).toEqual(["Al", "bob"]);
  });

  it("counts people and builds the header", () => {
    const people = [
      { presenceRate: null, medianPunchMinute: null, drifting: false },
      { presenceRate: 0.9, medianPunchMinute: 540, drifting: true },
      { presenceRate: 0, medianPunchMinute: null, drifting: false }
    ];
    expect(hasNoData(people[0])).toBe(true);
    expect(hasNoData(people[2])).toBe(false);
    const t = peopleTotals(people);
    expect(t).toEqual({ total: 3, drifting: 1, noData: 1 });
    expect(peopleHeader(t)).toBe("3 people · 1 drifting later · 1 without data");
    expect(peopleHeader({ total: 1, drifting: 0, noData: 0 })).toBe("1 person");
  });

  it("flags too-late rows", () => {
    expect(isTooLate({ lastDayToStart: "2026-01-01", totalLapse: 2 }, "2026-02-01")).toBe(true);
    expect(isTooLate({ lastDayToStart: "2026-03-01", totalLapse: 2 }, "2026-02-01")).toBe(false);
    expect(isTooLate({ lastDayToStart: null, totalLapse: 2 }, "2026-02-01")).toBe(true);
    expect(isTooLate({ lastDayToStart: null, totalLapse: 0 }, "2026-02-01")).toBe(false);
    const rows = [
      { lastDayToStart: "2026-01-01", totalLapse: 1 },
      { lastDayToStart: "2026-09-01", totalLapse: 1 },
      { lastDayToStart: null, totalLapse: 3 }
    ];
    expect(tooLateCount(rows, "2026-02-01")).toBe(2);
    expect(tooLateNote(2)).toBe("For 2 people there are fewer working days left than days that will lapse.");
    expect(tooLateNote(1)).toContain("For 1 person");
  });

  it("builds the at-risk header", () => {
    expect(atRiskHeader([{ totalLapse: 2 }, { totalLapse: 3 }], (n) => `${n} days`)).toBe("2 people at risk · 5 days would lapse");
  });
});
