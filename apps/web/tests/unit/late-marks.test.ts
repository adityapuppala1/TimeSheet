import { describe, expect, it } from "vitest";
import {
  canKeepAsIs,
  lateMarkReasonLabel,
  dayWord,
  deductionText,
  lateDatesText,
  lateMarkOutcomeText,
  lateMarkReasonProblem,
  lateMarkStatusText,
  lateMarkTone,
  lateMarksLine,
  lateProgressText,
  monthLabel,
  oneLateAway,
  openLateMarksText
} from "../../src/lib/late-marks";
import { attentionRows } from "../../src/lib/attendance-insights";
import { LATE_MARK_THRESHOLD, settingsSections, valueText } from "../../src/lib/attendance-settings-model";

const mark = (over: Record<string, unknown> = {}) =>
  ({ status: "PROPOSED", needsReview: false, proposedDays: 0.5, deductedDays: 0, unpaidDays: 0, leaveType: { id: "t", name: "Casual leave" }, ...over }) as never;

describe("late-mark wording", () => {
  it("progress: 2 of 3, then on to the next crossing with repeat, or the limit without it", () => {
    expect(lateProgressText(2, 3, true)).toBe("Late this month: 2 of 3");
    expect(lateProgressText(0, 3, true)).toBe("Late this month: 0 of 3");
    expect(lateProgressText(3, 3, true)).toBe("Late this month: 3 of 6");
    expect(lateProgressText(4, 3, true)).toBe("Late this month: 4 of 6");
    expect(lateProgressText(4, 3, false)).toBe("Late this month: 4 (the limit of 3 is reached)");
  });

  it("one late away mirrors the server rule", () => {
    expect([1, 2, 3, 4, 5].map((n) => oneLateAway(n, 3, true))).toEqual([false, true, false, false, true]);
    expect(oneLateAway(5, 3, false)).toBe(false);
  });

  it("days and deductions read like the server's email", () => {
    expect(dayWord(0.5)).toBe("0.5 day");
    expect(dayWord(1)).toBe("1 day");
    expect(dayWord(1.5)).toBe("1.5 days");
    expect(deductionText(0.5, 0.5, "Casual leave")).toBe("0.5 day of Casual leave and 0.5 unpaid day");
    expect(deductionText(0, 1, null)).toBe("1 unpaid day");
    expect(deductionText(0, 0, null)).toBe("nothing");
  });

  it("months and dates are calendar days, never shifted by a timezone", () => {
    expect(monthLabel("2026-12")).toBe("December 2026");
    expect(monthLabel("2027-01")).toBe("January 2027");
    expect(lateDatesText(["2026-12-04", "2026-12-01"])).toBe("Dec 1, Dec 4");
  });

  it("status words and tones", () => {
    expect(lateMarkStatusText(mark())).toBe("Waiting for review");
    expect(lateMarkStatusText(mark({ status: "CONFIRMED", needsReview: true }))).toBe("Deducted, under review");
    expect(lateMarkStatusText(mark({ status: "REVERSED" }))).toBe("Reversed");
    expect(lateMarkTone(mark())).toBe("warning");
    expect(lateMarkTone(mark({ status: "CONFIRMED" }))).toBe("destructive");
    expect(lateMarkTone(mark({ status: "WAIVED" }))).toBe("success");
    expect(lateMarkTone(mark({ status: "VOID" }))).toBe("secondary");
  });

  it("outcome text per status", () => {
    expect(lateMarkOutcomeText(mark())).toBe("Proposed: 0.5 day of Casual leave (as far as the balance covers it)");
    expect(lateMarkOutcomeText(mark({ leaveType: null }))).toBe("Proposed: 0.5 day unpaid");
    expect(lateMarkOutcomeText(mark({ status: "CONFIRMED", deductedDays: 0.5 }))).toBe("Deducted: 0.5 day of Casual leave");
    expect(lateMarkOutcomeText(mark({ status: "REVERSED", deductedDays: 0.5 }))).toBe("Was 0.5 day of Casual leave; given back");
    expect(lateMarkOutcomeText(mark({ status: "WAIVED" }))).toBe("0.5 day waived, nothing deducted");
  });

  it("a reason must be 5 to 500 characters, as the server says", () => {
    expect(lateMarkReasonProblem("ok")).toMatch(/at least 5/);
    expect(lateMarkReasonProblem("   ok   ")).toMatch(/at least 5/);
    expect(lateMarkReasonProblem("Train strike")).toBeNull();
    expect(lateMarkReasonProblem("x".repeat(501))).toMatch(/under 500/);
    // Keep as is: same bounds, but the person is not told (nothing changed for them).
    expect(lateMarkReasonProblem("ok", "keep")).toMatch(/recorded/);
    expect(lateMarkReasonProblem("ok", "keep")).not.toMatch(/person is told/);
    expect(lateMarkReasonProblem("Checked with the manager", "keep")).toBeNull();
  });

  it("the Needs attention badge", () => {
    expect(openLateMarksText(undefined)).toBeNull();
    expect(openLateMarksText(0)).toBeNull();
    expect(openLateMarksText(1)).toBe("1 late mark");
    expect(openLateMarksText(2)).toBe("2 late marks");
  });

  it("the Breakdown line counts proposals and people", () => {
    expect(lateMarksLine({ byUser: { a: 2, b: 1 }, total: 3 })).toBe("3 late-mark proposals for 2 people");
    expect(lateMarksLine({ byUser: { a: 1 }, total: 1 })).toBe("1 late-mark proposal for 1 person");
  });

  it("Needs attention ranks open late marks after unexplained days and before late days", () => {
    const person = (userId: string, lateDays: number | null) => ({ userId, avatarUrl: null, designation: null, department: null, managerId: null, siteId: null, lateDays, leaveDays: 0 });
    const rows = [{ userId: "a", name: "Asha" }, { userId: "b", name: "Ben" }, { userId: "c", name: "Cara" }].map((r) => ({ ...r, presenceRate: null, medianPunchMinute: null, driftMinutesPerWeek: null, drifting: false, absentDays: 0 }));
    const out = attentionRows([], [person("a", 9), person("b", 0), person("c", 0)], rows, { b: 1 });
    expect(out.map((r) => [r.name, r.lateMarks ?? 0])).toEqual([["Ben", 1], ["Asha", 0]]);
    // Without the rule (no map), nothing changes.
    expect(attentionRows([], [person("b", 0)], rows)).toEqual([]);
  });
});

