/**
 * HRMS phase 7, Task 1: the pure payroll comparisons (plan 7 D4, D6, D7). payrollRowsHash is what a lock request's
 * reviewer saw; diffPayrollRows is "changed since lock" and the corrections file. Numbers compare in integer units
 * (half-days, centi-hours), so float noise never reads as a change. All people are invented.
 */
import { describe, expect, it } from "vitest";
import type { PayrollRegister, PayrollRow } from "../../src/services/payroll-export.service.js";
import { centiHours, diffPayrollRows, halfDays, payrollColumnValue, payrollRowsHash } from "../../src/services/hr-payroll/payroll-diff.js";

function row(userId: string, name: string, employeeCode: string | null, over: Partial<PayrollRow> = {}): PayrollRow {
  return {
    userId,
    name,
    email: `${userId}@example.test`,
    employeeCode,
    workingDays: 21,
    holidays: 1,
    present: 19,
    absent: 0,
    leave: { CL: 1, SL: 0.5 },
    paidLeave: 1.5,
    unpaidLeave: 0,
    compOffTaken: 0,
    compOffEarned: 0,
    loggedHours: 152.5,
    leaveYearClosed: false,
    department: "Ops",
    designation: null,
    joinDate: "2025-04-01",
    calendarDays: 30,
    weeklyOffs: 8,
    leaveDays: 1.5,
    notApplicable: 0,
    notYetDue: 0,
    untracked: 0,
    halfDays: 1,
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

const RULES = { absentIsUnpaid: true, workHours: false, lateMarks: false, lateness: false, attendance: true };
const LEAVE_TYPES = [
  { code: "CL", name: "Casual leave", isPaid: true },
  { code: "SL", name: "Sick leave", isPaid: true }
];
const register = (rows: PayrollRow[]): PayrollRegister => ({
  month: "2026-11",
  days: ["2026-11-01", "2026-11-02"],
  rows: rows.map((r) => ({ userId: r.userId, employeeCode: r.employeeCode, name: r.name, department: r.department, codes: ["P", "WO"] }))
});
const report = (rows: PayrollRow[]) => ({ rows, leaveTypes: LEAVE_TYPES, rules: RULES, generatedAt: "2026-12-01T00:00:00.000Z", pending: { items: [{ userId: "u1" }] } });

describe("payrollRowsHash (D4)", () => {
  it("payrollRowsHash ignores generatedAt and the pending item list, and changes when any day or hour changes", () => {
    const rows = [row("u1", "Asha Test", "E001"), row("u2", "Ravi Test", "E002")];
    const base = payrollRowsHash(report(rows), register(rows));
    expect(base).toMatch(/^[0-9a-f]{64}$/);

    // generatedAt and the pending items are not arguments: a different report object with other values hashes the same.
    const later = { ...report(rows), generatedAt: "2026-12-09T10:00:00.000Z", pending: { items: [] } };
    expect(payrollRowsHash(later, register(rows))).toBe(base);
    // Key order never matters (canonical JSON), nor a display name.
    const reordered = rows.map((r) => Object.fromEntries(Object.entries(r).reverse()) as unknown as PayrollRow);
    expect(payrollRowsHash(report(reordered), register(rows))).toBe(base);
    const renamed = [row("u1", "Asha T.", "E001"), row("u2", "Ravi Test", "E002")];
    expect(payrollRowsHash(report(renamed), register(renamed))).toBe(base);
    expect(payrollRowsHash({ ...report(rows), leaveTypes: LEAVE_TYPES.map((t) => ({ ...t, name: "Renamed" })) }, register(rows))).toBe(base);

    // Any figure that changes changes the hash.
    const variants: Partial<PayrollRow>[] = [{ payableDays: 29.5 }, { lossOfPayDays: 0.5 }, { leave: { CL: 1.5, SL: 0.5 } }, { overtimeHours: 0.01 }, { loggedHours: 152.51 }, { employeeCode: "E009" }];
    for (const v of variants) {
      const changed = [row("u1", "Asha Test", "E001", v), row("u2", "Ravi Test", "E002")];
      expect(payrollRowsHash(report(changed), register(changed)), JSON.stringify(v)).not.toBe(base);
    }
    // A register code and a rule count too.
    const reg = register(rows);
    reg.rows[0].codes = ["A", "WO"];
    expect(payrollRowsHash(report(rows), reg)).not.toBe(base);
    expect(payrollRowsHash({ ...report(rows), rules: { ...RULES, absentIsUnpaid: false } }, register(rows))).not.toBe(base);
    // A person more or fewer.
    expect(payrollRowsHash(report(rows.slice(0, 1)), register(rows.slice(0, 1)))).not.toBe(base);
  });

  it("Task 1 review SF3: row, register and leave-type order never matter, nor email, department or designation", () => {
    const rows = [row("u1", "Asha Test", "E001"), row("u2", "Ravi Test", "E002")];
    const base = payrollRowsHash(report(rows), register(rows));

    // Same people and figures in another order: rows, register rows and leave types.
    const swapped = [rows[1], rows[0]];
    expect(payrollRowsHash(report(swapped), register(rows))).toBe(base);
    expect(payrollRowsHash(report(rows), register(swapped))).toBe(base);
    expect(payrollRowsHash({ ...report(rows), leaveTypes: [...LEAVE_TYPES].reverse() }, register(rows))).toBe(base);

    // Display fields only: a new email, department or designation is not a payroll change.
    const moved = [row("u1", "Asha Test", "E001", { email: "asha.new@example.test", department: "Finance", designation: "Lead" }), rows[1]];
    expect(payrollRowsHash(report(moved), register(moved))).toBe(base);

    // A leave type's paid flag still counts, and so does the day order inside a register row.
    expect(payrollRowsHash({ ...report(rows), leaveTypes: [{ ...LEAVE_TYPES[0], isPaid: false }, LEAVE_TYPES[1]] }, register(rows))).not.toBe(base);
    const reg = register(rows);
    reg.rows[0].codes = ["WO", "P"];
    expect(payrollRowsHash(report(rows), reg)).not.toBe(base);
  });
});

describe("diffPayrollRows (D6)", () => {
  it("diffPayrollRows lists added, removed and changed people, in code then name order", () => {
    const before = [row("u-ravi", "Ravi Test", "E002"), row("u-kiran", "Kiran Test", null), row("u-meera", "Meera Test", "E003"), row("u-old", "Asha Test", "E010")];
    const after = [
      row("u-ravi", "Ravi Test", "E002", { payableDays: 29, lossOfPayDays: 1 }),
      row("u-kiran", "Kiran Test", null, { leave: { CL: 1, SL: 0.5, EL: 2 } }),
      row("u-meera", "Meera Test", "E003"),
      row("u-new", "Zoya Test", "E001", { hr: { status: "NEW", lastWorkingDate: null, wfhDays: 2 } })
    ];
    const diff = diffPayrollRows(before, after);
    expect(diff.map((d) => [d.employeeCode, d.kind])).toEqual([
      ["E001", "ADDED"],
      ["E002", "CHANGED"],
      ["E010", "REMOVED"],
      [null, "CHANGED"]
    ]);
    // Unchanged people are not listed.
    expect(diff.find((d) => d.userId === "u-meera")).toBeUndefined();

    const ravi = diff.find((d) => d.userId === "u-ravi")!;
    expect(ravi.columns).toEqual([
      { key: "paidDays", before: 30, after: 29 },
      { key: "lopDays", before: 0, after: 1 }
    ]);
    // A leave type only one side has reads as 0 on the other; leave columns sit after lopDays, in code order.
    const kiran = diff.find((d) => d.userId === "u-kiran")!;
    expect(kiran.columns).toEqual([{ key: "leave:EL", before: 0, after: 2 }]);

    const added = diff.find((d) => d.kind === "ADDED")!;
    expect(added.columns.every((c) => c.before === null)).toBe(true);
    expect(added.columns.map((c) => c.key)).toEqual(["employeeCode", "joinDate", "status", "calendarDays", "workingDays", "paidDays", "leave:CL", "leave:SL", "halfDays", "wfhDays"]);
    expect(added.columns.find((c) => c.key === "status")).toEqual({ key: "status", before: null, after: "NEW" });
    const removed = diff.find((d) => d.kind === "REMOVED")!;
    expect(removed.columns.every((c) => c.after === null)).toBe(true);
    expect(removed.name).toBe("Asha Test");

    // Ties on code fall back to the name, then the user id; never the locale.
    const twins = diffPayrollRows([], [row("b", "Beta", "E1"), row("a", "alpha", "E1"), row("c", "Alpha", "E1")]);
    expect(twins.map((d) => d.userId)).toEqual(["c", "b", "a"]);
    expect(diffPayrollRows(after, after)).toEqual([]);
  });

  it("differences are exact: 0.1 + 0.2 style hours and 0.5 day steps compare in integer units", () => {
    expect(halfDays(0.5)).toBe(1);
    expect(halfDays(29.5)).toBe(59);
    expect(centiHours(0.1 + 0.2)).toBe(30);
    expect(centiHours(7.25)).toBe(725);

    // Float noise is not a change.
    const noisy = diffPayrollRows([row("u1", "Asha Test", "E001", { overtimeHours: 0.3 })], [row("u1", "Asha Test", "E001", { overtimeHours: 0.1 + 0.2 })]);
    expect(noisy).toEqual([]);
    // A real centi-hour is, and comes out exact.
    const hour = diffPayrollRows([row("u1", "Asha Test", "E001", { overtimeHours: 1.1 })], [row("u1", "Asha Test", "E001", { overtimeHours: 1.2 })]);
    expect(hour[0].columns).toEqual([{ key: "overtimeHours", before: 1.1, after: 1.2 }]);
    // Half-day steps.
    const half = diffPayrollRows([row("u1", "Asha Test", "E001", { payableDays: 29.5 })], [row("u1", "Asha Test", "E001", { payableDays: 29 })]);
    expect(half[0].columns).toEqual([{ key: "paidDays", before: 29.5, after: 29 }]);
    // An optional column switched on is a change from null.
    const late = diffPayrollRows([row("u1", "Asha Test", "E001")], [row("u1", "Asha Test", "E001", { lateCount: 2 })]);
    expect(late[0].columns).toEqual([{ key: "lateMarks", before: null, after: 2 }]);

    // The column value helper (Task 2's export): normalised, 0 for a missing leave type, null for a column off.
    const r = row("u1", "Asha Test", "E001", { overtimeHours: 0.1 + 0.2, hr: { status: "LEAVER", lastWorkingDate: "2026-11-20", wfhDays: 3.5 } });
    expect(payrollColumnValue(r, "overtimeHours")).toBe(0.3);
    expect(payrollColumnValue(r, "leave:CL")).toBe(1);
    expect(payrollColumnValue(r, "leave:EL")).toBe(0);
    expect(payrollColumnValue(r, "lateMarks")).toBeNull();
    expect(payrollColumnValue(r, "lastWorkingDate")).toBe("2026-11-20");
    expect(payrollColumnValue(r, "wfhDays")).toBe(3.5);
    expect(payrollColumnValue(r, "paidDays")).toBe(30);
  });
});
