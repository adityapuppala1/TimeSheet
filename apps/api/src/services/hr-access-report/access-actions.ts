/**
 * HRMS phase 8 (plan 8 D2, D3): the data access log's action registry. PURE: no Prisma, no clock.
 *
 * WHAT: for each personal-data access action, its category, its plain past-tense label, where its subject comes from, and the
 * one function that turns a row's metadata into a DETAIL. The action list itself is HR_ACCESS_LOG_ACTIONS in
 * utils/hr-audit-visibility.ts (Ask AI's audit tool imports that file to exclude these actions, and must never reach this
 * folder: hr-documents-ai-boundary.test.ts); it is re-exported here and the registry is typed over it, so a new action fails
 * tsc until it has a row here.
 *
 * NO VALUE, EVER (D3): metadata is read only through closed checks. A field becomes its label only when it is one of the six
 * sensitive profile fields; a kind, a dataset, a profile, an edition or a format only when it is in its fixed list; a month,
 * a day, a version or a row count only when it has the expected shape. Anything else is DROPPED, never echoed: a reveal row
 * whose metadata somehow carried a value, an id or a free text shows a bare label.
 */
import {
  HR_SALARY_FILE_LABELS,
  HR_ACCESS_LOG_CATEGORIES,
  HR_CHANGE_KIND_LABELS,
  HR_PAYROLL_PROFILE_LABELS,
  HR_PROFILE_FIELD_LABELS,
  hrChangeKinds,
  hrPayrollProfiles,
  HR_REPORTS,
  hrReportKeys,
  hrProfileSensitiveFields,
  type HrAccessLogCategory,
  type HrAccessLogHolds,
  type HrChangeKind,
  type HrPayrollProfile,
  type HrReportKey,
  type HrProfileSensitiveField
} from "@timesheet/shared";
import { HR_ACCESS_LOG_ACTIONS, type HrAccessLogAction } from "../../utils/hr-audit-visibility.js";

export { HR_ACCESS_LOG_ACTIONS, type HrAccessLogAction };

/** Where a row's subject (whose data) comes from. */
export type HrAccessLogSubjectFrom =
  /** metadata.subjectUserId; a row without one (a workspace-scope request) counts as the whole workspace. */
  | "subjectUserId"
  /** The document's or candidate record's owner: metadata.subjectUserId (a user) or metadata.preJoinerId (a candidate; a
   *  converted candidate is the person they became). */
  | "documentOwner"
  /** The whole workspace; metadata.rows is the people count when the row has one. */
  | "workspace"
  /** This log's own rows. */
  | "none";

export interface HrAccessLogActionInfo {
  category: HrAccessLogCategory;
  label: string;
  subjectFrom: HrAccessLogSubjectFrom;
  /** D3: pay, bank or PAN was shown or given out, badged on the page with what it was. */
  sensitive: boolean;
  holds?: HrAccessLogHolds;
}

