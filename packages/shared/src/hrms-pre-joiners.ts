/**
 * HRMS phase 4b: the pre-joiner contract (spec 3.6, G5, C6; plan 4b D1-D3, D5, D8, D16).
 *
 * A PRE-JOINER is a person who has been offered a job and is not a user yet: no seat, no login. HR
 * records them (OFFERED), marks the offer accepted (ACCEPTED), withdraws one who does not join
 * (WITHDRAWN), and converts one who does into an EMPLOYEE account (JOINED, through conversion only).
 *
 * The statuses, withdraw reasons, limits, the zod schemas both the web (before sending) and the API
 * (again, after `validate()`, which discards its parse) validate with, and the views the /api/hr
 * pre-joiner routes serve.
 *
 * PERSONAL DATA OF A NON-USER (D2): the name, personal email, phone and planned join date. The personal
 * email and phone appear on the detail view (`HrPreJoinerView`) only, never in a list, an audit row, a
 * log line, a notice or an email. Every refusal message here is FIXED text that never quotes the input.
 *
 * The planned join date's window (30 days back to a year ahead, D1) and conversion's join date window
 * (D8) are judged by the API on the SERVER's day (D16), never here: a schema has no trustworthy "today".
 *
 * Type-only imports from ./hrms.js and ./hrms-checklists.js; the strict-object helper from
 * ./hrms-documents.js and the hidden formatting rule from ./hrms-policies.js (sibling modules; index.ts
 * re-exports all of them).
 */
import { z } from "zod";
import type { EmploymentTypeKey, HrPersonRef } from "./hrms.js";
import type { HrChecklistProgress } from "./hrms-checklists.js";
import { hrStrictObject } from "./hrms-documents.js";
import { HR_HIDDEN_CHARACTERS_MESSAGE, hasHiddenFormatting } from "./hrms-policies.js";

export const hrPreJoinerStatuses = ["OFFERED", "ACCEPTED", "JOINED", "WITHDRAWN"] as const;
export type HrPreJoinerStatus = (typeof hrPreJoinerStatuses)[number];
export const HR_PRE_JOINER_STATUS_LABELS: Record<HrPreJoinerStatus, string> = {
  OFFERED: "Offer made",
  ACCEPTED: "Offer accepted",
  JOINED: "Joined",
  WITHDRAWN: "Withdrawn"
};

/** D3: a fixed list, never free text: an enum carries no personal detail (D2). */
export const hrPreJoinerWithdrawReasons = ["DECLINED_OFFER", "OFFER_WITHDRAWN", "NO_SHOW", "OTHER"] as const;
export type HrPreJoinerWithdrawReason = (typeof hrPreJoinerWithdrawReasons)[number];
export const HR_PRE_JOINER_WITHDRAW_REASON_LABELS: Record<HrPreJoinerWithdrawReason, string> = {
  DECLINED_OFFER: "They declined the offer",
  OFFER_WITHDRAWN: "We withdrew the offer",
  NO_SHOW: "They didn't join",
  OTHER: "Another reason"
};

/** D1: the limits match the User columns the values are copied into on conversion. */
export const HR_PRE_JOINER_NAME_MIN = 2;
export const HR_PRE_JOINER_NAME_MAX = 120;
export const HR_PRE_JOINER_DESIGNATION_MAX = 120;
export const HR_PRE_JOINER_DEPARTMENT_MAX = 80;
export const HR_PRE_JOINER_EMAIL_MAX = 254;
/** D8: the User.email index. */
export const HR_PRE_JOINER_WORK_EMAIL_MAX = 191;
/** D8: the CSV rule (cleanProfileFields) and User.employeeCode. */
export const HR_PRE_JOINER_EMPLOYEE_CODE_MAX = 64;
export const HR_PRE_JOINER_PHONE_PATTERN = /^\+?[0-9 ()-]{6,20}$/;
/** D1: the planned join date is from this many days before the server's today ... */
export const HR_PRE_JOINER_PLANNED_PAST_DAYS = 30;
/** ... to this many days after it. */
export const HR_PRE_JOINER_PLANNED_FUTURE_DAYS = 365;
/** D8: conversion's join date is within this many days either side of the server's today. */
export const HR_PRE_JOINER_CONVERT_WINDOW_DAYS = 30;
/** D2: a WITHDRAWN pre-joiner is kept this many days after withdrawnAt (phase 6 anonymises them). */
export const HR_PRE_JOINER_RETENTION_DAYS = 180;

