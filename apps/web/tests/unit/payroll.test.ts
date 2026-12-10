/**
 * The payroll export screen's pure rules (src/lib/payroll.ts): months, the unlock reason bounds, the
 * pending-items wording and the 409 it is read from, the locked line, which lock controls show, and
 * the download names. The API enforces every one of these; the screen only mirrors them.
 */
import { describe, expect, it } from "vitest";
import {
  exportFilename,
  isMonthKey,
  lastMonth,
  lockActions,
  lockedLine,
  monthLabel,
  optionalColumns,
  pendingBreakdown,
  pendingFromError,
  pendingKindLabel,
  serverMessage,
  unlockReasonProblem,
  type PayrollLockStateDto
} from "../../src/lib/payroll";
import { lastMonth as reExported } from "../../src/components/attendance/PayrollExport";
import { settingsSections, valueText } from "../../src/lib/attendance-settings-model";

const state = (over: Partial<PayrollLockStateDto> = {}): PayrollLockStateDto => ({
  enabled: true,
  month: "2026-11",
  status: "OPEN",
  version: 0,
  lockable: true,
  lockedBy: null,
  lockedAt: null,
  contentHash: null,
  forced: false,
  pendingAtLock: null,
  lastUnlock: null,
  history: [],
  ...over
});

describe("months", () => {
  it("validates, steps back across January, and reads as words", () => {
    expect(isMonthKey("2026-11")).toBe(true);
    expect(isMonthKey("2026-13")).toBe(false);
    expect(isMonthKey("26-11")).toBe(false);
    expect(lastMonth("2027-01-05")).toBe("2026-12");
    expect(lastMonth("2026-12-01")).toBe("2026-11");
    expect(reExported("2026-03-31")).toBe("2026-02");
    expect(monthLabel("2026-11")).toBe("November 2026");
    expect(monthLabel("junk")).toBe("junk");
  });
});

describe("unlock reason", () => {
  it("needs 5-500 characters after trimming", () => {
    expect(unlockReasonProblem("")).toMatch(/At least 5/);
    expect(unlockReasonProblem("   abcd   ")).toMatch(/At least 5/);
    expect(unlockReasonProblem("Late leave approval")).toBeNull();
    expect(unlockReasonProblem("x".repeat(501))).toMatch(/At most 500/);
  });
});

describe("pending items", () => {
  it("reads naturally, and is empty when nothing waits", () => {
    expect(pendingBreakdown({ leave: 0, corrections: 0, lateMarks: 0, openPunches: 0 })).toBe("");
    expect(pendingBreakdown({ leave: 1, corrections: 0, lateMarks: 0, openPunches: 0 })).toBe("1 leave request");
    expect(pendingBreakdown({ leave: 2, corrections: 1, lateMarks: 0, openPunches: 3 })).toBe("2 leave requests, 1 correction and 3 open punch-outs");
    expect(pendingKindLabel("LATE_MARK")).toBe("Late-mark proposal");
  });

  it("are read from a 409 PAYROLL_PENDING_ITEMS, and from nothing else", () => {
    const err = { response: { status: 409, data: { code: "PAYROLL_PENDING_ITEMS", message: "x", details: { pending: { leave: 1, corrections: 0, lateMarks: 0, openPunches: 2, total: 3 }, items: [{ kind: "LEAVE", id: "a", userId: "u", name: "Eve", date: "2026-11-10", link: "/app/attendance/team" }] } } } };
    expect(pendingFromError(err)).toMatchObject({ pending: { total: 3 }, items: [{ id: "a" }] });
    expect(pendingFromError({ response: { data: { code: "PAYROLL_MONTH_ALREADY_LOCKED" } } })).toBeNull();
    expect(pendingFromError(new Error("network"))).toBeNull();
    expect(pendingFromError(undefined)).toBeNull();
  });

  it("the server's message is used only when it is text", () => {
    expect(serverMessage({ response: { data: { message: "November 2026 is already locked." } } }, "fallback")).toBe("November 2026 is already locked.");
    expect(serverMessage({ response: { data: new Blob(["x"]) } }, "fallback")).toBe("fallback");
    expect(serverMessage(null, "fallback")).toBe("fallback");
  });
});

describe("the lock controls", () => {
  it("are hidden while the feature is off or for anyone outside the payroll role", () => {
    expect(lockActions(state({ enabled: false }), true).show).toBe(false);
    expect(lockActions(state(), false).show).toBe(false);
    expect(lockActions(undefined, true).show).toBe(false);
  });

  it("offer Lock for an open month that is over, Unlock for a locked one", () => {
    expect(lockActions(state(), true)).toEqual({ show: true, canLock: true, canUnlock: false, why: null });
    expect(lockActions(state({ lockable: false }), true)).toMatchObject({ canLock: false, why: expect.stringMatching(/over in every timezone/) });
    expect(lockActions(state({ status: "LOCKED" }), true)).toMatchObject({ canLock: false, canUnlock: true });
    // A claim being taken (or left by a crash) can be cleared by an unlock.
    expect(lockActions(state({ status: "LOCKING" }), true)).toMatchObject({ canLock: false, canUnlock: true, why: expect.stringMatching(/being locked/) });
  });

  it("the locked line names who and when, in the viewer's timezone", () => {
    expect(lockedLine({ lockedBy: { id: "a", name: "Ada Admin" }, lockedAt: "2026-12-05T10:00:00.000Z" }, "UTC")).toBe("Locked by Ada Admin on 5 Dec 2026, 10:00");
    expect(lockedLine({ lockedBy: { id: "a", name: "Ada Admin" }, lockedAt: "2026-12-05T10:00:00.000Z" }, "Asia/Kolkata")).toBe("Locked by Ada Admin on 5 Dec 2026, 15:30");
    expect(lockedLine({ lockedBy: null, lockedAt: null })).toBe("Locked by an administrator");
  });
});

describe("exports", () => {
  it("a filtered file says so in its name", () => {
    expect(exportFilename("summary", "2026-11", false)).toBe("payroll-summary-2026-11.csv");
    expect(exportFilename("register", "2026-11", true)).toBe("attendance-register-2026-11-filtered.csv");
  });

  it("optional columns follow the rules the report was built under", () => {
    expect(optionalColumns({ rules: { absentIsUnpaid: false, workHours: true, lateMarks: false, lateness: true, attendance: true } })).toEqual({ late: true, lateMarks: false, workHours: true });
  });
});

describe("settings", () => {
  it("the Payroll section is listed and its switches read as words", () => {
    expect(settingsSections(false)).toContainEqual({ id: "payroll", label: "Payroll", group: "Attendance" });
    expect(valueText("payrollLockEnabled", true)).toBe("on");
    expect(valueText("payrollAbsentIsUnpaid", false)).toBe("off");
  });
});
