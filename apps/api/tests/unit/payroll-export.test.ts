/**
 * 7.0.0 payroll export (services/payroll-export.service.ts): working days, holidays, present,
 * absent, leave by type (halves, working days only), paid vs unpaid, comp-off taken/earned, logged
 * hours, the closed-leave-year flag, the CSV (columns, formula guard, no reason) and the gate.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

let world: LeaveWorld = emptyWorld();
const entitlements: Record<string, boolean> = { leaveManagementEnabled: true, attendanceEnabled: true };
let client: Record<string, unknown> = fakePrisma(world);
vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_t, key: string) => client[key] }) }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: async (_org: string, cap: string) => Boolean(entitlements[cap]),
  getPlanningEntitlements: async () => ({ ...entitlements })
}));
vi.mock("../../src/services/planning.service.js", () => ({
  getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 })
}));
// Late-mark facts come from attendance-late-mark.service.ts#lateMarkMonthSummary (pinned in its own
// tests); here it is a fixture, so the payroll columns can be checked on their own.
let lateSummary: Array<Record<string, unknown>> = [];
vi.mock("../../src/services/attendance-late-mark.service.js", () => ({ lateMarkMonthSummary: async () => lateSummary }));

const svc = await import("../../src/services/payroll-export.service.js");

const d = (k: string) => new Date(`${k}T00:00:00.000Z`);
const NOW = new Date("2026-12-05T10:00:00Z"); // November 2026 is over

beforeEach(() => {
  world = emptyWorld();
  client = fakePrisma(world);
  lateSummary = [];
  world.settings.attendanceEnabled = true;
  Object.assign(entitlements, { leaveManagementEnabled: true, attendanceEnabled: true });
  addUser(world, { id: "emp", role: "EMPLOYEE", name: "=cmd|calc", employeeCode: "E1" });
  addType(world, { code: "PL", isPaid: true });
  addType(world, { code: "LOP", isPaid: false, allowNegative: true });
  addType(world, { code: "CO", isPaid: true });
  world.holidayCalendar.push({ id: "cal", isDefault: true });
  world.holiday.push({ id: "h", calendarId: "cal", date: d("2026-11-19"), name: "Founders", isOptional: false });
  // November 2026: 21 weekdays, one of them a holiday → 20 working days.
  world.attendanceRecord = [
    { userId: "emp", workDate: d("2026-11-02") },
    { userId: "emp", workDate: d("2026-11-03") },
    { userId: "emp", workDate: d("2026-11-21") } // a Saturday: not a working day, not "present"
  ];
  const leave = (id: string, code: string, s: string, e: string, startHalf = "FULL", endHalf = "FULL", status = "APPROVED") =>
    world.leaveRequest.push({ id, userId: "emp", leaveTypeId: `type-${code}`, startDate: d(s), endDate: d(e), startHalf, endHalf, status, reason: "Private reason", days: 1, leaveYear: 2026 });
  leave("a", "PL", "2026-11-04", "2026-11-05"); // 2 days
  leave("b", "LOP", "2026-11-06", "2026-11-06", "FIRST_HALF", "FIRST_HALF"); // 0.5
  leave("c", "CO", "2026-11-09", "2026-11-09"); // 1
  leave("d", "PL", "2026-11-18", "2026-11-20"); // 18, (19 holiday), 20 → 2
  leave("e", "PL", "2026-11-10", "2026-11-10", "FULL", "FULL", "PENDING"); // ignored
  leave("f", "PL", "2026-10-30", "2026-11-02"); // Oct 30 outside; Nov 2 inside → 1 (and Nov 2 is leave, not present)
  world.timesheet.push({ userId: "emp", workDate: d("2026-11-03"), totalHours: 8, status: "APPROVED", deletedAt: null });
  world.timesheet.push({ userId: "emp", workDate: d("2026-11-21"), totalHours: 6, status: "SUBMITTED", deletedAt: null });
  world.timesheet.push({ userId: "emp", workDate: d("2026-11-24"), totalHours: 5, status: "REJECTED", deletedAt: null });
  world.compOffRequest.push({ userId: "emp", workDate: d("2026-11-21"), days: 0.5, status: "APPROVED" });
});

// The fake client knows attendanceRecord only once the test adds it.
beforeEach(() => {
  const rows = (world as unknown as { attendanceRecord: Array<Record<string, unknown>> }).attendanceRecord;
  client.attendanceRecord = { findMany: async (args: { where: { userId: { in: string[] }; workDate: { gte: Date; lte: Date } } }) => rows.filter((r) => args.where.userId.in.includes(r.userId as string) && (r.workDate as Date) >= args.where.workDate.gte && (r.workDate as Date) <= args.where.workDate.lte) };
});

describe("monthRange", () => {
  it("knows month lengths and refuses junk", () => {
    expect(svc.monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(() => svc.monthRange("2026-13")).toThrow();
    expect(() => svc.monthRange("26-11")).toThrow();
  });
});

describe("the monthly report", () => {
  it("counts every column the way payroll reads them", async () => {
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      workingDays: 20,
      holidays: 1,
      present: 1, // Nov 3 only (Nov 2 is full-day leave, Nov 21 a Saturday)
      leave: { PL: 5, LOP: 0.5, CO: 1 },
      paidLeave: 6,
      unpaidLeave: 0.5,
      compOffTaken: 1,
      compOffEarned: 0.5,
      loggedHours: 14
    });
    // 20 working days − 1 present − 6 full leave days = 13 unpunched days, but one of them (Nov 6) is a
    // half day of LOP: only the other, owed half is absent. 12 + 0.5 = 12.5.
    expect(r.rows[0].absent).toBe(12.5);
  });

  it("flags a month whose leave year has ended or been settled", async () => {
    expect((await svc.buildPayrollReport("2026-11", { now: NOW })).leaveYearClosed).toBe(false);
    expect((await svc.buildPayrollReport("2026-11", { now: new Date("2027-01-02T10:00:00Z") })).leaveYearClosed).toBe(true);
    world.leaveBalanceLedger.push({ userId: "emp", leaveTypeId: "type-PL", leaveYear: 2026, delta: -1, kind: "EXPIRY", idempotencyKey: "EXPIRY:emp:type-PL:2026" });
    expect((await svc.buildPayrollReport("2026-11", { now: NOW })).leaveYearClosed).toBe(true);
  });

  it("judges a closed leave year per person, not off one person's EXPIRY row", async () => {
    addUser(world, { id: "emp2", role: "EMPLOYEE", name: "Bea" });
    world.leaveBalanceLedger.push({ userId: "emp", leaveTypeId: "type-PL", leaveYear: 2026, delta: -1, kind: "EXPIRY", idempotencyKey: "EXPIRY:emp:type-PL:2026" });
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    expect(r.rows.find((x) => x.userId === "emp")!.leaveYearClosed).toBe(true);
    expect(r.rows.find((x) => x.userId === "emp2")!.leaveYearClosed).toBe(false);
    // The banner only says "final" when it is final for everyone in the export.
    expect(r.leaveYearClosed).toBe(false);
    const csv = svc.payrollCsv(r).replace("\uFEFF", "").split("\r\n");
    const at = (name: string) => csv.find((l) => l.includes(name))!.split(",").at(-1);
    expect(at("Bea")).toBe("no");
    expect(at("cmd")).toBe("yes");
  });

  it("is refused while Attendance & Leave is off", async () => {
    world.settings.attendanceEnabled = false;
    world.settings.leaveEnabled = false;
    await expect(svc.buildPayrollReport("2026-11", { now: NOW })).rejects.toMatchObject({ statusCode: 403 });
  });

  it("the CSV has a column per type, neutralises formulas and never carries a reason", async () => {
    const csv = svc.payrollCsv(await svc.buildPayrollReport("2026-11", { now: NOW }));
    const [head, row] = csv.replace("﻿", "").split("\r\n");
    expect(head).toContain("Leave CO,Leave LOP (unpaid),Leave PL");
    expect(head).toContain("Unpaid leave (LOP)");
    expect(row).toContain("'=cmd");
    expect(csv).not.toContain("Private reason");
    expect(csv.startsWith("﻿")).toBe(true);
  });
});

describe("the sandwich rule in payroll", () => {
  const sandwichLeave = (id: string, s: string, e: string, days: number) =>
    world.leaveRequest.push({ id, userId: "emp", leaveTypeId: "type-SW", startDate: d(s), endDate: d(e), startHalf: "FULL", endHalf: "FULL", status: "APPROVED", days, leaveYear: 2026 });

  it("has no sandwich column while no type has the rule on", async () => {
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    expect(r.sandwichRule).toBeUndefined();
    expect(r.rows[0].sandwichDays).toBeUndefined();
    expect(svc.payrollCsv(r)).not.toContain("Sandwich days");
  });

  it("counts what was debited: the stored days inside the month, enclosed days of a straddling request", async () => {
    addType(world, { code: "SW", isPaid: true, sandwichRule: true });
    sandwichLeave("s1", "2026-11-13", "2026-11-16", 4); // Fri–Mon: 2 working + Sat, Sun debited
    sandwichLeave("s2", "2026-11-27", "2026-12-01", 5); // Fri–Tue: Nov holds Fri, Sat, Sun, Mon
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    expect(r.sandwichRule).toBe(true);
    expect(r.rows[0].leave.SW).toBe(8);
    expect(r.rows[0].sandwichDays).toBe(4);
    expect(r.rows[0].paidLeave).toBe(14);
    const csv = svc.payrollCsv(r);
    expect(csv).toContain("Sandwich days");
    // December gets the one remaining working day and no sandwich day.
    const dec = await svc.buildPayrollReport("2026-12", { now: new Date("2027-01-05T10:00:00Z") });
    expect(dec.rows[0].leave.SW).toBe(1);
    expect(dec.rows[0].sandwichDays).toBe(0);
  });

  it("a request stored without sandwich days (rule switched on later) is not inflated", async () => {
    addType(world, { code: "SW", isPaid: true, sandwichRule: true });
    sandwichLeave("s1", "2026-11-13", "2026-11-16", 2);
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    expect(r.rows[0].leave.SW).toBe(2);
    expect(r.rows[0].sandwichDays).toBe(0);
  });
});

/* ================================================================== *
 * 7.x payroll-ready export (Round 5)
 * ================================================================== */

