/**
 * HRMS phase 6, Task 2: the exit lifecycle's pure rules (services/hr-offboarding/exit-rules.ts; plan 6 D3, D4, D17) and the
 * day guards every exit write shares (exit-access.ts#assertHrExitLastDay / assertHrExitSubmittedOn; Task 1 review SF2).
 */
import { describe, expect, it } from "vitest";
import { HR_EXIT_DAY_MESSAGE, HR_EXIT_SUBMITTED_ON_MESSAGE } from "@timesheet/shared";
import { hrExitCutsNotice, hrExitDayAllowed, hrExitDaysToLastDay, hrExitPolicyLastDay, hrExitTransition } from "../../src/services/hr-offboarding/exit-rules.js";
import { assertHrExitLastDay, assertHrExitSubmittedOn } from "../../src/services/hr-offboarding/exit-access.js";

describe("hrExitPolicyLastDay (D3)", () => {
  it("adds the notice days across month and year ends, leap days included", () => {
    expect(hrExitPolicyLastDay("2026-12-15", 60)).toBe("2027-02-13");
    expect(hrExitPolicyLastDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(hrExitPolicyLastDay("2028-02-28", 1)).toBe("2028-02-29");
    expect(hrExitPolicyLastDay("2027-02-28", 1)).toBe("2027-03-01");
    expect(hrExitPolicyLastDay("2026-12-15", 0)).toBe("2026-12-15");
  });

  it("no rule, a negative or fractional count, or a malformed start is null", () => {
    expect(hrExitPolicyLastDay("2026-12-15", null)).toBeNull();
    expect(hrExitPolicyLastDay("2026-12-15", -1)).toBeNull();
    expect(hrExitPolicyLastDay("2026-12-15", 1.5)).toBeNull();
    expect(hrExitPolicyLastDay("15/12/2026", 30)).toBeNull();
  });
});

describe("the day window (D3)", () => {
  it("allows today to today + 365, both included", () => {
    expect(hrExitDayAllowed("2026-12-15", "2026-12-15")).toBe(true);
    expect(hrExitDayAllowed("2027-12-15", "2026-12-15")).toBe(true);
    expect(hrExitDayAllowed("2027-12-16", "2026-12-15")).toBe(false);
    expect(hrExitDayAllowed("2026-12-14", "2026-12-15")).toBe(false);
    expect(hrExitDayAllowed("2027-02-30", "2026-12-15")).toBe(false);
  });

  it("assertHrExitLastDay and assertHrExitSubmittedOn refuse with 422 HR_EXIT_DAY_INVALID and the fixed message", () => {
    expect(() => assertHrExitLastDay("2027-01-01", "2026-12-15")).not.toThrow();
    expect(() => assertHrExitLastDay("2026-12-14", "2026-12-15")).toThrow(expect.objectContaining({ statusCode: 422, code: "HR_EXIT_DAY_INVALID", message: HR_EXIT_DAY_MESSAGE }));
    expect(() => assertHrExitSubmittedOn("2026-11-15", "2026-12-15")).not.toThrow();
    expect(() => assertHrExitSubmittedOn("2026-11-14", "2026-12-15")).toThrow(
      expect.objectContaining({ statusCode: 422, code: "HR_EXIT_DAY_INVALID", message: HR_EXIT_SUBMITTED_ON_MESSAGE })
    );
    expect(() => assertHrExitSubmittedOn("2026-12-16", "2026-12-15")).toThrow(expect.objectContaining({ code: "HR_EXIT_DAY_INVALID" }));
  });
});

describe("hrExitCutsNotice (D3)", () => {
  it("a day before the policy day cuts the notice; on or after does not; no rule never does", () => {
    expect(hrExitCutsNotice("2027-02-12", "2027-02-13")).toBe(true);
    expect(hrExitCutsNotice("2027-02-13", "2027-02-13")).toBe(false);
    expect(hrExitCutsNotice("2027-03-01", "2027-02-13")).toBe(false);
    expect(hrExitCutsNotice("2026-12-15", null)).toBe(false);
  });
});

describe("hrExitTransition (D2, D4, D6, D7)", () => {
  it("the table", () => {
    const table = {
      manager_accept: { SUBMITTED: "ok", ACCEPTED: "repeat", WITHDRAWN: "closed", COMPLETED: "closed" },
      accept: { SUBMITTED: "ok", ACCEPTED: "repeat", WITHDRAWN: "closed", COMPLETED: "closed" },
      withdraw: { SUBMITTED: "ok", ACCEPTED: "closed", WITHDRAWN: "repeat", COMPLETED: "closed" },
      rescind: { SUBMITTED: "closed", ACCEPTED: "ok", WITHDRAWN: "repeat", COMPLETED: "closed" },
      interview: { SUBMITTED: "ok", ACCEPTED: "ok", WITHDRAWN: "closed", COMPLETED: "ok" },
      fnf_handoff: { SUBMITTED: "closed", ACCEPTED: "ok", WITHDRAWN: "closed", COMPLETED: "ok" }
    } as const;
    for (const [action, row] of Object.entries(table)) {
      for (const [status, want] of Object.entries(row)) {
        expect(hrExitTransition(status as never, action as never), `${action} ${status}`).toBe(want);
      }
    }
  });
});

describe("hrExitDaysToLastDay (D17)", () => {
  it("whole days, negative once passed, null without a day", () => {
    expect(hrExitDaysToLastDay("2026-12-15", "2026-12-15")).toBe(0);
    expect(hrExitDaysToLastDay("2027-01-14", "2026-12-15")).toBe(30);
    expect(hrExitDaysToLastDay("2026-12-10", "2026-12-15")).toBe(-5);
    expect(hrExitDaysToLastDay(null, "2026-12-15")).toBeNull();
  });
});
