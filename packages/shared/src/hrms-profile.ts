/**
 * HRMS phase 2: the HR profile contract (spec 3.4, 3.11, C9, S1; plan 2 D1-D3, D5, D11).
 *
 * The field lists, labels and fixed messages, the two zod schemas both the web (before sending) and
 * the API (again, after `validate()`, which discards its parse) validate with, and the views the
 * /api/hr/profile and /api/hr/people routes serve.
 *
 * Every refusal message here is FIXED text that never quotes the input: an error that echoed a PAN,
 * an account number or a pasted full Aadhaar number would carry it into toasts, logs and audit rows.
 * A full Aadhaar number is never stored anywhere (spec anti-goal): only its last 4 digits exist.
 *
 * Type-only import from ./hrms.js (a sibling module; index.ts re-exports both).
 */
import { z } from "zod";
import type { HrChangeStatus } from "./hrms.js";
import type { AccountType } from "./index.js";

export const hrBloodGroups = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
export type HrBloodGroup = (typeof hrBloodGroups)[number];

export const hrMaritalStatuses = ["SINGLE", "MARRIED", "SEPARATED", "DIVORCED", "WIDOWED"] as const;
export type HrMaritalStatus = (typeof hrMaritalStatuses)[number];

export const hrSkillCategories = ["UNSKILLED", "SEMI_SKILLED", "SKILLED", "HIGHLY_SKILLED"] as const;
export type HrSkillCategory = (typeof hrSkillCategories)[number];

/** The fields that change only through a PROFILE_SENSITIVE request (D3). `bank` is the account
 *  number, IFSC, bank name and account holder together: one request, one approval. */
export const hrProfileSensitiveFields = ["legalName", "dateOfBirth", "pan", "aadhaarLast4", "uan", "esiNumber", "bank"] as const;
export type HrProfileSensitiveField = (typeof hrProfileSensitiveFields)[number];

export const HR_PROFILE_FIELD_LABELS: Record<HrProfileSensitiveField, string> = {
  legalName: "Legal name",
  dateOfBirth: "Date of birth",
  pan: "PAN",
  aadhaarLast4: "Aadhaar (last 4 digits)",
  uan: "UAN",
  esiNumber: "ESI number",
  bank: "Bank account"
};

export const HR_EMERGENCY_CONTACTS_MAX = 3;
/** A bank change is refused for this long after a work-email change (S1, D8). */
export const HR_BANK_COOLING_HOURS = 72;
/** For this long after a work-email change, the subject's notices also go to the previous address (S1). */
export const HR_EMAIL_SWAP_NOTICE_DAYS = 30;
/** The subject's own list shows requests decided within this many days (D5). */
export const HR_SUBJECT_CHANGES_DAYS = 90;
export const HR_AADHAAR_FULL_MESSAGE = "Enter only the last 4 digits. TimeSphere never stores a full Aadhaar number.";
const HR_AADHAAR_LAST4_MESSAGE = "Enter the last 4 digits of your Aadhaar number.";

export interface HrAddress {
  line1: string;
  line2: string | null;
  city: string;
  state: string | null;
  postalCode: string | null;
  country: string;
}

export interface HrEmergencyContact {
  name: string;
  relationship: string;
  phone: string;
}

export interface HrBankDetails {
  accountNumber: string;
  ifsc: string;
  bankName: string;
  accountHolderName: string;
}

export type HrSensitiveChange =
  | { field: "legalName"; value: string }
  | { field: "dateOfBirth"; value: string /* YYYY-MM-DD */ }
  | { field: "pan"; value: string }
  | { field: "aadhaarLast4"; value: string }
  | { field: "uan"; value: string }
  | { field: "esiNumber"; value: string }
  | { field: "bank"; value: HrBankDetails };

export type HrProfileUpdate = Partial<{
  personalEmail: string | null;
  currentAddress: HrAddress | null;
  permanentAddress: HrAddress | null;
  emergencyContacts: HrEmergencyContact[];
  bloodGroup: HrBloodGroup | null;
  maritalStatus: HrMaritalStatus | null;
  nationality: string | null;
  noticePeriodDays: number | null;
  /** Programme phase 5: used in letters. */
  parentName: string | null;
  skillCategory: HrSkillCategory | null;
}>;

