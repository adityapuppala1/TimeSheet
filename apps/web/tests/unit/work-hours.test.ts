/**
 * Worked hours from punches on the web (7.x): the wording helpers, the Insights joins that read the
 * server's figures, the CSV columns, and the per-day `late` verdict the server now sends.
 */
import { describe, expect, it } from "vitest";
import { csvHours, workDayText, workMarker, workTotalsText, REPEATED_SHORT_DAYS } from "../../src/lib/work-hours";
import { attentionRows, deltaOf, sortBreakdown, type BreakdownView } from "../../src/lib/attendance-insights";
import { teamAttendanceCsv } from "../../src/lib/attendance-export";
import { cellFor } from "../../src/lib/attendance-rollup";
import { settingsSummary, valueText } from "../../src/lib/attendance-settings-model";
import type { AnalyticsPersonRow, AttendanceSettings, TeamPersonOverview, WorkDay, WorkTotals } from "../../src/services/attendance-api";

const day = (over: Partial<WorkDay>): WorkDay => ({ state: "MEASURED", workedMinutes: 480, expectedMinutes: 480, overtimeMinutes: 0, shortMinutes: 0, dayOffMinutes: 0, ...over });
const totals = (over: Partial<WorkTotals> = {}): WorkTotals => ({
  workedMinutes: 0, expectedMinutes: 0, overtimeMinutes: 0, shortMinutes: 0, dayOffMinutes: 0, measuredDays: 0, overtimeDays: 0, shortDays: 0, estimateDays: 0, openDays: 0, ...over
});

describe("work-hours wording", () => {
  it("says nothing for an open day or a day with no punch", () => {
    expect(workDayText(day({ state: "OPEN", workedMinutes: null }))).toBeNull();
    expect(workDayText(undefined)).toBeNull();
    expect(workMarker(day({ state: "NONE", workedMinutes: null }))).toBeNull();
  });
  it("words overtime, short, day off and estimates", () => {
    expect(workDayText(day({ workedMinutes: 545, overtimeMinutes: 65 }))).toContain("overtime");
    expect(workDayText(day({ workedMinutes: 370, shortMinutes: 110 }))).toContain("short");
    expect(workDayText(day({ state: "DAY_OFF", workedMinutes: 180, expectedMinutes: 0, dayOffMinutes: 180 }))).toContain("on a day off");
    expect(workDayText(day({ state: "ESTIMATE" }))).toContain("estimate");
    expect(workMarker(day({ overtimeMinutes: 65 }))?.tone).toBe("overtime");
    expect(workMarker(day({ shortMinutes: 45 }))?.tone).toBe("short");
    expect(workMarker(day({ state: "DAY_OFF", dayOffMinutes: 180 }))?.tone).toBe("dayoff");
    expect(workMarker(day({ state: "ESTIMATE" }))?.tone).toBe("estimate");
    // On the expected hours (inside both thresholds): no marker at all.
    expect(workMarker(day({}))).toBeNull();
  });
  it("totals text mentions only what is there", () => {
    expect(workTotalsText(totals({ workedMinutes: 2400, expectedMinutes: 2400 }))).not.toContain("overtime");
    const t = workTotalsText(totals({ workedMinutes: 2500, expectedMinutes: 2400, overtimeMinutes: 100, shortDays: 1, estimateDays: 2 }));
    expect(t).toContain("overtime");
    expect(t).toContain("1 short day");
    expect(t).toContain("2 estimates not counted");
  });
  it("csvHours gives hours with one decimal, blank when absent", () => {
    expect(csvHours(90)).toBe("1.5");
    expect(csvHours(0)).toBe("0");
    expect(csvHours(null)).toBe("");
  });
});

const person = (userId: string, over: Partial<TeamPersonOverview> = {}): TeamPersonOverview => ({
  userId, avatarUrl: null, designation: null, department: null, managerId: null, siteId: null, lateDays: 0, leaveDays: 0, ...over
});
const row = (userId: string, name: string): AnalyticsPersonRow => ({ userId, name, presenceRate: 1, medianPunchMinute: null, driftMinutesPerWeek: null, drifting: false, absentDays: 0 });
const figures = (shortDays: number) => ({ workedHours: 0, expectedHours: 0, overtimeHours: 0, shortDays, dayOffHours: 0, estimateDays: 0 });

