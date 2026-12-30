/**
 * HRMS phase 3b: the company policy library and the HR privacy notice contract (spec 3.5, 7; plan 3b
 * D3-D8).
 *
 * The kinds, limits, the zod schemas both the web (before sending) and the API (again, after
 * `validate()`, which discards its parse) validate with, and the views the /api/hr policy routes serve.
 *
 * - A POLICY is a title, a description, a scope (the leave axes; empty = everyone) and versions. Each
 *   version is a file stored as an owner-less HrDocument (D1). Every new version asks again (D5).
 * - The PRIVACY_NOTICE is the one singleton policy whose versions carry plain TEXT (D3), rendered as
 *   text, never as HTML or Markdown. It applies to every active person.
 *
 * Every refusal message here is FIXED text that never quotes the input: a title or a notice echoed back
 * would carry whatever a user typed into toasts, logs and audit rows.
 *
 * Type-only imports from ./hrms.js; the strict-object helper and the MIME list from ./hrms-documents.js
 * (sibling modules; index.ts re-exports all three).
 */
import { z } from "zod";
import type { EmploymentTypeKey, HrPersonRef } from "./hrms.js";
import { hrStrictObject, type HrDocumentMime } from "./hrms-documents.js";

export const hrPolicyKinds = ["POLICY", "PRIVACY_NOTICE"] as const;
export type HrPolicyKind = (typeof hrPolicyKinds)[number];

export const HR_POLICY_TITLE_MIN = 3;
export const HR_POLICY_TITLE_MAX = 120;
export const HR_POLICY_TEXT_MAX = 300;
export const HR_PRIVACY_NOTICE_BODY_MIN = 50;
export const HR_PRIVACY_NOTICE_BODY_MAX = 20_000;
export const HR_PRIVACY_NOTICE_TITLE = "HR privacy notice";
/** The stable code of the seeded document type policy files are stored under (D1; migration
 *  20261214150000_hrms_policies_expiry). Look the type up by this code, never by its name: the seed
 *  falls back to another name when an HR-made type already holds "Company policy". */
export const HR_COMPANY_POLICY_TYPE_CODE = "COMPANY_POLICY";

/** The most work sites one policy scope may name. */
const SCOPE_SITES_MAX = 50;

/**
 * D3: a plain-language starter for the privacy notice editor, with [bracketed] placeholders for the
 * facts only the workspace owner knows: who the employer is, what HR data is kept and why, who sees it,
 * how long it is kept (the retention defaults, "confirm with counsel"), the person's rights and the
 * grievance contact. It is NEVER published automatically: the owner is responsible for the wording
 * (spec 7). Plain text, no markup.
 */
export const HR_PRIVACY_NOTICE_STARTER = [
  "Who we are",
  "[Company legal name] is your employer. We decide how your HR information is used, and we are responsible for it. For any question about this notice, contact [HR contact name and email address].",
  "",
  "What we keep and why",
  "We keep the HR information we need to employ you, to pay you and to meet our legal duties:",
  "- your profile: your name, contact details, address, emergency contacts and job details;",
  "- identity and tax details, such as your PAN and a masked Aadhaar copy that shows only the last 4 digits;",
  "- bank details, so we can pay you;",
  "- [if we work out monthly salary here: your salary results, tax choice, provident fund, insurance and registration facts, loans and recoveries;]",
  "- documents you or HR upload, such as ID copies, certificates and letters;",
  "- your acceptance of company policies and of this notice.",
  "[Add or remove items so this list matches what your organisation collects.]",
  "",
  "Who can see it",
  "Only people with an HR role can see your HR information, and only the parts their role needs. Sensitive values are stored encrypted and shown masked, and each time someone reveals one, it is recorded. [Name any outside service providers that process this information for us, such as a payroll provider, and the country where it is stored.]",
  "",
  "How long we keep it",
  "We keep your HR record while you work here and for a set period after you leave, and then we delete it. The default period is 8 years after your last working day. [Confirm the periods with your counsel and replace this paragraph.]",
  "",
  "Your rights",
  "You can see your HR information on your HR profile, ask HR to correct it, and ask us what we hold about you. Where we rely on your consent, you can withdraw it. You can also complain to [the data protection authority that applies to you].",
  "",
  "Questions and complaints",
  "Contact our grievance officer: [grievance officer name, email address and phone number]. We reply within [number] days.",
  "",
  "Changes to this notice",
  "When we change this notice, we will ask you to read and accept the new version."
].join("\n");