// ---------------------------------------------------------------------------------------------
// Normalisers and pieces. `.overwrite` keeps the value a string so the checks after it run on the
// normalised form, in order.
// ---------------------------------------------------------------------------------------------

/** NFC first, so a name typed with combining marks and the same name precomposed store alike. */
const collapseSpaces = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ");
const stripSpacesAndHyphens = (s: string) => s.replace(/[\s-]/g, "");
const PERSON_NAME = /^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u;

/** A legal name or an account holder: letters (any script) first, then letters, spaces, . ' - */
const personName = (what: string) =>
  z
    .string()
    .overwrite(collapseSpaces)
    .min(2, `${what} must be at least 2 characters.`)
    .max(120, `${what} must be at most 120 characters.`)
    .regex(PERSON_NAME, `${what} may contain only letters, spaces, full stops, apostrophes and hyphens, and must start with a letter.`);

const isRealDay = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

const dateOfBirth = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date of birth as YYYY-MM-DD.")
  .refine(isRealDay, "Enter a real date of birth.")
  .refine((s) => s >= "1900-01-01", "Enter a date of birth on or after 1 January 1900.");

const pan = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{5}\d{4}[A-Z]$/, "Enter a valid PAN: 5 letters, 4 digits, then 1 letter.");

/** Twelve digits is a full Aadhaar number pasted into the last-4 field: refused with its own message. */
const aadhaarLast4 = z
  .string()
  .overwrite(stripSpacesAndHyphens)
  .superRefine((value, ctx) => {
    if (/^\d{12}$/.test(value)) ctx.addIssue({ code: "custom", message: HR_AADHAAR_FULL_MESSAGE });
    else if (!/^\d{4}$/.test(value)) ctx.addIssue({ code: "custom", message: HR_AADHAAR_LAST4_MESSAGE });
  });

const uan = z
  .string()
  .overwrite((s) => s.replace(/\s/g, ""))
  .regex(/^\d{12}$/, "Enter a valid UAN: 12 digits.");

const esiNumber = z
  .string()
  .overwrite(stripSpacesAndHyphens)
  .regex(/^\d{10}$/, "Enter a valid ESI number: 10 digits.");

const bankDetails = z.strictObject({
  accountNumber: z
    .string()
    .overwrite(stripSpacesAndHyphens)
    .regex(/^\d{9,18}$/, "Enter a valid account number: 9 to 18 digits."),
  ifsc: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Enter a valid IFSC: 4 letters, 0, then 6 letters or digits."),
  bankName: z
    .string()
    .overwrite(collapseSpaces)
    .min(2, "Bank name must be at least 2 characters.")
    .max(120, "Bank name must be at most 120 characters.")
    // "·" separates the parts of the masked bank display; a name carrying it would forge a part.
    .refine((s) => !s.includes("·"), "Bank name can't contain the character ·."),
  accountHolderName: personName("Account holder name")
});

/** A sensitive change, normalised. Strict: an unknown field or an extra key is refused. */
export const hrSensitiveChangeSchema: z.ZodType<HrSensitiveChange> = z.discriminatedUnion("field", [
  z.strictObject({ field: z.literal("legalName"), value: personName("Legal name") }),
  z.strictObject({ field: z.literal("dateOfBirth"), value: dateOfBirth }),
  z.strictObject({ field: z.literal("pan"), value: pan }),
  z.strictObject({ field: z.literal("aadhaarLast4"), value: aadhaarLast4 }),
  z.strictObject({ field: z.literal("uan"), value: uan }),
  z.strictObject({ field: z.literal("esiNumber"), value: esiNumber }),
  z.strictObject({ field: z.literal("bank"), value: bankDetails })
]);

/** Blank (after trimming) is stored as null, never as "". */
const optionalText = (max: number, what: string) =>
  z
    .string()
    .trim()
    .max(max, `${what} must be at most ${max} characters.`)
    .transform((s) => (s === "" ? null : s))
    .nullable();

const address = z.strictObject({
  line1: z.string().trim().min(1, "Enter the first address line.").max(200, "Address line 1 must be at most 200 characters."),
  line2: optionalText(200, "Address line 2"),
  city: z.string().trim().min(1, "Enter the city.").max(100, "City must be at most 100 characters."),
  state: optionalText(100, "State"),
  postalCode: optionalText(20, "Postal code"),
  country: z.string().trim().min(2, "Country must be at least 2 characters.").max(60, "Country must be at most 60 characters.")
});