describe("Needs attention: repeated short days", () => {
  it("lists people with REPEATED_SHORT_DAYS or more, after unexplained and late", () => {
    const overview = [person("a", { work: figures(REPEATED_SHORT_DAYS) }), person("b", { work: figures(REPEATED_SHORT_DAYS - 1) }), person("c", { lateDays: 5, work: figures(0) })];
    const out = attentionRows([], overview, [row("a", "Asha"), row("b", "Ben"), row("c", "Cara")]);
    expect(out.map((r) => r.name)).toEqual(["Cara", "Asha"]);
    expect(out[1].shortDays).toBe(REPEATED_SHORT_DAYS);
  });
  it("adds nobody while worked hours are off (no work figures)", () => {
    expect(attentionRows([], [person("a")], [row("a", "A")])).toEqual([]);
  });
});

describe("Breakdown and KPI with worked hours", () => {
  const view = (label: string, over: Partial<BreakdownView>): BreakdownView => ({
    label, filterValue: label, people: 5, suppressed: false, presenceRate: 1, lateDays: 0, unexplained: 0, ...over
  } as BreakdownView);
  it("sorts by overtime hours with hidden groups last", () => {
    const rows = [view("A", { overtimeHours: 2 }), view("B", { overtimeHours: null, suppressed: true }), view("C", { overtimeHours: 9 })];
    expect(sortBreakdown(rows, "overtimeHours", "desc").map((r) => r.label)).toEqual(["C", "A", "B"]);
    expect(sortBreakdown(rows, "overtimeHours", "asc").map((r) => r.label)).toEqual(["A", "C", "B"]);
  });
  it("deltas in hours", () => {
    expect(deltaOf(12, 9, "hours")?.text).toBe("+3 h");
  });
});

describe("team CSV worked-hours columns", () => {
  const people = [{ id: "a", name: "Asha" }];
  it("adds no columns while the feature is off", () => {
    const csv = teamAttendanceCsv(["2026-12-07"], people, new Map(), new Map());
    expect(csv.split("\n")[0]).not.toContain("Worked h");
  });
  it("adds measured totals when the grid sends them", () => {
    const csv = teamAttendanceCsv(["2026-12-07"], [{ ...people[0], work: totals({ workedMinutes: 600, expectedMinutes: 480, overtimeMinutes: 120, estimateDays: 1 }) }], new Map(), new Map());
    const [head, line] = csv.split(/\r?\n/);
    expect(head).toContain("Worked h,Expected h,Overtime h,Short days,Day-off h,Estimated days");
    expect(line).toContain("10,8,2,0,0,1");
  });
});

describe("the server's per-day late verdict wins", () => {
  const lateness = { enabled: true, expectedStartMinute: 0 };
  const base = { date: "2026-12-09", today: "2026-12-10", pendingLeave: false, lateness };
  it("a shift grace the browser cannot see keeps an after-start punch on time", () => {
    expect(cellFor({ ...base, day: { status: "PRESENT", punchInAt: "2026-12-09T12:00:00.000Z", late: false } }).kind).toBe("PRESENT");
    expect(cellFor({ ...base, day: { status: "PRESENT", punchInAt: "2026-12-09T12:00:00.000Z", late: true } }).kind).toBe("LATE");
  });
});

describe("settings wording", () => {
  it("states thresholds in minutes and summarises the feature only when on", () => {
    expect(valueText("workHoursOvertimeAfterMinutes", 30)).toBe("30 min");
    const s = { attendanceEnabled: true, punchInMode: "OFF", punchInReminderEnabled: false, workHoursEnabled: true, workHoursOvertimeAfterMinutes: 30, workHoursShortAfterMinutes: 60 } as AttendanceSettings;
    expect(settingsSummary(s)).toContain("more than 1 h under it is a short day");
    expect(settingsSummary({ ...s, workHoursEnabled: false })).not.toContain("Worked hours");
  });
});