/** The `User` enum (EmploymentType), in its order. */
const EMPLOYMENT_TYPES = ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const satisfies readonly EmploymentTypeKey[];

/** User.id is VARCHAR(191) and not always a UUID (1b USER_ID_MAX); a site id is VARCHAR(191) too. */
const ID_MAX = 191;

export interface HrPreJoinerInput {
  name: string;
  personalEmail: string | null;
  phone: string | null;
  /** YYYY-MM-DD. */
  plannedJoinDate: string;
  designation: string | null;
  department: string | null;
  managerId: string | null;
  siteId: string | null;
  employmentType: EmploymentTypeKey | null;
}

const NAME_MESSAGE = `Enter a name of ${HR_PRE_JOINER_NAME_MIN} to ${HR_PRE_JOINER_NAME_MAX} characters.`;
const EMAIL_MESSAGE = "Enter a valid email address.";
const PHONE_MESSAGE = "Enter a phone number of 6 to 20 digits, spaces or + ( ) -.";
const DATE_MESSAGE = "Enter a real date.";
const DESIGNATION_MESSAGE = `Enter a designation of at most ${HR_PRE_JOINER_DESIGNATION_MAX} characters.`;
const DEPARTMENT_MESSAGE = `Enter a department of at most ${HR_PRE_JOINER_DEPARTMENT_MAX} characters.`;
const PERSON_MESSAGE = "Choose a person from the list.";
const SITE_MESSAGE = "Choose a site from the list.";
const EMPLOYMENT_TYPE_MESSAGE = "Choose an employment type from the list.";
const REASON_MESSAGE = "Choose a reason from the list.";
const EMPLOYEE_CODE_MESSAGE = `Enter an employee ID of 1 to ${HR_PRE_JOINER_EMPLOYEE_CODE_MAX} characters.`;
const EDIT_MESSAGE = "Change at least one detail.";
const TEMPLATE_MESSAGE = "Choose a checklist template from the list.";
const LIST_STATUS_MESSAGE = "Choose which joiners to list.";
const TAKE_MAX = 50;
const TAKE_MESSAGE = `Enter a page size of 1 to ${TAKE_MAX}.`;
const CURSOR_MESSAGE = "This list has changed. Reload it.";

const noHidden = (text: string) => !hasHiddenFormatting(text);

/** Trimmed, min..max, no hidden formatting. */
const requiredText = (min: number, max: number, message: string) =>
  z.string(message).trim().min(min, message).max(max, message).refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE);

/** Trimmed; blank (after trimming) is null, never ""; no hidden formatting. */
const optionalText = (max: number, message: string) =>
  z
    .string(message)
    .trim()
    .max(max, message)
    .refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE)
    .transform((s) => (s === "" ? null : s))
    .nullable();

/** An email: trimmed and lower-cased; one fixed message for any refusal (too long or not an email). */
const email = (max: number) =>
  z
    .string(EMAIL_MESSAGE)
    .trim()
    .toLowerCase()
    .refine((s) => s.length <= max && z.email().safeParse(s).success, EMAIL_MESSAGE);

/** Optional email: blank (after trimming) is null. */
const optionalEmail = (max: number) =>
  z
    .string(EMAIL_MESSAGE)
    .trim()
    .toLowerCase()
    .refine((s) => s === "" || (s.length <= max && z.email().safeParse(s).success), EMAIL_MESSAGE)
    .transform((s) => (s === "" ? null : s))
    .nullable();

/** Optional phone: trimmed; blank is null; else HR_PRE_JOINER_PHONE_PATTERN with at least 6 real digits. */
const optionalPhone = z
  .string(PHONE_MESSAGE)
  .trim()
  .refine((s) => s === "" || (HR_PRE_JOINER_PHONE_PATTERN.test(s) && s.replace(/\D/g, "").length >= 6), PHONE_MESSAGE)
  .transform((s) => (s === "" ? null : s))
  .nullable();

const isRealDay = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** YYYY-MM-DD, a real calendar day. One check, so a refused date carries exactly one (fixed) message.
 *  The D1 / D8 windows are the API's (the server's day, D16). */