const REGISTRY: Record<HrAccessLogAction, HrAccessLogActionInfo> = {
  "hr.profile_revealed": { category: "REVEAL", label: "Revealed a profile field", subjectFrom: "subjectUserId", sensitive: false },
  "hr.change_revealed": { category: "REVEAL", label: "Revealed a value in an HR request", subjectFrom: "subjectUserId", sensitive: false },
  "hr.document_viewed": { category: "DOCUMENT", label: "Opened an HR document", subjectFrom: "documentOwner", sensitive: false },
  // documentOwner: a person export carries subjectUserId; a candidate export (Lane C3, hr-export/candidate-export.ts) carries
  // preJoinerId, so its row shows the candidate (or the person they became).
  "hr.data_exported": { category: "EXPORT", label: "Downloaded HR data", subjectFrom: "documentOwner", sensitive: false },
  "hr.transfer_exported": { category: "EXPORT", label: "Exported a data-transfer file", subjectFrom: "workspace", sensitive: false },
  "hr.payroll_exported": { category: "PAYROLL", label: "Downloaded a payroll file", subjectFrom: "workspace", sensitive: false },
  "hr.payroll_sensitive_exported": { category: "PAYROLL", label: "Downloaded a payroll file with bank and PAN", subjectFrom: "workspace", sensitive: true, holds: "BANK_PAN" },
  "hr.payroll_fnf_exported": { category: "PAYROLL", label: "Downloaded full and final inputs", subjectFrom: "workspace", sensitive: false },
  "hr.access_log_viewed": { category: "LOG", label: "Looked at this log", subjectFrom: "none", sensitive: false },
  "hr.access_log_exported": { category: "LOG", label: "Downloaded this log", subjectFrom: "none", sensitive: false },
  // Gap fix A2 (services/hr-access-report/record-views.ts).
  "hr.profile_viewed": { category: "VIEW", label: "Opened a person's HR profile", subjectFrom: "subjectUserId", sensitive: false },
  "hr.pre_joiner_viewed": { category: "VIEW", label: "Opened a candidate's details", subjectFrom: "documentOwner", sensitive: false },
  "hr.exit_viewed": { category: "VIEW", label: "Opened an exit record", subjectFrom: "subjectUserId", sensitive: false },
  // Programme phase 6 (D18, D23).
  "hr.performance_review_viewed": { category: "VIEW", label: "Opened a performance review", subjectFrom: "subjectUserId", sensitive: false },
  "hr.performance_exported": { category: "EXPORT", label: "Downloaded a review cycle", subjectFrom: "workspace", sensitive: false },
  // Programme phase 7 D5. Private reports have no action here: their openings are in the report's own log, which only its readers see.
  "hr.case_file_opened": { category: "DOCUMENT", label: "Opened a file of an HR help request", subjectFrom: "subjectUserId", sensitive: false },
  "hr.expense_receipt_opened": { category: "DOCUMENT", label: "Opened an expense receipt", subjectFrom: "subjectUserId", sensitive: false },
  "hr.expense_batch_downloaded": { category: "EXPORT", label: "Downloaded a payment list", subjectFrom: "workspace", sensitive: false },
  // Programme phase 5 (D10, D16, D20). A letter is recorded when its pay was shown, and at every download.
  "hr.joining_details_viewed": { category: "VIEW", label: "Opened what a joiner filled in", subjectFrom: "documentOwner", sensitive: false },
  "hr.background_check_viewed": { category: "VIEW", label: "Opened a background check", subjectFrom: "documentOwner", sensitive: false },
  "hr.letter_viewed": { category: "VIEW", label: "Opened a letter with pay", subjectFrom: "documentOwner", sensitive: false },
  "hr.letter_downloaded": { category: "DOCUMENT", label: "Downloaded a letter", subjectFrom: "documentOwner", sensitive: false },
  "hr.assets_exported": { category: "EXPORT", label: "Downloaded the equipment list", subjectFrom: "workspace", sensitive: false },
  // Programme phase 8 D17. A reveal of a waiting change writes hr.pay_viewed too.
  "hr.pay_viewed": { category: "VIEW", label: "Opened a pay record", subjectFrom: "subjectUserId", sensitive: true, holds: "PAY" },
  "hr.pay_review_viewed": { category: "VIEW", label: "Opened the lines of a pay review", subjectFrom: "workspace", sensitive: true, holds: "PAY" },
  "hr.pay_review_exported": { category: "EXPORT", label: "Downloaded a pay review", subjectFrom: "workspace", sensitive: true, holds: "PAY" },
  // Salary and tax.
  "hr.salary_year_data_viewed": { category: "VIEW", label: "Opened somebody's salary figures of a tax year", subjectFrom: "subjectUserId", sensitive: true, holds: "PAY" },
  "hr.salary_result_viewed": { category: "VIEW", label: "Opened somebody's salary", subjectFrom: "subjectUserId", sensitive: true, holds: "PAY" },
  "hr.salary_compared": { category: "PAYROLL", label: "Compared a month with the provider's file", subjectFrom: "workspace", sensitive: true, holds: "PAY" },
  "hr.salary_list_viewed": { category: "VIEW", label: "Opened a list of salaries", subjectFrom: "subjectUserId", sensitive: true, holds: "PAY" },
  "hr.salary_declaration_viewed": { category: "VIEW", label: "Opened somebody's tax declaration", subjectFrom: "subjectUserId", sensitive: true, holds: "PAY" },
  "hr.salary_proof_opened": { category: "DOCUMENT", label: "Opened the proof of a tax claim", subjectFrom: "subjectUserId", sensitive: true, holds: "PAY" },
  "hr.salary_payslip_downloaded": { category: "DOCUMENT", label: "Downloaded somebody's payslip", subjectFrom: "subjectUserId", sensitive: true, holds: "PAY" },
  "hr.salary_file_made": { category: "PAYROLL", label: "Made a file of an approved salary month", subjectFrom: "workspace", sensitive: true, holds: "PAY" },
  "hr.salary_file_numbers": { category: "PAYROLL", label: "Made a salary file with whole bank or identity numbers", subjectFrom: "workspace", sensitive: true, holds: "BANK_PAN" },
  "hr.payroll_pay_exported": { category: "PAYROLL", label: "Downloaded a payroll file with pay", subjectFrom: "workspace", sensitive: true, holds: "PAY" },
  // Benefits.
  "hr.benefits_viewed": { category: "VIEW", label: "Opened somebody's benefits", subjectFrom: "subjectUserId", sensitive: true, holds: "BENEFITS" },
  "hr.benefits_card_opened": { category: "DOCUMENT", label: "Opened an insurance card", subjectFrom: "subjectUserId", sensitive: true, holds: "BENEFITS" },
  "hr.benefits_insurer_previewed": { category: "VIEW", label: "Looked at an insurer file", subjectFrom: "workspace", sensitive: true, holds: "BENEFITS" },
  "hr.benefits_insurer_downloaded": { category: "EXPORT", label: "Downloaded an insurer file", subjectFrom: "workspace", sensitive: true, holds: "BENEFITS" },
  "hr.payroll_benefits_exported": { category: "PAYROLL", label: "Downloaded a payroll file with benefit amounts", subjectFrom: "workspace", sensitive: true, holds: "BENEFITS" },
  // Programme phase 9 D14.
  "hr.report_downloaded": { category: "EXPORT", label: "Downloaded an HR report", subjectFrom: "workspace", sensitive: false },
  "hr.report_opened": { category: "VIEW", label: "Opened a sensitive HR report", subjectFrom: "workspace", sensitive: false },
  // Gap fix A5 (services/hr-access-report/access-log-retention.ts).
  "hr.access_log_pruned": { category: "LOG", label: "Removed rows past the keep period", subjectFrom: "none", sensitive: false }
};

