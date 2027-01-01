/**
 * HRMS phase 7: the payroll hand-off contract (spec G8, 3.9, section 6 C1; plan 7 D1-D13).
 *
 * NO PAY IS CALCULATED, OR KEPT IN A SNAPSHOT (G8, D1; programme phase 8 D24): every number here is a count of days or hours. The provider
 * computes pay from these inputs. The export can carry the agreed yearly pay beside them (`pay=1`), read from the pay records while the file is
 * built; it is never part of a locked month, a comparison or a corrections file.
 *
 * - A payroll MONTH is the existing PayrollMonthLock row (C1: there is no HrPayrollPeriod). Its STATE is derived,
 *   never stored (D3): OPEN, LOCK_REQUESTED (an hr:payroll holder sent it for lock approval), LOCKED (version N),
 *   REOPEN_REQUESTED (a PENDING PAYROLL_REOPEN request).
 * - The EXPORT COLUMNS (D9) are canonical keys in HR_PAYROLL_COLUMNS order; "leave:*" is the slot where one
 *   "leave:<CODE>" column per leave type goes. A provider PROFILE only renames and reorders them.
 * - Bank and PAN (D10) are the last five keys, present only with the workspace setting, hr:sensitive:view and an
 *   explicit request; never stored in a snapshot.
 *
 * Every refusal message here is FIXED text that never quotes the input: a lock note, a send-back reason and a re-open
 * reason are free text (D4) and an echo would carry them into toasts and logs.
 *
 * Type-only import from ./hrms.js; the strict-object helper from ./hrms-documents.js and the hidden formatting rule
 * from ./hrms-policies.js (sibling modules; index.ts re-exports all of them).
 */
import { z } from "zod";
import type { HrPersonRef } from "./hrms.js";
import { hrStrictObject } from "./hrms-documents.js";
import { HR_HIDDEN_CHARACTERS_MESSAGE, hasHiddenFormatting } from "./hrms-policies.js";
import { MONTH_PATTERN } from "./days.js";

// ---------------------------------------------------------------------------------------------
// Provider profiles, month states and person statuses.
// ---------------------------------------------------------------------------------------------

/** D9: GENERIC is the canonical list; the vendor profiles are starting points to check against each import template. */
export const hrPayrollProfiles = ["GENERIC", "KEKA", "GREYTHR", "ZOHO", "RAZORPAYX"] as const;
export type HrPayrollProfile = (typeof hrPayrollProfiles)[number];
export const HR_PAYROLL_PROFILE_LABELS: Record<HrPayrollProfile, string> = {
  GENERIC: "Generic CSV",
  KEKA: "Keka",
  GREYTHR: "greytHR",
  ZOHO: "Zoho Payroll",
  RAZORPAYX: "RazorpayX Payroll"
};
/** D9: HrmsSettings.payrollExportProfile's default (and the migration's column default). */
export const HR_PAYROLL_DEFAULT_PROFILE: HrPayrollProfile = "GENERIC";

export function isHrPayrollProfile(value: unknown): value is HrPayrollProfile {
  return typeof value === "string" && (hrPayrollProfiles as readonly string[]).includes(value);
}

/** D3: derived from PayrollMonthLock and the engine, never stored. */
export const hrPayrollMonthStates = ["OPEN", "LOCK_REQUESTED", "LOCKED", "REOPEN_REQUESTED"] as const;
export type HrPayrollMonthState = (typeof hrPayrollMonthStates)[number];
export const HR_PAYROLL_MONTH_STATE_LABELS: Record<HrPayrollMonthState, string> = {
  OPEN: "Open",
  LOCK_REQUESTED: "Waiting for lock approval",
  LOCKED: "Locked",
  REOPEN_REQUESTED: "Re-open requested"
};

/** D8: NEW joined in the month; LEAVER's last working day is in the month (joined and left is LEAVER); else ACTIVE. */
export const hrPayrollPersonStatuses = ["NEW", "LEAVER", "ACTIVE"] as const;
export type HrPayrollPersonStatus = (typeof hrPayrollPersonStatuses)[number];
export const HR_PAYROLL_PERSON_STATUS_LABELS: Record<HrPayrollPersonStatus, string> = {
  NEW: "Joined this month",
  LEAVER: "Leaving this month",
  ACTIVE: "Active"
};
/** D8: the label of a LEAVER who also joined in the month. */
export const HR_PAYROLL_JOINED_AND_LEFT_LABEL = "Joined and left";

// ---------------------------------------------------------------------------------------------
// The canonical export columns (D9).
// ---------------------------------------------------------------------------------------------

