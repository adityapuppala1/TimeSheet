/**
 * 7.x leave coverage warning (leave-coverage.service.ts): the pure maths, and the loaders against the
 * in-memory tenant of the leave tests (tests/helpers/leave-world.ts).
 *
 * Covered: strict "more than" for the share and the count, approved vs pending, half days, the
 * request's own working days (weekends and the applicant's holidays skipped), a group too small or
 * missing, names only for approvers and only within their Team scope, the applicant's counts-only
 * view, the Team calendar's days, and "off = nothing". Advisory only: nothing here blocks anything.
 * No mail is involved; the SMTP layer is mocked anyway.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

type Row = Record<string, any>;

let world: LeaveWorld = emptyWorld();
let client: Record<string, any> = fakePrisma(world);

vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_t, key: string) => client[key] }) }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: async () => true,
  getPlanningEntitlements: async () => ({ attendanceEnabled: true, leaveManagementEnabled: true })
}));
vi.mock("../../src/services/planning.service.js", () => ({
  getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 })
}));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn().mockResolvedValue({ ok: true, status: "SENT" }) }));

const cov = await import("../../src/services/leave-coverage.service.js");

const ADMIN = { id: "admin", role: "ADMIN" };
const MGR = { id: "mgr", role: "MANAGER" };
const EMP = { id: "emp", role: "EMPLOYEE" };
const day = (k: string) => new Date(`${k}T00:00:00Z`);

let seq = 0;
function leave(userId: string, start: string, end = start, extra: Row = {}) {
  world.leaveRequest.push({ id: `lr-${++seq}`, userId, leaveTypeId: "type-CL", status: "APPROVED", startDate: day(start), endDate: day(end), startHalf: "FULL", endHalf: "FULL", ...extra });
}

/**
 * Engineering has 10 people: emp, e1..e4 (reporting to mgr), e5..e9 (reporting to lead).
 * Fri 18 Dec: e1 approved, e2 approved half, e5 approved, e3 pending.
 */
function reset(settings: Row = {}) {
  world = emptyWorld();
  Object.assign(world.settings, {
    attendanceEnabled: true,
    leaveEnabled: true,
    coverageWarningEnabled: true,
    coverageThresholdPercent: 30,
    coverageThresholdPeople: null,
    coverageGroupBy: "DEPARTMENT",
    coverageMinGroupSize: 4,
    ...settings
  });
  client = fakePrisma(world);
  const add = (id: string, extra: Row = {}) => addUser(world, { id, name: `${id} Person`, department: "Engineering", ...extra });
  add("admin", { role: "ADMIN", department: null });
  add("mgr", { role: "MANAGER", department: null });
  add("lead", { role: "TEAM_LEAD", department: null });
  add("emp", { managerId: "mgr" });
  for (const id of ["e1", "e2", "e3", "e4"]) add(id, { managerId: "mgr" });
  for (const id of ["e5", "e6", "e7", "e8", "e9"]) add(id, { managerId: "lead" });
  add("t1", { department: "Tiny" });
  add("t2", { department: "Tiny" });
  add("loner", { department: null });
  addType(world, { code: "CL", name: "Casual leave" });
  world.holidayCalendar.push({ id: "cal", name: "Default", isDefault: true, scopeEmploymentTypes: [], scopeSiteIds: [] });
  leave("e1", "2026-12-18");
  leave("e2", "2026-12-18", "2026-12-18", { startHalf: "FIRST_HALF", endHalf: "FIRST_HALF" });
  leave("e5", "2026-12-18");
  leave("e3", "2026-12-18", "2026-12-18", { status: "PENDING" });
}

beforeEach(() => reset());

const REQ = { userId: "emp", startDate: "2026-12-18", endDate: "2026-12-21", startHalf: "FULL" as const, endHalf: "FULL" as const };