/** The actions whose subject may be a candidate record (metadata.preJoinerId). */
export const HR_ACCESS_LOG_CANDIDATE_ACTIONS: readonly HrAccessLogAction[] = ["hr.document_viewed", "hr.pre_joiner_viewed", "hr.data_exported", "hr.joining_details_viewed", "hr.background_check_viewed", "hr.letter_viewed", "hr.letter_downloaded"];

/** The registry entry, or null for any action outside the D2 allowlist. */
export function accessLogActionOf(action: string): HrAccessLogActionInfo | null {
  return Object.hasOwn(REGISTRY, action) ? REGISTRY[action as HrAccessLogAction] : null;
}

/** The allowlisted actions of one category (all of them when none is given). A category only ever narrows the list. */
export function accessLogActionsIn(category?: HrAccessLogCategory): HrAccessLogAction[] {
  return HR_ACCESS_LOG_ACTIONS.filter((action) => !category || REGISTRY[action].category === category);
}

/** Every category has at least one action (pinned by the tests; the Kind filter never offers an empty option). */
export const HR_ACCESS_LOG_CATEGORY_ACTIONS: Record<HrAccessLogCategory, HrAccessLogAction[]> = Object.fromEntries(
  HR_ACCESS_LOG_CATEGORIES.map((c) => [c, accessLogActionsIn(c)])
) as Record<HrAccessLogCategory, HrAccessLogAction[]>;

