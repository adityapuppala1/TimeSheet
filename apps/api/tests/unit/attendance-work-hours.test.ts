/**
 * The shared working-window resolver (attendance-work-window.ts) and worked hours from punches
 * (attendance-work-hours.ts), plus the Insights figures built on them. All pure: no database.
 */
import { describe, expect, it } from "vitest";
import { expectedMinutesOn, isLatePunch, minutesAfterStart, workspaceDayOf, workspaceDayWindow, workWindowFor } from "../../src/services/attendance-work-window.js";
import { workDayOf, workHoursRulesOf, workTotals, workWeeks, type WorkDayInput, type WorkHoursRules } from "../../src/services/attendance-work-hours.js";
import { workWindowLookup } from "../../src/services/attendance-shift.service.js";
import { buildTeamOverview, isLateDay } from "../../src/services/attendance-team-overview.service.js";
import type { DayFact, PersonFacts } from "../../src/services/attendance-analytics.service.js";

const WORKSPACE = { expectedStartMinute: 600, weeklyCapacityHours: 40, workingDays: [1, 2, 3, 4, 5] };
const DAY_SHIFT = { id: "s1", name: "Day", startMinute: 540, endMinute: 1080, breakMinutes: 60, workingDays: [1, 2, 3, 4, 5], graceMinutes: 10 };
const NIGHT = { id: "s2", name: "Night", startMinute: 1320, endMinute: 360, breakMinutes: 0, workingDays: [0, 1, 2, 3, 4, 5, 6], graceMinutes: 15 };
const RULES: WorkHoursRules = { overtimeAfterMinutes: 30, shortAfterMinutes: 30, dayOffAsOvertime: false };
const at = (iso: string) => new Date(iso);

function day(over: Partial<WorkDayInput> = {}): WorkDayInput {
  return { status: "PRESENT", punchInAt: at("2026-11-23T09:00:00Z"), punchOutAt: at("2026-11-23T17:00:00Z"), autoClosed: false, expectedMinutes: 480, breakMinutes: 0, ...over };
}

describe("workWindowFor: shift vs the workspace day", () => {
  it("uses the shift when there is one: its start, grace, break and span − break", () => {
    const w = workWindowFor("2026-11-23", DAY_SHIFT, WORKSPACE);
    expect(w).toMatchObject({ source: "SHIFT", shiftId: "s1", startMinute: 540, endMinute: 1080, graceMinutes: 10, breakMinutes: 60, expectedMinutes: 480, isWorkingWeekday: true });
  });

  it("falls back to the workspace day: expected start, capacity ÷ working days, no grace", () => {
    const w = workWindowFor("2026-11-23", null, WORKSPACE);
    expect(w).toMatchObject({ source: "WORKSPACE", shiftId: null, startMinute: 600, endMinute: 1080, graceMinutes: 0, breakMinutes: 0, expectedMinutes: 480, isWorkingWeekday: true });
    // A Saturday is not a workspace working weekday.
    expect(workWindowFor("2026-11-28", null, WORKSPACE).isWorkingWeekday).toBe(false);
  });

  it("the workspace day follows the person's own capacity (the leave-calc per-day figure)", () => {
    const base = { expectedStartMinute: 600, defaultWeeklyCapacityHours: 40, workingDays: [1, 2, 3, 4, 5] };
    expect(workWindowFor("2026-11-23", null, workspaceDayOf(base, 30)).expectedMinutes).toBe(360);
    expect(workWindowFor("2026-11-23", null, workspaceDayOf(base, null)).expectedMinutes).toBe(480);
  });

  it("keeps the old punch-out sweep window (moved, not changed)", () => {
    expect(workspaceDayWindow(600, 40, [1, 2, 3, 4, 5])).toEqual({ startMinute: 600, endMinute: 1080, breakMinutes: 0, workingDays: [1, 2, 3, 4, 5] });
    // Capacity 0 still has a 1h day with an end.
    expect(workspaceDayWindow(600, 0, [1, 2, 3, 4, 5]).endMinute).toBe(1080);
  });

  it("the lookup gives a shift only on the days it covers, the workspace day otherwise", () => {
    const base = { expectedStartMinute: 600, defaultWeeklyCapacityHours: 40, workingDays: [1, 2, 3, 4, 5] };
    const lookup = workWindowLookup([{ id: "u1", managerId: null }], (id, d) => (id === "u1" && d >= "2026-11-24" ?{ ...DAY_SHIFT, crossesMidnight: false, expectedMinutes: 480, graceMinutes: 10 } : null), base);
    expect(lookup("u1", "2026-11-23").source).toBe("WORKSPACE");
    expect(lookup("u1", "2026-11-24").source).toBe("SHIFT");
    expect(lookup("someone-else", "2026-11-24").source).toBe("WORKSPACE");
  });
});

