import { describe, expect, it } from "vitest";
import { byDay, markOf } from "../../src/components/phone/inbox/group";

describe("the phone inbox", () => {
  it("groups by today, yesterday and earlier, keeping the order", () => {
    const now = new Date(2026, 11, 31, 9, 0);
    const at = (day: number, hour = 8) => ({ createdAt: new Date(2026, 11, day, hour).toISOString(), day });
    const groups = byDay([at(31, 8), at(31, 0), at(30, 23), at(29), at(1)], now);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.day)])).toEqual([["Today", [31, 31]], ["Yesterday", [30]], ["Earlier", [29, 1]]]);
  });
  it("leaves out an empty group", () => {
    expect(byDay([], new Date())).toEqual([]);
  });
  it("has a mark for every kind, known or not", () => {
    expect(markOf("timesheet.rejected").tone).toBe("warn");
    expect(markOf("something.new").tone).toBe("info");
    expect(markOf(null).tone).toBe("info");
  });
});
