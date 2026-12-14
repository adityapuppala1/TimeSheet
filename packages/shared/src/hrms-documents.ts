/**
 * HRMS phase 3a: the HR documents contract (spec 3.5, 3.11, S5, section 7; plan 3a D3-D5, D7, D9).
 *
 * The categories, statuses, accepted file types and limits, the zod schemas both the web (before
 * sending) and the API (again, after `validate()`, which discards its parse) validate with, and the
 * views the /api/hr document routes serve.
 *
 * Every refusal message here is FIXED text that never quotes the input: an error that echoed a type
 * name, a date or a reason would carry whatever a user typed (an ID number, a diagnosis) into toasts,
 * logs and audit rows. The uploader's file name is never part of any of this (D4): a stored document
 * is named `<type-name-slug>-<YYYY-MM-DD>.<ext>` by the API.
 *
 * Type-only import from ./hrms.js (a sibling module; index.ts re-exports both).
 */
import { z } from "zod";
import type { HrPersonRef } from "./hrms.js";

export const hrDocumentCategories = ["IDENTITY", "ADDRESS", "EDUCATION", "EMPLOYMENT", "MEDICAL", "POLICY_ACK", "OTHER"] as const;
export type HrDocumentCategory = (typeof hrDocumentCategories)[number];

/** What the 3a type editor offers: POLICY_ACK arrives with the 3b policy library. */
export const hrDocumentTypeEditableCategories = ["IDENTITY", "ADDRESS", "EDUCATION", "EMPLOYMENT", "MEDICAL", "OTHER"] as const;
export type HrDocumentTypeEditableCategory = (typeof hrDocumentTypeEditableCategories)[number];

export const HR_DOCUMENT_CATEGORY_LABELS: Record<HrDocumentCategory, string> = {
  IDENTITY: "Identity",
  ADDRESS: "Address",
  EDUCATION: "Education",
  EMPLOYMENT: "Employment",
  MEDICAL: "Medical / health",
  POLICY_ACK: "Policy acknowledgement",
  OTHER: "Other"
};

/** NOT_REQUIRED is a type with requiresVerification false: "On file", never "Verified" with nobody behind it (D9). */
export const hrDocumentStatuses = ["PENDING", "VERIFIED", "REJECTED", "NOT_REQUIRED"] as const;
export type HrDocumentStatus = (typeof hrDocumentStatuses)[number];

export const HR_DOCUMENT_STATUS_LABELS: Record<HrDocumentStatus, string> = {
  PENDING: "Waiting for HR",
  VERIFIED: "Verified",
  REJECTED: "Not accepted",
  NOT_REQUIRED: "On file"
};

/** The accepted types, sniffed from magic bytes; the client's declared MIME type is ignored (D3). */
export const hrDocumentMimes = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;
export type HrDocumentMime = (typeof hrDocumentMimes)[number];

/** The accepted extensions per sniffed type; the first is the canonical one a stored file is named with. */
export const HR_DOCUMENT_EXTENSIONS: Record<HrDocumentMime, readonly string[]> = {
  "application/pdf": [".pdf"],
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/webp": [".webp"]
};

export const HR_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const HR_DOCUMENT_RETENTION_DEFAULT_YEARS = 8;
export const HR_DOCUMENT_REASON_MIN = 3;
export const HR_DOCUMENT_REASON_MAX = 500;

const NAME_MIN = 2;
const NAME_MAX = 80;
const TEXT_MAX = 300;
const RETENTION_MIN = 1;
const RETENTION_MAX = 50;

/** Restricted: listed but not openable without hr:documents:sensitive (D7). Every MEDICAL type is restricted. */
export function isRestrictedHrDocumentType(t: { sensitive: boolean; category: HrDocumentCategory }): boolean {
  return t.sensitive || t.category === "MEDICAL";
}

/** Health: hidden outright (absent from lists, queue and counts) without hr:documents:sensitive (D7). */
export function isHealthHrDocumentType(t: { category: HrDocumentCategory }): boolean {
  return t.category === "MEDICAL";
}

export interface HrDocumentTypeView {
  id: string;
  /** The seeded types' stable code; null for a type HR created. */
  code: string | null;
  name: string;
  category: HrDocumentCategory;
  description: string | null;
  uploadNotice: string | null;
  employeeCanUpload: boolean;
  requiresVerification: boolean;
  hasExpiry: boolean;
  maskedCopyOnly: boolean;
  sensitive: boolean;
  /** isRestrictedHrDocumentType, computed by the API. */
  restricted: boolean;
  retentionYearsAfterExit: number;
  archived: boolean;
}

export interface HrDocumentTypeInput {
  name: string;
  category: HrDocumentTypeEditableCategory;
  description: string | null;
  uploadNotice: string | null;
  employeeCanUpload: boolean;
  requiresVerification: boolean;
  hasExpiry: boolean;
  maskedCopyOnly: boolean;
  sensitive: boolean;
  retentionYearsAfterExit: number;
}

/** A strict object whose every refusal message is fixed, including the unknown-key one (zod's own
 *  default quotes the key it refused). */
export const HR_UNKNOWN_KEY_MESSAGE = "This form has a field it does not use. Reload the page and try again.";
const fixedStrict = <T extends z.core.$ZodLooseShape>(shape: T) =>
  z.strictObject(shape, { error: (issue) => (issue.code === "unrecognized_keys" ? HR_UNKNOWN_KEY_MESSAGE : undefined) });

