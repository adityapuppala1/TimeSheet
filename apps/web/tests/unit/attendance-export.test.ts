import { describe, expect, it } from "vitest";
import { teamAttendanceCsv } from "../../src/lib/attendance-export";
import type { Cell, PersonRollup } from "../../src/lib/attendance-rollup";

const cell = (kind: Cell["kind"]) => ({ kind, hours: null, punchInAt: null, punchOutAt: null, leaveCode: null, holidayName: null }) as Cell;

describe("teamAttendanceCsv", () => {
  it("writes a header, per-person % and a status per day", () => {
    const csv = teamAttendanceCsv(
      ["2026-12-07", "2026-12-08"],
      [{ id: "a", name: "Ann", org: { department: "Sales", manager: { name: "Max" }, site: { name: "Pune" } } }],
      new Map([["a", [cell("PRESENT"), cell("LEAVE")]]]),
      new Map([["a", { pct: 100, present: 1, late: 0, absent: 0, leaveDays: 1, hours: 8, elapsed: 1 } as PersonRollup]])
    );
    expect(csv.split("\r\n")[0]).toBe("Name,Department,Manager,Site,Attendance %,Present,Late,Absent,Leave days,Hours,2026-12-07,2026-12-08");
    expect(csv.split("\r\n")[1]).toBe("Ann,Sales,Max,Pune,100,1,0,0,1,8,Present,On leave");
  });
  it("neutralises formulas and quotes", () => {
    const csv = teamAttendanceCsv(["2026-12-07"], [{ id: "a", name: '=HYPERLINK("x"),Bob' }], new Map(), new Map());
    expect(csv.split("\r\n")[1]).toMatch(/^"'=HYPERLINK\(""x""\),Bob",/);
    expect(csv.split("\r\n")[1]).toMatch(/No data$/);
  });
});