describe("late-mark settings", () => {
  it("have their own section and readable values", () => {
    expect(settingsSections(false)).toContainEqual({ id: "late-marks", label: "Late marks", group: "Attendance" });
    expect(valueText("lateMarkThreshold", 3)).toBe("3 late punch-ins");
    expect(valueText("lateMarkDeductionDays", "0.5")).toBe("0.5 day");
    expect(valueText("lateMarkDeductionDays", 1)).toBe("1 day");
    expect(valueText("lateMarkLeaveTypeId", null)).toBe("none (unpaid, for payroll)");
    expect(valueText("lateMarkEnabled", false)).toBe("off");
    expect(LATE_MARK_THRESHOLD).toEqual({ min: 2, max: 10 });
  });
});

describe("keep as is", () => {
  it("is offered only for a confirmed deduction flagged for review", () => {
    expect(canKeepAsIs({ status: "CONFIRMED", needsReview: true })).toBe(true);
    expect(canKeepAsIs({ status: "CONFIRMED", needsReview: false })).toBe(false);
    expect(canKeepAsIs({ status: "PROPOSED", needsReview: true })).toBe(false);
    expect(canKeepAsIs({ status: "REVERSED", needsReview: false })).toBe(false);
  });

  it("labels each reason box for what happens to it", () => {
    expect(lateMarkReasonLabel("keep")).toMatch(/keep it as is.*audit/i);
    expect(lateMarkReasonLabel("waive")).toMatch(/person is told/);
    expect(lateMarkReasonLabel("reverse")).toMatch(/reverse.*person is told/);
  });
});