describe("the maths (pure)", () => {
  it("fires only when MORE than the share or the count would be off", () => {
    expect(cov.exceedsCoverage(3, 10, { thresholdPercent: 30, thresholdPeople: null })).toBe(false);
    expect(cov.exceedsCoverage(3.5, 10, { thresholdPercent: 30, thresholdPeople: null })).toBe(true);
    expect(cov.exceedsCoverage(3, 10, { thresholdPercent: null, thresholdPeople: 3 })).toBe(false);
    expect(cov.exceedsCoverage(4, 10, { thresholdPercent: null, thresholdPeople: 3 })).toBe(true);
    expect(cov.exceedsCoverage(2, 10, { thresholdPercent: 90, thresholdPeople: 1 })).toBe(true);
    expect(cov.exceedsCoverage(5, 0, { thresholdPercent: 1, thresholdPeople: 1 })).toBe(false);
  });

  it("approved and pending are counted apart; a half day is half; a person is never more than one", () => {
    const others = [
      { userId: "a", days: new Map([["d", { approved: 1, pending: 0 }]]) },
      { userId: "b", days: new Map([["d", { approved: 0.5, pending: 1 }]]) },
      { userId: "c", days: new Map([["d", { approved: 0, pending: 1 }]]) }
    ];
    const [d] = cov.coverageDays([{ date: "d", portion: 0.5 }], others, 10, { thresholdPercent: 30, thresholdPeople: null });
    expect(d).toMatchObject({ approvedOff: 1.5, pendingOff: 1.5, wouldBeOff: 2, over: false, overWithPending: true });
    expect(d.names).toBeUndefined();
  });

  it("the sentence names the worst day and how many more", () => {
    const days = cov.coverageDays([{ date: "2026-12-18", portion: 1 }, { date: "2026-12-21", portion: 1 }], [{ userId: "a", days: new Map([["2026-12-18", { approved: 1, pending: 0 }], ["2026-12-21", { approved: 1, pending: 0 }]]) }], 4, { thresholdPercent: 30, thresholdPeople: null });
    expect(cov.coverageSentence(days, "Engineering")).toBe("2 of 4 in Engineering would be off on 18 Dec (and 1 more day)");
    expect(cov.coverageSentence([], "Engineering")).toBeNull();
  });

  it("off, or on without any threshold, means no config", () => {
    expect(cov.coverageConfigOf({ coverageWarningEnabled: false, coverageThresholdPercent: 30 })).toBeNull();
    expect(cov.coverageConfigOf({ coverageWarningEnabled: true, coverageThresholdPercent: null, coverageThresholdPeople: null })).toBeNull();
    expect(cov.coverageConfigOf({ coverageWarningEnabled: true, coverageThresholdPeople: 3 })).toMatchObject({ thresholdPercent: null, thresholdPeople: 3, groupBy: "DEPARTMENT", minGroupSize: 4 });
  });
});

