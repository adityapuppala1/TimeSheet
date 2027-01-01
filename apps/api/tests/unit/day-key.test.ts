/**
 * Day keys are compared as text. The day after 9999-12-31 used to come out as "+010000-01", which
 * sorts before "9999-12-31" and never moves on, so a loop up to that day never ended: one GET with
 * such a date stopped the API or filled its memory. Stepping out of the four-digit years is refused.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hrMoment, isRealMonth } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { addDays as analyticsAddDays } from "../../src/services/attendance-analytics.service.js";
import { weeksIn } from "../../src/services/attendance-overtime.service.js";
import { addDays as teamAddDays } from "../../src/services/attendance-team.service.js";
import { parseGridRange } from "../../src/services/attendance-day-grid.service.js";
import { isoDate } from "../../src/services/attendance-settings.service.js";
import { buildFeedIcs } from "../../src/services/calendar-feed.service.js";
import { joinDateSchema } from "../../src/services/celebrations.service.js";
import { monthRange } from "../../src/services/payroll-export.service.js";
import { defaultProbationEnd } from "../../src/services/probation.service.js";
import { addDaysKey, dayPortions, expectedHours, leaveYearBounds } from "../../src/services/leave-calc.js";
import { buildTimesheetAnalytics } from "../../src/services/timesheet-analytics.service.js";
import { loadWorkload } from "../../src/services/workload.service.js";
import { getWeeklyAIUsageTrend } from "../../src/services/ai.service.js";
import { parseDayWindow } from "../../src/utils/date-window.js";
import { assertDaysAtMost, dayKeySchema, MAX_REPORT_DAYS, moveDayKey, reportMomentSchema } from "../../src/utils/day-key.js";
import { shiftDayKey } from "../../src/utils/platform-time.js";

const tooFar = expect.objectContaining({ statusCode: 422 });
const steppers = { moveDayKey, addDaysKey, analyticsAddDays, teamAddDays, shiftDayKey };

describe.each(Object.entries(steppers))("%s", (_name, step) => {
  it("moves over months, years and leap days", () => {
    expect([step("2026-12-31", 1), step("2028-02-28", 1), step("2027-03-01", -1), step("0099-12-31", 1)]).toEqual(["2027-01-01", "2028-02-29", "2027-02-28", "0100-01-01"]);
  });

  it("refuses to leave the four-digit years", () => {
    expect(() => step("9999-12-31", 1)).toThrow(tooFar);
    expect(() => step("0000-01-01", -1)).toThrow(tooFar);
    expect(() => step("10000-01-01", 1)).toThrow(tooFar);
  });
});

describe("loops up to the last day of 9999", () => {
  it("end with a 422", () => {
    // First, so that a build whose stepper does not stop fails here instead of hanging below.
    expect(() => addDaysKey("9999-12-31", 1)).toThrow(tooFar);
    for (const run of [() => weeksIn("9999-12-01", "9999-12-31"), () => expectedHours({ from: "9999-12-31", to: "9999-12-31", workingDays: [1], isHoliday: () => false, leaveFraction: () => 0, weeklyCapacityHours: 40 })]) {
      expect(run).toThrow(tooFar);
    }
  });

  it("do not fail for a leave that is already stored: one bad row must not stop a team's page", () => {
    expect(() => addDaysKey("9999-12-31", 1)).toThrow(tooFar);
    const days = dayPortions({ startDate: "9999-12-20", endDate: "9999-12-31", startHalf: "FULL", endHalf: "FULL" });
    expect([days.size, [...days.keys()].at(-1)]).toEqual([12, "9999-12-31"]);
  });
});

describe("assertDaysAtMost", () => {
  const day = (key: string) => new Date(`${key}T00:00:00Z`);
  it("counts both ends", () => {
    expect(() => assertDaysAtMost(day("2027-01-01"), day("2027-01-31"), 31)).not.toThrow();
    expect(() => assertDaysAtMost(day("2027-01-01"), day("2027-02-01"), 31)).toThrow("Ask for at most 31 days at a time.");
  });
  it("refuses a date that is none", () => {
    expect(() => assertDaysAtMost(new Date("x"), day("2027-02-01"), 31)).toThrow(tooFar);
  });
});

describe("work done for every day of a range", () => {
  // No database here: an accepted range would fail on the missing workspace, not with this message.
  const from = new Date("1900-01-01T00:00:00Z"), to = new Date("2200-12-31T00:00:00Z");
  it.each([
    ["the workload board", () => loadWorkload({ from, to })],
    ["the workload board, asked with text dates", () => loadWorkload({ from: "1900-01-01" as unknown as Date, to: "2200-12-31" as unknown as Date })],
    ["the utilisation report", () => buildTimesheetAnalytics({ from: "1900-01-01", to: "2200-12-31" })],
    ["the AI spend chart", () => getWeeklyAIUsageTrend({ from, to })]
  ])("%s takes at most three years", async (_name, run) => {
    await expect(run()).rejects.toMatchObject({ statusCode: 422, message: `Ask for at most ${MAX_REPORT_DAYS} days at a time.` });
  });
});

describe("what a request may name", () => {
  const absurd = ["9999-12-31", "0000-01-01", "0001-01-01", "1899-12-31", "2200-01-01", "2027-02-30", "+010000-01"];
  const real = ["1900-01-01", "1958-03-09", "2028-02-29", "2199-12-31"];
  const schemas = {
    dayKeySchema: dayKeySchema(),
    holidays: isoDate,
    "a person's joining date": joinDateSchema
  };
  it.each(Object.entries(schemas))("%s: real days of the years 1900 to 2199", (_name, schema) => {
    expect(absurd.filter((day) => schema.safeParse(day).success)).toEqual([]);
    expect(real.filter((day) => !schema.safeParse(day).success)).toEqual([]);
  });

  it("moments of a report", () => {
    expect(["9999-12-31", "0000-01-01", "2200-01-02T00:00:00Z", "soon"].filter((at) => reportMomentSchema.safeParse(at).success)).toEqual([]);
    expect(reportMomentSchema.parse("2027-01-31").toISOString()).toBe("2027-01-31T00:00:00.000Z");
  });

  it("the window of a list: an impossible year is refused, unreadable text is left out as before", () => {
    for (const query of [{ from: "9999-12-31" }, { to: "0001-01-01" }]) expect(() => parseDayWindow(query)).toThrow(tooFar);
    expect(() => parseDayWindow({ from: "soon", to: "2027-01-31" })).not.toThrow();
  });

  it("the attendance grid", () => {
    expect(() => parseGridRange({ from: "9999-12-01", to: "9999-12-31" })).toThrow(tooFar);
    expect(parseGridRange({ from: "2027-01-01", to: "2027-01-31" })).toEqual({ from: "2027-01-01", to: "2027-01-31" });
  });

  it("payroll months", () => {
    for (const month of ["9999-11", "9999-12", "0001-01", "2027-13"]) {
      expect(() => monthRange(month)).toThrow(tooFar);
      expect(isRealMonth(month)).toBe(false);
    }
    expect(monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
});

it("moments of HR notices and surveys", () => {
  expect(hrMoment.safeParse("9999-12-31T10:00:00Z").success).toBe(false);
  expect(hrMoment.safeParse("2027-01-31T10:00:00Z").success).toBe(true);
});

describe("dates worked out from a stored or asked one", () => {
  it("leave years outside the calendar are a 422, not a 500", () => {
    expect(() => leaveYearBounds(9999, 1)).toThrow(tooFar);
  });
  it("a joining date at the end of the calendar does not stop the probation list", () => {
    expect(defaultProbationEnd("9999-12-31", 6)).toBe("9999-12-31");
    expect(defaultProbationEnd("2027-01-15", 6)).toBe("2027-07-14");
  });
  it("one stored leave up to 9999-12-31 does not take the calendar feed down", () => {
    const ics = buildFeedIcs("Leave", [
      { uid: "a", start: "9999-12-31", end: "9999-12-31", summary: "Leave", busy: true },
      { uid: "b", start: "2027-01-31", end: "2027-01-31", summary: "Leave", busy: true }
    ]);
    expect(ics).toContain("DTEND;VALUE=DATE:99991231");
    expect(ics).toContain("DTEND;VALUE=DATE:20270201");
  });
});

/** A day asked for by its shape alone lets 9999-12-31 and 2027-02-30 in again. Every schema of a day also asks isRealDay. */
it("no request schema takes a day by its shape alone", () => {
  // Written by the server itself when a pay change is asked for, and read back when it is approved.
  const own = ["record-change.handler.ts"];
  const found: string[] = [];
  for (const root of ["../../src/controllers", "../../src/services", "../../../../packages/shared/src"]) {
    const dir = fileURLToPath(new URL(root, import.meta.url));
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts") && !own.some((o) => name.endsWith(o)))) {
      const source = readFileSync(join(dir, file), "utf8");
      for (const at of source.matchAll(/\.regex\(\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\//g)) {
        if (!source.slice(at.index, at.index + 220).includes("isRealDay")) found.push(`${file}:${source.slice(0, at.index).split("\n").length}`);
      }
    }
  }
  expect(found).toEqual([]);
});
