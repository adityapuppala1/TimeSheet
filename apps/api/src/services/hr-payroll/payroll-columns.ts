/**
 * HRMS phase 7 (plan 7 D7, D9): the canonical cells of one payroll row, as the export writes them. Pure, no I/O.
 *
 * NUMBERS (D7). Days are exact multiples of 0.5 and hours are rounded once, at the row, to 2 decimals. In a file a
 * number is written by formatPayrollNumber: a "." decimal point, no thousands separator, no exponent, at most 2 decimals
 * with trailing zeros dropped ("12", "12.5", "7.25"), never "-0". Negative only in a correction delta. Nothing is ever
 * multiplied by a rate: there is no rate, and no money value exists in this phase (D1).
 *
 * VALUES come from payroll-diff.ts#payrollColumnValue (the same normalised value the diff compares), so the export and
 * "changed since lock" can never disagree about a figure. Dates are ISO (YYYY-MM-DD); the person status is its code
 * (NEW, LEAVER, ACTIVE).
 *
 * DELTAS (D6, D7): a corrections file's "<column> change" is computed in integer units (days in half-days, hours in
 * centi-hours, counts as integers) and divided once for output, so 0.1 + 0.2 style float noise is never a change.
 *
 * BANK AND PAN (D10) are never read here: the renderer (payroll-render.ts) decrypts them and hands this module the cell
 * texts for one row; they are written and forgotten.
 */
import { isHrPayrollLeaveColumn, type HrPayrollColumnKey } from "@timesheet/shared";
import type { PayrollRow } from "../payroll-export.service.js";
import { centiHours, halfDays, payrollColumnValue, type HrPayrollColumnValue } from "./payroll-diff.js";

/** The bank and PAN cell texts of one row (D10), already decrypted; null fields are written as empty cells. */
export interface PayrollBankCells {
  bankAccountNumber: string | null;
  bankIfsc: string | null;
  bankName: string | null;
  accountHolderName: string | null;
  pan: string | null;
}

export type PayrollColumnUnit = "text" | "days" | "hours" | "count";

/** How each fixed column is measured (leave columns are days). */
const UNIT: Partial<Record<HrPayrollColumnKey, PayrollColumnUnit>> = {
  calendarDays: "days",
  workingDays: "days",
  paidDays: "days",
  lopDays: "days",
  halfDays: "days",
  wfhDays: "days",
  overtimeHours: "hours",
  lateMarks: "count"
};

/** D7: the unit of a column; leave columns are days, anything not numeric is text. Pure. */
export function payrollColumnUnit(key: HrPayrollColumnKey): PayrollColumnUnit {
  if (isHrPayrollLeaveColumn(key)) return "days";
  return UNIT[key] ?? "text";
}

/** D7: a number as a file writes it (see the header). A non-finite value is an empty cell. Pure. */
export function formatPayrollNumber(n: number): string {
  if (!Number.isFinite(n)) return "";
  const cents = Math.round(Math.abs(n) * 100);
  if (cents === 0) return "0";
  const sign = n < 0 ? "-" : "";
  // Integer arithmetic on the hundredths: no exponent (toLocaleString-free) and no float formatting.
  const whole = BigInt(Math.floor(cents / 100)).toString();
  const frac = cents % 100;
  if (frac === 0) return `${sign}${whole}`;
  const digits = String(frac).padStart(2, "0").replace(/0$/, "");
  return `${sign}${whole}.${digits}`;
}

/** One value as its cell text. */
function cellText(value: HrPayrollColumnValue): string {
  if (value === null) return "";
  if (typeof value === "number") return formatPayrollNumber(value);
  return value;
}

/**
 * The cell texts of one row for the given canonical keys, in order. `bank` supplies the five D10 columns (null: those
 * keys are empty). The caller passes every value through csvCell when it writes the line. Pure.
 */
export function payrollRowCells(row: PayrollRow, keys: readonly HrPayrollColumnKey[], bank: PayrollBankCells | null): string[] {
  return keys.map((key) => {
    switch (key) {
      case "name":
        return row.name;
      case "bankAccountNumber":
      case "bankIfsc":
      case "bankName":
      case "accountHolderName":
      case "pan":
        return bank?.[key] ?? "";
      default:
        return cellText(payrollColumnValue(row, key));
    }
  });
}

/** A value in its integer unit, or null when the column has no number on that side. */
function inUnits(value: HrPayrollColumnValue, unit: PayrollColumnUnit): number | null {
  if (typeof value !== "number") return null;
  if (unit === "days") return halfDays(value);
  if (unit === "hours") return centiHours(value);
  return Math.round(value);
}

/** An integer-unit difference back to its output number (divided once). */
function fromUnits(units: number, unit: PayrollColumnUnit): number {
  if (unit === "days") return units / 2;
  if (unit === "hours") return units / 100;
  return units;
}

/**
 * D6, D7: "<column> change" for one numeric column: after minus before, in integer units. A side with no row (ADDED,
 * REMOVED) or no value counts as 0. Pure.
 */
export function payrollDeltaCell(before: PayrollRow | null, after: PayrollRow | null, key: HrPayrollColumnKey): string {
  const unit = payrollColumnUnit(key);
  const was = before ? (inUnits(payrollColumnValue(before, key), unit) ?? 0) : 0;
  const now = after ? (inUnits(payrollColumnValue(after, key), unit) ?? 0) : 0;
  return formatPayrollNumber(fromUnits(now - was, unit));
}
