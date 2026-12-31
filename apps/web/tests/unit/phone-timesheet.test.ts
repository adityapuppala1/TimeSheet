import { describe, expect, it } from "vitest";
import { dayTarget, projectSums, shortDays, standingHours, stripDays, type KnownDay } from "../../src/components/phone/timesheet/week";
import { groupByWeek, searchRows } from "../../src/components/phone/timesheet/history-rows";

const week = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"];
const row = (workDate: string, totalHours: number, status = "DRAFT", projectId = "a") => ({ id: workDate + status + totalHours, workDate: `${workDate}T00:00:00.000Z`, totalHours, status, projectId, project: { name: projectId.toUpperCase() } });
const worked = (status: string, hours: number | null, expected = 8): KnownDay => ({ status, work: { state: hours === null ? "NONE" : "MEASURED", workedMinutes: hours === null ? null : hours * 60, expectedMinutes: expected * 60 } });

describe("week sums", () => {
  it("leaves returned hours out, because they are logged again", () => {
    expect(standingHours([row("2026-12-28", 8, "REJECTED"), row("2026-12-28", 7.25, "SUBMITTED"), row("2026-12-28", 0.25)])).toBe(7.5);
  });
  it("sums per project and day, biggest first", () => {
    const sums = projectSums([row("2026-12-28", 2), row("2026-12-29", 3, "APPROVED", "b"), row("2026-12-28", 1.5, "DRAFT", "b"), row("2026-12-28", 9, "REJECTED")]);
    expect(sums.map((s) => [s.name, s.total])).toEqual([["B", 4.5], ["A", 2]]);
    expect(sums[0]!.byDay).toEqual({ "2026-12-29": 3, "2026-12-28": 1.5 });
  });
});

describe("which day is short", () => {
  it("measures against the time at work, else what was expected", () => {
    expect(dayTarget(worked("PRESENT", 8.5))).toEqual({ hours: 8.5, kind: "worked" });
    expect(dayTarget(worked("ABSENT", null))).toEqual({ hours: 8, kind: "expected" });
    expect(dayTarget({ status: "PRESENT" })).toBeNull();
    expect(dayTarget(undefined)).toBeNull();
  });
  it("counts only past working days", () => {
    const known: Record<string, KnownDay> = { "2026-12-28": worked("PRESENT", 8), "2026-12-29": { status: "ABSENT" }, "2026-12-30": { status: "HOLIDAY" }, "2026-12-31": worked("PRESENT", 8) };
    const short = shortDays(week, [row("2026-12-28", 6.5)], (d) => known[d], "2026-12-31");
    expect(short.map((s) => [s.day, s.short])).toEqual([["2026-12-28", 1.5], ["2026-12-29", null]]);
  });
  it("says nothing about days it knows nothing of", () => {
    expect(shortDays(week, [], () => undefined, "2027-01-03")).toEqual([]);
  });
});

describe("the days of the strip", () => {
  it("shows Monday to Friday, and a weekend day only with something on it", () => {
    expect(stripDays(week, [], () => undefined, week[0]!)).toHaveLength(5);
    expect(stripDays(week, [row("2027-01-02", 2)], () => undefined, week[0]!)).toContain("2027-01-02");
  });
});

describe("earlier weeks", () => {
  it("searches task, activity, notes and project", () => {
    const rows = [{ taskDescription: "<p>Fixed <b>checkout</b></p>", activityType: "Testing", notes: null, project: { name: "Shop" } }];
    expect(searchRows(rows, "CHECKOUT")).toHaveLength(1);
    expect(searchRows(rows, "shop")).toHaveLength(1);
    expect(searchRows(rows, "<b>")).toHaveLength(0);
  });
  it("groups by week, newest first", () => {
    const groups = groupByWeek([{ workDate: "2026-12-22" }, { workDate: "2026-12-29" }, { workDate: "2026-12-31" }], (r) => (r.workDate >= "2026-12-28" ? "2026-12-28" : "2026-12-21"));
    expect(groups.map((g) => g.key)).toEqual(["2026-12-28", "2026-12-21"]);
    expect(groups[0]!.rows.map((r) => r.workDate)).toEqual(["2026-12-31", "2026-12-29"]);
  });
});