describe("lateness with grace", () => {
  it("grace 0 is the old rule: any minute after the start is late", () => {
    expect(isLatePunch(600, { startMinute: 600, graceMinutes: 0 })).toBe(false);
    expect(isLatePunch(601, { startMinute: 600, graceMinutes: 0 })).toBe(true);
  });

  it("a punch inside the grace is on time, one after it is late", () => {
    expect(isLatePunch(550, { startMinute: 540, graceMinutes: 10 })).toBe(false);
    expect(isLatePunch(551, { startMinute: 540, graceMinutes: 10 })).toBe(true);
  });

  it("a night shift's after-midnight punch counts from the evening start", () => {
    expect(minutesAfterStart(10, 1320)).toBe(130);
    expect(isLatePunch(10, NIGHT)).toBe(true);
    expect(isLatePunch(1330, NIGHT)).toBe(false);
    // Early for tonight is not late.
    expect(minutesAfterStart(1300, 1320)).toBe(0);
  });

  it("Insights reads the day's own verdict, and falls back to the workspace start for old facts", () => {
    expect(isLateDay({ punchMinute: 545, late: false }, { expectedStartMinute: 540 })).toBe(false);
    expect(isLateDay({ punchMinute: 545 }, { expectedStartMinute: 540 })).toBe(true);
    expect(isLateDay({ punchMinute: null, late: true }, { expectedStartMinute: 540 })).toBe(false);
  });
});

describe("night shift and daylight saving", () => {
  it("a 22:00-06:00 shift is one day of the start date, measured across midnight", () => {
    const w = workWindowFor("2026-11-23", NIGHT, WORKSPACE);
    const expected = expectedMinutesOn("2026-11-23", w, "Asia/Kolkata");
    expect(expected).toBe(480);
    // 22:00 IST on the 23rd to 06:15 IST on the 24th.
    const d = workDayOf(day({ punchInAt: at("2026-11-23T16:30:00Z"), punchOutAt: at("2026-11-24T00:45:00Z"), expectedMinutes: expected }), RULES);
    expect(d).toMatchObject({ state: "MEASURED", workedMinutes: 495, overtimeMinutes: 0, shortMinutes: 0 });
  });

  it("the night the clocks go back is an hour longer, so a full shift is not overtime", () => {
    // Europe/London: 02:00 BST → 01:00 GMT on Sunday 25 October 2026.
    const w = workWindowFor("2026-10-24", NIGHT, WORKSPACE);
    const expected = expectedMinutesOn("2026-10-24", w, "Europe/London");
    expect(expected).toBe(540);
    const d = workDayOf(day({ punchInAt: at("2026-10-24T21:00:00Z"), punchOutAt: at("2026-10-25T06:00:00Z"), expectedMinutes: expected }), RULES);
    expect(d).toMatchObject({ workedMinutes: 540, overtimeMinutes: 0, shortMinutes: 0 });
  });

  it("the night the clocks go forward is an hour shorter, so a full shift is not short", () => {
    // Europe/London: 01:00 GMT → 02:00 BST on Sunday 29 March 2026.
    const w = workWindowFor("2026-03-28", NIGHT, WORKSPACE);
    expect(expectedMinutesOn("2026-03-28", w, "Europe/London")).toBe(420);
    // The workspace day is a capacity, not a clock span: it does not move.
    expect(expectedMinutesOn("2026-03-28", workWindowFor("2026-03-28", null, WORKSPACE), "Europe/London")).toBe(480);
  });
});