describe("coverage for a request", () => {
  it("counts the group's approved and pending leave on the request's working days only", async () => {
    const r = (await cov.coverageForRequests([REQ], MGR))!.get("request-0")!;
    expect(r).toMatchObject({ evaluated: true, group: { kind: "DEPARTMENT", label: "Engineering", size: 10 } });
    // Sat 19 and Sun 20 are not working days.
    expect(r.days.map((d) => d.date)).toEqual(["2026-12-18", "2026-12-21"]);
    expect(r.days[0]).toMatchObject({ approvedOff: 2.5, pendingOff: 1, wouldBeOff: 3.5, over: true, overWithPending: true });
    expect(r.days[1]).toMatchObject({ approvedOff: 0, wouldBeOff: 1, over: false });
    expect(r.message).toBe("3.5 of 10 in Engineering would be off on 18 Dec");
  });

  it("an approver sees only the names of people in their own scope; an admin sees all", async () => {
    const mgr = (await cov.coverageForRequests([REQ], MGR))!.get("request-0")!;
    expect(mgr.days[0].names).toEqual({ approved: ["e1 Person", "e2 Person"], pending: ["e3 Person"] });
    const admin = (await cov.coverageForRequests([REQ], ADMIN))!.get("request-0")!;
    expect(admin.days[0].names).toEqual({ approved: ["e1 Person", "e2 Person", "e5 Person"], pending: ["e3 Person"] });
    // An employee viewer has no Team scope: no names at all.
    const emp = (await cov.coverageForRequests([REQ], EMP))!.get("request-0")!;
    expect(emp.days[0].names).toEqual({ approved: [], pending: [] });
  });

  it("the applicant sees counts only, never a name", async () => {
    const r = (await cov.coverageForApplicant("emp", { startDate: "2026-12-18", endDate: "2026-12-18", startHalf: "FULL", endHalf: "FULL" }))!;
    expect(r.days[0]).toMatchObject({ approvedOff: 2.5, pendingOff: 1, over: true });
    expect(r.days[0]).not.toHaveProperty("names");
    expect(JSON.stringify(r)).not.toMatch(/e[1-9] Person/);
  });

  it("a half-day request adds half; a people count is strict too", async () => {
    reset({ coverageThresholdPercent: null, coverageThresholdPeople: 3 });
    const half = (await cov.coverageForRequests([{ ...REQ, endDate: "2026-12-18", startHalf: "FIRST_HALF", endHalf: "FIRST_HALF" }], null))!.get("request-0")!;
    expect(half.days[0]).toMatchObject({ portion: 0.5, wouldBeOff: 3, over: false, overWithPending: true });
    const full = (await cov.coverageForRequests([{ ...REQ, endDate: "2026-12-18" }], null))!.get("request-0")!;
    expect(full.days[0]).toMatchObject({ wouldBeOff: 3.5, over: true });
  });

  it("the applicant's own holidays are not judged", async () => {
    world.holiday.push({ id: "h1", calendarId: "cal", date: day("2026-12-21"), name: "Holiday", isOptional: false });
    const r = (await cov.coverageForRequests([REQ], null))!.get("request-0")!;
    expect(r.days.map((d) => d.date)).toEqual(["2026-12-18"]);
  });

  it("a saved request is not counted against itself", async () => {
    leave("e4", "2026-12-18", "2026-12-18", { id: "own", status: "PENDING" });
    const r = (await cov.coverageForRequests([{ id: "own", userId: "e4", startDate: "2026-12-18", endDate: "2026-12-18", startHalf: "FULL", endHalf: "FULL" }], ADMIN))!.get("own")!;
    expect(r.days[0]).toMatchObject({ approvedOff: 2.5, pendingOff: 1, wouldBeOff: 3.5 });
  });

  it("a group below the minimum size, or no group, is not judged", async () => {
    const results = (await cov.coverageForRequests([{ ...REQ, userId: "t1" }, { ...REQ, userId: "loner" }], ADMIN))!;
    expect(results.get("request-0")).toMatchObject({ evaluated: false, reason: "GROUP_TOO_SMALL", group: null, days: [], message: null });
    expect(results.get("request-1")).toMatchObject({ evaluated: false, reason: "NO_GROUP" });
  });

  it("groups by manager's team when set", async () => {
    reset({ coverageGroupBy: "MANAGER" });
    const r = (await cov.coverageForRequests([REQ], MGR))!.get("request-0")!;
    // emp + e1..e4; e5 reports to someone else and is not counted.
    expect(r.group).toEqual({ kind: "MANAGER", label: "mgr Person's team", size: 5 });
    expect(r.days[0]).toMatchObject({ approvedOff: 1.5, pendingOff: 1, wouldBeOff: 2.5, over: true });
  });

  it("returns nothing while the warning is off", async () => {
    reset({ coverageWarningEnabled: false });
    expect(await cov.coverageForRequests([REQ], ADMIN)).toBeNull();
    expect(await cov.coverageForApplicant("emp", REQ)).toBeNull();
    expect(await cov.teamCalendarCoverage(MGR, "2026-12-14", "2026-12-20")).toEqual({ enabled: false, days: [] });
  });
});

describe("the Team calendar", () => {
  it("marks days over the threshold, with pending counted apart, in counts only", async () => {
    let r = await cov.teamCalendarCoverage(MGR, "2026-12-14", "2026-12-20");
    // 2.5 of 10 approved is 25%: over only with the pending one.
    expect(r.days).toEqual([{ date: "2026-12-18", groups: [{ label: "Engineering", size: 10, approvedOff: 2.5, pendingOff: 1, over: false, overWithPending: true }] }]);
    leave("e4", "2026-12-18");
    r = await cov.teamCalendarCoverage(MGR, "2026-12-14", "2026-12-20");
    expect(r.days[0].groups[0]).toMatchObject({ approvedOff: 3.5, over: true });
    expect(JSON.stringify(r)).not.toMatch(/Person/);
  });

  it("is for managers and admins only", async () => {
    await expect(cov.teamCalendarCoverage(EMP, "2026-12-14", "2026-12-20")).rejects.toMatchObject({ statusCode: 403 });
  });

  it("ends on the last day a date can have", async () => {
    // The next day key sorted before it, so the loop went on for ever; the spy makes that a failure, not a hang.
    const real = Date.prototype.toISOString;
    let calls = 0;
    const spy = vi.spyOn(Date.prototype, "toISOString").mockImplementation(function (this: Date) {
      if (++calls > 5000) throw new Error("the loop does not end");
      return real.call(this);
    });
    await expect(cov.teamCalendarCoverage(MGR, "9999-12-31", "9999-12-31")).rejects.toMatchObject({ statusCode: 422 });
    spy.mockRestore();
  });
});
