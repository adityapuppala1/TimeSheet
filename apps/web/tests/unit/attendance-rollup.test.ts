import { describe, expect, it } from "vitest";
import { cellFor, pctOf, presenceOn, punchHours, rollupPerson, rollupTeam, type Cell, type CellInput } from "../../src/lib/attendance-rollup";

const TODAY = "2026-11-18";
const base = (over: Partial<CellInput>): CellInput => ({ date: "2026-11-16", today: TODAY, day: { status: "PRESENT", punchInAt: "2026-11-16T09:00:00" }, pendingLeave: false, lateness: null, ...over });
const kind = (over: Partial<CellInput>) => cellFor(base(over)).kind;

describe("cellFor", () => {
  it("maps the server statuses", () => {
    expect(kind({ day: { status: "WEEKEND" } })).toBe("WEEKEND");
    expect(kind({ day: { status: "HOLIDAY", holidayName: "Diwali" } })).toBe("HOLIDAY");
    expect(kind({ day: { status: "LEAVE", leaveTypeCode: "PL" } })).toBe("LEAVE");
    expect(kind({ day: { status: "ABSENT" } })).toBe("ABSENT");
    expect(kind({ day: undefined })).toBe("UNKNOWN");
  });
  it("a half day of leave on a punched day is HALF, not LEAVE", () => {
    expect(kind({ day: { status: "PRESENT", halfDay: "FIRST_HALF", leaveTypeCode: "CL" } })).toBe("HALF");
  });
  it("is LATE only with lateness on and a punch after the expected start", () => {
    const punchInAt = new Date(2026, 10, 16, 10, 30).toISOString();
    expect(kind({ day: { status: "PRESENT", punchInAt } })).toBe("PRESENT");
    expect(kind({ day: { status: "PRESENT", punchInAt }, lateness: { enabled: true, expectedStartMinute: 570 } })).toBe("LATE");
    expect(kind({ day: { status: "PRESENT", punchInAt }, lateness: { enabled: false, expectedStartMinute: 570 } })).toBe("PRESENT");
    const early = new Date(2026, 10, 16, 9, 0).toISOString();
    expect(kind({ day: { status: "PRESENT", punchInAt: early }, lateness: { enabled: true, expectedStartMinute: 570 } })).toBe("PRESENT");
  });
  it("a pending request turns an unexcused day into pending leave, but never overrides a punch", () => {
    expect(kind({ day: { status: "ABSENT" }, pendingLeave: true })).toBe("LEAVE_PENDING");
    expect(kind({ day: { status: "PENDING" }, date: "2026-11-20", pendingLeave: true })).toBe("LEAVE_PENDING");
    expect(kind({ day: { status: "PRESENT" }, pendingLeave: true })).toBe("PRESENT");
  });
  it("separates today (not yet in) from the future (blank)", () => {
    expect(kind({ day: { status: "PENDING" }, date: TODAY })).toBe("NOT_YET");
    expect(kind({ day: { status: "PENDING" }, date: "2026-11-19" })).toBe("FUTURE");
  });
});

describe("punchHours", () => {
  it("needs both ends and rounds to a decimal", () => {
    expect(punchHours("2026-11-16T09:00:00Z", "2026-11-16T17:30:00Z")).toBe(8.5);
    expect(punchHours("2026-11-16T09:00:00Z", null)).toBeNull();
    expect(punchHours("2026-11-16T09:00:00Z", "2026-11-16T08:00:00Z")).toBeNull();
  });
});

const c = (kind: Cell["kind"], hours: number | null = null): Cell => ({ kind, hours, punchInAt: null, punchOutAt: null, leaveCode: null, holidayName: null });

describe("attendance % (the server's presenceRate: present / (present + absent))", () => {
  it("excludes weekends, holidays, leave, today-not-in and the future from the denominator", () => {
    const r = rollupPerson([c("PRESENT", 8), c("LATE", 7.5), c("ABSENT"), c("WEEKEND"), c("HOLIDAY"), c("LEAVE"), c("NOT_YET"), c("FUTURE"), c("LEAVE_PENDING")]);
    expect(r).toMatchObject({ present: 2, absent: 1, elapsed: 3, late: 1, leaveDays: 1, pct: 67, hours: 15.5 });
  });
  it("a half-day punched day counts present and half a leave day", () => {
    const r = rollupPerson([c("HALF"), c("PRESENT")]);
    expect(r).toMatchObject({ present: 2, elapsed: 2, leaveDays: 0.5, pct: 100 });
  });
  it("is null, never 0 or NaN, before any working day has elapsed", () => {
    expect(rollupPerson([c("WEEKEND"), c("FUTURE")]).pct).toBeNull();
    expect(pctOf(0, 0)).toBeNull();
    expect(pctOf(0, 4)).toBe(0);
  });
  it("the team figure is pooled, not an average of averages", () => {
    const a = rollupPerson([c("PRESENT")]); // 100% on 1 day
    const b = rollupPerson([c("PRESENT"), c("ABSENT"), c("ABSENT"), c("ABSENT")]); // 25% on 4 days
    const t = rollupTeam([a, b]);
    expect(t.pct).toBe(40); // 2 present of 5, not (100 + 25) / 2
    expect(t).toMatchObject({ absent: 3, people: 2 });
  });
  it("an empty team has no figure", () => {
    expect(rollupTeam([]).pct).toBeNull();
  });
});

describe("presenceOn", () => {
  it("counts who was in, absent or on leave that day", () => {
    expect(presenceOn([c("PRESENT"), c("LATE"), c("ABSENT"), c("LEAVE"), c("LEAVE_PENDING"), c("WEEKEND")])).toEqual({ present: 2, absent: 1, leave: 2, total: 5 });
  });
});