describe("workDayOf", () => {
  it("deducts the shift's break from the punched span", () => {
    expect(workDayOf(day({ punchOutAt: at("2026-11-23T18:00:00Z"), breakMinutes: 60 }), RULES)).toMatchObject({ workedMinutes: 480, overtimeMinutes: 0 });
  });

  it("thresholds decide whether a difference counts; the whole difference is shown", () => {
    // Exactly the threshold: not overtime / not short.
    expect(workDayOf(day({ punchOutAt: at("2026-11-23T17:30:00Z") }), RULES).overtimeMinutes).toBe(0);
    expect(workDayOf(day({ punchOutAt: at("2026-11-23T16:30:00Z") }), RULES).shortMinutes).toBe(0);
    // One minute past it: the full difference.
    expect(workDayOf(day({ punchOutAt: at("2026-11-23T17:31:00Z") }), RULES).overtimeMinutes).toBe(31);
    expect(workDayOf(day({ punchOutAt: at("2026-11-23T16:29:00Z") }), RULES).shortMinutes).toBe(31);
    // Threshold 0: any excess.
    expect(workDayOf(day({ punchOutAt: at("2026-11-23T17:01:00Z") }), { ...RULES, overtimeAfterMinutes: 0 }).overtimeMinutes).toBe(1);
  });

  it("a half day of approved leave halves what is owed", () => {
    const d = workDayOf(day({ halfLeave: true, punchOutAt: at("2026-11-23T13:00:00Z") }), RULES);
    expect(d).toMatchObject({ state: "MEASURED", expectedMinutes: 240, workedMinutes: 240, shortMinutes: 0, overtimeMinutes: 0 });
  });

  it("work on a holiday is shown apart by default, and counts whole as overtime when the workspace says so", () => {
    const holiday = day({ status: "HOLIDAY", punchOutAt: at("2026-11-23T12:00:00Z") });
    expect(workDayOf(holiday, RULES)).toMatchObject({ state: "DAY_OFF", expectedMinutes: 0, dayOffMinutes: 180, overtimeMinutes: 0, shortMinutes: 0 });
    expect(workDayOf(holiday, { ...RULES, dayOffAsOvertime: true })).toMatchObject({ state: "DAY_OFF", dayOffMinutes: 0, overtimeMinutes: 180 });
    // A weekly off is a day off too, never short.
    expect(workDayOf(day({ status: "WEEKEND", punchOutAt: at("2026-11-23T09:30:00Z") }), RULES)).toMatchObject({ dayOffMinutes: 30, shortMinutes: 0 });
  });

  it("an auto-closed day is an estimate: hours shown, no overtime credited, nothing counted", () => {
    const d = workDayOf(day({ autoClosed: true, punchOutAt: at("2026-11-23T21:00:00Z") }), RULES);
    expect(d).toMatchObject({ state: "ESTIMATE", workedMinutes: 720, overtimeMinutes: 0, shortMinutes: 0 });
    expect(workTotals([d])).toMatchObject({ workedMinutes: 0, overtimeMinutes: 0, measuredDays: 0, estimateDays: 1 });
  });

  it("an open day (no punch-out) and a day with no punch are not measured", () => {
    const open = workDayOf(day({ punchOutAt: null }), RULES);
    expect(open).toMatchObject({ state: "OPEN", workedMinutes: null, overtimeMinutes: 0, shortMinutes: 0 });
    const none = workDayOf(day({ status: "ABSENT", punchInAt: null, punchOutAt: null }), RULES);
    expect(none).toMatchObject({ state: "NONE", workedMinutes: null, shortMinutes: 0 });
    expect(workTotals([open, none])).toMatchObject({ measuredDays: 0, openDays: 1, shortMinutes: 0 });
  });
});

