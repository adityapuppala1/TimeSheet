/**
 * HRMS phase 7 (plan 7 D8, D9): the options every payroll computation is built with, from the mode (payroll-access.ts).
 * With the payroll module on, the month lists its leavers (D8) and each row carries the HR columns (D9); off, the month
 * is built exactly as before. Task 1 threads them; Task 2 implements them in payroll-export.service.ts.
 *
 * The public API (GET /api/v1/attendance/payroll) lists leavers too, so the app and the API agree, but never carries the
 * HR columns (D2): publicPayrollComputeOptions. A locked snapshot built with hrColumns still holds them, so Task 2 strips
 * `hr` from snapshot rows on that path.
 */
import type { PayrollMode } from "./payroll-access.js";

export interface PayrollComputeOptions {
  leavers: boolean;
  hrColumns: boolean;
}

/** The app's computation (exports, the lock, the month page). */
export function payrollComputeOptions(mode: PayrollMode): PayrollComputeOptions {
  return { leavers: mode.hrms, hrColumns: mode.hrms };
}

/** The public API's: the same people, never the HR columns. */
export function publicPayrollComputeOptions(mode: PayrollMode): PayrollComputeOptions {
  return { leavers: mode.hrms, hrColumns: false };
}