const row = async (userId = "emp", month = "2026-11", now = NOW) => (await svc.buildPayrollReport(month, { now })).rows.find((r) => r.userId === userId)!;
const codesOf = async (userId = "emp", month = "2026-11", now = NOW) => {
  const { register } = await svc.computePayrollMonth(month, { now });
  const r = register.rows.find((x) => x.userId === userId)!;
  return (day: number) => r.codes[day - 1];
};

describe("one day, one bucket", () => {
  it("classifyDay always adds up to exactly one day", () => {
    const statuses = ["WEEKEND", "HOLIDAY", "LEAVE", "PRESENT", "ABSENT", "PENDING"] as const;
    for (const status of statuses) {
      for (const half of [null, "FULL", "FIRST_HALF"] as const) {
        for (const beforeJoin of [false, true]) {
          for (const attendanceOn of [false, true]) {
            const c = svc.classifyDay({ status, beforeJoin, leave: half ? { type: "PL", half } : null, punched: status === "PRESENT", autoClosed: false, attendanceOn });
            expect(c.present + c.absent + c.leave + c.holiday + c.weeklyOff + c.notApplicable + c.notYetDue + c.untracked).toBe(1);
          }
        }
      }
    }
  });

  it("reconciles for the base month: present + leave + holidays + weekly offs + absent + n/a = calendar days", async () => {
    const r = await row();
    expect(r).toMatchObject({ calendarDays: 30, weeklyOffs: 9, holidays: 1, leaveDays: 6.5, present: 1, absent: 12.5, notApplicable: 0, notYetDue: 0, untracked: 0, halfDays: 1, workedOnDayOff: 1 });
    expect(svc.reconciles(r)).toBe(true);
    // Working days = calendar - weekly offs - holidays - n/a.
    expect(r.workingDays).toBe(r.calendarDays - r.weeklyOffs - r.holidays - r.notApplicable);
    // Nov 10 has a pending leave request: absent, but explained. Nov 6 (half LOP, half absent) is not.
    expect(r.unexplainedDays).toBe(12);
  });

  it("reconciles across shifts, joiners, timezones and half days at once", async () => {
    addUser(world, { id: "shift", name: "Shift" });
    addUser(world, { id: "joiner", name: "Joiner", joinDate: d("2026-11-16") });
    addUser(world, { id: "kiri", name: "Kiri", timezone: "Pacific/Kiritimati" });
    world.attendanceRecord!.push({ userId: "emp", workDate: d("2026-11-06") });
    client.attendanceShiftAssignment = { findMany: async () => [{ userId: "shift", managerId: null, effectiveFrom: d("2026-01-01"), effectiveTo: null, shift: { id: "s", name: "Tue-Sat", startMinute: 540, endMinute: 1080, breakMinutes: 60, graceMinutes: 0, workingDays: [2, 3, 4, 5, 6] } }] };
    for (const now of [NOW, new Date("2026-11-30T12:00:00Z"), new Date("2026-11-10T12:00:00Z")]) {
      const r = await svc.buildPayrollReport("2026-11", { now });
      for (const x of r.rows) expect(svc.reconciles(x), `${x.userId} at ${now.toISOString()}`).toBe(true);
    }
  });
});