/** The employment types a policy scope may name (the leave axes' list, EmploymentTypeKey). */
const EMPLOYMENT_TYPES = ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const satisfies readonly EmploymentTypeKey[];

export interface HrPolicyScope {
  /** [] = everyone on this axis. */
  employmentTypes: EmploymentTypeKey[];
  /** [] = everyone on this axis. */
  siteIds: string[];
}

export interface HrPolicyInput {
  title: string;
  description: string | null;
  scope: HrPolicyScope;
}

const TITLE_MESSAGE = `Enter a title of ${HR_POLICY_TITLE_MIN} to ${HR_POLICY_TITLE_MAX} characters.`;
const DESCRIPTION_MESSAGE = `Enter a description of at most ${HR_POLICY_TEXT_MAX} characters.`;
const CHANGE_NOTE_MESSAGE = `Enter a change note of at most ${HR_POLICY_TEXT_MAX} characters.`;
const TYPES_MESSAGE = "Choose employment types from the list.";
const SITES_MESSAGE = "Choose work sites from the list.";
const BODY_MESSAGE = "Enter a privacy notice of 50 to 20,000 characters.";
const VERSION_MESSAGE = "This policy version is not valid. Reload the page.";
const ARCHIVE_MESSAGE = "Choose whether the policy is archived.";
/** Fixed text: never names the character it found. */
export const HR_HIDDEN_CHARACTERS_MESSAGE = "Remove hidden formatting characters from the text.";

/**
 * A character that formats or controls text without being seen: a C0 control other than tab, LF and CR (and
 * DEL), a bidi embedding, override or isolate (U+202A-U+202E, U+2066-U+2069), a zero-width space, joiner or
 * direction mark (U+200B-U+200F, the Arabic letter mark U+061C), the line and paragraph separators (U+2028,
 * U+2029) or a byte-order mark / zero-width no-break space (U+FEFF). These can hide or reorder
 * what a reader sees in a notice everyone is asked to accept ("Trojan Source"), so the policy texts refuse
 * them. The zero-width non-joiner and joiner (U+200C, U+200D) are ALLOWED: Hindi, Telugu, Tamil and other
 * Indic scripts (and emoji sequences) need them to spell words correctly, and they cannot reorder text.
 * Code points, not a regex: a control-character class is what no-control-regex forbids.
 */
function isHiddenCharacter(code: number): boolean {
  if (code < 0x20) return code !== 0x09 && code !== 0x0a && code !== 0x0d;
  if (code === 0x7f || code === 0x061c || code === 0x2028 || code === 0x2029 || code === 0xfeff) return true;
  if (code === 0x200c || code === 0x200d) return false;
  return (code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
}

/** True when `text` holds a character isHiddenCharacter refuses. */
export function hasHiddenFormatting(text: string): boolean {
  return [...text].some((ch) => isHiddenCharacter(ch.charCodeAt(0)));
}

const noHidden = (text: string) => !hasHiddenFormatting(text);

/** At most `max` values, each once (case-insensitively, as the collation compares ids). One refine, not
 *  `.max()` + a refine: zod runs a length check even on a non-array string, which would add a second issue. */
const fewAndUnique = (max: number) => (values: readonly string[]) =>
  values.length <= max && new Set(values.map((v) => v.toLowerCase())).size === values.length;

/** Trimmed; blank (after trimming) is null, never "". */
const optionalText = (message: string) =>
  z
    .string(message)
    .trim()
    .max(HR_POLICY_TEXT_MAX, message)
    .refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE)
    .transform((s) => (s === "" ? null : s))
    .nullable();

/** Site ids are lower-cased, so a stored scope is canonical whatever case the client sent. */
const scopeSchema = hrStrictObject({
  employmentTypes: z.array(z.enum(EMPLOYMENT_TYPES, TYPES_MESSAGE), TYPES_MESSAGE).refine(fewAndUnique(EMPLOYMENT_TYPES.length), TYPES_MESSAGE),
  siteIds: z
    .array(
      z.uuid(SITES_MESSAGE).transform((id) => id.toLowerCase()),
      SITES_MESSAGE
    )
    .refine(fewAndUnique(SCOPE_SITES_MAX), SITES_MESSAGE)
});

/** A policy create or edit (title, description, scope). Strict, every key required. A title,
 *  description or scope edit makes no new version (D5). */