/** The fixed keys, in canonical order around the leave slot. The last five are bank and PAN (D10). */
export const hrPayrollFixedColumns = [
  "employeeCode",
  "name",
  "joinDate",
  "lastWorkingDate",
  "status",
  "calendarDays",
  "workingDays",
  "paidDays",
  "lopDays",
  "halfDays",
  "overtimeHours",
  "lateMarks",
  "wfhDays",
  "bankAccountNumber",
  "bankIfsc",
  "bankName",
  "accountHolderName",
  "pan"
] as const;
export type HrPayrollFixedColumnKey = (typeof hrPayrollFixedColumns)[number];
/** One column per leave type: "leave:<CODE>". */
export type HrPayrollLeaveColumnKey = `leave:${string}`;
export type HrPayrollColumnKey = HrPayrollFixedColumnKey | HrPayrollLeaveColumnKey;

export const HR_PAYROLL_LEAVE_PREFIX = "leave:";
/** The pattern key in HR_PAYROLL_COLUMNS where the per-type leave columns go, in the report's leave type order. */
export const HR_PAYROLL_LEAVE_SLOT: HrPayrollLeaveColumnKey = "leave:*";

/** D9, canonical order. `leave:*` is the slot; overtimeHours and lateMarks appear only while their features are on. */
export const HR_PAYROLL_COLUMNS: readonly HrPayrollColumnKey[] = Object.freeze([
  "employeeCode",
  "name",
  "joinDate",
  "lastWorkingDate",
  "status",
  "calendarDays",
  "workingDays",
  "paidDays",
  "lopDays",
  HR_PAYROLL_LEAVE_SLOT,
  "halfDays",
  "overtimeHours",
  "lateMarks",
  "wfhDays",
  "bankAccountNumber",
  "bankIfsc",
  "bankName",
  "accountHolderName",
  "pan"
] satisfies HrPayrollColumnKey[]);

/** D10: absent (not blank) unless the setting, hr:sensitive:view and the request all agree. Never in a snapshot. */
export const HR_PAYROLL_BANK_COLUMNS: readonly HrPayrollFixedColumnKey[] = Object.freeze([
  "bankAccountNumber",
  "bankIfsc",
  "bankName",
  "accountHolderName",
  "pan"
] satisfies HrPayrollFixedColumnKey[]);

/** The GENERIC profile's headers (plain English). A leave column's header is the leave type's name. */
export const HR_PAYROLL_COLUMN_LABELS: Record<HrPayrollFixedColumnKey, string> = {
  employeeCode: "Employee code",
  name: "Name",
  joinDate: "Join date",
  lastWorkingDate: "Last working day",
  status: "Status",
  calendarDays: "Calendar days",
  workingDays: "Working days",
  paidDays: "Paid days",
  lopDays: "Loss of pay days",
  halfDays: "Half days",
  overtimeHours: "Overtime hours",
  lateMarks: "Late marks",
  wfhDays: "Work from home days",
  bankAccountNumber: "Bank account number",
  bankIfsc: "IFSC",
  bankName: "Bank name",
  accountHolderName: "Account holder name",
  pan: "PAN"
};

export function hrPayrollLeaveColumn(code: string): HrPayrollLeaveColumnKey {
  return `${HR_PAYROLL_LEAVE_PREFIX}${code}`;
}
export function isHrPayrollLeaveColumn(key: string): key is HrPayrollLeaveColumnKey {
  return key.startsWith(HR_PAYROLL_LEAVE_PREFIX) && key.length > HR_PAYROLL_LEAVE_PREFIX.length;
}

// ---------------------------------------------------------------------------------------------
// Limits.
// ---------------------------------------------------------------------------------------------

/** D4: the optional note for the lock approver. */
export const HR_PAYROLL_NOTE_MAX = 500;
/** D4: a send-back reason, shown to the requester in-app only. */
export const HR_PAYROLL_SEND_BACK_MIN = 3;
export const HR_PAYROLL_SEND_BACK_MAX = 500;
/** D5: the PAYROLL_REOPEN reason (the engine's reason, stricter minimum). */
export const HR_PAYROLL_REOPEN_REASON_MIN = 5;
export const HR_PAYROLL_REOPEN_REASON_MAX = 500;
/** D13: My payroll days reads at most this many months back. */
export const HR_PAYROLL_SELF_MONTHS_MAX = 24;
/** D20: People > Payroll lists the last 12 months. */
export const HR_PAYROLL_LIST_MONTHS = 12;
/** D5, D6: the changed-since-lock list (and a re-open's changed user ids) is capped here, with a total count. */
export const HR_PAYROLL_CHANGES_MAX = 500;

/** "YYYY-MM", months 01-12. The route param and every month field. */
export const HR_PAYROLL_MONTH_PATTERN = MONTH_PATTERN;
export function isHrPayrollMonth(value: unknown): value is string {
  return typeof value === "string" && HR_PAYROLL_MONTH_PATTERN.test(value);
}