/** The same fixed-message strict object, for the API's own small bodies and query strings (the HR document
 *  routes): an unknown key is refused with HR_UNKNOWN_KEY_MESSAGE, never with the key's name echoed back. */
export const hrStrictObject = fixedStrict;

/** Trimmed; blank (after trimming) is null, never "". */
const optionalText = (message: string) =>
  z
    .string(message)
    .trim()
    .max(TEXT_MAX, message)
    .transform((s) => (s === "" ? null : s))
    .nullable();

const NAME_MESSAGE = `Enter a name of ${NAME_MIN} to ${NAME_MAX} characters.`;
const MEDICAL_MESSAGE = "A medical document type must be sensitive.";
const RETENTION_MESSAGE = `Enter a retention of ${RETENTION_MIN} to ${RETENTION_MAX} whole years.`;
const flag = (what: string) => z.boolean(`Choose whether ${what}.`);

/** A type create or edit. Strict, every key required; a MEDICAL type must be sensitive (D5). */
export const hrDocumentTypeInputSchema: z.ZodType<HrDocumentTypeInput> = fixedStrict({
  name: z.string(NAME_MESSAGE).trim().min(NAME_MIN, NAME_MESSAGE).max(NAME_MAX, NAME_MESSAGE),
  category: z.enum(hrDocumentTypeEditableCategories, "Choose a category from the list."),
  description: optionalText(`Enter a description of at most ${TEXT_MAX} characters.`),
  uploadNotice: optionalText(`Enter an upload notice of at most ${TEXT_MAX} characters.`),
  employeeCanUpload: flag("employees can upload this type"),
  requiresVerification: flag("HR verifies this type"),
  hasExpiry: flag("this type has an expiry date"),
  maskedCopyOnly: flag("only a masked copy is accepted"),
  sensitive: flag("this type is sensitive"),
  retentionYearsAfterExit: z.number(RETENTION_MESSAGE).int(RETENTION_MESSAGE).min(RETENTION_MIN, RETENTION_MESSAGE).max(RETENTION_MAX, RETENTION_MESSAGE)
}).superRefine((value, ctx) => {
  if (value.category === "MEDICAL" && !value.sensitive) ctx.addIssue({ code: "custom", path: ["sensitive"], message: MEDICAL_MESSAGE });
});

/** The multipart text fields of an upload (they arrive as strings). */
export interface HrDocumentUploadFields {
  typeId: string;
  /** YYYY-MM-DD; required when the type hasExpiry, refused otherwise (the API checks that). */
  expiresOn?: string;
  /** Required for a maskedCopyOnly type (D6; the API checks that). */
  maskedCopyConfirmed?: "true";
}

const DATE_MESSAGE = "Enter a valid date (YYYY-MM-DD).";
const TYPE_MESSAGE = "Choose a document type.";

const isRealDay = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** One check, so a refused date carries exactly one (fixed) message. */
const calendarDay = z
  .string(DATE_MESSAGE)
  .refine((s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && isRealDay(s) && s >= "1900-01-01" && s <= "2100-12-31", DATE_MESSAGE);

export const hrDocumentUploadFieldsSchema: z.ZodType<HrDocumentUploadFields> = fixedStrict({
  typeId: z.uuid(TYPE_MESSAGE),
  expiresOn: calendarDay.optional(),
  maskedCopyConfirmed: z.literal("true", "Confirm that the copy is masked.").optional()
});

const REASON_MESSAGE = `Enter a reason of ${HR_DOCUMENT_REASON_MIN} to ${HR_DOCUMENT_REASON_MAX} characters.`;

/** A reject reason (shown in-app only, on the document row; never in an email, D16). */
export const hrDocumentReasonSchema: z.ZodType<{ reason: string }> = fixedStrict({
  reason: z.string(REASON_MESSAGE).trim().min(HR_DOCUMENT_REASON_MIN, REASON_MESSAGE).max(HR_DOCUMENT_REASON_MAX, REASON_MESSAGE)
});

// ---------------------------------------------------------------------------------------------
// Views. Metadata only: no file content, no hash, no storage path, never the uploader's file name.
// ---------------------------------------------------------------------------------------------

export interface HrDocumentView {
  id: string;
  userId: string;
  type: { id: string; name: string; category: HrDocumentCategory; restricted: boolean; maskedCopyOnly: boolean };
  status: HrDocumentStatus;
  /** Generated `<type-name-slug>-<YYYY-MM-DD>.<ext>` (D4); also the download name. */
  fileName: string;
  mime: HrDocumentMime;
  sizeBytes: number;
  expiresOn: string | null;
  uploadedAt: string;
  uploadedBy: HrPersonRef | null;
  decidedAt: string | null;
  decidedBy: HrPersonRef | null;
  rejectReason: string | null;
  deleted: boolean;
  /** A DOCUMENT_PURGE request for this document is waiting (D10). */
  purgePending: boolean;
  /** Listed but not openable by this viewer (restricted type without hr:documents:sensitive). */
  locked: boolean;
  can: { download: boolean; verify: boolean; reject: boolean; delete: boolean; requestPurge: boolean };
}

export interface HrDocumentQueueItem extends HrDocumentView {
  subject: HrPersonRef;
}

export interface HrDocumentQueuePage {
  items: HrDocumentQueueItem[];
  nextCursor: string | null;
}
