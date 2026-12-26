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
export const HR_DOCUMENT_LABEL_MIN = 2;
export const HR_DOCUMENT_LABEL_MAX = 60;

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
  /** A person may hold several documents of this type, each with its own label. Off: at most one. */
  allowSeveral: boolean;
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
  allowSeveral: boolean;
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
  allowSeveral: flag("a person may have several of this type"),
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
  /** Required for a new document of an allowSeveral type, refused otherwise (the API checks that). Never a new version's. */
  label?: string;
}

const DATE_MESSAGE = "Enter a valid date (YYYY-MM-DD).";
const TYPE_MESSAGE = "Choose a document type.";
const LABEL_MESSAGE = `Enter a label of ${HR_DOCUMENT_LABEL_MIN} to ${HR_DOCUMENT_LABEL_MAX} characters.`;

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
  maskedCopyConfirmed: z.literal("true", "Confirm that the copy is masked.").optional(),
  label: z.string(LABEL_MESSAGE).trim().min(HR_DOCUMENT_LABEL_MIN, LABEL_MESSAGE).max(HR_DOCUMENT_LABEL_MAX, LABEL_MESSAGE).optional()
});

const REASON_MESSAGE = `Enter a reason of ${HR_DOCUMENT_REASON_MIN} to ${HR_DOCUMENT_REASON_MAX} characters.`;

/** A reject reason (shown in-app only, on the document row; never in an email, D16). */
export const hrDocumentReasonSchema: z.ZodType<{ reason: string }> = fixedStrict({
  reason: z.string(REASON_MESSAGE).trim().min(HR_DOCUMENT_REASON_MIN, REASON_MESSAGE).max(HR_DOCUMENT_REASON_MAX, REASON_MESSAGE)
});

/** The multipart text fields of a replacement a person asks for: the reason, and what the document's type needs. */
export interface HrDocumentReplaceFields {
  reason: string;
  expiresOn?: string;
  maskedCopyConfirmed?: "true";
}

export const hrDocumentReplaceFieldsSchema: z.ZodType<HrDocumentReplaceFields> = fixedStrict({
  reason: z.string(REASON_MESSAGE).trim().min(HR_DOCUMENT_REASON_MIN, REASON_MESSAGE).max(HR_DOCUMENT_REASON_MAX, REASON_MESSAGE),
  expiresOn: calendarDay.optional(),
  maskedCopyConfirmed: z.literal("true", "Confirm that the copy is masked.").optional()
});

// ---------------------------------------------------------------------------------------------
// Views. Metadata only: no file content, no hash, no storage path, never the uploader's file name.
// ---------------------------------------------------------------------------------------------

export const hrDocumentChangeActions = ["REPLACE", "REMOVE"] as const;
export type HrDocumentChangeAction = (typeof hrDocumentChangeActions)[number];

/** The waiting DOCUMENT_CHANGE request on a document: its owner asked HR to replace or remove it. */
export interface HrDocumentChangeRequest {
  /** The approval request (GET, approve, reject and cancel under /hr/approvals/:id). */
  id: string;
  action: HrDocumentChangeAction;
  requestedAt: string;
  /** The new copy, downloadable like any document while the request waits; null for a removal. */
  proposedDocumentId: string | null;
  /** Only the person who asked may take it back (POST /hr/approvals/:id/cancel). */
  canCancel: boolean;
}

