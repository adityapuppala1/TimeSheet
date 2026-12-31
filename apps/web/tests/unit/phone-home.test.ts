import { describe, expect, it } from "vitest";
import { canPunchIn, canPunchOut, daySentence, dayStatusWord, greeting, hasPunchDay, homeDay, homeSections, hourMinutes, onClockOf, todayOnClockOf, type HomeViewer, saysHoliday } from "../../src/components/phone/home/logic";
import type { MyToday } from "../../src/services/attendance-api";

const at = (h: number, m = 0, day = 14) => new Date(2027, 0, day, h, m);
const shift = { id: "s", name: "General", startMinute: 570, endMinute: 1110, breakMinutes: 45, workingDays: [1, 2, 3, 4, 5], crossesMidnight: false, expectedMinutes: 495 };
const day = (over: Partial<MyToday> = {}): MyToday => ({ enabled: true, punchInMode: "OPTIONAL", dateKey: "2027-01-14", status: "PENDING", isWorkingDay: true, shift, record: null, ...over });
const record = (inAt: Date, outAt: Date | null = null, over = {}) => ({ id: "r", workDate: "2027-01-14", punchInAt: inAt.toISOString(), punchOutAt: outAt?.toISOString() ?? null, source: "WEB" as const, sourceLabel: "Web", flagged: false, faceVerified: false, hasLocation: false, ...over });

describe("greeting", () => {
  it("follows the clock and takes the first name", () => {
    expect(greeting(at(9), "Asha Rao")).toBe("Good morning, Asha");
    expect(greeting(at(12), "Asha")).toBe("Good afternoon, Asha");
    expect(greeting(at(17), undefined)).toBe("Good evening, there");
  });
});

describe("the sentence of the day", () => {
  it("speaks of the shift before and after it starts", () => {
    expect(daySentence(day(), at(9))).toBe("Your shift starts at 09:30.");
    expect(daySentence(day(), at(10))).toContain("You have not punched in");
    expect(daySentence(day(), at(20))).toContain("You did not punch in");
  });
  it("names a day off", () => {
    expect(daySentence(day({ status: "WEEKEND", isWorkingDay: false }), at(9))).toBe("Today is not a working day.");
    expect(daySentence(day({ status: "HOLIDAY", holidayName: "Diwali" }), at(9))).toBe("Today is a holiday: Diwali.");
    expect(daySentence(day({ status: "LEAVE" }), at(9))).toBe("You are on approved leave today.");
  });
  it("knows when the sentence names the holiday already", () => {
    expect(saysHoliday(day({ status: "HOLIDAY", holidayName: "New Year" }))).toBe(true);
    expect(saysHoliday(day({ status: "HOLIDAY", holidayName: null }))).toBe(false);
    expect(saysHoliday(day({ status: "WEEKEND" }))).toBe(false);
    expect(saysHoliday(null)).toBe(false);
  });
  it("says where an open or closed punch stands", () => {
    expect(daySentence(day({ record: record(at(9, 30)) }), at(11))).toMatch(/^Working since /);
    expect(daySentence(day({ record: record(at(9, 30)) }), at(21))).toContain("Punch out when you are done");
    expect(daySentence(day({ record: record(at(9, 30), at(18, 30), { autoClosed: true }) }), at(21))).toContain("set to the shift end");
  });
  it("carries a night shift over midnight", () => {
    const night = day({ shift: { ...shift, startMinute: 1320, endMinute: 360, crossesMidnight: true }, record: record(at(22)) });
    expect(daySentence(night, at(2, 0, 15))).toContain("yesterday");
    const bar = homeDay(night, at(2, 0, 15));
    expect(bar.shift).toEqual({ from: 1320, to: 1800 });
    expect(bar.parts).toEqual([{ from: 1320, to: 1560, kind: "work" }]);
    expect(hourMinutes(bar.worked)).toBe("4:00");
  });
});

describe("buttons and status", () => {
  it("offers punch in on a working or leave day only, punch out for a web punch only", () => {
    expect(canPunchIn(day())).toBe(true);
    expect(canPunchIn(day({ status: "LEAVE", isWorkingDay: false }))).toBe(true);
    expect(canPunchIn(day({ status: "WEEKEND", isWorkingDay: false }))).toBe(false);
    expect(canPunchIn(day({ punchInMode: "OFF" }))).toBe(false);
    expect(canPunchOut(day({ record: record(at(9)) }))).toBe(true);
    expect(canPunchOut(day({ record: record(at(9), null, { source: "API" as const }) }))).toBe(false);
    expect(canPunchOut(day({ record: record(at(9), at(10)) }))).toBe(false);
  });
  it("has no punch day with attendance off or for somebody not expected", () => {
    expect(hasPunchDay({ enabled: false })).toBe(false);
    expect(hasPunchDay(day({ punchInMode: "OFF", isWorkingDay: false }))).toBe(false);
    expect(hasPunchDay(day({ punchInMode: "OFF" }))).toBe(true);
    expect(dayStatusWord(day({ record: record(at(9)) })).label).toBe("Working");
  });
});

describe("which sections show", () => {
  const who = (role: string, permissions: string[], over: Partial<HomeViewer> = {}): HomeViewer => ({ id: "u", role, permissions, ...over });
  it("gives an employee their own things only", () => {
    const s = homeSections(who("EMPLOYEE", ["tickets:view"]));
    expect(s).toMatchObject({ log: true, week: true, tickets: true, team: false, approvals: false, people: false, workspace: false });
  });
  it("adds the team and approvals for a manager, people for HR, the workspace for an admin", () => {
    expect(homeSections(who("MANAGER", ["reports:view", "timesheets:approve"]))).toMatchObject({ team: true, approvals: true, people: false, workspace: false });
    expect(homeSections(who("HR", ["hr:view"]))).toMatchObject({ team: false, people: true, workspace: false });
    expect(homeSections(who("ADMIN", ["reports:view", "users:manage"]))).toMatchObject({ workspace: true });
  });
  it("leaves out what a lost module takes away", () => {
    const s = homeSections(who("MANAGER", ["tickets:view"], { deniedModules: ["tickets.items", "attendance.team"] }));
    expect(s).toMatchObject({ tickets: false, team: false });
  });
});

describe("the clock of the person's own zone", () => {
  const instant = new Date("2027-01-14T04:00:00Z");
  const parts = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()];

  it("reads as the clock on the wall there, whatever zone the device is in", () => {
    expect(parts(onClockOf(instant, "Asia/Kolkata"))).toEqual([2027, 1, 14, 9, 30]);
    expect(parts(onClockOf(instant, "America/New_York"))).toEqual([2027, 1, 13, 23, 0]);
  });

  it("keeps the device's clock without a zone or with an unknown one", () => {
    expect(onClockOf(instant, null)).toBe(instant);
    expect(onClockOf(instant, "Nowhere/Town")).toBe(instant);
  });

  it("moves the punches along with it", () => {
    const moved = todayOnClockOf(day({ record: record(instant) }), "Asia/Kolkata");
    expect(parts(new Date(moved.record!.punchInAt))).toEqual([2027, 1, 14, 9, 30]);
    expect(moved.record!.punchOutAt).toBeNull();
  });
});
