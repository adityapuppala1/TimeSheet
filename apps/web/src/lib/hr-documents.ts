/** Pure helpers for the HR Documents tab (phase 3a Task 9). Every message here is fixed text: never the server's, never the input's. */
import { HR_DOCUMENT_EXTENSIONS, HR_DOCUMENT_LABEL_MIN, HR_DOCUMENT_MAX_BYTES, HR_DOCUMENT_STATUS_LABELS, type HrDocumentStatus, type HrDocumentTypeView } from "@timesheet/shared";
import { HR_RATE_LIMIT_UNAVAILABLE_MESSAGE, isRateLimitUnavailable } from "./hr-rate-limit";

export const HR_DOCUMENT_ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp";
export const HR_DOCUMENT_MASK_CHECK_LABEL = "This copy is masked and shows only the last 4 digits.";
export const HR_DOCUMENT_REASON_HELP = "Don't type ID numbers here; everyone in HR can read this.";
export const HR_DOCUMENTS_OFF_BANNER = "HR documents is switched off, so documents are read-only.";
export const HR_DOCUMENT_REJECTED_MASK_NOTE = "If this copy shows the full Aadhaar number, also request a purge.";

/** The shared labels (one source for the web, help and any future export). */
export const HR_DOCUMENT_STATUS_TEXT: Record<HrDocumentStatus, string> = HR_DOCUMENT_STATUS_LABELS;

const ALLOWED_EXTENSIONS = new Set(Object.values(HR_DOCUMENT_EXTENSIONS).flat());

/** By size and extension only; the server sniffs the real type and is authoritative. */
export function uploadFileProblem(file: { name: string; size: number }): string | null {
  if (file.size === 0) return "The file is empty.";
  if (file.size > HR_DOCUMENT_MAX_BYTES) return "Files can be at most 10 MB.";
  const dot = file.name.lastIndexOf(".");
  const ext = dot < 0 ? "" : file.name.slice(dot).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) return "Upload a PDF, PNG, JPEG or WebP file.";
  return null;
}

export function uploadFieldsProblem(type: Pick<HrDocumentTypeView, "hasExpiry" | "maskedCopyOnly">, f: { expiresOn: string; maskedCopyConfirmed: boolean; /** Only when the type takes several. */ label?: string }): string | null {
  if (f.label !== undefined && f.label.trim().length < HR_DOCUMENT_LABEL_MIN) return `Say which one it is, in at least ${HR_DOCUMENT_LABEL_MIN} characters.`;
  if (type.hasExpiry && f.expiresOn.trim() === "") return "Enter the date this document expires.";
  if (type.maskedCopyOnly && !f.maskedCopyConfirmed) return "Confirm this is a masked copy that shows only the last 4 digits.";
  return null;
}

const SIZE_UNITS = ["KB", "MB", "GB"] as const;

/** "820 KB", "12.3 MB", "20 GB": the largest unit under 1024 (after rounding), at most one decimal, never a trailing ".0". */
export function formatDocumentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const tenths = (v: number) => Math.round(v * 10) / 10;
  let value = bytes / 1024;
  let unit = 0;
  while (unit < SIZE_UNITS.length - 1 && tenths(value) >= 1024) {
    value /= 1024;
    unit += 1;
  }
  return `${tenths(value)} ${SIZE_UNITS[unit]}`;
}

const EXPIRY_DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** An expiry date is a calendar day (YYYY-MM-DD, or that day at UTC midnight): formatted in UTC, so it never shows a day early west of UTC. */
export const hrExpiryDay = (iso: string): string => EXPIRY_DAY.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));

export function documentStatusTone(status: HrDocumentStatus): "neutral" | "success" | "danger" | "warning" {
  if (status === "VERIFIED") return "success";
  if (status === "REJECTED") return "danger";
  if (status === "PENDING") return "warning";
  return "neutral";
}

