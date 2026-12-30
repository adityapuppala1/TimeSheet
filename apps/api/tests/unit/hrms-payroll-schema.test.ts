/**
 * HRMS phase 7, Task 1: the payroll contract (plan 7 D3, D4, D5, D9; spec 3.9).
 *
 * The shared lists are what the web renders and the API validates with; a list value without a label is a blank
 * cell, and a query parsed with z.coerce would take "2" as true. All data here is invented.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  HR_CHECKLIST_LIVE_KINDS,
  HR_PAYROLL_BANK_COLUMNS,
  HR_PAYROLL_COLUMNS,
  HR_PAYROLL_COLUMN_LABELS,
  HR_PAYROLL_DEFAULT_PROFILE,
  HR_PAYROLL_LEAVE_SLOT,
  HR_PAYROLL_MONTH_STATE_LABELS,
  HR_PAYROLL_PERSON_STATUS_LABELS,
  HR_PAYROLL_PROFILE_LABELS,
  HR_PAYROLL_PROFILE_MESSAGE,
  HR_WORKSPACE_SUBJECT_REF,
  hrChangeScopes,
  hrPayrollExportQuerySchema,
  hrPayrollFixedColumns,
  hrPayrollLeaveColumn,
  hrPayrollLockApprovalSchema,
  hrPayrollLockRequestSchema,
  hrPayrollMonthStates,
  hrPayrollPersonStatuses,
  hrPayrollProfiles,
  hrPayrollReopenRequestSchema,
  hrPayrollSendBackSchema,
  isHrPayrollLeaveColumn,
  isHrPayrollMonth
} from "@timesheet/shared";

const PRISMA_DIR = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
const migration = () => readFileSync(path.join(PRISMA_DIR, "migrations", "20261215180000_hrms_payroll", "migration.sql"), "utf8").toLowerCase();

const messages = (result: { success: boolean; error?: { issues: { message: string }[] } }) => (result.success ? [] : result.error!.issues.map((i) => i.message));

describe("the payroll contract", () => {
  it("the Prisma columns match the migration; the shared profile, state and status lists match their labels", () => {
    // Every column the migration adds is in the schema the migration test pins, and the default profile is the
    // migration's default.
    expect(migration()).toContain(`default ''${HR_PAYROLL_DEFAULT_PROFILE.toLowerCase()}''`);
    expect([...hrPayrollProfiles]).toEqual(["GENERIC", "KEKA", "GREYTHR", "ZOHO", "RAZORPAYX"]);
    expect(Object.keys(HR_PAYROLL_PROFILE_LABELS)).toEqual([...hrPayrollProfiles]);
    expect(Object.values(HR_PAYROLL_PROFILE_LABELS)).toEqual(["Generic CSV", "Keka", "greytHR", "Zoho Payroll", "RazorpayX Payroll"]);
    // VARCHAR(16) holds every profile.
    for (const p of hrPayrollProfiles) expect(p.length).toBeLessThanOrEqual(16);

    expect([...hrPayrollMonthStates]).toEqual(["OPEN", "LOCK_REQUESTED", "LOCKED", "REOPEN_REQUESTED"]);
    expect(Object.keys(HR_PAYROLL_MONTH_STATE_LABELS)).toEqual([...hrPayrollMonthStates]);
    expect(HR_PAYROLL_MONTH_STATE_LABELS.LOCK_REQUESTED).toBe("Waiting for lock approval");
    expect([...hrPayrollPersonStatuses]).toEqual(["NEW", "LEAVER", "ACTIVE"]);
    expect(Object.values(HR_PAYROLL_PERSON_STATUS_LABELS)).toEqual(["Joined this month", "Leaving this month", "Active"]);

    // The columns: every fixed column has a label, the leave slot sits after lopDays, bank columns come last.
    expect(Object.keys(HR_PAYROLL_COLUMN_LABELS).sort()).toEqual([...hrPayrollFixedColumns].sort());
    expect(HR_PAYROLL_COLUMNS.indexOf(HR_PAYROLL_LEAVE_SLOT)).toBe(HR_PAYROLL_COLUMNS.indexOf("lopDays") + 1);
    expect(HR_PAYROLL_COLUMNS.slice(-HR_PAYROLL_BANK_COLUMNS.length)).toEqual([...HR_PAYROLL_BANK_COLUMNS]);
    expect(new Set(HR_PAYROLL_COLUMNS).size).toBe(HR_PAYROLL_COLUMNS.length);
    expect(Object.isFrozen(HR_PAYROLL_COLUMNS)).toBe(true);
    expect(hrPayrollLeaveColumn("CL")).toBe("leave:CL");
    expect(isHrPayrollLeaveColumn("leave:CL")).toBe(true);
    expect(isHrPayrollLeaveColumn("lopDays")).toBe(false);
    expect(isHrPayrollMonth("2026-11")).toBe(true);
    expect(isHrPayrollMonth("2026-13")).toBe(false);
    expect(isHrPayrollMonth("2026-1")).toBe(false);

    // D5: the engine's scopes and the subject ref the web never links. D12: PAYROLL is a live checklist kind.
    expect([...hrChangeScopes]).toEqual(["person", "workspace"]);
    expect(HR_WORKSPACE_SUBJECT_REF).toEqual({ id: "", name: "Whole workspace", avatarUrl: null });
    expect(Object.isFrozen(HR_WORKSPACE_SUBJECT_REF)).toBe(true);
    expect(HR_CHECKLIST_LIVE_KINDS as readonly string[]).toContain("PAYROLL");
  });

  it("the export query schema refuses an unknown profile, '2' as a flag, and a version below 1, with fixed messages", () => {
    expect(hrPayrollExportQuerySchema.parse({ profile: "keka" })).toEqual({ profile: "KEKA", bank: false, corrections: false, pay: false, benefits: false, version: null });
    expect(hrPayrollExportQuerySchema.parse({ profile: "GENERIC", bank: "1", corrections: "0", version: "3" })).toEqual({ profile: "GENERIC", bank: true, corrections: false, pay: false, benefits: false, version: 3 });

    expect(messages(hrPayrollExportQuerySchema.safeParse({ profile: "sap" }))).toEqual([HR_PAYROLL_PROFILE_MESSAGE]);
    expect(messages(hrPayrollExportQuerySchema.safeParse({}))).toEqual([HR_PAYROLL_PROFILE_MESSAGE]);
    expect(messages(hrPayrollExportQuerySchema.safeParse({ profile: "GENERIC", bank: "2" }))).toEqual(["Use 1 or 0."]);
    expect(messages(hrPayrollExportQuerySchema.safeParse({ profile: "GENERIC", corrections: "true" }))).toEqual(["Use 1 or 0."]);
    for (const version of ["0", "-1", "1.5", "01", "abc", "1234567"]) {
      expect(messages(hrPayrollExportQuerySchema.safeParse({ profile: "GENERIC", version })), version).toEqual(["Pick a locked version of this month."]);
    }
    // Strict: an unknown key is refused, never silently dropped.
    expect(hrPayrollExportQuerySchema.safeParse({ profile: "GENERIC", pan: "1" }).success).toBe(false);
    // Never coerced: a number is not a query string.
    expect(hrPayrollExportQuerySchema.safeParse({ profile: "GENERIC", version: 2 }).success).toBe(false);
  });

  it("the lock request, approval, send-back and re-open schemas are strict with fixed messages", () => {
    expect(hrPayrollLockRequestSchema.parse({})).toEqual({ force: false, note: null });
    expect(hrPayrollLockRequestSchema.parse({ force: true, note: "  " })).toEqual({ force: true, note: null });
    expect(hrPayrollLockRequestSchema.parse({ note: " Checked with Asha Test. " })).toEqual({ force: false, note: "Checked with Asha Test." });
    expect(messages(hrPayrollLockRequestSchema.safeParse({ note: "x".repeat(501) }))).toEqual(["Keep the note to 500 characters."]);
    expect(hrPayrollLockRequestSchema.safeParse({ force: "true" }).success).toBe(false);
    expect(hrPayrollLockRequestSchema.safeParse({ note: "a‮b" }).success).toBe(false);
    expect(hrPayrollLockRequestSchema.safeParse({ extra: 1 }).success).toBe(false);

    const hash = "a".repeat(64);
    expect(hrPayrollLockApprovalSchema.parse({ reviewHash: hash })).toEqual({ reviewHash: hash });
    expect(hrPayrollLockApprovalSchema.safeParse({ reviewHash: "A".repeat(64) }).success).toBe(false);
    expect(hrPayrollLockApprovalSchema.safeParse({ reviewHash: "a".repeat(63) }).success).toBe(false);

    expect(hrPayrollSendBackSchema.safeParse({ reason: "no" }).success).toBe(false);
    expect(hrPayrollSendBackSchema.parse({ reason: " Recheck " })).toEqual({ reason: "Recheck" });

    expect(hrPayrollReopenRequestSchema.parse({ version: 1, reason: "Late leave" })).toEqual({ version: 1, reason: "Late leave" });
    expect(hrPayrollReopenRequestSchema.safeParse({ version: 0, reason: "Late leave" }).success).toBe(false);
    expect(hrPayrollReopenRequestSchema.safeParse({ version: "1", reason: "Late leave" }).success).toBe(false);
    expect(hrPayrollReopenRequestSchema.safeParse({ version: 1, reason: "Late" }).success).toBe(false);
  });
});
