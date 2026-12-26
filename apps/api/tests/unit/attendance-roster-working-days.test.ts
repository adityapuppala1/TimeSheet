/**
 * A published roster day in everything that counts working days (programme phase 9 D25): leave, its notice and the sandwich rule, comp-off,
 * the payroll month and the weekly digest. Only the days with a row change. An assigned Tuesday-to-Saturday shift never moved any of
 * these, and still does not.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, credit, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

const plan = vi.hoisted(() => ({ attendance: true }));
let world: LeaveWorld = emptyWorld();
let client: Record<string, unknown> = fakePrisma(world);
vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_t, key: string) => client[key] }) }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: async (_org: string, key: string) => plan.attendance || key !== "attendanceEnabled", getPlanningEntitlements: async () => ({}) }));
vi.mock("../../src/services/planning.service.js", () => ({ getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 }) }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: async () => undefined }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: async () => undefined }));
vi.mock("../../src/services/domain-events.js", () => ({ emitDomainEvent: () => undefined }));

const leave = await import("../../src/services/leave.service.js");
const compOff = await import("../../src/services/comp-off.service.js");
const shifts = await import("../../src/services/attendance-shift.service.js");
const wfh = await import("../../src/services/work-from-home.service.js");
const payroll = await import("../../src/services/payroll-export.service.js");
const { wfhWorkingDays } = await import("../../src/services/wfh-calc.js");
const { buildDailyStatus, weekDays } = await import("../../src/services/weekly-digest-daily-status.service.js");

const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
// Monday 23 November 2026. FRI..MON is the weekend after.
const NOW = new Date("2026-11-23T05:00:00Z");
const [FRI, SAT, SUN, MON] = ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"];
const rostered = (date: string, kind: "SHIFT" | "OFF" = "SHIFT", userId = "emp") => {
  const at = kind === "SHIFT" ? { startMinute: 540, endMinute: 1020 } : { startMinute: null, endMinute: null };
  world.attendanceRosterDay!.push({ userId, date: day(date), kind, shiftId: null, shiftName: null, ...at, breakMinutes: 0, graceMinutes: 0, shiftWeekdays: [1, 2, 3, 4, 5] });
};
const preview = (code: string, start: string, end: string) => leave.previewLeave("emp", { typeId: `type-${code}`, start, end }, NOW);
const apply = async (code: string, startDate: string, endDate: string) => (await leave.applyLeave({ userId: "emp", leaveTypeCode: code, startDate, endDate, source: "WEB", actorId: "emp", now: NOW })).request;

beforeEach(() => {
  world = { ...emptyWorld(), attendanceRosterDay: [], attendanceRecord: [] };
  Object.assign(world.settings, { attendanceEnabled: true, rosterEnabled: true });
  plan.attendance = true;
  client = fakePrisma(world);
  addUser(world, { id: "emp" });
  addUser(world, { id: "ben" });
  addType(world, { code: "PL", requiresApproval: false });
  addType(world, { code: "SW", requiresApproval: false, sandwichRule: true });
  for (const code of ["PL", "SW"]) credit(world, "emp", `type-${code}`, 2026, 20);
});

describe("leave", () => {
  it("costs a rostered Saturday and not a rostered day off, in the preview and in the request", async () => {
    expect((await preview("PL", FRI, MON)).days).toBe(2);
    rostered(SAT);
    rostered(MON, "OFF");
    rostered(SUN, "SHIFT", "ben");
    const seen = await preview("PL", FRI, MON);
    expect(seen.days).toBe(2);
    expect(seen.excluded.map((e) => e.date)).toEqual([SUN, MON]);
    expect((await apply("PL", FRI, SAT)).days).toBe(2);
    await expect(apply("PL", MON, MON)).rejects.toMatchObject({ code: "LEAVE_NO_WORKING_DAYS" });
  });

  it("encloses a rostered day off, and not a rostered Saturday", async () => {
    rostered(SAT);
    expect(await preview("SW", FRI, MON)).toMatchObject({ days: 4, sandwiched: [SUN] });
    rostered("2026-12-02", "OFF");
    expect(await preview("SW", "2026-12-01", "2026-12-03")).toMatchObject({ days: 3, sandwiched: ["2026-12-02"] });
  });

  it("gives notice in the days that are worked", async () => {
    addType(world, { code: "NT", requiresApproval: false, minNoticeWorkingDays: 5, shortNoticeRule: "WARN" });
    credit(world, "emp", "type-NT", 2026, 20);
    expect((await preview("NT", MON, MON)).notice?.givenDays).toBe(4);
    rostered(SAT);
    expect((await preview("NT", MON, MON)).notice?.givenDays).toBe(5);
    rostered("2026-11-25", "OFF");
    expect((await preview("NT", MON, MON)).notice?.givenDays).toBe(4);
  });

  it("does not go by an assigned shift, as before", async () => {
    const saturdays = { userId: "emp", managerId: null, effectiveFrom: day("2026-01-01"), effectiveTo: null, shift: { id: "s", name: "S", startMinute: 540, endMinute: 1020, breakMinutes: 0, workingDays: [2, 3, 4, 5, 6] } };
    client.attendanceShiftAssignment = { findMany: async () => [saturdays] };
    expect((await preview("PL", FRI, MON)).days).toBe(2);
  });
});

it("work from home is requested for the rostered days", async () => {
  const asked: Array<Record<string, unknown>> = [];
  client.workFromHomeRequest = {
    findMany: async () => [],
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: "w1", source: "WEB", createdAt: NOW, ...data };
      asked.push(row);
      return row;
    }
  };
  Object.assign(world.settings, { wfhEnabled: true, wfhRequiresApproval: false });
  world.users[0].workMode = "OFFICE";
  rostered(SAT);
  rostered(MON, "OFF");
  await wfh.requestWfh({ userId: "emp", startDate: FRI, endDate: MON, now: NOW } as Parameters<typeof wfh.requestWfh>[0]);
  expect(asked[0]).toMatchObject({ days: 2, dayKeys: [FRI, SAT] });
  await expect(wfh.requestWfh({ userId: "emp", startDate: MON, endDate: MON, now: NOW } as Parameters<typeof wfh.requestWfh>[0])).rejects.toMatchObject({ code: "WFH_NO_WORKING_DAYS" });
});

it("work from home asks for the rostered days", () => {
  const roster: Record<string, boolean> = { [SAT]: true, [MON]: false };
  expect(wfhWorkingDays(FRI, MON, { workingDays: [1, 2, 3, 4, 5], isHoliday: () => false, worksOn: (d) => roster[d] ?? null })).toEqual([FRI, SAT]);
});

describe("comp-off", () => {
  const eligible = async (date: string) => {
    world.timesheet.push({ userId: "emp", workDate: day(date), totalHours: 8, status: "SUBMITTED", deletedAt: null });
    const { eligible: yes, dayKind } = await compOff.compOffEligibility("emp", date, NOW);
    return { yes, dayKind };
  };
  it("is for a rostered day off, and not for a rostered Saturday", async () => {
    rostered("2026-11-21");
    rostered("2026-11-18", "OFF");
    expect(await eligible("2026-11-21")).toEqual({ yes: false, dayKind: null });
    expect(await eligible("2026-11-18")).toEqual({ yes: true, dayKind: "WEEKEND" });
    expect(await eligible("2026-11-22")).toEqual({ yes: true, dayKind: "WEEKEND" });
  });
});

describe("the payroll month", () => {
  const booked = (code: string, from: string, to: string, days: number) =>
    world.leaveRequest.push({ id: `${code}${from}`, userId: "emp", leaveTypeId: `type-${code}`, startDate: day(from), endDate: day(to), startHalf: "FULL", endHalf: "FULL", days, leaveYear: 2026, status: "APPROVED" });
  const row = async () => (await payroll.buildPayrollReport("2026-11", { now: new Date("2026-12-05T10:00:00Z") })).rows.find((r) => r.userId === "emp")!;

  it("pays the days the request cost, however it was rostered when it was asked for", async () => {
    rostered(SAT);
    booked("PL", FRI, MON, 3);
    expect(await row()).toMatchObject({ leave: { PL: 3 }, sandwichDays: 0 });
    // With the rule: Friday, the weekend and Monday, whether the Saturday is worked or enclosed.
    world.leaveRequest = [];
    client = fakePrisma(world);
    booked("SW", FRI, MON, 4);
    expect(await row()).toMatchObject({ leave: { SW: 4 }, sandwichDays: 2 });
  });

  it("pays a request from before its days were stored what it was debited, when a roster is published over it", async () => {
    booked("PL", "2026-11-23", FRI, 5);
    rostered("2026-11-25", "OFF");
    expect(await row()).toMatchObject({ leave: { PL: 5 }, sandwichDays: 0 });
    world.leaveRequest = [];
    client = fakePrisma(world);
    booked("PL", FRI, MON, 2);
    rostered(SAT);
    expect(await row()).toMatchObject({ leave: { PL: 2 }, sandwichDays: 0 });
  });

  it("counts such a request by the roster of now when its days cannot be rebuilt", async () => {
    booked("PL", "2026-11-23", FRI, 4);
    rostered("2026-11-25", "OFF");
    expect(await row()).toMatchObject({ leave: { PL: 4 }, sandwichDays: 0 });
  });
});

/** The roster of the days after the request: published over it, or taken away again. Payroll still pays what the balance was debited. */
describe("leave booked first and rostered afterwards", () => {
  type Half = "FULL" | "FIRST_HALF" | "SECOND_HALF";
  const DEC = new Date("2027-01-05T10:00:00Z");
  const rowOf = async (month: string) => (await payroll.buildPayrollReport(month, { now: DEC })).rows.find((r) => r.userId === "emp")!;
  const ask = async (code: string, startDate: string, endDate: string, halves: { startHalf?: Half; endHalf?: Half } = {}) =>
    (await leave.applyLeave({ userId: "emp", leaveTypeCode: code, startDate, endDate, ...halves, source: "WEB", actorId: "emp", now: NOW })).request.days;
  const debited = (code: string) => -world.leaveBalanceLedger.filter((l) => l.leaveTypeId === `type-${code}` && Number(l.delta) < 0).reduce((sum, l) => sum + Number(l.delta), 0);
  const clear = () => world.attendanceRosterDay!.splice(0);

  beforeEach(() => {
    addType(world, { code: "UL", isPaid: false, requiresApproval: false });
    addType(world, { code: "US", isPaid: false, requiresApproval: false, sandwichRule: true });
  });

  const CASES: Array<{ name: string; code: string; from: string; to: string; halves?: { startHalf?: Half; endHalf?: Half }; before?: () => void; after: () => void; days: number; sandwich?: number; absentLess?: number }> = [
    { name: "unpaid, Saturday added", code: "UL", from: FRI, to: MON, after: () => rostered(SAT), days: 2 },
    { name: "unpaid, Monday off", code: "UL", from: FRI, to: MON, after: () => rostered(MON, "OFF"), days: 2 },
    { name: "paid, Saturday added", code: "PL", from: FRI, to: MON, after: () => rostered(SAT), days: 2 },
    { name: "paid, a day off inside the week", code: "PL", from: "2026-11-23", to: FRI, after: () => rostered("2026-11-25", "OFF"), days: 5 },
    { name: "unpaid, the Saturday asked for is cleared", code: "UL", from: FRI, to: MON, before: () => rostered(SAT), after: clear, days: 3 },
    { name: "unpaid, the Monday off is cleared", code: "UL", from: FRI, to: MON, before: () => rostered(MON, "OFF"), after: clear, days: 1 },
    { name: "half days at both ends, Saturday added", code: "UL", from: FRI, to: MON, halves: { startHalf: "SECOND_HALF", endHalf: "FIRST_HALF" }, after: () => rostered(SAT), days: 1 },
    { name: "a half day, then rostered off", code: "PL", from: FRI, to: FRI, halves: { startHalf: "SECOND_HALF", endHalf: "SECOND_HALF" }, after: () => rostered(FRI, "OFF"), days: 0.5, absentLess: 1 },
    { name: "the sandwich rule, Saturday added", code: "SW", from: FRI, to: MON, after: () => rostered(SAT), days: 4, sandwich: 2 },
    { name: "the sandwich rule unpaid, Monday off", code: "US", from: FRI, to: MON, after: () => rostered(MON, "OFF"), days: 4, sandwich: 2 },
    { name: "the sandwich rule, the Saturday asked for is cleared", code: "SW", from: FRI, to: MON, before: () => rostered(SAT), after: clear, days: 4, sandwich: 1 }
  ];
  it.each(CASES)("$name: payroll is the debit", async ({ code, from, to, halves, before, after, days, sandwich, absentLess }) => {
    before?.();
    expect(await ask(code, from, to, halves)).toBe(days);
    after();
    const row = await rowOf("2026-11");
    expect(row.leave).toEqual({ [code]: days });
    expect(row.sandwichDays).toBe(sandwich ?? 0);
    const unpaid = code.startsWith("U");
    expect(row.unpaidLeave).toBe(unpaid ? days : 0);
    expect(debited(code)).toBe(days);
    expect(payroll.reconciles(row)).toBe(true);
    // The request takes away the absence of its own weekdays and adds none: what it did not count is a weekly off.
    clear();
    world.leaveRequest = [];
    client = fakePrisma(world);
    const without = await rowOf("2026-11");
    const portion = (h?: Half) => (h && h !== "FULL" ? 0.5 : 1);
    const weekdays = [FRI, MON, "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26"].filter((d) => d >= from && d <= to).length;
    const halvesOff = from === to ? 1 - portion(halves?.startHalf) : 2 - portion(halves?.startHalf) - portion(halves?.endHalf);
    expect(without.absent - row.absent).toBe(absentLess ?? weekdays - halvesOff);
  });

  it("shares a request over a month end between the two months, whichever of them was rostered", async () => {
    const days = await ask("UL", FRI, "2026-12-07");
    expect(days).toBe(7);
    rostered(SAT);
    rostered("2026-12-05");
    rostered("2026-12-02", "OFF");
    expect([(await rowOf("2026-11")).unpaidLeave, (await rowOf("2026-12")).unpaidLeave]).toEqual([2, 5]);
  });

  it("shares the enclosed days over a month end once each", async () => {
    const days = await ask("SW", FRI, "2026-12-07");
    expect(days).toBe(11);
    rostered(SAT);
    rostered("2026-12-05");
    const months = [await rowOf("2026-11"), await rowOf("2026-12")];
    expect(months.map((m) => [m.leave.SW, m.sandwichDays])).toEqual([[4, 2], [7, 2]]);
  });

  const holidayOn = (date: string) => {
    world.holidayCalendar.push({ id: "cal", name: "Default", isDefault: true, scopeEmploymentTypes: [], scopeSiteIds: [] });
    world.holiday.push({ id: `h-${date}`, calendarId: "cal", date: day(date), name: "Holiday", isOptional: false });
  };
  const bothMonths = async () => [(await rowOf("2026-11")).unpaidLeave, (await rowOf("2026-12")).unpaidLeave];

  it("over a month end, pays the debit when only one month is rostered and a holiday is added in the other", async () => {
    expect(await ask("UL", FRI, "2026-12-07")).toBe(7);
    rostered(SAT);
    holidayOn("2026-12-03");
    expect(await bothMonths()).toEqual([2, 5]);
  });

  it("over a month end with the sandwich rule, pays the debit when a holiday in the other month is removed", async () => {
    holidayOn("2026-12-03");
    expect(await ask("US", FRI, "2026-12-07")).toBe(11);
    rostered(SAT);
    world.holiday.splice(0);
    expect(await bothMonths()).toEqual([4, 7]);
  });

  it("still pays the debit when a counted day becomes a holiday afterwards", async () => {
    expect(await ask("UL", FRI, MON)).toBe(2);
    rostered(SAT);
    world.holidayCalendar.push({ id: "cal", name: "Default", isDefault: true, scopeEmploymentTypes: [], scopeSiteIds: [] });
    world.holiday.push({ id: "h", calendarId: "cal", date: day(MON), name: "Holiday", isOptional: false });
    const row = await rowOf("2026-11");
    expect(row).toMatchObject({ unpaidLeave: 2, holidays: 1 });
    expect(payroll.reconciles(row)).toBe(true);
  });

  it("reads the stored days from their text, as MariaDB keeps JSON", async () => {
    await ask("UL", FRI, MON);
    world.leaveRequest[0].countedDays = JSON.stringify(world.leaveRequest[0].countedDays);
    rostered(SAT);
    expect((await rowOf("2026-11")).unpaidLeave).toBe(2);
  });

  it("leaves a month without a roster as it was, stored days or not", async () => {
    await ask("SW", FRI, MON);
    const stored = await rowOf("2026-11");
    world.leaveRequest[0].countedDays = null;
    expect(await rowOf("2026-11")).toEqual(stored);
  });
});