const emergencyContact = z.strictObject({
  name: z.string().overwrite(collapseSpaces).min(2, "Contact name must be at least 2 characters.").max(120, "Contact name must be at most 120 characters."),
  relationship: z.string().trim().min(1, "Enter the relationship.").max(40, "Relationship must be at most 40 characters."),
  // The API re-normalises the phone to E.164.
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ()-]{7,20}$/, "Enter a valid phone number.")
    .refine((s) => (s.match(/\d/g)?.length ?? 0) >= 7, "Enter a valid phone number.")
});

/** A low-risk profile save. Strict, every key optional; `null` clears (an empty list clears contacts). */
export const hrProfileUpdateSchema: z.ZodType<HrProfileUpdate> = z
  .strictObject({
    personalEmail: z.string().trim().toLowerCase().max(254, "Personal email must be at most 254 characters.").email("Enter a valid personal email.").nullable(),
    currentAddress: address.nullable(),
    permanentAddress: address.nullable(),
    emergencyContacts: z.array(emergencyContact).max(HR_EMERGENCY_CONTACTS_MAX, `Add at most ${HR_EMERGENCY_CONTACTS_MAX} emergency contacts.`),
    bloodGroup: z.enum(hrBloodGroups, "Choose a blood group from the list.").nullable(),
    maritalStatus: z.enum(hrMaritalStatuses, "Choose a marital status from the list.").nullable(),
    nationality: optionalText(60, "Nationality"),
    noticePeriodDays: z.number().int("Notice period must be a whole number of days.").min(0, "Notice period can't be negative.").max(365, "Notice period must be at most 365 days.").nullable(),
    parentName: optionalText(120, "Parent's name"),
    skillCategory: z.enum(hrSkillCategories, "Choose a skill category from the list.").nullable()
  })
  .partial();

// ---------------------------------------------------------------------------------------------
// Views.
// ---------------------------------------------------------------------------------------------

export interface HrProfileView {
  userId: string;
  name: string;
  workEmail: string;
  accountType: AccountType;
  employeeCode: string | null;
  designation: string | null;
  department: string | null;
  joinDate: string | null;
  phoneNumber: string | null;
  personalEmail: string | null;
  currentAddress: HrAddress | null;
  permanentAddress: HrAddress | null;
  emergencyContacts: HrEmergencyContact[];
  bloodGroup: HrBloodGroup | null;
  maritalStatus: HrMaritalStatus | null;
  nationality: string | null;
  noticePeriodDays: number | null;
  parentName: string | null;
  skillCategory: HrSkillCategory | null;
  /** Masked for EVERY viewer (plan 2 D2); `pending` = a PROFILE_SENSITIVE request for this field is waiting. */
  sensitive: Record<HrProfileSensitiveField, { masked: string | null; pending: boolean }>;
  can: { edit: boolean; editNoticePeriod: boolean; requestChange: boolean; reveal: boolean };
  moduleEnabled: boolean;
  updatedAt: string | null;
}

/** One revealed value, from a POST answered with Cache-Control: no-store. Held in component state only. */
export interface HrProfileRevealed {
  field: HrProfileSensitiveField;
  value: string | null;
}

/** A PROFILE_SENSITIVE request as its subject sees it on My HR profile (D5). Never the maker's reason. */
export interface HrSubjectChangeView {
  id: string;
  status: HrChangeStatus;
  field: string;
  fieldLabel: string;
  beforeMasked: string | null;
  afterMasked: string | null;
  makerName: string;
  madeByMe: boolean;
  /** Only when madeByMe. */
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
  expiresAt: string;
  canCancel: boolean;
}

export interface HrDirectoryEntry {
  id: string;
  name: string;
  avatarUrl: string | null;
  workEmail: string;
  employeeCode: string | null;
  designation: string | null;
  department: string | null;
  status: "ACTIVE" | "INACTIVE" | "PENDING_VERIFICATION";
  accountType: AccountType;
}

export interface HrDirectoryPage {
  items: HrDirectoryEntry[];
  nextCursor: string | null;
}
