import { describe, expect, it } from "vitest";
import type { PersonFacts } from "../../src/services/attendance-analytics.service.js";
import { breakdownBy, buildTeamOverview, dailyBars, metaFromUsers } from "../../src/services/attendance-team-overview.service.js";

const opts = { latenessEnabled: true, expectedStartMinute: 600, workingDaysPerWeek: 5, minGroupSize: 3 };
const day = (date: string, status: string, punchMinute: number | null = null, weekday = 1) =>
  ({ date, weekday, status, isWorkingDay: !["WEEKEND", "HOLIDAY"].includes(status), closed: true, punchMinute, source: null, face: null, hoursLogged: 0, hasTimesheet: false, reasonCode: null }) as PersonFacts["days"][number];
const person = (userId: string, days: PersonFacts["days"]): PersonFacts => ({ userId, name: userId, managerId: null, weeklyCapacityHours: 40, days });

const team = [
  person("a", [day("2026-12-07", "PRESENT", 590), day("2026-12-08", "ABSENT"), day("2026-12-12", "WEEKEND", null, 6)]),
  person("b", [day("2026-12-07", "PRESENT", 640), day("2026-12-08", "LEAVE"), day("2026-12-12", "WEEKEND", null, 6)]),
  person("c", [day("2026-12-07", "PRESENT", 600), day("2026-12-08", "PRESENT", 700), day("2026-12-12", "WEEKEND", null, 6)])
];
const meta = metaFromUsers([
  { id: "a", department: "Eng", designation: "Dev" },
  { id: "b", department: "Eng" },
  { id: "c", department: null, manager: { id: "m", name: "Max" } }
]);

describe("team overview", () => {
  it("pools totals: attendance, on time, late, leave, average punch-in", () => {
    const t = buildTeamOverview(team, meta, opts).totals!;
    expect(t).toMatchObject({ people: 3, presentDays: 4, absentDays: 1, leaveDays: 1, lateDays: 2 });
    expect(t.presenceRate).toBe(0.8);
    expect(t.onTimeRate).toBe(0.5); // 590 and 600 of four punch-ins
    expect(t.averagePunchMinute).toBe(Math.round((590 + 640 + 600 + 700) / 4));
  });

  it("has no late figures while lateness is off", () => {
    const t = buildTeamOverview(team, meta, { ...opts, latenessEnabled: false }).totals!;
    expect(t.lateDays).toBeNull();
    expect(t.onTimeRate).toBeNull();
  });

  it("suppresses pooled figures below the minimum group size but keeps per-person rows", () => {
    const o = buildTeamOverview(team.slice(0, 2), meta, opts);
    expect(o.totals).toBeNull();
    expect(o.daily).toBeNull();
    expect(o.people).toHaveLength(2);
    expect(o.people[0]).toMatchObject({ userId: "a", designation: "Dev", department: "Eng", lateDays: 0 });
  });

  it("builds a per-day stack and marks weekends", () => {
    const bars = dailyBars(team, opts);
    expect(bars.find((b) => b.date === "2026-12-07")).toMatchObject({ present: 2, late: 1, absent: 0, kind: "WORKING" });
    expect(bars.find((b) => b.date === "2026-12-08")).toMatchObject({ present: 0, late: 1, leave: 1, absent: 1 });
    expect(bars.find((b) => b.date === "2026-12-12")?.kind).toBe("WEEKEND");
  });

  it("splits absent into explained and unexplained from the same day fact: absent === absentExplained + unexplained, always", () => {
    const withUn = [
      person("a", [{ ...day("2026-12-08", "ABSENT"), unexplained: true }, day("2026-12-09", "ABSENT")]),
      person("b", [{ ...day("2026-12-08", "ABSENT"), reasonCode: "SICK" }, { ...day("2026-12-09", "ABSENT"), unexplained: true }]),
      person("c", [day("2026-12-08", "PRESENT", 590), { ...day("2026-12-09", "ABSENT"), unexplained: true }])
    ];
    const bars = dailyBars(withUn, opts);
    expect(bars.find((b) => b.date === "2026-12-08")).toMatchObject({ absent: 2, absentExplained: 1, unexplained: 1 });
    expect(bars.find((b) => b.date === "2026-12-09")).toMatchObject({ absent: 3, absentExplained: 1, unexplained: 2 });
    for (const b of bars) {
      expect(b.absent).toBe(b.absentExplained + b.unexplained);
      expect(b.unexplained).toBeLessThanOrEqual(b.absent);
    }
    // Only an ABSENT day can be unexplained: a stray flag on any other status never lands in a bar.
    const stray = dailyBars([person("a", [{ ...day("2026-12-08", "PRESENT", 590), unexplained: true }]), person("b", [day("2026-12-08", "PRESENT", 590)]), person("c", [day("2026-12-08", "PRESENT", 590)])], opts);
    expect(stray[0]).toMatchObject({ absent: 0, absentExplained: 0, unexplained: 0 });
  });

  it("groups by department with the filter value the Team filter expects, and hides small groups", () => {
    const rows = breakdownBy("department", team, meta, { ...opts, minGroupSize: 2 });
    expect(rows[0]).toMatchObject({ label: "Eng", filterValue: "Eng", people: 2, suppressed: false });
    expect(rows[1]).toMatchObject({ label: "No department", filterValue: "__none__", suppressed: true, presenceRate: null });
    expect(breakdownBy("manager", team, meta, { ...opts, minGroupSize: 1 }).find((r) => r.label === "Max")?.filterValue).toBe("m");
  });
});
