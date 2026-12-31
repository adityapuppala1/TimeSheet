/**
 * The payroll export screen's brains (components/attendance/PayrollExport.tsx), as pure functions so
 * each rule is unit-tested (tests/unit/payroll.test.ts). The shapes mirror the API
 * (apps/api/src/services/payroll-export.service.ts and payroll-lock.service.ts).
 */

export interface PendingCounts {
  leave: number;
  corrections: number;
  lateMarks: number;
  openPunches: number;
}

export type PendingKind = "LEAVE" | "CORRECTION" | "LATE_MARK" | "OPEN_PUNCH";

export interface PendingItem {
  kind: PendingKind;
  id: string;
  userId: string;
  name: string;
  date: string;
  link: string;
}

export interface PayrollRowDto {
  userId: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
  /** Plan 7 D9: present only while HR payroll is on. */
  hr?: { status: "NEW" | "LEAVER" | "ACTIVE"; lastWorkingDate: string | null; wfhDays: number };
  calendarDays: number;
  workingDays: number;
  present: number;
  leaveDays: number;
  paidLeave: number;
  unpaidLeave: number;
  holidays: number;
  weeklyOffs: number;
  absent: number;
  notApplicable: number;
  notYetDue: number;
  unexplainedDays: number;
  autoClosedDays: number;
  lateCount?: number;
  lateMarkUnpaidDays?: number;
  workOvertimeHours?: number;
  workShortHours?: number;
  lossOfPayDays: number;
  payableDays: number;
  pendingTotal: number;
}

export interface PayrollTotalsDto {
  people: number;
  calendarDays: number;
  workingDays: number;
  present: number;
  leaveDays: number;
  paidLeave: number;
  unpaidLeave: number;
  holidays: number;
  weeklyOffs: number;
  absent: number;
  notApplicable: number;
  notYetDue: number;
  unexplainedDays: number;
  autoClosedDays: number;
  lateCount: number;
  lateMarkUnpaidDays: number;
  workOvertimeHours: number;
  workShortHours: number;
  lossOfPayDays: number;
  payableDays: number;
  pendingItems: number;
}

export interface PayrollLockStateDto {
  enabled: boolean;
  month: string;
  status: "OPEN" | "LOCKED" | "LOCKING";
  version: number;
  lockable: boolean;
  lockedBy: { id: string; name: string } | null;
  lockedAt: string | null;
  contentHash: string | null;
  forced: boolean;
  pendingAtLock: number | null;
  lastUnlock: { by: { id: string; name: string } | null; at: string; reason: string } | null;
  history: Array<{ version: number; lockedAt: string; lockedBy: string; contentHash: string; rows: number; forced: boolean }>;
}

export interface PayrollLeftOutDto {
  userId: string;
  name: string;
  /** In the month's last locked version, not in it now. */
  wasLocked: boolean;
  /** Not an employee (External), with attendance, leave or hours in the month. */
  external: boolean;
}

export interface PayrollReportDto {
  month: string;
  leaveYearClosed: boolean;
  sandwichRule?: boolean;
  generatedAt: string;
  rules: { absentIsUnpaid: boolean; workHours: boolean; lateMarks: boolean; lateness: boolean; attendance: boolean };
  pending: PendingCounts & { total: number; items: PendingItem[] };
  totals: PayrollTotalsDto;
  rows: PayrollRowDto[];
  /** People somebody may miss in an open month. Empty for a locked one. */
  leftOut?: PayrollLeftOutDto[];
  lock: PayrollLockStateDto;
  /** Set when the figures come from a locked snapshot. */
  lockedSnapshot: { version: number; lockedByName: string; lockedAt: string; contentHash: string } | null;
}

/** The server's bounds for an unlock reason (revoke-reason.ts). */
export const UNLOCK_REASON = { min: 5, max: 500 } as const;

/** The preview table shows this many people; the files always carry everyone. */
export const PREVIEW_ROWS = 200;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function isMonthKey(month: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
}