const MESSAGES: Record<string, string> = {
  HR_DOCUMENT_TOO_LARGE: "Files can be at most 10 MB.",
  HR_DOCUMENT_MULTIPART_ONLY: "Upload the file from the form on this page.",
  HR_DOCUMENT_NO_FILE: "Choose a file to upload.",
  HR_DOCUMENT_ONE_FILE: "Upload one file at a time.",
  HR_DOCUMENT_FORM_INVALID: "Check the form and try again.",
  HR_DOCUMENT_INVALID: "Check the form and try again.",
  HR_DOCUMENT_UNSUPPORTED: "Upload a PDF, PNG, JPEG or WebP file.",
  HR_DOCUMENT_TYPE_MISMATCH: "The file doesn't look like its extension. Upload a real PDF, PNG, JPEG or WebP file.",
  HR_DOCUMENT_EMPTY: "The file is empty.",
  HR_DOCUMENT_IMAGE_TOO_BIG: "This image is over 40 megapixels. Resize it or take the photo at a lower resolution, then upload it.",
  HR_DOCUMENT_EXPIRY_REQUIRED: "Enter the date this document expires.",
  HR_DOCUMENT_EXPIRY_NOT_USED: "This type of document has no expiry date. Clear the date and try again.",
  HR_DOCUMENT_MASK_CONFIRM: "Confirm this is a masked copy that shows only the last 4 digits.",
  HR_DOCUMENT_TYPE_UNAVAILABLE: "This document type isn't available. Choose another.",
  HR_DOCUMENT_DUPLICATE: "This file is already on file for this person.",
  HR_DOCUMENT_TYPE_ON_FILE: "This type of document is already on file. Replace the one on file instead of adding another.",
  HR_DOCUMENT_LABEL_TAKEN: "Another document of this type already has this label. Choose a different one.",
  HR_DOCUMENT_LABEL_REQUIRED: "Add a label, so this document can be told apart from others of its type.",
  HR_DOCUMENT_LABEL_NOT_USED: "This document doesn't take a label. Clear it and try again.",
  HR_REQUEST_PENDING: "A change to this document is already waiting for HR.",
  HR_NO_CHECKER: "Nobody can approve this yet. Ask HR to change the document for you.",
  HR_BEFORE_CHANGED: "This document changed in the meantime. Reload the page and check it again.",
  HRMS_MODULE_OFF: "HR documents is switched off.",
  HRMS_NOT_IN_PLAN: "HR documents isn't part of your plan.",
  HR_DOCUMENT_FORBIDDEN: "You don't have access to do that.",
  HR_DOCUMENT_RESTRICTED: "This document is restricted. You can't open it.",
  HR_DOCUMENT_RATE_LIMITED: "Too many uploads at once. Wait for your other uploads to finish, then try again in a minute.",
  HR_DOCUMENT_BUSY: "The document store is busy. Try again in a few seconds.",
  HR_KEYS_MISSING: "HR encryption isn't set up. Ask an administrator.",
  HR_DOCUMENT_NOT_FOUND: "This document is no longer available.",
  HR_PERSON_NOT_FOUND: "This person isn't in the HR directory.",
  HR_DOCUMENT_SELF_CHECK: "You can't check your own document.",
  HR_DOCUMENT_DECIDED: "Someone has already checked this document.",
  HR_DOCUMENT_TYPE_IN_USE: "This type already has documents, so its protection can't be lowered.",
  HR_DOCUMENT_TYPE_EXISTS: "A document type with this name already exists.",
  HR_DOCUMENT_TYPE_NOT_FOUND: "This document type is no longer available.",
  HR_DOCUMENT_TYPE_POLICY_ACK: "Policy acknowledgement types are managed with the policy library.",
  HR_CONFIG_FORBIDDEN: "You need the HR settings permission to change document types.",
  HR_CURSOR_INVALID: "The list is out of date. Reload the page.",
  HR_DOCUMENT_PURGE_PENDING: "Deletion has already been requested for this document.",
  HR_STORAGE_NONE: "This workspace's plan includes no HR document storage.",
  HR_STORAGE_FULL: "This workspace has used all of its HR document storage. A deleted document frees space only once it is deleted for good. Ask an HR admin.",
  HR_DOCUMENT_PERSON_CAP: "You've reached the 200 MB limit for documents you upload yourself. Ask HR to delete old ones for good."
};

/** A friendly FIXED message for an API failure: by `code`, then by status, never the server's own text. */
export function documentErrorMessage(error: unknown, fallback: string): string {
  if (isRateLimitUnavailable(error)) return HR_RATE_LIMIT_UNAVAILABLE_MESSAGE;
  const r = (error as { response?: { status?: number; data?: { code?: unknown; message?: string } } } | null)?.response;
  const code = r?.data?.code;
  // The HR write allowance is shared by several areas and words its own refusal (fixed text, naming the area).
  if (code === "HR_CHECKLIST_RATE_LIMITED") return r?.data?.message || "Too many changes in a minute. Wait a moment, then try again.";
  if (typeof code === "string" && MESSAGES[code]) return MESSAGES[code];
  if (r?.status === 413) return MESSAGES.HR_DOCUMENT_TOO_LARGE;
  if (r?.status === 429) return MESSAGES.HR_DOCUMENT_RATE_LIMITED;
  return fallback;
}

/** A failed blob request carries no JSON body, so map by status as well as by code. */
export function downloadErrorMessage(err: unknown): string {
  if (isRateLimitUnavailable(err)) return HR_RATE_LIMIT_UNAVAILABLE_MESSAGE;
  const status = (err as { response?: { status?: number } })?.response?.status;
  if (status === 404) return "This document is no longer available.";
  if (status === 403) return "This document is restricted. You can't open it.";
  if (status === 503) return MESSAGES.HR_DOCUMENT_BUSY;
  return documentErrorMessage(err, "Could not download. Try again.");
}

export function reasonValid(reason: string): boolean {
  const n = reason.trim().length;
  return n >= 3 && n <= 500;
}

export const HR_DOCUMENT_RETENTION_NOTE = "Default 8 years. Confirm with your counsel.";
export const HR_DOCUMENT_MEDICAL_NOTE = "Medical documents are always restricted.";

/** The flags a type row shows as small badges, in a fixed order. */
export function typeFlagLabels(t: Pick<HrDocumentTypeView, "restricted" | "employeeCanUpload" | "requiresVerification" | "hasExpiry" | "maskedCopyOnly">): string[] {
  return [
    t.restricted ? "Restricted" : null,
    t.employeeCanUpload ? "Employee uploads" : null,
    t.requiresVerification ? "Needs checking" : null,
    t.hasExpiry ? "Expires" : null,
    t.maskedCopyOnly ? "Masked copy only" : null
  ].filter((x): x is string => x !== null);
}