// ---------------------------------------------------------------------------------------------
// Schemas. Strict, fixed messages, no z.coerce (validate() discards its parse; services parse again).
// ---------------------------------------------------------------------------------------------

const noHidden = (text: string) => !hasHiddenFormatting(text);

const NOTE_MESSAGE = `Keep the note to ${HR_PAYROLL_NOTE_MAX} characters.`;
const SEND_BACK_MESSAGE = `Give a reason of ${HR_PAYROLL_SEND_BACK_MIN} to ${HR_PAYROLL_SEND_BACK_MAX} characters.`;
const REOPEN_REASON_MESSAGE = `Give a reason of ${HR_PAYROLL_REOPEN_REASON_MIN} to ${HR_PAYROLL_REOPEN_REASON_MAX} characters.`;
const FORCE_MESSAGE = "Choose yes or no.";
const REVIEW_HASH_MESSAGE = "This request changed. Refresh and check it again.";
const VERSION_MESSAGE = "Pick a locked version of this month.";
export const HR_PAYROLL_PROFILE_MESSAGE = "Choose one of the export formats.";
const FLAG_MESSAGE = "Use 1 or 0.";

const requiredText = (min: number, max: number, message: string) =>
  z.string(message).trim().min(min, message).max(max, message).refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE);

export interface HrPayrollLockRequestInput {
  /** "Lock even though items are pending" (the existing force). */
  force: boolean;
  /** For the approver only: never audited, logged or mailed (D4). Blank is null. */
  note: string | null;
}
/** D4: send a month for lock approval. */
export const hrPayrollLockRequestSchema: z.ZodType<HrPayrollLockRequestInput> = hrStrictObject({
  force: z.boolean(FORCE_MESSAGE).default(false),
  note: z
    .string(NOTE_MESSAGE)
    .trim()
    .max(HR_PAYROLL_NOTE_MAX, NOTE_MESSAGE)
    .refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE)
    .transform((s) => (s === "" ? null : s))
    .nullable()
    .default(null)
});

/** D4: approve and lock. The hash the approver was shown (the S2 payloadHash pattern). */
export const hrPayrollLockApprovalSchema: z.ZodType<{ reviewHash: string }> = hrStrictObject({
  reviewHash: z.string(REVIEW_HASH_MESSAGE).regex(/^[0-9a-f]{64}$/, REVIEW_HASH_MESSAGE)
});

/** D4: the checker sends a lock request back. */
export const hrPayrollSendBackSchema: z.ZodType<{ reason: string }> = hrStrictObject({
  reason: requiredText(HR_PAYROLL_SEND_BACK_MIN, HR_PAYROLL_SEND_BACK_MAX, SEND_BACK_MESSAGE)
});

/** D5: ask to re-open a locked month (the PAYROLL_REOPEN request). */
export const hrPayrollReopenRequestSchema: z.ZodType<{ version: number; reason: string }> = hrStrictObject({
  version: z.number(VERSION_MESSAGE).int(VERSION_MESSAGE).min(1, VERSION_MESSAGE).max(1_000_000, VERSION_MESSAGE),
  reason: requiredText(HR_PAYROLL_REOPEN_REASON_MIN, HR_PAYROLL_REOPEN_REASON_MAX, REOPEN_REASON_MESSAGE)
});

export interface HrPayrollExportQuery {
  profile: HrPayrollProfile;
  /** D10: ask for the bank and PAN columns. */
  bank: boolean;
  /** D6: only the rows that differ from the previous locked version. */
  corrections: boolean;
  /** Programme phase 8 D24: the pay columns after the others. Never with corrections. */
  pay: boolean;
  /** Approved benefit amounts, after those. Never with corrections. */
  benefits: boolean;
  /** A locked version to export; null is the current one. */
  version: number | null;
}

/** A query flag: "1" or "0" as a string (query strings are text; no z.coerce), absent is false. */
const queryFlag = z
  .enum(["0", "1"], FLAG_MESSAGE)
  .transform((s) => s === "1")
  .default(false);

/** GET /api/hr/payroll/:month/export.csv. The profile is matched case-insensitively ("generic" is GENERIC). */
export const hrPayrollExportQuerySchema: z.ZodType<HrPayrollExportQuery> = hrStrictObject({
  profile: z
    .string(HR_PAYROLL_PROFILE_MESSAGE)
    .max(16, HR_PAYROLL_PROFILE_MESSAGE)
    .transform((s) => s.toUpperCase())
    .pipe(z.enum(hrPayrollProfiles, HR_PAYROLL_PROFILE_MESSAGE)),
  bank: queryFlag,
  corrections: queryFlag,
  pay: queryFlag,
  benefits: queryFlag,
  version: z
    .string(VERSION_MESSAGE)
    .regex(/^[1-9]\d{0,5}$/, VERSION_MESSAGE)
    .transform(Number)
    .nullable()
    .default(null)
});

