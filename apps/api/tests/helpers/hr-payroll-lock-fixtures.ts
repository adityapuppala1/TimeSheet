/**
 * HRMS phase 7, Task 3: the shared fixtures of the lock-flow, re-open, month-view and changes suites. The month itself
 * is FAKE (computePayrollMonth is mocked in each suite with `fakeCompute`): rows are built here, so a test controls the
 * figures exactly (Task 3's tests never depend on Task 2's leaver logic). Everything else runs for real against the
 * in-memory tenant of hr-change-world.ts: the engine, the PayrollMonthLock / PayrollMonthSnapshot rows, audit,
 * notifications (dispatch captured by the suite's mock; nothing is ever sent).
 *
 * People (all invented): Meera Test (HR: hr:payroll, no hr:approve; the requester), Kiran Test and Hana Test
 * (HR_ADMIN: hr:approve + hr:payroll; the checkers), Asha Test (EMPLOYEE), Ravi Test (MANAGER), Root Test (SUPER_ADMIN),
 * Ada Test (ADMIN).
 */
import type { PayrollRegister, PayrollReport, PayrollRow } from "../../src/services/payroll-export.service.js";
import { totalsOf } from "../../src/services/payroll-export.service.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "./hr-change-world.js";

export const MONTH = "2026-11";
/** November 2026 is over everywhere. */
export const NOW = new Date("2026-12-05T10:00:00Z");

export const PEOPLE = {
  meera: { id: "meera", role: "HR", name: "Meera Test", employeeCode: "E003" },
  kiran: { id: "kiran", role: "HR_ADMIN", name: "Kiran Test", employeeCode: "E004" },
  hana: { id: "hana", role: "HR_ADMIN", name: "Hana Test", employeeCode: "E005" },
  asha: { id: "asha", role: "EMPLOYEE", name: "Asha Test", employeeCode: "E001" },
  ravi: { id: "ravi", role: "MANAGER", name: "Ravi Test", employeeCode: "E002" },
  root: { id: "root", role: "SUPER_ADMIN", name: "Root Test", employeeCode: null },
  ada: { id: "ada", role: "ADMIN", name: "Ada Test", employeeCode: null }
} as const;
export type Who = keyof typeof PEOPLE;

export function payrollRow(userId: string, name: string, employeeCode: string | null, over: Partial<PayrollRow> = {}): PayrollRow {
  return {
    userId,
    name,
    email: `${userId}@example.test`,
    employeeCode,
    workingDays: 21,
    holidays: 1,
    present: 20,
    absent: 0,
    leave: { CL: 1 },
    paidLeave: 1,
    unpaidLeave: 0,
    compOffTaken: 0,
    compOffEarned: 0,
    loggedHours: 160,
    leaveYearClosed: false,
    department: null,
    designation: null,
    joinDate: "2025-04-01",
    calendarDays: 30,
    weeklyOffs: 8,
    leaveDays: 1,
    notApplicable: 0,
    notYetDue: 0,
    untracked: 0,
    halfDays: 0,
    workedOnDayOff: 0,
    unexplainedDays: 0,
    autoClosedDays: 0,
    absentUnpaid: 0,
    lossOfPayDays: 0,
    payableDays: 30,
    pending: { leave: 0, corrections: 0, lateMarks: 0, openPunches: 0 } as PayrollRow["pending"],
    pendingTotal: 0,
    ...over
  };
}

/** The mutable month the fake computation serves. */
export interface FakeMonth {
  rows: PayrollRow[];
  pending: number;
  /** Called on every computation, before it answers (a write "landing" mid-settle). */
  onCompute?: (n: number) => void;
  calls: number;
}

export function fakeMonth(): FakeMonth {
  const rows = (["asha", "ravi", "meera", "kiran", "hana"] as const).map((w) => payrollRow(PEOPLE[w].id, PEOPLE[w].name, PEOPLE[w].employeeCode));
  return { rows, pending: 0, calls: 0 };
}

export function buildMonth(month: string, rows: PayrollRow[], pending = 0): { report: PayrollReport; register: PayrollRegister } {
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const days = Array.from({ length: last }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
  const report: PayrollReport = {
    month,
    from: days[0],
    to: days.at(-1) as string,
    leaveYear: Number(month.slice(0, 4)),
    leaveYearClosed: false,
    leaveTypes: [{ code: "CL", name: "Casual leave", isPaid: true }],
    rows: structuredClone(rows),
    generatedAt: "2026-12-05T10:00:00.000Z",
    rules: { absentIsUnpaid: false, workHours: false, lateMarks: false, lateness: false, attendance: true },
    pending: { leave: pending, corrections: 0, lateMarks: 0, openPunches: 0, total: pending, items: [] },
    totals: totalsOf(rows)
  };
  const register: PayrollRegister = {
    month,
    days,
    rows: rows.map((r) => ({ userId: r.userId, employeeCode: r.employeeCode, name: r.name, department: r.department, codes: days.map(() => "P") }))
  };
  return { report, register };
}

/** The mocked computePayrollMonth's body. */
export function fakeCompute(m: FakeMonth) {
  return async (month: string) => {
    m.calls += 1;
    m.onCompute?.(m.calls);
    return buildMonth(month, m.rows, m.pending);
  };
}

export function payrollWorld(opts: { fallback?: boolean; without?: Who[] } = {}): { world: HrChangeWorld; client: Record<string, any>; raw: { sql: string; values: unknown[] }[] } {
  const world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, opts.fallback ?? false);
  world.hrmsSettings[0].includeBankInPayrollExport = false;
  // The stored payroll switch (the module on): the write guards read it (payroll-month-guard.service.ts#isPayrollLockOn).
  world.hrmsSettings[0].payrollEnabled = true;
  for (const [key, p] of Object.entries(PEOPLE)) {
    if (opts.without?.includes(key as Who)) continue;
    addHrUser(world, { id: p.id, role: p.role, name: p.name, employeeCode: p.employeeCode, timezone: null });
  }
  const { client, raw } = hrWorldClient(world);
  return { world, client, raw };
}

export const actorOf = (who: Who, role: string = PEOPLE[who].role) => ({ id: PEOPLE[who].id, role, permissions: permissionsOf(role), ip: "10.0.0.9" });