describe("working days", () => {
  it("follow a person's shift; everyone else follows the workspace days", async () => {
    addUser(world, { id: "shift", name: "Shift" });
    client.attendanceShiftAssignment = { findMany: async () => [{ userId: "shift", managerId: null, effectiveFrom: d("2026-01-01"), effectiveTo: null, shift: { id: "s", name: "Tue-Sat", startMinute: 540, endMinute: 1080, breakMinutes: 60, graceMinutes: 0, workingDays: [2, 3, 4, 5, 6] } }] };
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    const shift = r.rows.find((x) => x.userId === "shift")!;
    const emp = r.rows.find((x) => x.userId === "emp")!;
    // Tue-Sat: 5 Mondays + 5 Sundays off; the Thursday holiday still counts.
    expect(shift).toMatchObject({ weeklyOffs: 10, holidays: 1, workingDays: 19, absent: 19 });
    expect(emp).toMatchObject({ weeklyOffs: 9, workingDays: 20 });
    const code = await codesOf("shift");
    expect(code(21)).toBe("A"); // a Saturday is a working day on this shift
    expect(code(23)).toBe("WO"); // a Monday is not
  });

  it("a holiday on a weekly off is a weekly off, not a holiday", async () => {
    world.holiday.push({ id: "h2", calendarId: "cal", date: d("2026-11-21"), name: "Saturday fair", isOptional: false });
    const r = await row();
    expect(r).toMatchObject({ holidays: 1, weeklyOffs: 9, workingDays: 20, workedOnDayOff: 1 });
    expect((await codesOf())(21)).toBe("WO+P");
    expect((await codesOf())(19)).toBe("H");
  });
});

