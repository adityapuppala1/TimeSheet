import { describe, expect, it } from "vitest";
import { averageMinute, barSpan, collapseSignIns, filterTimeline, groupCounts, groupOfKind, minuteText } from "../../src/lib/attendance-person";

const at = (h: number, m = 0, day = 16) => new Date(2026, 10, day, h, m).toISOString();
const NOW = new Date(2026, 10, 20, 12, 0);

describe("barSpan", () => {
  it("places a punch on the 06:00-22:00 axis", () => {
    const s = barSpan(at(9), at(17), NOW);
    expect(s.left).toBeCloseTo(18.75, 1); // 3h of 16h
    expect(s.width).toBeCloseTo(50, 1); // 8h of 16h
    expect(s.open).toBe(false);
  });
  it("pins an early punch to the axis start and a late punch-out to the end", () => {
    const s = barSpan(at(4), at(23, 30), NOW);
    expect(s.left).toBe(0);
    expect(s.width).toBe(100);
  });
  it("a past day with no punch-out is open and runs to the axis end", () => {
    const s = barSpan(at(9), null, NOW);
    expect(s.open).toBe(true);
    expect(s.left + s.width).toBeCloseTo(100, 5);
  });
  it("today with no punch-out runs to now", () => {
    const s = barSpan(at(9, 0, 20), null, NOW);
    expect(s.open).toBe(true);
    expect(s.width).toBeCloseTo((3 / 16) * 100, 1);
  });
  it("never draws an invisible bar", () => {
    expect(barSpan(at(9), at(9), NOW).width).toBeGreaterThanOrEqual(1.5);
  });
});

describe("averageMinute / minuteText", () => {
  it("averages and formats", () => {
    expect(averageMinute([540, 600])).toBe(570);
    expect(averageMinute([])).toBeNull();
    expect(minuteText(570)).toBe("09:30");
    expect(minuteText(null)).toBe("–");
  });
});

describe("timeline filters", () => {
  const events = [{ kind: "PUNCH_IN" }, { kind: "LOGIN" }, { kind: "TIMESHEET_SUBMITTED" }, { kind: "TIMESHEET_UPDATED" }, { kind: "REMINDER_EMAIL" }, { kind: "LEAVE" }, { kind: "MISSED_REASON" }];
  it("groups every kind, unknown kinds fall into the last chip", () => {
    expect(groupOfKind("PUNCH_IN")).toBe("PUNCHES");
    expect(groupOfKind("SOMETHING_NEW")).toBe("OTHER");
  });
  it("filters and counts", () => {
    expect(filterTimeline(events, "TIMESHEETS")).toHaveLength(2);
    expect(filterTimeline(events, "ALL")).toHaveLength(7);
    expect(groupCounts(events)).toEqual({ ALL: 7, PUNCHES: 1, SIGNINS: 1, TIMESHEETS: 2, REMINDERS: 1, OTHER: 2 });
  });
});

describe("collapseSignIns", () => {
  const ev = (kind: string, h: number, m = 0, detail: string | null = "Password") => ({ at: at(h, m), kind, label: kind, detail });
  it("folds a burst of consecutive sign-ins into one row", () => {
    const rows = collapseSignIns([ev("LOGIN", 10, 38), ev("LOGIN", 10, 40), ev("LOGIN", 10, 47)]);
    expect(rows).toHaveLength(1);
    expect(rows[0].events).toHaveLength(3);
  });
  it("a punch between sign-ins splits them", () => {
    const rows = collapseSignIns([ev("LOGIN", 9), ev("PUNCH_IN", 10), ev("LOGIN", 11), ev("LOGIN", 12)]);
    expect(rows.map((r) => r.events.length)).toEqual([1, 1, 2]);
  });
  it("keeps different sign-in methods apart and never folds other kinds", () => {
    const rows = collapseSignIns([ev("LOGIN", 9, 0, "Password"), ev("LOGIN", 9, 5, "SSO"), ev("PUNCH_IN", 9, 6), ev("PUNCH_IN", 9, 7)]);
    expect(rows.map((r) => r.events.length)).toEqual([1, 1, 1, 1]);
  });
  it("is empty for no events", () => expect(collapseSignIns([])).toEqual([]));
});
