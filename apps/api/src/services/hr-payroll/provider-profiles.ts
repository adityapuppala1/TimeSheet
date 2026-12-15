/**
 * HRMS phase 7 (plan 7 D9): the provider export profiles. Pure, no I/O.
 *
 * A PROFILE ONLY RENAMES AND REORDERS. It is an ordered list of the canonical keys of HR_PAYROLL_COLUMNS (every key
 * exactly once, the "leave:*" slot included) and a header text per key, plus a date format (always ISO here). A profile
 * never computes, so the same month gives the same values under every profile.
 *
 * GENERIC is the canonical list with the plain headers of HR_PAYROLL_COLUMN_LABELS; a leave column's header is the leave
 * type's name.
 *
 * KEKA, GREYTHR, ZOHO and RAZORPAYX ARE STARTING POINTS. Their header names follow each vendor's usual attendance-import
 * wording, but they could not be checked offline against the vendors' current import templates. The export dialog says
 * "Check these column names against your provider's import template before the first upload." (D9).
 *
 * Which columns appear (profileHeaders): the leave slot expands to one column per leave type, in the report's order;
 * overtimeHours only while overtime is on (report.overtime), lateMarks only while late marks are on (rules.lateMarks);
 * the five bank and PAN columns only when the caller passes withBank (D10: absent, not blank, otherwise). Headers are
 * unique within a file: a leave type whose header collides with another gets its code appended.
 */
import {
  HR_PAYROLL_BANK_COLUMNS,
  HR_PAYROLL_COLUMN_LABELS,
  HR_PAYROLL_COLUMNS,
  HR_PAYROLL_LEAVE_SLOT,
  HR_PAYROLL_PROFILE_MESSAGE,
  hrPayrollFixedColumns,
  hrPayrollLeaveColumn,
  isHrPayrollProfile,
  type HrPayrollColumnKey,
  type HrPayrollFixedColumnKey,
  type HrPayrollLeaveColumnKey,
  type HrPayrollProfile
} from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import type { PayrollReport } from "../payroll-export.service.js";

/** A canonical fixed key, or the slot where the per-type leave columns go. */
export type ProviderColumnSlot = HrPayrollFixedColumnKey | typeof HR_PAYROLL_LEAVE_SLOT;

export interface ProviderProfile {
  /** Every canonical key exactly once, in this profile's order. */
  order: readonly ProviderColumnSlot[];
  headers: Readonly<Record<HrPayrollFixedColumnKey, string>>;
  /** The header of one leave type's column. */
  leaveHeader(type: { code: string; name: string }): string;
  /** Dates in files are always ISO (YYYY-MM-DD): providers parse it (D7). */
  dateFormat: "ISO";
}

const CANONICAL = HR_PAYROLL_COLUMNS as readonly ProviderColumnSlot[];

/** The canonical order with `key` moved to sit right before `before`. */
function moveBefore(key: ProviderColumnSlot, before: ProviderColumnSlot): ProviderColumnSlot[] {
  const rest = CANONICAL.filter((k) => k !== key);
  rest.splice(rest.indexOf(before), 0, key);
  return rest;
}

