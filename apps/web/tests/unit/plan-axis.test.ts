import { describe, expect, it } from "vitest";
import { addDayKeys, monthDays } from "../../src/lib/attendance-calendar";
import { axisRange } from "../../src/lib/plan-axis";

const day = (key: string) => new Date(`${key}T00:00:00.000Z`);

describe("axisRange: the plan draws something for every day of its axis", () => {
  const today = day("2027-01-01");
  it("keeps the dates of an ordinary plan", () => {
    expect(axisRange(day("2026-03-01"), day("2028-09-30"), today)).toEqual({ min: day("2026-03-01"), max: day("2028-09-30") });
  });
  it("one ticket in the year 9999, or 1, does not make the axis thousands of years long", () => {
    expect(axisRange(day("0001-01-01"), day("9999-12-31"), today)).toEqual({ min: day("2017-01-01"), max: day("2037-01-01") });
  });
});

describe("monthDays", () => {
  it("gives every day of the month", () => {
    expect([monthDays("2028-02").length, monthDays("2027-01")[0], monthDays("2027-01").at(-1)]).toEqual([29, "2027-01-01", "2027-01-31"]);
  });
  it("ends in the last month there is, where the next day's key sorts before it", () => {
    expect(addDayKeys("9999-12-31", 1) < "9999-12-31").toBe(true);
    expect(monthDays("9999-12")).toHaveLength(31);
  });
});