// ---------------------------------------------------------------------------------------------
// Views. Months are "YYYY-MM", days "YYYY-MM-DD", times ISO. The web only formats (D18).
// ---------------------------------------------------------------------------------------------

export interface HrPayrollMonthSummary {
  month: string;
  state: HrPayrollMonthState;
  /** monthIsOver (UTC-12): false means "Not over yet". */
  over: boolean;
  version: number | null;
  lockedAt: string | null;
  lockedBy: HrPersonRef | null;
  people: number | null;
  newPeople: number | null;
  leavers: number | null;
  checklist: { runId: string; done: number; total: number } | null;
  waitingForCaller: boolean;
}

export interface HrPayrollPersonLine {
  user: HrPersonRef;
  employeeCode: string | null;
  status: HrPayrollPersonStatus;
  joinDate: string | null;
  lastWorkingDate: string | null;
  /** Gap fix B2 (2026-12-16): this line is the caller's own row (highlight it). The API always sends it. */
  isViewer?: boolean;
}

/** Gap fix B2: the caller's own row in the month (a checker sees what they would lock for themselves). */
export interface HrPayrollViewerRow extends HrPayrollPersonLine {
  isViewer: true;
  paidDays: number;
  lopDays: number;
  /** Changed since the month's last lock (a re-lock); null when the month was never locked or is locked now. */
  changedSinceLastLock: boolean | null;
}

/** Gap fixes B1/B2: who can still approve the month's waiting lock request or re-open. `eligible` regular approvers
 *  (not the requester, own figures unchanged); with none, `viaFallback` when a free super admin can approve through
 *  "Let a super admin approve"; `none` when nobody can. */
export interface HrPayrollApprovers {
  eligible: number;
  viaFallback: boolean;
  none: boolean;
}

export interface HrPayrollMonthView extends HrPayrollMonthSummary {
  totals: { paidDays: number; lopDays: number; pendingItems: number };
  peopleCheck: { joined: HrPayrollPersonLine[]; leaving: HrPayrollPersonLine[]; inactiveWithoutLastDay: number; withoutBankDetails: number };
  lockRequest: {
    requestedBy: HrPersonRef;
    requestedAt: string;
    force: boolean;
    note: string | null;
    reviewHash: string;
    stale: boolean;
    expired: boolean;
    daysWaiting: number;
  } | null;
  /** Shown to the requester and hr:payroll. */
  sentBack: { by: HrPersonRef; at: string; reason: string } | null;
  reopenRequestId: string | null;
  versions: { version: number; lockedAt: string; lockedBy: HrPersonRef | null; preparedBy: HrPersonRef | null; contentHash: string; forced: boolean }[];
  can: {
    sendForLock: boolean;
    approveLock: boolean;
    sendBack: boolean;
    cancelRequest: boolean;
    askReopen: boolean;
    export: boolean;
    exportBank: boolean;
    viewChanges: boolean;
  };
  /** Why approveLock is false for a checker (self, not eligible). Fixed copy. */
  approveRefusal: { code: string; message: string } | null;
  /** Gap fix B2: the caller's own row in the month, or null when they are not in it. The API always sends it. */
  viewerRow?: HrPayrollViewerRow | null;
  /** Gap fixes B1/B2: who can approve the waiting lock request (LOCK_REQUESTED) or re-open (REOPEN_REQUESTED), for
   *  hr:payroll callers; null otherwise, or when it can't be worked out. The API always sends it. */
  approvers?: HrPayrollApprovers | null;
}

export interface HrPayrollChange {
  user: HrPersonRef;
  employeeCode: string | null;
  kind: "ADDED" | "REMOVED" | "CHANGED";
  columns: { key: HrPayrollColumnKey; before: number | string | null; after: number | string | null }[];
  /** D6: an approved bank change decided after the lock. Never a value. */
  bankChangedAfterLock: boolean;
}

export interface HrPayrollChangesView {
  month: string;
  version: number;
  total: number;
  truncated: boolean;
  changes: HrPayrollChange[];
}

/** D13: one locked month of the caller's own figures. Never live, never another person's, never bank or PAN. */
export interface HrMyPayrollMonth {
  month: string;
  version: number;
  lockedAt: string;
  status: HrPayrollPersonStatus;
  calendarDays: number;
  workingDays: number;
  paidDays: number;
  lopDays: number;
  halfDays: number;
  wfhDays: number;
  leave: { code: string; name: string; days: number }[];
  lateMarks: number | null;
  overtimeHours: number | null;
}

export interface HrMyPayrollView {
  enabled: boolean;
  months: HrMyPayrollMonth[];
}
