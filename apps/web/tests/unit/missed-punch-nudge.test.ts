import { describe, expect, it } from "vitest";
import { DEFAULT_EXPECTED_START_MINUTE, NUDGE_GRACE_MINUTES, nudgeDismissKey, restsToday, shouldNudgeMissedPunch } from "../../src/lib/missed-punch-nudge";
import type { MyToday } from "../../src/services/attendance-api";

const base = { enabled: true, punchInMode: "OPTIONAL", isWorkingDay: true, status: "PENDING", record: null } as unknown as MyToday;
const late = DEFAULT_EXPECTED_START_MINUTE + NUDGE_GRACE_MINUTES;

describe("restsToday", () => {
  it("is a weekend, a holiday or leave, unless the person came in", () => {
    for (const status of ["WEEKEND", "HOLIDAY", "LEAVE"] as const) {
      expect(restsToday({ ...base, status, isWorkingDay: false })).toBe(true);
      expect(restsToday({ ...base, status, isWorkingDay: false, record: { id: "p" } as never })).toBe(false);
    }
  });
  it("is not a working day, nor the day of an account without punches, nor unknown", () => {
    expect(restsToday(base)).toBe(false);
    expect(restsToday({ ...base, isWorkingDay: false, punchInMode: "OFF" })).toBe(false);
    expect(restsToday({ enabled: false })).toBe(false);
    expect(restsToday(undefined)).toBe(false);
  });
});

describe("shouldNudgeMissedPunch", () => {
  it("waits for the default start plus grace", () => {
    expect(shouldNudgeMissedPunch({ today: base, nowMinute: late - 1, dismissed: false })).toBe(false);
    expect(shouldNudgeMissedPunch({ today: base, nowMinute: late, dismissed: false })).toBe(true);
  });
  it("prefers the shift, then the workspace start", () => {
    const shift = { ...base, expectedStartMinute: 540, shift: { startMinute: 480 } } as unknown as MyToday;
    expect(shouldNudgeMissedPunch({ today: shift, nowMinute: 510, dismissed: false })).toBe(true);
    const ws = { ...base, expectedStartMinute: 540 } as MyToday;
    expect(shouldNudgeMissedPunch({ today: ws, nowMinute: 569, dismissed: false })).toBe(false);
    expect(shouldNudgeMissedPunch({ today: ws, nowMinute: 570, dismissed: false })).toBe(true);
  });
  it("stays quiet when not applicable", () => {
    const n = (t: Partial<MyToday> | null | undefined, dismissed = false) => shouldNudgeMissedPunch({ today: t === null || t === undefined ? t : ({ ...base, ...t } as MyToday), nowMinute: 900, dismissed });
    expect(n(undefined)).toBe(false);
    expect(n({ enabled: false })).toBe(false);
    expect(n({ punchInMode: "OFF" })).toBe(false);
    expect(n({ isWorkingDay: false })).toBe(false);
    expect(n({ status: "LEAVE" })).toBe(false);
    expect(n({ status: "HOLIDAY" })).toBe(false);
    expect(n({ record: { id: "p" } as never })).toBe(false);
    expect(n({}, true)).toBe(false);
    expect(n({})).toBe(true);
  });
  it("keys dismissal by user and date", () => {
    expect(nudgeDismissKey("u1", "2026-12-09")).not.toBe(nudgeDismissKey("u2", "2026-12-09"));
    expect(nudgeDismissKey("u1", "2026-12-09")).not.toBe(nudgeDismissKey("u1", "2026-12-10"));
  });
});
