/**
 * Punch / leave guards — the shared copy and links (lib/punch-leave-guards.ts), and the one
 * punch-in decision change: on a day of approved leave the dialog opens only when asked for.
 */
import { describe, expect, it } from "vitest";
import { decidePunchIn } from "../../src/lib/punch-in-gate";
import {
  applyLeaveLink,
  applyPrefill,
  guardDay,
  leaveTodayLine,
  overlapMessage,
  punchDaysNote,
  shortDayMessage,
  unexplainedMessage
} from "../../src/lib/punch-leave-guards";
import type { MyToday } from "../../src/services/attendance-api";

describe("guard copy", () => {
  it("names days the app's way", () => {
    expect(guardDay("2026-12-10")).toBe("Thu 10 Dec");
    expect(unexplainedMessage("2026-12-09")).toBe("No punch on Wed 9 Dec and no leave. Apply for leave or request a correction.");
    expect(shortDayMessage({ date: "2026-12-10", workedMinutes: 220 })).toBe("You worked 3h 40m on Thu 10 Dec. Apply half-day leave?");
    expect(leaveTodayLine({ leaveTypeName: "Privilege leave", half: "FULL" })).toBe("You're on approved leave today (Privilege leave).");
  });

  it("overlap: one day names the time, several are counted", () => {
    expect(overlapMessage([{ date: "2026-12-10", punchInAt: "2026-12-10T03:32:00Z" }])).toMatch(/^You punched in at .+ on Thu 10 Dec\.$/);
    expect(overlapMessage([{ date: "2026-12-08", punchInAt: "x" }, { date: "2026-12-10", punchInAt: "y" }])).toBe("You punched in on 2 of these days (Tue 8 Dec, Thu 10 Dec).");
  });

  it("approver note only when there is a punch", () => {
    expect(punchDaysNote(0)).toBeNull();
    expect(punchDaysNote(undefined)).toBeNull();
    expect(punchDaysNote(1)).toBe("Has a punch on 1 of these days");
    expect(punchDaysNote(3)).toBe("Has a punch on 3 of these days");
  });
});

describe("Apply pre-fill", () => {
  it("round-trips a one-day half-day link", () => {
    const link = applyLeaveLink("2026-12-10", "SECOND_HALF");
    expect(applyPrefill(link.slice(link.indexOf("?")))).toEqual({ start: "2026-12-10", end: "2026-12-10", half: "SECOND_HALF" });
  });

  it("ignores malformed input and halves on a multi-day span", () => {
    expect(applyPrefill("?start=tomorrow")).toBeNull();
    expect(applyPrefill("?start=2026-12-10&end=2026-12-01")).toEqual({ start: "2026-12-10", end: "2026-12-10", half: "FULL" });
    expect(applyPrefill("?start=2026-12-10&end=2026-12-11&half=FIRST_HALF")).toEqual({ start: "2026-12-10", end: "2026-12-11", half: "FULL" });
  });
});

describe("punch-in on a leave day", () => {
  const leaveDay: MyToday = { enabled: true, punchInMode: "OPTIONAL", isWorkingDay: false, status: "LEAVE", record: null, steps: [] };
  const base = { today: leaveDay, onboardingBlocked: false, onboardingLoading: false, pathname: "/app/attendance", dismissal: "none" as const };

  it("never pops up by itself", () => {
    expect(decidePunchIn(base).surface).toBe("none");
  });

  it("opens the dialog (not the gate) when the person asks, even under MANDATORY", () => {
    expect(decidePunchIn({ ...base, reopenRequested: true }).surface).toBe("dialog");
    expect(decidePunchIn({ ...base, today: { ...leaveDay, punchInMode: "MANDATORY" }, reopenRequested: true }).surface).toBe("dialog");
  });

  it("a holiday or weekend still never opens it", () => {
    expect(decidePunchIn({ ...base, today: { ...leaveDay, status: "HOLIDAY" }, reopenRequested: true }).surface).toBe("none");
  });
});
