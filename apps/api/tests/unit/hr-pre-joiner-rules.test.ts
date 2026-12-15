/**
 * HRMS phase 4b, Task 3: the pre-joiner's pure rules (services/hr-pre-joiners/pre-joiner-rules.ts; plan 4b D1, D2, D3,
 * D5, D8, D10, D16). No database, no clock: every day is passed in.
 */
import { describe, expect, it } from "vitest";
import { hrPreJoinerStatuses } from "@timesheet/shared";
import {
  hrPreJoinerConvertDateAllowed,
  hrPreJoinerJoinState,
  hrPreJoinerPlannedDateAllowed,
  hrPreJoinerRetainUntil,
  hrPreJoinerTransition,
  hrSeatHeadroomView,
  isHrPreJoinerActive,
  type HrPreJoinerAction
} from "../../src/services/hr-pre-joiners/pre-joiner-rules.js";

describe("pre-joiner rules", () => {
  it("hrPreJoinerJoinState: yesterday past -1, today, tomorrow upcoming 1, across a month end", () => {
    expect(hrPreJoinerJoinState("2026-12-14", "2026-12-15")).toEqual({ joinState: "past", daysToJoin: -1 });
    expect(hrPreJoinerJoinState("2026-12-15", "2026-12-15")).toEqual({ joinState: "today", daysToJoin: 0 });
    expect(hrPreJoinerJoinState("2026-12-16", "2026-12-15")).toEqual({ joinState: "upcoming", daysToJoin: 1 });
    expect(hrPreJoinerJoinState("2027-01-02", "2026-12-30")).toEqual({ joinState: "upcoming", daysToJoin: 3 });
    expect(hrPreJoinerJoinState("2026-02-27", "2026-03-01")).toEqual({ joinState: "past", daysToJoin: -2 });
  });

  it("hrPreJoinerPlannedDateAllowed: 30 days ago and 365 ahead are allowed; 31 ago and 366 ahead are not", () => {
    const today = "2026-12-15";
    expect(hrPreJoinerPlannedDateAllowed("2026-11-15", today)).toBe(true); // 30 days ago
    expect(hrPreJoinerPlannedDateAllowed("2026-11-14", today)).toBe(false); // 31 days ago
    expect(hrPreJoinerPlannedDateAllowed("2027-12-15", today)).toBe(true); // 365 ahead
    expect(hrPreJoinerPlannedDateAllowed("2027-12-16", today)).toBe(false); // 366 ahead
    expect(hrPreJoinerPlannedDateAllowed(today, today)).toBe(true);
  });

  it("hrPreJoinerConvertDateAllowed is 30 days either side, inclusive", () => {
    const today = "2026-12-15";
    expect(hrPreJoinerConvertDateAllowed("2026-11-15", today)).toBe(true);
    expect(hrPreJoinerConvertDateAllowed("2026-11-14", today)).toBe(false);
    expect(hrPreJoinerConvertDateAllowed("2027-01-14", today)).toBe(true);
    expect(hrPreJoinerConvertDateAllowed("2027-01-15", today)).toBe(false);
    expect(hrPreJoinerConvertDateAllowed(today, today)).toBe(true);
  });

  it("hrPreJoinerRetainUntil is the withdrawal's server-zone day + 180, and null unless WITHDRAWN", () => {
    const at = new Date("2026-12-15T12:00:00Z");
    expect(hrPreJoinerRetainUntil("WITHDRAWN", at, "UTC")).toBe("2027-06-13");
    // 20:00 UTC on the 15th is already the 16th in Kolkata: the server zone's day counts.
    expect(hrPreJoinerRetainUntil("WITHDRAWN", new Date("2026-12-15T20:00:00Z"), "Asia/Kolkata")).toBe("2027-06-14");
    expect(hrPreJoinerRetainUntil("WITHDRAWN", null, "UTC")).toBeNull();
    for (const status of ["OFFERED", "ACCEPTED", "JOINED"] as const) expect(hrPreJoinerRetainUntil(status, at, "UTC")).toBeNull();
  });

  it("hrPreJoinerTransition covers every status and action: repeats, closed and changed (D3)", () => {
    const actions: HrPreJoinerAction[] = ["edit", "accept", "withdraw", "convert", "start", "upload"];
    const table = Object.fromEntries(hrPreJoinerStatuses.map((s) => [s, Object.fromEntries(actions.map((a) => [a, hrPreJoinerTransition(s, a)]))]));
    expect(table).toEqual({
      OFFERED: { edit: "ok", accept: "ok", withdraw: "ok", convert: "changed", start: "ok", upload: "ok" },
      ACCEPTED: { edit: "ok", accept: "repeat", withdraw: "ok", convert: "ok", start: "ok", upload: "ok" },
      JOINED: { edit: "closed", accept: "closed", withdraw: "closed", convert: "closed", start: "closed", upload: "closed" },
      WITHDRAWN: { edit: "closed", accept: "closed", withdraw: "repeat", convert: "closed", start: "closed", upload: "closed" }
    });
  });

  it("hrSeatHeadroomView never reports negative free seats", () => {
    expect(hrSeatHeadroomView({ limit: 10, used: 7 }, 2)).toEqual({ limit: 10, used: 7, free: 3, acceptedWaiting: 2 });
    expect(hrSeatHeadroomView({ limit: 10, used: 10 }, 1)).toEqual({ limit: 10, used: 10, free: 0, acceptedWaiting: 1 });
    expect(hrSeatHeadroomView({ limit: 5, used: 8 }, 0)).toEqual({ limit: 5, used: 8, free: 0, acceptedWaiting: 0 });
  });

  it("isHrPreJoinerActive is OFFERED or ACCEPTED (D10)", () => {
    expect(hrPreJoinerStatuses.filter(isHrPreJoinerActive)).toEqual(["OFFERED", "ACCEPTED"]);
  });
});
