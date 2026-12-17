/**
 * HRMS plan 7 Task 2 (D8, D9): who is in the payroll month, and each row's HR columns.
 *
 * With `leavers` (the payroll module on) the month also lists the people who LEFT in or after it, and their days after
 * the last working day are not applicable. An ACTIVE person's stale last working day never cuts a day (spec C11). With
 * `hrColumns` each row carries `hr` (status, last working day, WFH days). Off, the report is exactly as before HRMS.
 * Invented data only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PayrollReport } from "../../src/services/payroll-export.service.js";
import { addType, addUser, emptyWorld, fakePrisma, matchWhere, type LeaveWorld } from "../helpers/leave-world.js";

let world: LeaveWorld = emptyWorld();
let wfh: Array<Record<string, unknown>> = [];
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
vi.mock("../../src/services/attendance-late-mark.service.js", () => ({ lateMarkMonthSummary: async () => [] }));

const svc = await import("../../src/services/payroll-export.service.js");

const d = (k: string) => new Date(`${k}T00:00:00.000Z`);
const NOW = new Date("2026-12-05T10:00:00Z");
const MONTH = "2026-11";
const ON = { now: NOW, leavers: true, hrColumns: true };

beforeEach(() => {
  world = emptyWorld();
  client = fakePrisma(world);
  wfh = [];
  client.workFromHomeRequest = { findMany: async (args: { where: Record<string, unknown> }) => wfh.filter((r) => matchWhere(r, args.where, world)) };
  world.settings.attendanceEnabled = true;
  addType(world, { code: "PL", isPaid: true });
  const changed = d("2026-11-25");
  // Asha left on the 18th: deactivated, with her last working day.
  addUser(world, { id: "asha", name: "Asha Test", employeeCode: "E1", status: "INACTIVE", joinDate: d("2025-01-06"), lastWorkingDate: d("2026-11-18"), updatedAt: changed });
  // Ravi is ACTIVE with a stale last working day from last year (C11): it never cuts his days.
  addUser(world, { id: "ravi", name: "Ravi Test", employeeCode: "E2", joinDate: d("2024-04-01"), lastWorkingDate: d("2025-03-31"), updatedAt: changed });
  // Meera was deactivated with no last working day: not in the month, counted.
  addUser(world, { id: "meera", name: "Meera Test", employeeCode: "E3", status: "INACTIVE", joinDate: d("2024-01-01"), lastWorkingDate: null, updatedAt: changed });
  // Kiran joined on the 10th.
  addUser(world, { id: "kiran", name: "Kiran Test", employeeCode: "E4", joinDate: d("2026-11-10"), updatedAt: changed });
  // Long gone (October), deleted, and an AI agent: never in November.
  addUser(world, { id: "old", name: "Old Test", status: "INACTIVE", lastWorkingDate: d("2026-10-15"), updatedAt: changed });
  addUser(world, { id: "gone", name: "Gone Test", status: "INACTIVE", deletedAt: d("2026-11-20"), lastWorkingDate: d("2026-11-12"), updatedAt: changed });
  addUser(world, { id: "bot", name: "Bot", status: "INACTIVE", isAgent: true, lastWorkingDate: d("2026-11-12"), updatedAt: changed });
  world.attendanceRecord = [
    { id: "r1", userId: "asha", workDate: d("2026-11-02"), punchInAt: d("2026-11-02"), punchOutAt: d("2026-11-02"), autoClosedAt: null },
    { id: "r2", userId: "ravi", workDate: d("2026-11-02"), punchInAt: d("2026-11-02"), punchOutAt: d("2026-11-02"), autoClosedAt: null }
  ];
});

beforeEach(() => {
  const rows = (world as unknown as { attendanceRecord: Array<Record<string, unknown>> }).attendanceRecord;
  client.attendanceRecord = { findMany: async (args: { where: Record<string, unknown> }) => rows.filter((r) => matchWhere(r, args.where, world)) };
});

const rowOf = (r: PayrollReport, id: string) => r.rows.find((x) => x.userId === id);

describe("module off (no leavers, no HR columns)", () => {
  it("module off: the report is byte-identical to today's (no leavers, no hr block, same rules object keys)", async () => {
    const plain = await svc.computePayrollMonth(MONTH, { now: NOW });
    const explicit = await svc.computePayrollMonth(MONTH, { now: NOW, leavers: false, hrColumns: false });
    expect(JSON.stringify(explicit)).toBe(JSON.stringify(plain));
    expect(plain.report.rows.map((r) => r.userId).sort()).toEqual(["kiran", "ravi"]);
    expect(Object.keys(plain.report.rules).sort()).toEqual(["absentIsUnpaid", "attendance", "lateMarks", "lateness", "workHours"]);
    expect(plain.report.rows.every((r) => !("hr" in r))).toBe(true);
    expect("inactiveWithoutLastDay" in plain.report).toBe(false);
    // The register legend and the notes are as before.
    const csv = svc.payrollRegisterCsv(plain.register, plain.report);
    expect(csv).toContain("Not applicable: before the joining date\r\n");
    expect(csv).not.toContain("last working day");
  });
});

describe("leavers (D8)", () => {
  it("leavers: Asha, deactivated on the 18th with lastWorkingDate the 18th, is listed; the 19th-30th are not applicable; the bucket identity holds", async () => {
    const { report, register } = await svc.computePayrollMonth(MONTH, ON);
    const asha = rowOf(report, "asha")!;
    expect(asha).toBeDefined();
    expect(asha.calendarDays).toBe(30);
    expect(asha.notApplicable).toBe(12);
    expect(svc.reconciles(asha)).toBe(true);
    // Working days stop at her last day: 1-18 November 2026 has 13 weekdays (the 1st is a Sunday).
    expect(asha.workingDays).toBe(13);
    expect(asha.payableDays).toBe(18);
    const codes = register.rows.find((r) => r.userId === "asha")!.codes;
    expect(codes.slice(18)).toEqual(Array(12).fill("NA"));
    expect(codes[17]).not.toBe("NA");
    expect(report.rules).toMatchObject({ leavers: true, hrColumns: true });
    expect(svc.payrollRegisterCsv(register, report)).toContain("after the last working day of someone who has left");
  });

  it("an ACTIVE person with a stale lastWorkingDate last year keeps every day (C11)", async () => {
    const { report } = await svc.computePayrollMonth(MONTH, ON);
    const ravi = rowOf(report, "ravi")!;
    expect(ravi.notApplicable).toBe(0);
    expect(ravi.workingDays).toBe(21);
    expect(ravi.hr).toEqual({ status: "ACTIVE", lastWorkingDate: null, wfhDays: 0 });
    // An ACTIVE person whose last day is in the month (serving notice) is a LEAVER, but still not cut.
    world.users.find((u) => u.id === "ravi")!.lastWorkingDate = d("2026-11-20");
    const again = rowOf((await svc.computePayrollMonth(MONTH, ON)).report, "ravi")!;
    expect(again.notApplicable).toBe(0);
    expect(again.hr?.status).toBe("LEAVER");
  });

  it("an INACTIVE person with no lastWorkingDate is not listed and is counted in inactiveWithoutLastDay", async () => {
    const { report } = await svc.computePayrollMonth(MONTH, ON);
    expect(report.rows.map((r) => r.userId).sort()).toEqual(["asha", "kiran", "ravi"]);
    expect(report.inactiveWithoutLastDay).toBe(1);
    // Last changed before the month began: not counted (there is no deactivation date).
    world.users.find((u) => u.id === "meera")!.updatedAt = d("2026-10-01");
    expect((await svc.computePayrollMonth(MONTH, ON)).report.inactiveWithoutLastDay).toBe(0);
  });

  it("status: joined in the month NEW, last day in the month LEAVER, both LEAVER, otherwise ACTIVE", async () => {
    addUser(world, { id: "both", name: "Both Test", status: "INACTIVE", joinDate: d("2026-11-03"), lastWorkingDate: d("2026-11-20"), updatedAt: d("2026-11-25") });
    const { report } = await svc.computePayrollMonth(MONTH, ON);
    expect(rowOf(report, "kiran")!.hr?.status).toBe("NEW");
    expect(rowOf(report, "asha")!.hr).toMatchObject({ status: "LEAVER", lastWorkingDate: "2026-11-18" });
    const both = rowOf(report, "both")!;
    expect(both.hr?.status).toBe("LEAVER");
    // Two days before joining, ten after leaving.
    expect(both.notApplicable).toBe(12);
    expect(rowOf(report, "ravi")!.hr?.status).toBe("ACTIVE");
    // The pure rule on its own.
    expect(svc.personStatusOf({ joinDate: "2026-11-01", lastWorkingDate: null }, "2026-11-01", "2026-11-30").status).toBe("NEW");
    expect(svc.personStatusOf({ joinDate: null, lastWorkingDate: "2026-12-04" }, "2026-11-01", "2026-11-30")).toEqual({ status: "ACTIVE", lastWorkingDate: "2026-12-04" });
  });

  it("wfhDays counts approved WFH working days in the month only", async () => {
    wfh.push(
      // 2 and 3 Nov count; the 21st is a Saturday; 1 Dec is outside the month.
      { userId: "ravi", status: "APPROVED", startDate: d("2026-11-02"), endDate: d("2026-12-01"), dayKeys: ["2026-11-02", "2026-11-03", "2026-11-21", "2026-12-01"] },
      // The same day twice counts once.
      { userId: "ravi", status: "APPROVED", startDate: d("2026-11-03"), endDate: d("2026-11-03"), dayKeys: ["2026-11-03"] },
      { userId: "ravi", status: "PENDING", startDate: d("2026-11-04"), endDate: d("2026-11-04"), dayKeys: ["2026-11-04"] },
      // After Asha's last day: not applicable, not counted.
      { userId: "asha", status: "APPROVED", startDate: d("2026-11-17"), endDate: d("2026-11-19"), dayKeys: ["2026-11-17", "2026-11-19"] }
    );
    const { report } = await svc.computePayrollMonth(MONTH, ON);
    expect(rowOf(report, "ravi")!.hr?.wfhDays).toBe(2);
    expect(rowOf(report, "asha")!.hr?.wfhDays).toBe(1);
    // Without hrColumns, no hr block even with leavers.
    const noHr = await svc.computePayrollMonth(MONTH, { now: NOW, leavers: true });
    expect(noHr.report.rows.every((r) => r.hr === undefined)).toBe(true);
    expect(noHr.report.rules).toMatchObject({ leavers: true, hrColumns: false });
  });

  it("the public API never carries the hr block, even from a snapshot built with it", async () => {
    const { report } = await svc.computePayrollMonth(MONTH, ON);
    const pub = svc.publicPayrollReport(report);
    expect(pub.rows.every((r) => !("hr" in r))).toBe(true);
    // No HR field at the report level either: the rules keys as before HRMS, no inactive count.
    expect(Object.keys(pub.rules).sort()).toEqual(["absentIsUnpaid", "attendance", "lateMarks", "lateness", "workHours"]);
    expect("inactiveWithoutLastDay" in pub).toBe(false);
    // Leavers without the HR columns (the public computation itself): still stripped.
    const leaversOnly = (await svc.computePayrollMonth(MONTH, { now: NOW, leavers: true })).report;
    expect(Object.keys(svc.publicPayrollReport(leaversOnly).rules)).not.toContain("leavers");
    expect(report.rules.leavers).toBe(true);
    expect(pub.rows).toHaveLength(report.rows.length);
    const off = (await svc.computePayrollMonth(MONTH, { now: NOW })).report;
    expect(svc.publicPayrollReport(off)).toBe(off);
  });
});