describe("attendance switched off", () => {
  it("lets no coming day decide, and every day that has begun still does", async () => {
    rostered(SAT);
    rostered("2026-11-21");
    const works = (d: string) => shifts.rosterWorksInRange(["emp"], d, d, { now: NOW }).then((of) => of("emp", d));
    expect([await works(SAT), await works("2026-11-21")]).toEqual([true, true]);
    world.settings.attendanceEnabled = false;
    expect([await works(SAT), await works("2026-11-21")]).toEqual([null, true]);
    expect((await preview("PL", FRI, MON)).days).toBe(2);
  });

  it("does the same when the plan no longer has the module", async () => {
    rostered(SAT);
    rostered("2026-11-21");
    plan.attendance = false;
    expect((await preview("PL", FRI, MON)).days).toBe(2);
    expect((await shifts.rosterWorksInRange(["emp"], "2026-11-21", SAT, { now: NOW }))("emp", "2026-11-21")).toBe(true);
  });

  it("asks the roster once, and then only for days it can hold", async () => {
    rostered("2026-11-21");
    Object.assign(world.settings, { rosterEnabled: false, updatedAt: new Date("2026-11-22T00:00:00Z") });
    const table = client.attendanceRosterDay as { findFirst: unknown; findMany: (a: unknown) => Promise<unknown[]> };
    const many = vi.fn(table.findMany);
    const first = vi.fn(async () => ({ date: day("2026-11-21") }));
    Object.assign(table, { findMany: many, findFirst: first });
    await preview("PL", FRI, MON);
    await preview("PL", FRI, MON);
    expect([many.mock.calls.length, first.mock.calls.length]).toEqual([0, 1]);
    expect((await shifts.rosterWorksInRange(["emp"], "2026-11-21", FRI, { now: NOW }))("emp", "2026-11-21")).toBe(true);
    // Saved again: the remembered day is not trusted any more.
    world.settings.updatedAt = new Date("2026-11-23T00:00:00Z");
    await preview("PL", FRI, MON);
    expect(first.mock.calls.length).toBe(2);
  });
});

