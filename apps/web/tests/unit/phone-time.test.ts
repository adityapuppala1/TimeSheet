import { describe, expect, it } from "vitest";
import { balanceBar, clockOfMinute, dayToFix, daysAfterPick, mine, monthFigures, pickRange, shiftTimes, spanMinutes, workedMinutes } from "../../src/components/phone/time/model";
import type { MyHistoryDay } from "../../src/services/attendance-api";

const day = (date: string, over: Partial<MyHistoryDay> = {}): MyHistoryDay => ({
  date,
  status: "PRESENT",
  holidayName: null,
  punchInAt: `${date}T09:00:00.000Z`,
  punchOutAt: `${date}T17:00:00.000Z`,
  sourceLabel: null,
  face: null,
  isWorkingDay: true,
  leave: null,
  hours: 8,
  reasonCode: null,
  ...over
});

describe("a month on a phone", () => {
  const days = [day("2026-03-02"), day("2026-03-03", { late: true, punchOutAt: "2026-03-03T15:00:00.000Z", hours: null }), day("2026-03-04", { punchOutAt: null })];

  it("adds up the days with a counted time, and the share on time", () => {
    expect(monthFigures(days, "2026-03", "2026-03-10")).toEqual({ days: 2, minutes: 840, average: 420, onTime: 67, notLogged: 1 });
  });

  it("does not count an estimated punch-out, and takes the server's figure where there is one", () => {
    expect(workedMinutes(day("2026-03-02", { autoClosed: true }))).toBeNull();
    expect(workedMinutes(day("2026-03-02", { work: { state: "MEASURED", workedMinutes: 450, expectedMinutes: 480, overtimeMinutes: 0, shortMinutes: 30, dayOffMinutes: 0 } }))).toBe(450);
  });

  it("asks for a fix on the newest past day without a real punch-out", () => {
    expect(dayToFix(days, "2026-03-10")?.date).toBe("2026-03-04");
    expect(dayToFix(days, "2026-03-04")).toBeNull();
  });

  it("asks for no fix on a night shift that is still running after midnight", () => {
    expect(dayToFix(days, "2026-03-05", "2026-03-04")).toBeNull();
  });
});

describe("choosing days by tapping", () => {
  it("takes the first tap as one day and the second as the last day", () => {
    expect(pickRange("", "", "2026-03-10")).toEqual({ start: "2026-03-10", end: "2026-03-10" });
    expect(pickRange("2026-03-10", "2026-03-10", "2026-03-12")).toEqual({ start: "2026-03-10", end: "2026-03-12" });
  });

  it("starts again on an earlier day or after a range", () => {
    expect(pickRange("2026-03-10", "2026-03-10", "2026-03-09")).toEqual({ start: "2026-03-09", end: "2026-03-09" });
    expect(pickRange("2026-03-10", "2026-03-12", "2026-03-20")).toEqual({ start: "2026-03-20", end: "2026-03-20" });
  });
});

describe("halves and new days", () => {
  const chosen = { start: "2026-02-08", end: "2026-02-10", startHalf: "FULL", endHalf: "FIRST_HALF" } as const;

  it("starts other days as full days", () => {
    expect(daysAfterPick(chosen, "2026-02-17", "2026-02-17")).toEqual({ start: "2026-02-17", end: "2026-02-17", startHalf: "FULL", endHalf: "FULL" });
    const single = { start: "2026-02-08", end: "2026-02-08", startHalf: "FIRST_HALF", endHalf: "FIRST_HALF" } as const;
    expect(daysAfterPick(single, "2026-02-08", "2026-02-10")).toMatchObject({ startHalf: "FULL", endHalf: "FULL" });
  });

  it("keeps the half of the same days, as a deep link filled it in", () => {
    const linked = { start: "2026-02-08", end: "2026-02-08", startHalf: "SECOND_HALF", endHalf: "SECOND_HALF" } as const;
    expect(daysAfterPick(linked, "2026-02-08", "2026-02-08")).toEqual(linked);
  });
});

describe("requests and balances", () => {
  const request = (status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED", startDate: string) => ({ status, startDate, endDate: startDate });
  const all = [request("PENDING", "2026-04-02"), request("APPROVED", "2026-04-01"), request("APPROVED", "2026-01-05"), request("REJECTED", "2026-05-01"), request("CANCELLED", "2026-01-01")];

  it("puts every request under exactly one chip", () => {
    expect(mine(all, "UPCOMING", "2026-03-01").map((r) => r.startDate)).toEqual(["2026-04-01", "2026-04-02"]);
    expect(mine(all, "PAST", "2026-03-01").map((r) => r.startDate)).toEqual(["2026-01-05"]);
    expect(mine(all, "DECLINED", "2026-03-01")).toHaveLength(2);
  });

  it("draws what is left of what the year gave", () => {
    expect(balanceBar({ accrued: 20, carriedForward: 5, adjusted: 0, available: 15, used: 9, pending: 1 })).toEqual({ left: 15, total: 25, share: 0.6, note: "9 taken, 1 waiting" });
    expect(balanceBar({ accrued: 0, carriedForward: 0, adjusted: 0, available: -1, used: 1, pending: 0 }).share).toBe(0);
  });
});

describe("correcting a punch", () => {
  it("offers the shift's times on a day the shift works", () => {
    const shift = { startMinute: 570, endMinute: 1110, workingDays: [1, 2, 3, 4, 5] };
    expect(shiftTimes(shift, "2026-03-03")).toEqual({ start: "09:30", end: "18:30" });
    expect(shiftTimes(shift, "2026-03-07")).toBeNull();
    expect(shiftTimes(null, "2026-03-03")).toBeNull();
    expect(clockOfMinute(1500)).toBe("01:00");
  });

  it("reads an earlier out time as the next morning", () => {
    expect(spanMinutes("09:00", "17:30")).toBe(510);
    expect(spanMinutes("22:00", "06:00")).toBe(480);
    expect(spanMinutes("09:00", "")).toBeNull();
  });
});
