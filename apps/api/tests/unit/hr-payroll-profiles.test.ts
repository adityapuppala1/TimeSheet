/**
 * HRMS plan 7 Task 2 (D9): the provider profiles. Pure: a profile is an ordered map from canonical key to header text,
 * never a computation. The vendor profiles are starting points to check against each provider's import template.
 * Invented data only.
 */
import { describe, expect, it } from "vitest";
import { HR_PAYROLL_COLUMNS, HR_PAYROLL_LEAVE_SLOT, hrPayrollFixedColumns, hrPayrollProfiles } from "@timesheet/shared";
import type { PayrollReport, PayrollRow } from "../../src/services/payroll-export.service.js";

const { PROVIDER_PROFILES, providerProfile, profileHeaders } = await import("../../src/services/hr-payroll/provider-profiles.js");
const { payrollRowCells } = await import("../../src/services/hr-payroll/payroll-columns.js");

function row(over: Partial<PayrollRow> = {}): PayrollRow {
  return {
    userId: "u-asha",
    name: "Asha Test",
    email: "asha@example.test",
    employeeCode: "E1",
    workingDays: 21,
    holidays: 0,
    present: 18,
    absent: 0,
    leave: { PL: 2.5, SL: 0.5 },
    paidLeave: 3,
    unpaidLeave: 0,
    compOffTaken: 0,
    compOffEarned: 0,
    loggedHours: 150,
    overtimeHours: 7.25,
    leaveYearClosed: false,
    department: null,
    designation: null,
    joinDate: "2025-01-06",
    calendarDays: 30,
    weeklyOffs: 9,
    leaveDays: 3,
    notApplicable: 0,
    notYetDue: 0,
    untracked: 0,
    halfDays: 1,
    workedOnDayOff: 0,
    unexplainedDays: 0,
    autoClosedDays: 0,
    lateCount: 2,
    absentUnpaid: 0,
    lossOfPayDays: 0,
    payableDays: 30,
    pending: { leave: 0, corrections: 0, lateMarks: 0, openPunches: 0 },
    pendingTotal: 0,
    hr: { status: "ACTIVE", lastWorkingDate: null, wfhDays: 4 },
    ...over
  };
}

function report(over: Partial<PayrollReport> = {}): PayrollReport {
  return {
    month: "2026-11",
    from: "2026-11-01",
    to: "2026-11-30",
    leaveYear: 2026,
    leaveYearClosed: false,
    leaveTypes: [
      { code: "PL", name: "Privilege leave", isPaid: true },
      { code: "SL", name: "Sick leave", isPaid: true }
    ],
    overtime: { basis: "APPROVED" },
    rows: [row()],
    generatedAt: "2026-12-05T10:00:00.000Z",
    rules: { absentIsUnpaid: false, workHours: false, lateMarks: true, lateness: true, attendance: true, leavers: true, hrColumns: true },
    pending: { leave: 0, corrections: 0, lateMarks: 0, openPunches: 0, total: 0, items: [] },
    totals: {} as PayrollReport["totals"],
    ...over
  };
}

describe("the provider profiles (D9)", () => {
  it("every profile maps every canonical key exactly once, in a fixed order; an unknown profile is 422 HR_PAYROLL_PROFILE_INVALID", () => {
    const canonical = [...HR_PAYROLL_COLUMNS].sort();
    for (const name of hrPayrollProfiles) {
      const p = PROVIDER_PROFILES[name];
      expect([...p.order].sort()).toEqual(canonical);
      expect(new Set(p.order).size).toBe(p.order.length);
      for (const key of hrPayrollFixedColumns) expect(p.headers[key]).toMatch(/\S/);
      expect(p.dateFormat).toBe("ISO");
      // Headers within a profile are unique (a provider import keys on them).
      const headers = profileHeaders(name, report(), true).map((h) => h.header);
      expect(new Set(headers).size).toBe(headers.length);
    }
    // GENERIC is the canonical order itself.
    expect(PROVIDER_PROFILES.GENERIC.order).toEqual(HR_PAYROLL_COLUMNS);
    expect(providerProfile("GENERIC")).toBe(PROVIDER_PROFILES.GENERIC);
    for (const bad of ["SAP", "generic ", "", null, 1, "__proto__", "constructor"]) {
      try {
        providerProfile(bad);
        expect.unreachable(`accepted ${String(bad)}`);
      } catch (error) {
        expect(error).toMatchObject({ statusCode: 422, code: "HR_PAYROLL_PROFILE_INVALID" });
        // A fixed message: the value is never echoed.
        expect((error as Error).message).toBe("Choose one of the export formats.");
      }
    }
  });

  it("profiles only rename and reorder: the same report gives the same values under every profile", () => {
    const rep = report();
    const valuesBy = (name: (typeof hrPayrollProfiles)[number]) => {
      const heads = profileHeaders(name, rep, false);
      const cells = payrollRowCells(rep.rows[0], heads.map((h) => h.key), null);
      return Object.fromEntries(heads.map((h, i) => [h.key, cells[i]]));
    };
    const generic = valuesBy("GENERIC");
    for (const name of hrPayrollProfiles) expect(valuesBy(name)).toEqual(generic);
    expect(generic).toMatchObject({ employeeCode: "E1", name: "Asha Test", paidDays: "30", "leave:PL": "2.5", overtimeHours: "7.25", lateMarks: "2", wfhDays: "4", status: "ACTIVE" });
  });

  it("expands the leave slot per leave type in report order, and drops off-feature and bank columns", () => {
    const keys = (rep: PayrollReport, bank: boolean) => profileHeaders("GENERIC", rep, bank).map((h) => h.key);
    const full = keys(report(), true);
    expect(full).not.toContain(HR_PAYROLL_LEAVE_SLOT);
    expect(full.slice(full.indexOf("lopDays") + 1, full.indexOf("lopDays") + 3)).toEqual(["leave:PL", "leave:SL"]);
    expect(full.slice(-5)).toEqual(["bankAccountNumber", "bankIfsc", "bankName", "accountHolderName", "pan"]);
    const noBank = keys(report(), false);
    expect(noBank).not.toContain("pan");
    expect(noBank).not.toContain("bankAccountNumber");
    const off = keys(report({ overtime: undefined, rules: { absentIsUnpaid: false, workHours: false, lateMarks: false, lateness: true, attendance: true } }), false);
    expect(off).not.toContain("overtimeHours");
    expect(off).not.toContain("lateMarks");
    // GENERIC's leave header is the type's name.
    expect(profileHeaders("GENERIC", report(), false).find((h) => h.key === "leave:PL")?.header).toBe("Privilege leave");
  });
});