describe("weekly rollup", () => {
  it("splits at the Monday and adds up measured days only", () => {
    const sun = workDayOf(day({ status: "WEEKEND", punchOutAt: at("2026-11-23T11:00:00Z") }), RULES);
    const mon = workDayOf(day({ punchOutAt: at("2026-11-23T19:00:00Z") }), RULES);
    const tue = workDayOf(day({ punchOutAt: at("2026-11-23T15:00:00Z") }), RULES);
    const wed = workDayOf(day({ autoClosed: true }), RULES);
    const weeks = workWeeks([
      { date: "2026-11-22", work: sun },
      { date: "2026-11-23", work: mon },
      { date: "2026-11-24", work: tue },
      { date: "2026-11-25", work: wed }
    ]);
    expect(weeks.map((w) => w.weekStart)).toEqual(["2026-11-16", "2026-11-23"]);
    expect(weeks[0]).toMatchObject({ dayOffMinutes: 120, workedMinutes: 120, expectedMinutes: 0, measuredDays: 1 });
    expect(weeks[1]).toMatchObject({ workedMinutes: 960, expectedMinutes: 960, overtimeMinutes: 120, shortMinutes: 120, overtimeDays: 1, shortDays: 1, estimateDays: 1, measuredDays: 2 });
  });
});

describe("settings off = nothing new", () => {
  it("no rules while the feature is off (the default)", () => {
    expect(workHoursRulesOf(null)).toBeNull();
    expect(workHoursRulesOf({ workHoursEnabled: false, workHoursOvertimeAfterMinutes: 10 })).toBeNull();
    expect(workHoursRulesOf({ workHoursEnabled: true })).toEqual({ overtimeAfterMinutes: 30, shortAfterMinutes: 30, dayOffAsOvertime: false });
  });

  function person(id: string, days: DayFact[]): PersonFacts {
    return { userId: id, name: id, managerId: null, weeklyCapacityHours: 40, days };
  }
  const fact = (over: Partial<DayFact> = {}): DayFact => ({
    date: "2026-11-23",
    weekday: 1,
    status: "PRESENT",
    isWorkingDay: true,
    closed: true,
    punchMinute: 540,
    source: "WEB",
    face: null,
    hoursLogged: 0,
    hasTimesheet: false,
    reasonCode: null,
    ...over
  });
  const opts = { latenessEnabled: false, expectedStartMinute: 600, workingDaysPerWeek: 5, minGroupSize: 3 };
  const meta = new Map([["a", { avatarUrl: null, designation: null, facts: { department: "Ops", manager: null, site: null } }]]);

  it("the Insights overview carries no worked-hours keys while off", () => {
    const people = ["a", "b", "c"].map((id) => person(id, [fact()]));
    const o = buildTeamOverview(people, meta, opts);
    expect(o.totals).not.toHaveProperty("work");
    expect(o.people[0]).not.toHaveProperty("work");
    expect(o.breakdown.department[0]).not.toHaveProperty("overtimeHours");
  });

  it("while on: KPI totals, per-person short days, and breakdown columns suppressed below the group size", () => {
    const over = workDayOf(day({ punchOutAt: at("2026-11-23T19:00:00Z") }), RULES);
    const short = workDayOf(day({ punchOutAt: at("2026-11-23T14:00:00Z") }), RULES);
    const people = [person("a", [fact({ work: over })]), person("b", [fact({ work: short })]), person("c", [fact({ work: short })])];
    const on = { ...opts, workHoursEnabled: true };
    const o = buildTeamOverview(people, meta, on);
    expect(o.totals?.work).toMatchObject({ overtimeHours: 2, shortDays: 2 });
    expect(o.people.find((p) => p.userId === "b")?.work).toMatchObject({ shortDays: 1 });
    // "a" alone is in Ops, the rest have no department: both groups are under 3, so suppressed.
    expect(o.breakdown.department.every((r) => r.suppressed && r.overtimeHours === null && r.shortDays === null)).toBe(true);
    const pooled = buildTeamOverview(people, new Map(), on);
    expect(pooled.breakdown.department[0]).toMatchObject({ suppressed: false, overtimeHours: 2, shortDays: 2 });
  });
});