/** The month before `today` (YYYY-MM-DD) as YYYY-MM: payroll is run for the month that just ended. */
export function lastMonth(today: string): string {
  const [y, m] = today.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** "2026-11" → "November 2026". */
export function monthLabel(month: string): string {
  if (!isMonthKey(month)) return month;
  const [y, m] = month.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

const LEFT_OUT_NAMED = 10;
const namesOf = (people: readonly PayrollLeftOutDto[]) => {
  const more = people.length - LEFT_OUT_NAMED;
  return people.slice(0, LEFT_OUT_NAMED).map((p) => p.name).join(", ") + (more > 0 ? ` and ${more} more` : "");
};
/** Who is not in an open month, in words: from its last locked version first, then External people with something in it. */
export function leftOutLines(leftOut: readonly PayrollLeftOutDto[] | undefined): string[] {
  const before = (leftOut ?? []).filter((p) => p.wasLocked);
  const external = (leftOut ?? []).filter((p) => p.external && !p.wasLocked);
  const lines: string[] = [];
  if (before.length > 0) lines.push(`In the last locked version of this month, and not in it now: ${namesOf(before)}.`);
  if (external.length > 0) lines.push(`Not employees, so left out although they have attendance, leave or hours in this month: ${namesOf(external)}.`);
  return lines;
}

/** What is wrong with an unlock reason, or null when it may be sent. */
export function unlockReasonProblem(text: string): string | null {
  const length = text.trim().length;
  if (length < UNLOCK_REASON.min) return `At least ${UNLOCK_REASON.min} characters.`;
  if (length > UNLOCK_REASON.max) return `At most ${UNLOCK_REASON.max} characters.`;
  return null;
}

const KIND_WORDS: Record<PendingKind, [string, string]> = {
  LEAVE: ["leave request", "leave requests"],
  CORRECTION: ["correction", "corrections"],
  LATE_MARK: ["late-mark proposal", "late-mark proposals"],
  OPEN_PUNCH: ["open punch-out", "open punch-outs"]
};

export function pendingKindLabel(kind: PendingKind): string {
  const [one] = KIND_WORDS[kind];
  return one.charAt(0).toUpperCase() + one.slice(1);
}

/** "2 leave requests, 1 correction and 3 open punch-outs", or "" when nothing is waiting. */
export function pendingBreakdown(p: PendingCounts): string {
  const parts: string[] = [];
  const add = (n: number, kind: PendingKind) => {
    if (n > 0) parts.push(`${n} ${KIND_WORDS[kind][n === 1 ? 0 : 1]}`);
  };
  add(p.leave, "LEAVE");
  add(p.corrections, "CORRECTION");
  add(p.lateMarks, "LATE_MARK");
  add(p.openPunches, "OPEN_PUNCH");
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** The pending counts and items a 409 PAYROLL_PENDING_ITEMS carries, or null for any other error. */
export function pendingFromError(error: unknown): { pending: PendingCounts & { total: number }; items: PendingItem[] } | null {
  const data = (error as { response?: { data?: { code?: string; details?: { pending?: PendingCounts & { total: number }; items?: PendingItem[] } } } })?.response?.data;
  if (data?.code !== "PAYROLL_PENDING_ITEMS" || !data.details?.pending) return null;
  return { pending: data.details.pending, items: data.details.items ?? [] };
}

/** The server's message on a failed request (JSON only: a blob download carries none). */
export function serverMessage(error: unknown, fallback: string): string {
  const message = (error as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
  return typeof message === "string" && message ? message : fallback;
}

/** "Locked by Ada Admin on 5 Dec 2026, 10:00" (the time in the viewer's own timezone). */
export function lockedLine(lock: Pick<PayrollLockStateDto, "lockedBy" | "lockedAt">, timeZone?: string): string {
  const who = lock.lockedBy?.name ?? "an administrator";
  if (!lock.lockedAt) return `Locked by ${who}`;
  const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, ...(timeZone ? { timeZone } : {}) }).format(new Date(lock.lockedAt));
  return `Locked by ${who} on ${when}`;
}

/** Which optional preview columns mean something for this report. */
export function optionalColumns(report: Pick<PayrollReportDto, "rules">): { late: boolean; lateMarks: boolean; workHours: boolean } {
  return { late: report.rules.lateness, lateMarks: report.rules.lateMarks, workHours: report.rules.workHours };
}

/** The download name; a filtered file says so, so it is never mistaken for the whole workspace. */
export function exportFilename(kind: "summary" | "register", month: string, filtered: boolean): string {
  const base = kind === "summary" ? `payroll-summary-${month}` : `attendance-register-${month}`;
  return `${base}${filtered ? "-filtered" : ""}.csv`;
}

/** What the lock controls may offer right now. */
export function lockActions(state: PayrollLockStateDto | null | undefined, canPayroll: boolean): { show: boolean; canLock: boolean; canUnlock: boolean; why: string | null } {
  if (!state?.enabled || !canPayroll) return { show: false, canLock: false, canUnlock: false, why: null };
  if (state.status === "LOCKED") return { show: true, canLock: false, canUnlock: true, why: null };
  // A lock being taken can still be unlocked: that is how a claim a crash left behind is cleared.
  if (state.status === "LOCKING") return { show: true, canLock: false, canUnlock: true, why: "This month is being locked. Refresh in a moment." };
  if (!state.lockable) return { show: true, canLock: false, canUnlock: false, why: "A month can be locked once it is over in every timezone." };
  return { show: true, canLock: true, canUnlock: false, why: null };
}

export type PayrollNum = (r: PayrollRowDto) => number | undefined;

/** The preview's columns, in the order of the table. */
export function previewColumns(opt: ReturnType<typeof optionalColumns>): Array<[string, PayrollNum]> {
  return [
    ["Working", (r) => r.workingDays],
    ["Present", (r) => r.present],
    ["Leave", (r) => r.leaveDays],
    ["Unpaid leave", (r) => r.unpaidLeave],
    ["Holidays", (r) => r.holidays],
    ["Weekly offs", (r) => r.weeklyOffs],
    ["Absent", (r) => r.absent],
    ...(opt.late ? ([["Late", (r) => r.lateCount]] as Array<[string, PayrollNum]>) : []),
    ...(opt.lateMarks ? ([["Late-mark unpaid", (r) => r.lateMarkUnpaidDays]] as Array<[string, PayrollNum]>) : []),
    ...(opt.workHours ? ([["Overtime h", (r) => r.workOvertimeHours], ["Short h", (r) => r.workShortHours]] as Array<[string, PayrollNum]>) : []),
    ["Auto-closed", (r) => r.autoClosedDays],
    ["Loss of pay", (r) => r.lossOfPayDays],
    ["Payable", (r) => r.payableDays],
    ["Pending", (r) => r.pendingTotal]
  ];
}

export const previewTotal = (report: PayrollReportDto, pick: PayrollNum): number => Math.round(report.rows.reduce((s, r) => s + (pick(r) ?? 0), 0) * 100) / 100;
