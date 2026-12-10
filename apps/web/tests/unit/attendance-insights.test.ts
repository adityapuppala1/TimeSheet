import { describe, expect, it } from "vitest";
import {
  attentionRows,
  deltaOf,
  periodLabel,
  previousRange,
  sortBreakdown,
  summarySentence,
  trendPoints,
  trendSummary,
  unexplainedTotals,
  withUnexplained,
  type BreakdownView
} from "../../src/lib/attendance-insights";
import type { AnalyticsPersonRow, TeamPersonOverview, TeamUnexplained } from "../../src/services/attendance-api";

const person = (userId: string, over: Partial<TeamPersonOverview> = {}): TeamPersonOverview => ({
  userId, avatarUrl: null, designation: null, department: null, managerId: null, siteId: null, lateDays: 0, leaveDays: 0, ...over
});
const row = (userId: string, name: string): AnalyticsPersonRow => ({ userId, name, presenceRate: 1, medianPunchMinute: null, driftMinutesPerWeek: null, drifting: false, absentDays: 0 });
const un = (id: string, name: string, days: string[]): TeamUnexplained["items"][number] => ({ user: { id, name, avatarUrl: null }, days });

describe("periods", () => {
  it("finds the period of equal length right before", () => {
    expect(previousRange("2026-12-01", "2026-12-10")).toEqual({ from: "2026-11-21", to: "2026-11-30" });
    expect(previousRange("2026-12-10", "2026-12-10")).toEqual({ from: "2026-12-09", to: "2026-12-09" });
  });
  it("words a range", () => {
    expect(periodLabel("2026-12-01", "2026-12-10")).toBe("1–10 Dec");
    expect(periodLabel("2026-11-28", "2026-12-10")).toBe("28 Nov – 10 Dec");
    expect(periodLabel("2026-12-10", "2026-12-10")).toBe("10 Dec");
    expect(periodLabel("2026-12-28", "2027-01-06")).toContain("2027");
  });
});

describe("deltaOf", () => {
  it("is null when either side is missing, so nothing is faked", () => {
    expect(deltaOf(null, 0.8, "points")).toBeNull();
    expect(deltaOf(0.8, undefined, "points")).toBeNull();
  });
  it("reports points, minutes and days with a sign", () => {
    expect(deltaOf(0.82, 0.8, "points")).toMatchObject({ diff: 2, direction: "up", text: "+2 pts" });
    expect(deltaOf(540, 555, "minutes")).toMatchObject({ direction: "down", text: "−15 min" });
    expect(deltaOf(3, 2, "days")?.text).toBe("+1 day");
    expect(deltaOf(0.8, 0.8, "points")?.direction).toBe("flat");
  });
});

describe("attentionRows", () => {
  it("ranks by unexplained days, then late days, then name, and adds repeat-late people", () => {
    const items = [un("a", "Asha", ["2026-12-01"]), un("b", "Ben", ["2026-12-01", "2026-12-02", "2026-12-03"])];
    const overview = [person("a", { lateDays: 1 }), person("b", { designation: "Dev", department: "Eng" }), person("c", { lateDays: 4 }), person("d", { lateDays: 2 })];
    const out = attentionRows(items, overview, [row("c", "Cara"), row("d", "Dan")]);
    expect(out.map((r) => r.name)).toEqual(["Ben", "Asha", "Cara"]);
    expect(out[0].subtitle).toBe("Dev · Eng");
    expect(out[0].unexplainedDates[0]).toBe("2026-12-03");
  });
  it("is empty when nobody needs a look", () => {
    expect(attentionRows([], [person("a")], [row("a", "A")])).toEqual([]);
  });
  it("ignores late days when lateness is off (null)", () => {
    expect(attentionRows([], [person("a", { lateDays: null })], [row("a", "A")])).toEqual([]);
  });
});

describe("summarySentence", () => {
  it("reads as one plain sentence", () => {
    expect(summarySentence({ people: 27, from: "2026-12-01", to: "2026-12-10", presenceRate: 0.82, needAttention: 3 })).toBe("27 people · 1–10 Dec · 82% attendance, 3 people need a look");
    expect(summarySentence({ people: 1, from: "2026-12-01", to: "2026-12-10", presenceRate: null, needAttention: 0 })).toBe("1 person · 1–10 Dec · attendance not available, nobody needs a look");
  });
});

describe("trend", () => {
  const daily = [
    { date: "2026-12-04", weekday: 5, kind: "WORKING" as const, present: 8, late: 1, leave: 1, absent: 3, absentExplained: 1, unexplained: 2, pending: 0 },
    { date: "2026-12-05", weekday: 6, kind: "WEEKEND" as const, present: 0, late: 0, leave: 0, absent: 0, absentExplained: 0, unexplained: 0, pending: 0 }
  ];
  it("takes the server's split as it is, with no client subtraction", () => {
    const pts = trendPoints(daily);
    expect(pts[0]).toMatchObject({ absent: 1, unexplained: 2 });
    expect(pts[1]).toMatchObject({ absent: 0, unexplained: 0, kind: "WEEKEND" });
  });
  it("summarises in words and skips non-working days", () => {
    const text = trendSummary(trendPoints(daily));
    expect(text).toContain("1 working days");
    expect(text).toContain("8 present");
    expect(trendSummary([])).toBe("No working days in this period.");
  });
});

describe("breakdown", () => {
  const base = { people: 5, suppressed: false, presenceRate: 0.9, lateDays: 1, absentDays: 1, leaveDays: 0 };
  const rows: BreakdownView[] = [
    { ...base, filterValue: "Eng", label: "Eng", unexplained: 4 },
    { ...base, filterValue: "Ops", label: "Ops", presenceRate: 0.7, unexplained: 1 },
    { ...base, filterValue: "Solo", label: "Solo", people: 1, suppressed: true, presenceRate: null, lateDays: null, absentDays: null, leaveDays: null, unexplained: null }
  ];
  it("sorts and keeps hidden groups last in both directions", () => {
    expect(sortBreakdown(rows, "presenceRate", "asc").map((r) => r.label)).toEqual(["Ops", "Eng", "Solo"]);
    expect(sortBreakdown(rows, "presenceRate", "desc").map((r) => r.label)).toEqual(["Eng", "Ops", "Solo"]);
    expect(sortBreakdown(rows, "label", "desc")[0].label).toBe("Solo");
  });
  it("joins unexplained days onto groups by the person's own org facts", () => {
    const people = [person("a", { department: "Eng" }), person("b", { department: "eng" }), person("c", { department: null })];
    const items = [un("a", "A", ["x", "y"]), un("b", "B", ["z"]), un("c", "C", ["w"])];
    const out = withUnexplained("department", [
      { ...base, filterValue: "Eng", label: "Eng" },
      { ...base, filterValue: "__none__", label: "No department" },
      { ...base, filterValue: "Hidden", label: "Hidden", suppressed: true }
    ], items, people);
    expect(out.map((r) => r.unexplained)).toEqual([3, 1, null]);
    expect(unexplainedTotals(items)).toEqual({ days: 4, people: 3 });
  });
});
