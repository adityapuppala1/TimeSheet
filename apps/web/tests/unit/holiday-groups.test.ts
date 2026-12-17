import { describe, expect, it } from "vitest";
import { calendarAssignmentLine, groupHolidaysByMonth, holidayDateLabel, holidayMonthLabel, holidaySummary } from "../../src/lib/holiday-groups";

const h = (date: string, isOptional = false) => ({ date, isOptional, name: date });

describe("holiday groups", () => {
  it("formats day keys without a timezone shift", () => {
    expect(holidayDateLabel("2026-01-01")).toBe("Thu 1 Jan");
    expect(holidayDateLabel("2026-12-31T00:00:00.000Z")).toBe("Thu 31 Dec");
    expect(holidayMonthLabel("2026-01-01")).toBe("January 2026");
  });

  it("sorts and groups by month, keeping years apart", () => {
    const groups = groupHolidaysByMonth([h("2026-03-04"), h("2025-03-01"), h("2026-01-01"), h("2026-01-26")]);
    expect(groups.map((g) => g.key)).toEqual(["2025-03", "2026-01", "2026-03"]);
    expect(groups[1].items.map((i) => i.date)).toEqual(["2026-01-01", "2026-01-26"]);
    expect(groupHolidaysByMonth([])).toEqual([]);
  });

  it("summarises public and optional counts", () => {
    const list = [h("2026-01-01"), h("2026-01-26"), h("2026-02-01", true), h("2026-03-01", true)];
    expect(holidaySummary(list, 2)).toBe("2 public holidays · 2 optional (any 2 a year)");
    expect(holidaySummary(list)).toBe("2 public holidays · 2 optional");
    expect(holidaySummary([h("2026-01-01")])).toBe("1 public holiday");
    expect(holidaySummary([])).toBe("No holidays yet");
  });

  it("words the assignment line", () => {
    expect(calendarAssignmentLine(true, 0)).toBe("Default: applies to everyone without another calendar");
    expect(calendarAssignmentLine(true, 3)).toBe("Default: applies to everyone without another calendar · 3 assigned directly");
    expect(calendarAssignmentLine(false, 1)).toBe("1 person assigned");
    expect(calendarAssignmentLine(false, 0)).toBe("0 people assigned");
  });
});