it("the weekly digest calls a rostered Saturday missing, and never a rostered day off", () => {
  const roster: Record<string, boolean> = { "2026-11-28": true, "2026-11-23": false };
  const status = buildDailyStatus({
    days: weekDays(day("2026-11-23"), day(MON), [1, 2, 3, 4, 5]),
    roster: [{ id: "emp", name: "E", managerId: null, managerName: null }, { id: "ben", name: "B", managerId: null, managerName: null }],
    figures: new Map(),
    rosterWorks: (id, d) => (id === "emp" ? (roster[d] ?? null) : null)
  });
  const cells = (id: string) => status.people.find((p) => p.id === id)!.cells.map((c) => c.state[0]).join("");
  expect(cells("emp")).toBe("ommmmmo");
  expect(cells("ben")).toBe("mmmmmoo");
});

/** The punch path asks this on every punch. Before the roster it read the person once and the shift of yesterday, and today's only when needed. */
describe("the current day of a person without a roster", () => {
  const night = { id: "n", name: "Night", startMinute: 1320, endMinute: 360, breakMinutes: 0, workingDays: [1, 2, 3, 4, 5] };
  const spied = () => {
    const user = vi.fn((client.user as { findUnique: (a: unknown) => Promise<unknown> }).findUnique);
    const shift = vi.fn(async () => [{ userId: "emp", managerId: null, effectiveFrom: day("2026-01-01"), effectiveTo: null, shift: night }]);
    const roster = vi.fn(async () => []);
    Object.assign(client.user as object, { findUnique: user });
    client.attendanceShiftAssignment = { findMany: shift };
    client.attendanceRosterDay = { findMany: roster, findFirst: roster };
    return () => [user, shift, roster].map((f) => f.mock.calls.length);
  };
  const at = (iso: string) => shifts.currentWorkDay("emp", new Date(iso), "UTC", null, world.settings);

  it("costs a night worker one shift at two in the morning, and no roster read once the switch-off is known", async () => {
    Object.assign(world.settings, { rosterEnabled: false, updatedAt: new Date("2026-11-20T00:00:00Z") });
    client.attendanceRosterDay = { findFirst: async () => null };
    await at("2026-11-24T02:00:00Z");
    const calls = spied();
    expect(await at("2026-11-24T02:00:00Z")).toMatchObject({ dateKey: "2026-11-23", shift: { id: "n" } });
    expect(calls()).toEqual([1, 1, 0]);
    expect(await at("2026-11-24T21:30:00Z")).toMatchObject({ dateKey: "2026-11-24", shift: { id: "n" } });
    expect(calls()).toEqual([2, 3, 0]);
  });
});