// ---------------------------------------------------------------------------------------------
// Closed reads of metadata.
// ---------------------------------------------------------------------------------------------

export type AuditMetadata = Record<string, unknown> | null | undefined;

const MONTH_SHAPE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY_SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ID_SHAPE = /^[A-Za-z0-9_-]{1,191}$/;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** data-transfer.service.ts TRANSFER_DATASETS, as words. An unknown dataset has no detail. */
const TRANSFER_DATASET_LABELS: Record<string, string> = {
  policy: "Leave policy",
  holidays: "Holidays",
  "leave-balances": "Leave balances",
  "leave-records": "Leave records",
  wfh: "Work from home",
  "optional-holidays": "Optional holidays",
  attendance: "Attendance"
};

const textOf = (meta: AuditMetadata, key: string): string | null => {
  const value = meta?.[key];
  return typeof value === "string" ? value : null;
};
const countOf = (meta: AuditMetadata, key: string): number | null => {
  const value = meta?.[key];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
};
const inList = <T extends string>(list: readonly T[], value: string | null): T | null => (value !== null && (list as readonly string[]).includes(value) ? (value as T) : null);

/** A person id from metadata (the shape every id column has), else null. Used for lookups and links, never shown. */
export function metaPersonId(meta: AuditMetadata, key: "subjectUserId" | "preJoinerId" | "documentId"): string | null {
  const value = textOf(meta, key);
  return value !== null && ID_SHAPE.test(value) ? value : null;
}

/** The workspace file's people count, when the row has one. */
export const metaRows = (meta: AuditMetadata): number | null => countOf(meta, "rows");

/** "2026-11" → "November 2026"; anything else null. */
function monthLabel(value: string | null): string | null {
  const m = value === null ? null : MONTH_SHAPE.exec(value);
  return m ? `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}` : null;
}