describe("half days, joiners and the clock", () => {
  it("half a day of leave splits the day 0.5 / 0.5", async () => {
    let code = await codesOf();
    expect(code(6)).toBe("L:LOP/2+A");
    world.attendanceRecord!.push({ userId: "emp", workDate: d("2026-11-06") });
    const r = await row();
    expect(r).toMatchObject({ present: 1.5, absent: 12, leaveDays: 6.5, halfDays: 1 });
    code = await codesOf();
    expect(code(6)).toBe("L:LOP/2+P");
    expect(svc.reconciles(r)).toBe(true);
  });

  it("days before the joining date are not applicable; someone who joins after the month is not listed", async () => {
    addUser(world, { id: "joiner", name: "Joiner", joinDate: d("2026-11-16") });
    addUser(world, { id: "later", name: "Later", joinDate: d("2026-12-03") });
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    expect(r.rows.map((x) => x.userId)).not.toContain("later");
    const j = r.rows.find((x) => x.userId === "joiner")!;
    // 16-30 Nov: 11 weekdays less the 19th holiday = 10 working days, 4 weekend days.
    expect(j).toMatchObject({ joinDate: "2026-11-16", notApplicable: 15, workingDays: 10, weeklyOffs: 4, holidays: 1, absent: 10, payableDays: 15 });
    expect(svc.reconciles(j)).toBe(true);
    const code = await codesOf("joiner");
    expect(code(15)).toBe("NA");
    expect(code(16)).toBe("A");
  });

  it("the month's last day is judged on each person's own clock", async () => {
    addUser(world, { id: "kiri", name: "Kiri", timezone: "Pacific/Kiritimati" }); // UTC+14
    addUser(world, { id: "pago", name: "Pago", timezone: "Pacific/Pago_Pago" }); // UTC-11
    const now = new Date("2026-11-30T12:00:00Z"); // 1 Dec 02:00 in Kiritimati, 30 Nov 01:00 in Pago Pago
    const r = await svc.buildPayrollReport("2026-11", { now });
    expect(r.rows.find((x) => x.userId === "kiri")!).toMatchObject({ notYetDue: 0, absent: 20 });
    expect(r.rows.find((x) => x.userId === "pago")!).toMatchObject({ notYetDue: 1, absent: 19 });
    expect((await codesOf("pago", "2026-11", now))(30)).toBe("NY");
  });

  it("a leave-only workspace (attendance off) leaves unpunched days untracked, never absent", async () => {
    world.settings.attendanceEnabled = false;
    const r = await row();
    expect(r.absent).toBe(0);
    expect(r.untracked).toBe(12.5);
    expect(r.unexplainedDays).toBe(0);
    expect(svc.reconciles(r)).toBe(true);
  });
});

