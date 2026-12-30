/** The unpaid days of one person, from the row and the register of a locked month (services/hr-salary/attendance-days.ts). */
import { describe, expect, it } from "vitest";
import { attendanceDays, type AttendanceRow } from "../../src/services/hr-salary/attendance-days.js";

const DAYS = Array.from({ length: 30 }, (_, i) => `2026-04-${String(i + 1).padStart(2, "0")}`);
const RULES = { unpaidTypes: new Set(["LOP"]), absentIsUnpaid: true };
const read = (codes: Record<number, string>, row: Partial<AttendanceRow> = {}, rules = RULES) =>
  attendanceDays({ joinDate: "2020-01-01", calendarDays: 30, notApplicable: 0, lossOfPayDays: 0, hr: { lastWorkingDate: null }, ...row }, DAYS.map((_, i) => codes[i + 1] ?? "P"), DAYS, rules);

describe("the unpaid days of a month", () => {
  it("are the absent days and the days and halves of unpaid leave, by date", () => {
    expect(read({ 3: "A", 4: "L:LOP", 5: "L:LOP/2+P", 6: "L:SICK/2+A", 7: "L:SICK", 8: "WO" }, { lossOfPayDays: 3 })).toEqual({
      ok: true,
      days: { joinedOn: "2020-01-01", lastWorkingDay: null, undated: false, unpaid: [{ day: "2026-04-03", part: "FULL" }, { day: "2026-04-04", part: "FULL" }, { day: "2026-04-05", part: "HALF" }, { day: "2026-04-06", part: "HALF" }] }
    });
  });
  it("leave absence out where the workspace pays it", () => {
    expect(read({ 3: "A" }, {}, { ...RULES, absentIsUnpaid: false })).toMatchObject({ ok: true, days: { unpaid: [] } });
  });
  it("without a date of their own count on the last days worked, and say so", () => {
    expect(read({ 30: "A" }, { lossOfPayDays: 2.5 })).toMatchObject({ ok: true, days: { undated: true, unpaid: [{ day: "2026-04-28", part: "HALF" }, { day: "2026-04-29", part: "FULL" }, { day: "2026-04-30", part: "FULL" }] } });
  });
  it("of somebody who joined or left in the month count only the days employed", () => {
    const na = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, "NA"]));
    expect(read(na, { joinDate: "2026-04-11", notApplicable: 10 })).toMatchObject({ ok: true, days: { joinedOn: "2026-04-11" } });
    expect(read(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i + 1, "NA"])), { notApplicable: 30 })).toEqual({ ok: false, reason: null });
  });
  it("that don't fit together are refused, never guessed", () => {
    const why = (r: ReturnType<typeof read>) => (r.ok ? "taken" : r.reason);
    expect(why(read({ 1: "NA" }, { notApplicable: 1 }))).toContain("don't fit the joining");
    expect(why(read({}, { joinDate: null }))).toContain("no joining date");
    expect(why(read({ 3: "A", 4: "A" }, { lossOfPayDays: 1 }))).toContain("more unpaid days than the summary");
    expect(why(read({}, { lossOfPayDays: 0.25 }))).toContain("less than half a day");
    expect(why(read({}, { lossOfPayDays: 31 }))).toContain("more unpaid days than days employed");
    expect(why(attendanceDays({ joinDate: "2020-01-01", calendarDays: 30, notApplicable: 0, lossOfPayDays: 0 }, ["P"], DAYS, RULES))).toContain("doesn't fit its summary");
  });
});