const calendarDay = z
  .string(DATE_MESSAGE)
  .refine((s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && isRealDay(s) && s >= "1900-01-01" && s <= "2100-12-31", DATE_MESSAGE);

/** An id from a list: 1-191 characters, as given (the API resolves it to the canonical id). */
const idFromList = (message: string) => z.string(message).min(1, message).max(ID_MAX, message);

const employmentType = z.enum(EMPLOYMENT_TYPES, EMPLOYMENT_TYPE_MESSAGE).nullable();

/** The pre-joiner's fields, each in the form a create takes it (name and plannedJoinDate required). */
const fields = {
  name: requiredText(HR_PRE_JOINER_NAME_MIN, HR_PRE_JOINER_NAME_MAX, NAME_MESSAGE),
  personalEmail: optionalEmail(HR_PRE_JOINER_EMAIL_MAX),
  phone: optionalPhone,
  plannedJoinDate: calendarDay,
  designation: optionalText(HR_PRE_JOINER_DESIGNATION_MAX, DESIGNATION_MESSAGE),
  department: optionalText(HR_PRE_JOINER_DEPARTMENT_MAX, DEPARTMENT_MESSAGE),
  managerId: idFromList(PERSON_MESSAGE).nullable(),
  siteId: idFromList(SITE_MESSAGE).nullable(),
  employmentType
};

/** Create: strict; trims; "" -> null; name and plannedJoinDate required, every other key optional (absent is
 *  null); YYYY-MM-DD a real day; ids 1-191; hidden formatting refused. */
export const hrPreJoinerCreateSchema: z.ZodType<HrPreJoinerInput> = hrStrictObject({
  name: fields.name,
  personalEmail: fields.personalEmail.default(null),
  phone: fields.phone.default(null),
  plannedJoinDate: fields.plannedJoinDate,
  designation: fields.designation.default(null),
  department: fields.department.default(null),
  managerId: fields.managerId.default(null),
  siteId: fields.siteId.default(null),
  employmentType: fields.employmentType.default(null)
});

/** Edit: the same keys, all optional (null clears an optional one; name and plannedJoinDate cannot be
 *  cleared), at least one present ("Change at least one detail."). */
export const hrPreJoinerUpdateSchema: z.ZodType<Partial<HrPreJoinerInput>> = hrStrictObject({
  name: fields.name.optional(),
  personalEmail: fields.personalEmail.optional(),
  phone: fields.phone.optional(),
  plannedJoinDate: fields.plannedJoinDate.optional(),
  designation: fields.designation.optional(),
  department: fields.department.optional(),
  managerId: fields.managerId.optional(),
  siteId: fields.siteId.optional(),
  employmentType: fields.employmentType.optional()
}).superRefine((value, ctx) => {
  if (Object.values(value).every((v) => v === undefined)) ctx.addIssue({ code: "custom", message: EDIT_MESSAGE });
});

/** D3: withdraw with a reason from the fixed list (never free text, D2). */
export const hrPreJoinerWithdrawSchema: z.ZodType<{ reason: HrPreJoinerWithdrawReason }> = hrStrictObject({
  reason: z.enum(hrPreJoinerWithdrawReasons, REASON_MESSAGE)
});

/** D8: conversion's inputs. The pre-joiner's own fields are copied by the API, never sent again. */
export interface HrPreJoinerConvertInput {
  /** Lower-cased and trimmed; at most 191 characters (the User.email index). */
  workEmail: string;
  /** 1-64 characters. Required while automatic employee codes are off. While they are on, leave it out and the API gives the
   *  next code; typing one is an override that needs hr:config and `employeeCodeReason` (hrms-organisation.ts). */
  employeeCode?: string;
  /** Why the automatic code was not used. Only with `employeeCode`, only while automatic codes are on. */
  employeeCodeReason?: string;
  /** YYYY-MM-DD; within 30 days of the server's today (the API checks that, D8). */
  joinDate: string;
  /** A work phone HR may type (the personal phone is never copied, D2). Blank is null. */
  workPhone: string | null;
  /** Only when the pre-joiner has no joining checklist, OPEN or DONE (D8). */
  templateId?: string;
}

export const hrPreJoinerConvertSchema: z.ZodType<HrPreJoinerConvertInput> = hrStrictObject({
  workEmail: email(HR_PRE_JOINER_WORK_EMAIL_MAX),
  employeeCode: requiredText(1, HR_PRE_JOINER_EMPLOYEE_CODE_MAX, EMPLOYEE_CODE_MESSAGE).optional(),
  employeeCodeReason: requiredText(1, 200, "Give a reason of 200 characters or fewer.").optional(),
  joinDate: calendarDay,
  workPhone: optionalPhone.default(null),
  templateId: z.uuid(TEMPLATE_MESSAGE).optional()
});

export type HrPreJoinerListStatus = "upcoming" | "joined" | "withdrawn";

/** The Onboarding list (D18): upcoming = OFFERED and ACCEPTED. Query strings arrive as text: take is
 *  1-50 from digits (no z.coerce). */
export const hrPreJoinerListQuerySchema: z.ZodType<{ status?: HrPreJoinerListStatus; cursor?: string; take?: number }> = hrStrictObject({
  status: z.enum(["upcoming", "joined", "withdrawn"], LIST_STATUS_MESSAGE).optional(),
  cursor: z.string(CURSOR_MESSAGE).min(1, CURSOR_MESSAGE).max(ID_MAX, CURSOR_MESSAGE).optional(),
  take: z
    .union([z.number(TAKE_MESSAGE), z.string(TAKE_MESSAGE).regex(/^\d{1,3}$/, TAKE_MESSAGE).transform(Number)], TAKE_MESSAGE)
    .pipe(z.number(TAKE_MESSAGE).int(TAKE_MESSAGE).min(1, TAKE_MESSAGE).max(TAKE_MAX, TAKE_MESSAGE))
    .optional()
});

// ---------------------------------------------------------------------------------------------
// Views. Server-computed join state (D16). The personal email and phone are on the detail view only (D2).
// ---------------------------------------------------------------------------------------------

/** Judged on plannedJoinDate against the server's today (D16). */
export type HrPreJoinerJoinState = "upcoming" | "today" | "past";

export interface HrPreJoinerSummary {
  id: string;
  name: string;
  status: HrPreJoinerStatus;
  /** YYYY-MM-DD. */
  plannedJoinDate: string;
  joinState: HrPreJoinerJoinState;
  /** Whole days from the server's today to plannedJoinDate; negative when past. */
  daysToJoin: number;
  designation: string | null;
  department: string | null;
  employmentType: EmploymentTypeKey | null;
  manager: HrPersonRef | null;
  site: { id: string; name: string } | null;
  /** The joining checklist conversion would move: the OPEN run, else the newest DONE one; null when none (or only cancelled
   *  ones). Non-null means no second start and no templateId on convert (D8). A JOINED pre-joiner's run belongs to the user. */
  checklist: { runId: string; progress: HrChecklistProgress } | null;
  /** PENDING documents on file that the viewer may see (3a D7). */
  documentsToCheck: number;
  /** Set once JOINED: the account this person became. */
  userId: string | null;
}

/** D5: advisory, never a reservation. free = max(0, limit - used). */
export interface HrSeatHeadroomView {
  limit: number;
  used: number;
  free: number;
  acceptedWaiting: number;
}

export interface HrPreJoinerView extends HrPreJoinerSummary {
  /** D2: this view only. */
  personalEmail: string | null;
  phone: string | null;
  acceptedAt: string | null;
  joinedAt: string | null;
  withdrawnAt: string | null;
  withdrawReason: HrPreJoinerWithdrawReason | null;
  /** YYYY-MM-DD; WITHDRAWN only (D2). */
  retainUntil: string | null;
  /** ACCEPTED only (D5). */
  seats: HrSeatHeadroomView | null;
  can: { edit: boolean; accept: boolean; withdraw: boolean; convert: boolean; startChecklist: boolean; uploadDocuments: boolean };
}

export interface HrPreJoinersPage {
  items: HrPreJoinerSummary[];
  nextCursor: string | null;
}

export interface HrPreJoinerConvertResult {
  preJoiner: HrPreJoinerView;
  userId: string;
  checklistRunId: string | null;
  checklistStarted: boolean;
  documentsMoved: number;
  inviteEmail: { sent: boolean };
}