describe("payable days", () => {
  it("absent days are NOT unpaid by default: payroll decides", async () => {
    const r = await row();
    expect(r).toMatchObject({ absentUnpaid: 0, lossOfPayDays: 0.5, payableDays: 29.5 });
  });

  it("with payrollAbsentIsUnpaid on, absent days are loss of pay too", async () => {
    world.settings.payrollAbsentIsUnpaid = true;
    const r = await row();
    expect(r).toMatchObject({ absentUnpaid: 12.5, lossOfPayDays: 13, payableDays: 17 });
  });

  it("payableOf is pure and never negative", () => {
    expect(svc.payableOf({ calendarDays: 30, notApplicable: 0, unpaidLeave: 2, absent: 3, lateMarkUnpaidDays: 0.5 }, false)).toEqual({ absentUnpaid: 0, lossOfPayDays: 2.5, payableDays: 27.5 });
    expect(svc.payableOf({ calendarDays: 30, notApplicable: 0, unpaidLeave: 2, absent: 3, lateMarkUnpaidDays: 0.5 }, true)).toEqual({ absentUnpaid: 3, lossOfPayDays: 5.5, payableDays: 24.5 });
    expect(svc.payableOf({ calendarDays: 30, notApplicable: 20, unpaidLeave: 15, absent: 0 }, false).payableDays).toBe(0);
  });
});

describe("late marks and worked hours flow in", () => {
  it("late count, confirmed deductions and late-mark unpaid days (which are loss of pay)", async () => {
    world.settings.lateMarkEnabled = true;
    lateSummary = [
      { userId: "emp", month: "2026-11", lateCount: 4, lateDates: [], proposals: [{ id: "lm1", status: "PROPOSED", lateDates: ["2026-11-24"] }, { id: "lm0", status: "CONFIRMED", lateDates: ["2026-11-03"] }], pendingDays: 0.5, confirmedDeductionDays: 0.5, unpaidDays: 0.5, needsReview: false }
    ];
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    expect(r.rules).toMatchObject({ lateMarks: true, lateness: true });
    expect(r.rows[0]).toMatchObject({ lateCount: 4, lateMarkDeductionDays: 0.5, lateMarkUnpaidDays: 0.5, lossOfPayDays: 1, payableDays: 29 });
    expect(r.rows[0].pending.lateMarks).toBe(1);
    expect(r.pending.items.find((i) => i.kind === "LATE_MARK")).toMatchObject({ id: "lm1", date: "2026-11-24", link: "/app/attendance/team" });
    const csv = svc.payrollSummaryCsv(r);
    expect(csv).toContain("Late count");
    expect(csv).toContain("Late-mark unpaid days");
  });

  it("no late columns while lateness and late marks are off", async () => {
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    expect(r.rows[0].lateCount).toBeUndefined();
    expect(svc.payrollSummaryCsv(r)).not.toContain("Late count");
  });

  it("worked overtime / short hours count measured days only; an auto-closed day is an estimate and flagged", async () => {
    world.settings.workHoursEnabled = true;
    const at = (iso: string) => new Date(iso);
    world.attendanceRecord = [
      { id: "r3", userId: "emp", workDate: d("2026-11-03"), punchInAt: at("2026-11-03T09:00:00Z"), punchOutAt: at("2026-11-03T19:00:00Z") }, // 10h: 2h over
      { id: "r23", userId: "emp", workDate: d("2026-11-23"), punchInAt: at("2026-11-23T09:00:00Z"), punchOutAt: at("2026-11-23T14:00:00Z") }, // 5h: 3h short
      { id: "r24", userId: "emp", workDate: d("2026-11-24"), punchInAt: at("2026-11-24T09:00:00Z"), punchOutAt: at("2026-11-24T23:00:00Z"), autoClosedAt: at("2026-11-25T03:00:00Z") }
    ];
    const rows = world.attendanceRecord;
    client.attendanceRecord = { findMany: async () => rows };
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    expect(r.rows[0]).toMatchObject({ workOvertimeHours: 2, workShortHours: 3, autoClosedDays: 1, present: 3 });
    expect(r.rows[0].pending.openPunches).toBe(0);
    expect((await codesOf())(24)).toBe("P*");
    const csv = svc.payrollSummaryCsv(r);
    expect(csv).toContain("Overtime hours (worked)");
    expect(csv).toContain("Auto-closed days (estimates)");
  });
});