export const PROVIDER_PROFILES: Readonly<Record<HrPayrollProfile, ProviderProfile>> = Object.freeze({
  GENERIC: {
    order: CANONICAL,
    headers: HR_PAYROLL_COLUMN_LABELS,
    leaveHeader: (t: { code: string; name: string }) => t.name,
    dateFormat: "ISO"
  },
  KEKA: {
    order: CANONICAL,
    headers: {
      employeeCode: "Employee Number",
      name: "Employee Name",
      joinDate: "Date of Joining",
      lastWorkingDate: "Last Working Day",
      status: "Employee Status",
      calendarDays: "Total Days",
      workingDays: "Working Days",
      paidDays: "Payable Days",
      lopDays: "LOP Days",
      halfDays: "Half Days",
      overtimeHours: "Overtime Hours",
      lateMarks: "Late Marks",
      wfhDays: "WFH Days",
      bankAccountNumber: "Bank Account Number",
      bankIfsc: "IFSC Code",
      bankName: "Bank Name",
      accountHolderName: "Account Holder Name",
      pan: "PAN Number"
    },
    leaveHeader: (t: { code: string; name: string }) => `Leave Taken - ${t.code}`,
    dateFormat: "ISO"
  },
  GREYTHR: {
    // greytHR reads loss of pay before paid days.
    order: moveBefore("lopDays", "paidDays"),
    headers: {
      employeeCode: "Employee No",
      name: "Employee Name",
      joinDate: "Date of Joining",
      lastWorkingDate: "Date of Leaving",
      status: "Employee Status",
      calendarDays: "Days in Month",
      workingDays: "Working Days",
      paidDays: "Paid Days",
      lopDays: "LOP Days",
      halfDays: "Half Days",
      overtimeHours: "OT Hours",
      lateMarks: "Late Count",
      wfhDays: "WFH Days",
      bankAccountNumber: "Bank A/C No",
      bankIfsc: "Bank IFSC Code",
      bankName: "Bank Name",
      accountHolderName: "Name as per Bank",
      pan: "PAN"
    },
    leaveHeader: (t: { code: string; name: string }) => `${t.code} Leave Days`,
    dateFormat: "ISO"
  },
  ZOHO: {
    // Zoho Payroll keeps the status beside the name.
    order: moveBefore("status", "joinDate"),
    headers: {
      employeeCode: "Employee ID",
      name: "Employee Name",
      joinDate: "Date of Joining",
      lastWorkingDate: "Date of Exit",
      status: "Status",
      calendarDays: "Total Days",
      workingDays: "Working Days",
      paidDays: "Paid Days",
      lopDays: "LOP Days",
      halfDays: "Half Days",
      overtimeHours: "Overtime Hours",
      lateMarks: "Late Marks",
      wfhDays: "Work From Home Days",
      bankAccountNumber: "Account Number",
      bankIfsc: "IFSC",
      bankName: "Bank Name",
      accountHolderName: "Account Holder Name",
      pan: "PAN"
    },
    leaveHeader: (t: { code: string; name: string }) => `Leave (${t.code})`,
    dateFormat: "ISO"
  },
  RAZORPAYX: {
    order: CANONICAL,
    headers: {
      employeeCode: "Employee ID",
      name: "Name",
      joinDate: "Joining Date",
      lastWorkingDate: "Exit Date",
      status: "Status",
      calendarDays: "Total Days",
      workingDays: "Working Days",
      paidDays: "Payable Days",
      lopDays: "Loss of Pay Days",
      halfDays: "Half Days",
      overtimeHours: "Overtime Hours",
      lateMarks: "Late Marks",
      wfhDays: "WFH Days",
      bankAccountNumber: "Bank Account Number",
      bankIfsc: "IFSC Code",
      bankName: "Bank Name",
      accountHolderName: "Beneficiary Name",
      pan: "PAN"
    },
    leaveHeader: (t: { code: string; name: string }) => `Leaves - ${t.code}`,
    dateFormat: "ISO"
  }
});

/** The profile for a value, or 422 HR_PAYROLL_PROFILE_INVALID (a fixed message: the value is never echoed). */
export function providerProfile(value: unknown): ProviderProfile {
  if (!isHrPayrollProfile(value)) throw new AppError(422, HR_PAYROLL_PROFILE_MESSAGE, { code: "HR_PAYROLL_PROFILE_INVALID" });
  return PROVIDER_PROFILES[value];
}

const BANK = new Set<HrPayrollColumnKey>(HR_PAYROLL_BANK_COLUMNS);
const FIXED = new Set<string>(hrPayrollFixedColumns);
const isFixed = (slot: ProviderColumnSlot): slot is HrPayrollFixedColumnKey => FIXED.has(slot);

/** Whether a fixed column appears in this month's file (see the header). */
function shown(key: HrPayrollFixedColumnKey, report: Pick<PayrollReport, "overtime" | "rules">, withBank: boolean): boolean {
  if (key === "overtimeHours") return Boolean(report.overtime);
  if (key === "lateMarks") return Boolean(report.rules.lateMarks);
  if (BANK.has(key)) return withBank;
  return true;
}

/** A header not yet used in this file: a leave type's colliding header gets its code appended. */
function uniqueHeader(header: string, code: string, used: Set<string>): string {
  let out = header;
  while (used.has(out)) out = `${out} (${code})`;
  used.add(out);
  return out;
}

/** D9: the columns of a file for this profile and month, in order, with their headers. Pure. */
export function profileHeaders(
  profile: HrPayrollProfile,
  report: Pick<PayrollReport, "leaveTypes" | "overtime" | "rules">,
  withBank: boolean
): { key: HrPayrollColumnKey; header: string }[] {
  const p = providerProfile(profile);
  const fixed = new Set(p.order.filter(isFixed).filter((key) => shown(key, report, withBank)));
  const used = new Set([...fixed].map((key) => p.headers[key]));
  const out: { key: HrPayrollColumnKey; header: string }[] = [];
  for (const slot of p.order) {
    if (isFixed(slot)) {
      if (fixed.has(slot)) out.push({ key: slot, header: p.headers[slot] });
    } else if (slot === HR_PAYROLL_LEAVE_SLOT) {
      for (const t of report.leaveTypes) {
        const key: HrPayrollLeaveColumnKey = hrPayrollLeaveColumn(t.code);
        out.push({ key, header: uniqueHeader(p.leaveHeader(t), t.code, used) });
      }
    }
  }
  return out;
}