export interface HrDocumentView {
  id: string;
  /** The owner: a user (`userId`) or, from phase 4b, a pre-joiner (`preJoinerId`; plan 4b D12). A user-owned
   *  document has a string userId and a null preJoinerId. */
  userId: string | null;
  preJoinerId: string | null;
  type: { id: string; name: string; category: HrDocumentCategory; restricted: boolean; maskedCopyOnly: boolean };
  /** Tells a person's documents of one type apart; null when the type allows one, and on older and system-filed documents. */
  label: string | null;
  status: HrDocumentStatus;
  /** Generated `<type-name-slug>-<YYYY-MM-DD>.<ext>` (D4); also the download name. */
  fileName: string;
  mime: HrDocumentMime;
  /** What is stored (after server-side compression). */
  sizeBytes: number;
  /** The uploaded size before compression; null on documents stored before compression existed. */
  originalSizeBytes: number | null;
  /** Round 3: 1, 2, 3 ... within the document. Lists show only the current version. */
  version: number;
  isCurrent: boolean;
  expiresOn: string | null;
  /** Computed by the SERVER from its own zone's day (never the browser clock), so the badge and the reminder sweep agree. */
  expiryState: HrDocumentExpiryState;
  /** Whole days from the server's today to `expiresOn` (negative once expired); null without a date. */
  expiryDaysLeft: number | null;
  uploadedAt: string;
  uploadedBy: HrPersonRef | null;
  decidedAt: string | null;
  decidedBy: HrPersonRef | null;
  rejectReason: string | null;
  deleted: boolean;
  /** A DOCUMENT_PURGE request for this document is waiting (D10). */
  purgePending: boolean;
  /** The owner's waiting request to replace or remove it, for those who may see that request; null otherwise. */
  changeRequest: HrDocumentChangeRequest | null;
  /** Listed but not openable by this viewer (restricted type without hr:documents:sensitive). */
  locked: boolean;
  /** download: open it (view or save). newVersion: upload a replacement (HR with hr:manage; the owner
   *  only of a rejected document). requestReplace and requestRemoval: the owner asks, and HR decides. history and
   *  restoreVersion: HR with hr:manage only (never the owner via My profile). undelete: HR with hr:manage, on a deleted one. */
  can: {
    download: boolean;
    verify: boolean;
    reject: boolean;
    delete: boolean;
    requestPurge: boolean;
    newVersion: boolean;
    requestReplace: boolean;
    requestRemoval: boolean;
    history: boolean;
    restoreVersion: boolean;
    undelete: boolean;
  };
}

/** GET /hr/approvals/:id/document: what a DOCUMENT_CHANGE request is about. A side is null once it is gone or not this viewer's. */
export interface HrDocumentChangeView {
  action: HrDocumentChangeAction;
  current: HrDocumentView | null;
  proposed: HrDocumentView | null;
}

/** One row of a document's version history (HR only): who uploaded it and when, and how it was checked. */
export interface HrDocumentVersionView {
  id: string;
  version: number;
  isCurrent: boolean;
  status: HrDocumentStatus;
  mime: HrDocumentMime;
  sizeBytes: number;
  originalSizeBytes: number | null;
  uploadedAt: string;
  uploadedBy: HrPersonRef | null;
  decidedAt: string | null;
  decidedBy: HrPersonRef | null;
  rejectReason: string | null;
  deleted: boolean;
  purged: boolean;
}

export interface HrDocumentQueueItem extends HrDocumentView {
  subject: HrPersonRef;
}

export interface HrDocumentQueuePage {
  items: HrDocumentQueueItem[];
  nextCursor: string | null;
}

// ---------------------------------------------------------------------------------------------
// HRMS phase 3b: expiry, superseded copies, retention and the storage quota (spec 3.5, 3.10, 7;
// plan 3b D9, D11-D14). Pure rules over YYYY-MM-DD strings with UTC arithmetic: the web badges,
// the Expiring view and the daily reminder sweep all read these, so "expiring soon" means one thing.
// ---------------------------------------------------------------------------------------------

/** "Expires soon" is this many days or fewer (badges and the default Expiring window). */
export const HR_DOCUMENT_EXPIRY_SOON_DAYS = 30;
/** The reminder stages, in days before `expiresOn` (D9). */
export const HR_DOCUMENT_EXPIRY_STAGES = [30, 7] as const;
/** D13: what a person may upload to their own record (not purged, deleted ones included). HR uploads never count. */
export const HR_DOCUMENT_SELF_UPLOAD_CAP_MB = 200;

export type HrDocumentExpiryState = "none" | "ok" | "soon" | "expired";

const MS_PER_DAY = 86_400_000;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Milliseconds of a YYYY-MM-DD at UTC midnight. Throws a fixed message on anything else (never the
 *  input), an impossible day such as 2026-02-30 included: Date.UTC would roll it over to 2 March. */
function utcDay(day: string): number {
  const match = DAY_PATTERN.exec(day);
  if (!match) throw new RangeError("Not a calendar day.");
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day) throw new RangeError("Not a calendar day.");
  return ms;
}

/** Whole days from `today` to `day` (both YYYY-MM-DD, UTC arithmetic). */
export function hrDaysUntil(day: string, today: string): number {
  return Math.round((utcDay(day) - utcDay(today)) / MS_PER_DAY);
}