describe("pending items", () => {
  it("counts pending leave, corrections, proposed late marks and open punch-outs, with where to decide them", async () => {
    world.attendanceRegularizationRequest.push({ id: "c1", userId: "emp", workDate: d("2026-11-11"), status: "PENDING" });
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    expect(r.pending).toMatchObject({ leave: 1, corrections: 1, lateMarks: 0, openPunches: 3, total: 5 });
    expect(r.rows[0].pendingTotal).toBe(5);
    expect(new Set(r.pending.items.map((i) => i.kind))).toEqual(new Set(["LEAVE", "CORRECTION", "OPEN_PUNCH"]));
    expect(r.pending.items.every((i) => i.link === "/app/attendance/team")).toBe(true);
    // The pending correction explains its day.
    expect(r.rows[0].unexplainedDays).toBe(11);
  });
});

describe("the exports", () => {
  it("the summary CSV: a row per person, a TOTAL row, then Notes with the payable formula; formulas neutralised", async () => {
    world.users[0].department = "+SUM(A1:A9)";
    const r = await svc.buildPayrollReport("2026-11", { now: NOW });
    const csv = svc.payrollSummaryCsv(r);
    expect(csv.startsWith("﻿")).toBe(true);
    const lines = csv.replace("﻿", "").split("\r\n");
    expect(lines[0]).toContain("Calendar days,Working days,Present,Half days,Leave days");
    expect(lines[0]).toContain("Absent (unapproved)");
    expect(lines[0]).toContain("Pending items,Loss of pay days,Payable days,Leave year closed");
    expect(lines[1]).toContain("'=cmd|calc");
    expect(lines[1]).toContain("'+SUM(A1:A9)");
    expect(lines[2]).toMatch(/^TOTAL,,1 people,/);
    expect(csv).toContain("Payable days = Calendar days - Not applicable - Loss of pay days.");
    expect(csv).toContain("Status: live figures (not locked)");
    expect(csv).not.toContain("Private reason");
  });

  it("the register CSV: a code per day, the day counts, the legend and the notes; formulas neutralised", async () => {
    const { report, register } = await svc.computePayrollMonth("2026-11", { now: NOW });
    const csv = svc.payrollRegisterCsv(register, report, { version: 2, lockedByName: "@admin", lockedAt: "2026-12-05T10:00:00.000Z" });
    const lines = csv.replace("﻿", "").split("\r\n");
    expect(lines[0]).toMatch(/^Employee code,Name,Department,01 Sun,02 Mon,/);
    expect(lines[0]).toMatch(/30 Mon,P,A,L,H,WO,NA$/);
    expect(lines[1]).toContain("'=cmd|calc");
    expect(lines[1]).toContain("L:LOP/2+A");
    // P 1, A 12.5, L 6.5, H 1, WO 9, NA 0.
    expect(lines[1]).toMatch(/,1,12\.5,6\.5,1,9,0$/);
    expect(csv).toContain("Legend");
    expect(csv).toContain("WO+P,");
    // The admin's name sits inside a sentence that starts with "Status:", so it can never start a formula.
    expect(csv).toContain("\"Status: LOCKED payroll month, snapshot version 2, locked by @admin at");
  });

  it("feature off = the old export: the legacy CSV keeps its exact columns", async () => {
    const csv = svc.payrollCsv(await svc.buildPayrollReport("2026-11", { now: NOW }));
    expect(csv.replace("﻿", "").split("\r\n")[0]).toBe(
      "Month,Employee code,Name,Email,Working days,Holidays,Present,Absent,Leave CO,Leave LOP (unpaid),Leave PL,Paid leave,Unpaid leave (LOP),Comp-off taken,Comp-off earned,Logged hours,Leave year closed"
    );
  });

  it("never carries coordinates, face data or birth dates", async () => {
    world.users[0].dateOfBirth = d("1990-01-01");
    world.attendanceRecord!.forEach((r) => Object.assign(r, { latitude: 12.97, longitude: 77.59, faceMatchScore: 0.99 }));
    const { report, register } = await svc.computePayrollMonth("2026-11", { now: NOW });
    const all = JSON.stringify({ report, register }) + svc.payrollSummaryCsv(report) + svc.payrollRegisterCsv(register, report);
    for (const bad of ["1990-01-01", "12.97", "77.59", "faceMatch", "latitude", "dateOfBirth"]) expect(all).not.toContain(bad);
  });
});