export const hrPolicyInputSchema: z.ZodType<HrPolicyInput> = hrStrictObject({
  title: z.string(TITLE_MESSAGE).trim().min(HR_POLICY_TITLE_MIN, TITLE_MESSAGE).max(HR_POLICY_TITLE_MAX, TITLE_MESSAGE).refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE),
  description: optionalText(DESCRIPTION_MESSAGE),
  scope: scopeSchema
});

/** The multipart text fields of a policy version upload (the file rides alongside). Blank is absent. */
export const hrPolicyVersionFieldsSchema: z.ZodType<{ changeNote?: string }> = hrStrictObject({
  changeNote: z
    .string(CHANGE_NOTE_MESSAGE)
    .trim()
    .max(HR_POLICY_TEXT_MAX, CHANGE_NOTE_MESSAGE)
    .refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE)
    .transform((s) => (s === "" ? undefined : s))
    .optional()
});

/** A privacy notice version: plain text (D3), 50-20 000 characters after trimming, with no hidden formatting characters. */
export const hrPrivacyNoticeInputSchema: z.ZodType<{ body: string; changeNote: string | null }> = hrStrictObject({
  body: z.string(BODY_MESSAGE).trim().min(HR_PRIVACY_NOTICE_BODY_MIN, BODY_MESSAGE).max(HR_PRIVACY_NOTICE_BODY_MAX, BODY_MESSAGE).refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE),
  changeNote: optionalText(CHANGE_NOTE_MESSAGE)
});

/** "I accept": names the version the person read (D7). A version that is no longer current is 409. */
export const hrPolicyAcceptSchema: z.ZodType<{ versionId: string }> = hrStrictObject({
  versionId: z.uuid(VERSION_MESSAGE)
});

export const hrPolicyArchiveSchema: z.ZodType<{ archived: boolean }> = hrStrictObject({
  archived: z.boolean(ARCHIVE_MESSAGE)
});

// ---------------------------------------------------------------------------------------------
// Views. Ids, titles and file metadata only: never the acceptance IP (D7), never file bytes.
// ---------------------------------------------------------------------------------------------

export type HrPolicyAckStatus = "PENDING" | "ACKNOWLEDGED";

export interface HrPolicyVersionView {
  id: string;
  number: number;
  publishedAt: string;
  publishedBy: HrPersonRef | null;
  changeNote: string | null;
  /** POLICY: the stored file's metadata (D1). */
  file: { fileName: string; mime: HrDocumentMime; sizeBytes: number } | null;
  /** PRIVACY_NOTICE: the text (D3). */
  body: string | null;
}

export interface HrPolicyCounts {
  /** Active, in-scope people (D6). */
  inScope: number;
  acknowledged: number;
  pending: number;
}

export interface HrPolicyAdminView {
  id: string;
  kind: HrPolicyKind;
  title: string;
  description: string | null;
  scope: HrPolicyScope;
  archived: boolean;
  /** null until the first version: nobody is asked yet. */
  currentVersion: HrPolicyVersionView | null;
  counts: HrPolicyCounts;
  can: { edit: boolean; publish: boolean; archive: boolean };
}

export interface HrPolicyDetailView extends HrPolicyAdminView {
  /** Newest first, at most 50. */
  versions: HrPolicyVersionView[];
}

export interface HrPolicyPersonRow {
  person: HrPersonRef;
  status: HrPolicyAckStatus;
  acknowledgedAt: string | null;
  acknowledgedVersion: number | null;
}

export interface HrPolicyPeoplePage {
  items: HrPolicyPersonRow[];
  nextCursor: string | null;
}

export interface HrMyPolicyItem {
  policyId: string;
  kind: HrPolicyKind;
  title: string;
  description: string | null;
  version: HrPolicyVersionView;
  status: HrPolicyAckStatus;
  acknowledgedAt: string | null;
  acknowledgedVersion: number | null;
  /** The module is on, so this is being asked of the person (D8). */
  requested: boolean;
  /**
   * Gap fix D3: the current version's file has been SERVED to this person (the download route records it when it
   * sends the bytes). Accepting a POLICY version before that is 409 POLICY_NOT_OPENED. Always true for the privacy
   * notice, whose text is in this item.
   */
  opened: boolean;
}

export interface HrMyPoliciesView {
  privacyNotice: HrMyPolicyItem | null;
  policies: HrMyPolicyItem[];
  /** Requested PENDING items only (the banner's count). */
  pendingCount: number;
}

/** D17: HR people cannot list sites through the attendance API, so the policy editor gets them here. */
export interface HrPolicyScopeOptions {
  sites: { id: string; name: string }[];
}