/** none: no date; expired: day < today; soon: 0..HR_DOCUMENT_EXPIRY_SOON_DAYS days left; else ok. */
export function hrDocumentExpiryState(expiresOn: string | null, today: string): HrDocumentExpiryState {
  if (expiresOn === null) return "none";
  const daysLeft = hrDaysUntil(expiresOn, today);
  if (daysLeft < 0) return "expired";
  return daysLeft <= HR_DOCUMENT_EXPIRY_SOON_DAYS ? "soon" : "ok";
}

export type HrDocumentExpiryStage = (typeof HR_DOCUMENT_EXPIRY_STAGES)[number];

/**
 * D9: the reminder stage to send now, or null. `remindedDays` is the smallest stage already sent.
 * The stage a document is in is the smallest of HR_DOCUMENT_EXPIRY_STAGES that `daysLeft` is within
 * (with [30, 7]: within 7 days -> 7, within 30 -> 30); it is due unless that stage or a smaller one was
 * already sent. Expired (daysLeft < 0) -> null. A document already inside 7 days gets only the 7-day
 * reminder, and a missed day still sends the stage the document is now in.
 */
export function expiryReminderDue(daysLeft: number, remindedDays: number | null): HrDocumentExpiryStage | null {
  if (daysLeft < 0) return null;
  let stage: HrDocumentExpiryStage | null = null;
  for (const candidate of HR_DOCUMENT_EXPIRY_STAGES) {
    if (daysLeft <= candidate && (stage === null || candidate < stage)) stage = candidate;
  }
  if (stage === null) return null;
  return remindedDays === null || remindedDays > stage ? stage : null;
}

/**
 * D9: ids of the documents another one of the same userId + typeId outdates (a strictly later
 * expiresOn): a renewed passport silences the old one. Undated documents neither outdate nor are
 * outdated, and equal dates leave both. Where a person may hold several of a type, each has its own label and
 * is a document of its own: only the same label (or none on both) outdates. The caller passes on-file rows only.
 */
export function supersededHrDocumentIds(docs: readonly { id: string; userId: string; typeId: string; label?: string | null; expiresOn: string | null }[]): Set<string> {
  const key = (d: { userId: string; typeId: string; label?: string | null }) => [d.userId, d.typeId, (d.label ?? "").toLowerCase()].join("\u0000");
  const latest = new Map<string, string>();
  for (const doc of docs) {
    if (doc.expiresOn === null) continue;
    const current = latest.get(key(doc));
    if (current === undefined || doc.expiresOn > current) latest.set(key(doc), doc.expiresOn);
  }
  const superseded = new Set<string>();
  for (const doc of docs) {
    if (doc.expiresOn === null) continue;
    const newest = latest.get(key(doc));
    if (newest !== undefined && doc.expiresOn < newest) superseded.add(doc.id);
  }
  return superseded;
}

/**
 * D14: the day a record may be deleted, `years` after `exitDay`. A 29 February that does not exist in
 * the target year becomes 1 March, so nothing is ever kept for less than the full years. `years` is a
 * whole number from 0 to the document types' retention maximum (50); anything else throws a fixed
 * message. Phase 6 consumes it; 3b computes no date per person.
 */
export function hrRetentionUntil(exitDay: string, years: number): string {
  if (!Number.isInteger(years) || years < 0 || years > RETENTION_MAX) throw new RangeError(`Not a whole number of years from 0 to ${RETENTION_MAX}.`);
  const start = new Date(utcDay(exitDay));
  // Date.UTC rolls a 29 February of a common year over to 1 March: the round-up D14 wants.
  const until = new Date(Date.UTC(start.getUTCFullYear() + years, start.getUTCMonth(), start.getUTCDate()));
  return until.toISOString().slice(0, 10);
}

/** D12: the workspace's HR document storage (bytes of every document not purged, policy files included). */
export interface HrDocumentStorageView {
  usedBytes: number;
  quotaBytes: number;
}

export type HrDocumentExpiringWithin = 30 | 60 | 90;

export interface HrExpiringDocumentItem extends HrDocumentQueueItem {
  expiryState: "soon" | "expired";
  daysLeft: number;
}

/** D11: on-file, non-superseded documents of active people expiring within the window (expired included). */
export interface HrExpiringDocumentsView {
  within: HrDocumentExpiringWithin;
  items: HrExpiringDocumentItem[];
  /** More than 500 rows matched; the list is not paged (D11). */
  truncated: boolean;
}
