import { describe, expect, it } from "vitest";
import { assignmentRangeProblem, minuteText, shiftBodyOf, shiftFormProblem, shiftFormValuesOf, toMinute, type ShiftFormValues } from "../../src/lib/shift-form";

const ok: ShiftFormValues = { name: "Night", start: "22:00", end: "06:00", breakMin: "30", graceMin: "10", days: [5, 1, 2] };

describe("shift form", () => {
  it("round-trips an existing shift into the edit form and back into the same body", () => {
    const shift = { name: "Night", startMinute: 1320, endMinute: 360, breakMinutes: 30, graceMinutes: 10, workingDays: [5, 1, 2] };
    const values = shiftFormValuesOf(shift);
    expect(values).toEqual({ name: "Night", start: "22:00", end: "06:00", breakMin: "30", graceMin: "10", days: [1, 2, 5] });
    expect(shiftBodyOf(values)).toEqual({ ...shift, workingDays: [1, 2, 5] });
    // An older server without grace: 0.
    expect(shiftFormValuesOf({ ...shift, graceMinutes: undefined }).graceMin).toBe("0");
  });

  it("accepts a valid shift, including one past midnight", () => {
    expect(shiftFormProblem(ok)).toBeNull();
  });

  it("names the first problem, mirroring the server's bounds", () => {
    expect(shiftFormProblem({ ...ok, name: "  " })).toMatch(/name/);
    expect(shiftFormProblem({ ...ok, start: "09:00", end: "09:00" })).toMatch(/same minute/);
    expect(shiftFormProblem({ ...ok, start: "" })).toMatch(/start and an end/);
    expect(shiftFormProblem({ ...ok, breakMin: "721" })).toMatch(/break/);
    expect(shiftFormProblem({ ...ok, breakMin: "" })).toMatch(/break/);
    expect(shiftFormProblem({ ...ok, breakMin: "1.5" })).toMatch(/break/);
    expect(shiftFormProblem({ ...ok, graceMin: "241" })).toMatch(/grace/);
    expect(shiftFormProblem({ ...ok, graceMin: "-1" })).toMatch(/grace/);
    expect(shiftFormProblem({ ...ok, days: [] })).toMatch(/working day/);
  });

  it("minute helpers", () => {
    expect(toMinute("06:05")).toBe(365);
    expect(toMinute("24:00")).toBeNull();
    expect(toMinute("6:05")).toBeNull();
    expect(minuteText(1320)).toBe("22:00");
  });
});

describe("assignment dates", () => {
  it("the end date is optional", () => {
    expect(assignmentRangeProblem("2026-12-01", null)).toBeNull();
    expect(assignmentRangeProblem("2026-12-01", "")).toBeNull();
  });

  it("the end date must be on or after the start (the same day is one day)", () => {
    expect(assignmentRangeProblem("2026-12-01", "2026-12-01")).toBeNull();
    expect(assignmentRangeProblem("2026-12-01", "2026-12-31")).toBeNull();
    expect(assignmentRangeProblem("2026-12-01", "2026-11-30")).toMatch(/on or after/);
  });

  it("a start date is required, and a malformed end is refused", () => {
    expect(assignmentRangeProblem("", null)).toMatch(/starts/);
    expect(assignmentRangeProblem("2026-12-01", "31/12/2026")).toMatch(/valid end date/);
  });
});