/** "2026-12-01" → "1 Dec 2026" (a calendar day: no zone); anything else null. */
export function hrAccessLogDayLabel(value: string | null): string | null {
  const m = value === null ? null : DAY_SHAPE.exec(value);
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${day} ${SHORT_MONTHS[month - 1]} ${m[1]}`;
}

const joined = (parts: Array<string | null | undefined>): string | null => {
  const kept = parts.filter((p): p is string => typeof p === "string" && p.length > 0);
  return kept.length > 0 ? kept.join(" · ") : null;
};

function fieldLabel(meta: AuditMetadata): string | null {
  const field = inList<HrProfileSensitiveField>(hrProfileSensitiveFields, textOf(meta, "field"));
  return field ? HR_PROFILE_FIELD_LABELS[field] : null;
}

/** The file's provider format, or the attendance register (written with `file: "register"` and no profile). */
function payrollFileLabel(meta: AuditMetadata): string | null {
  if (textOf(meta, "file") === "register") return "Attendance register";
  const profile = inList<HrPayrollProfile>(hrPayrollProfiles, textOf(meta, "profile"));
  return profile ? HR_PAYROLL_PROFILE_LABELS[profile] : null;
}

const SALARY_LISTS: Record<string, string> = { RUN_PEOPLE: "People of a salary run", LOAN: "Loans", RECOVERY: "Recoveries", ONE_OFF: "Payments made once", CORRECTIONS: "Corrections", SETUP: "Salary set-up", SETUP_PEOPLE: "People in the salary set-up", TAX_DECLARATIONS: "Tax declarations", SETTLEMENTS: "Final settlements", BONUS: "Statutory bonus", YEAR_DATA: "Figures for the year's certificates" };
/** "2027-04" as "Tax year 2027-28". */
const taxYearLabel = (year: string | null): string | null => (year !== null && /^\d{4}-04$/.test(year) ? `Tax year ${year.slice(0, 4)}-${String(Number(year.slice(0, 4)) + 1).slice(2)}` : null);
const SALARY_FILES: Record<string, string> = HR_SALARY_FILE_LABELS;
const salaryFileDetail = (meta: AuditMetadata): string | null => joined([SALARY_FILES[textOf(meta, "file") ?? ""] ?? null, monthLabel(textOf(meta, "month"))]);
const salaryListDetail = (meta: AuditMetadata): string | null => joined([SALARY_LISTS[textOf(meta, "list") ?? ""] ?? null, monthLabel(textOf(meta, "month"))]);

function payrollDetail(meta: AuditMetadata, withCorrections: boolean): string | null {
  const version = countOf(meta, "version");
  return joined([
    monthLabel(textOf(meta, "month")),
    payrollFileLabel(meta),
    version !== null && version > 0 ? `version ${version}` : null,
    withCorrections && meta?.corrections === true ? "corrections" : null
  ]);
}

function rangeDetail(meta: AuditMetadata): string | null {
  const from = hrAccessLogDayLabel(textOf(meta, "from"));
  const to = hrAccessLogDayLabel(textOf(meta, "to"));
  return from && to ? `${from} to ${to}` : null;
}

const EDITION_LABELS: Record<string, string> = { self: "Their own copy", hr: "HR copy", candidate: "Candidate copy" };

function changeDetail(meta: AuditMetadata): string | null {
  const kind = inList<HrChangeKind>(hrChangeKinds, textOf(meta, "kind"));
  if (!kind) return null;
  // Only a profile change's field is a field; another kind's `field` is a document id, a month or a day, never shown.
  return joined([HR_CHANGE_KIND_LABELS[kind], kind === "PROFILE_SENSITIVE" ? fieldLabel(meta) : null]);
}

function exportDetail(meta: AuditMetadata): string | null {
  const edition = textOf(meta, "edition");
  const format = inList(["json", "pdf"] as const, textOf(meta, "format"));
  return joined([edition !== null && Object.hasOwn(EDITION_LABELS, edition) ? EDITION_LABELS[edition] : null, format?.toUpperCase()]);
}

function transferDetail(meta: AuditMetadata): string | null {
  const dataset = textOf(meta, "dataset");
  return dataset !== null && Object.hasOwn(TRANSFER_DATASET_LABELS, dataset) ? TRANSFER_DATASET_LABELS[dataset] : null;
}

/** Gap fix A2: an exit open that showed the exit interview's answers says so (metadata.interview === true only). */
const exitViewDetail = (meta: AuditMetadata): string | null => (meta?.interview === true ? "Including the exit interview" : null);

/** Gap fix A5: "Older than 16 Dec 2019 · 120 rows". */
function pruneDetail(meta: AuditMetadata): string | null {
  const before = hrAccessLogDayLabel(textOf(meta, "to"));
  const rows = countOf(meta, "rows");
  const rowsText = rows === 1 ? "1 row" : `${rows} rows`;
  return joined([before ? `Older than ${before}` : null, rows === null ? null : rowsText]);
}

function logExportDetail(meta: AuditMetadata): string | null {
  const rows = countOf(meta, "rows");
  const rowsText = rows === 1 ? "1 row" : `${rows} rows`;
  return joined([rangeDetail(meta), rows === null ? null : rowsText]);
}

/** Programme phase 9: "Headcount · 12 rows". */
function reportDetail(meta: AuditMetadata): string | null {
  const report = textOf(meta, "report");
  const key = inList<HrReportKey>(hrReportKeys, report);
  const rows = countOf(meta, "rows");
  const rowsText = rows === 1 ? "1 row" : `${rows} rows`;
  const name = report === "DASHBOARD" ? "HR dashboard" : null;
  return joined([key ? HR_REPORTS[key].label : name, rows === null ? null : rowsText]);
}
const codeDetail = (meta: AuditMetadata) => textOf(meta, "code");
const PERFORMANCE_FILES: Partial<Record<string, string>> = { progress: "Progress", ratings: "Ratings" };

/** One builder per action; tsc refuses an action without one. */
const DETAIL_BUILDERS: Record<HrAccessLogAction, (meta: AuditMetadata, documentTypeName: string | null) => string | null> = {
  "hr.profile_revealed": fieldLabel,
  "hr.change_revealed": changeDetail,
  "hr.document_viewed": (_meta, documentTypeName) => documentTypeName ?? "Deleted document",
  "hr.data_exported": exportDetail,
  "hr.transfer_exported": transferDetail,
  "hr.payroll_exported": (meta) => payrollDetail(meta, true),
  "hr.payroll_sensitive_exported": (meta) => payrollDetail(meta, false),
  "hr.payroll_fnf_exported": (meta) => monthLabel(textOf(meta, "month")),
  "hr.access_log_viewed": rangeDetail,
  "hr.access_log_exported": logExportDetail,
  "hr.profile_viewed": () => null,
  "hr.pre_joiner_viewed": () => null,
  "hr.exit_viewed": exitViewDetail,
  "hr.performance_review_viewed": () => null,
  "hr.performance_exported": (meta) => PERFORMANCE_FILES[textOf(meta, "kind") ?? ""] ?? null,
  "hr.case_file_opened": codeDetail,
  "hr.expense_receipt_opened": codeDetail,
  "hr.expense_batch_downloaded": codeDetail,
  "hr.joining_details_viewed": () => null,
  "hr.background_check_viewed": () => null,
  "hr.letter_viewed": codeDetail,
  "hr.letter_downloaded": codeDetail,
  "hr.assets_exported": () => null,
  "hr.pay_viewed": () => null,
  "hr.pay_review_viewed": () => null,
  "hr.pay_review_exported": () => null,
  "hr.salary_year_data_viewed": (meta) => taxYearLabel(textOf(meta, "year")),
  "hr.salary_result_viewed": (meta) => monthLabel(textOf(meta, "month")),
  "hr.salary_compared": (meta) => monthLabel(textOf(meta, "month")),
  "hr.salary_list_viewed": (meta) => salaryListDetail(meta),
  "hr.salary_declaration_viewed": (meta) => taxYearLabel(textOf(meta, "year")),
  "hr.salary_proof_opened": (meta) => taxYearLabel(textOf(meta, "year")),
  "hr.salary_payslip_downloaded": (meta) => monthLabel(textOf(meta, "month")),
  "hr.salary_file_made": (meta) => salaryFileDetail(meta),
  "hr.salary_file_numbers": (meta) => salaryFileDetail(meta),
  "hr.payroll_pay_exported": (meta) => payrollDetail(meta, false),
  "hr.benefits_viewed": () => null,
  "hr.benefits_card_opened": () => null,
  "hr.benefits_insurer_previewed": (meta) => monthLabel(textOf(meta, "month")),
  "hr.benefits_insurer_downloaded": (meta) => monthLabel(textOf(meta, "month")),
  "hr.payroll_benefits_exported": (meta) => payrollDetail(meta, false),
  "hr.report_downloaded": reportDetail,
  "hr.report_opened": reportDetail,
  "hr.access_log_pruned": pruneDetail
};

/**
 * D3: the detail of one row, from fixed label maps only. `documentTypeName` is the opened document's type name (null when the
 * document is gone: "Deleted document"); it is the only text not built here, and it is HR's own configuration, never a value.
 */
export function accessLogDetailOf(action: HrAccessLogAction, meta: AuditMetadata, documentTypeName: string | null = null): string | null {
  return DETAIL_BUILDERS[action](meta, documentTypeName);
}
