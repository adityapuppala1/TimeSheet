/**
 * HRMS phase 8: the data access log contract (spec section 7, phase 8 item 1, "the PII access report"; plan 8 D1-D7).
 *
 * WHAT IT IS: a read over AuditLog, restricted to a fixed list of personal-data access actions (who revealed a masked
 * field, opened an HR document, or downloaded HR, transfer or payroll data, and who looked at this log). Only a caller
 * holding hr:config AND hr:view reads it (D1: HR_ADMIN and SUPER_ADMIN in practice).
 *
 * WHAT A ROW NEVER CARRIES (D3): a field value, a free text, or an id that is shown. `key` is an opaque React key and
 * `subject.userId` / `actor.userId` exist only to build a link; neither is ever displayed. `detail` is built on the
 * server from closed label maps (a field label, a document type's name, an edition, a month), never from raw metadata.
 *
 * Every refusal message here is FIXED text that never quotes the input. The strict-object helper comes from
 * ./hrms-documents.js (a sibling module; index.ts re-exports all of them).
 */
import { z } from "zod";
import { hrStrictObject } from "./hrms-documents.js";

// ---------------------------------------------------------------------------------------------
// Categories, limits and copy.
// ---------------------------------------------------------------------------------------------

export const HR_ACCESS_LOG_CATEGORIES = ["REVEAL", "VIEW", "DOCUMENT", "EXPORT", "PAYROLL", "LOG"] as const;
export type HrAccessLogCategory = (typeof HR_ACCESS_LOG_CATEGORIES)[number];
/** D10: the Kind filter's options (after "All kinds"). */
export const HR_ACCESS_LOG_CATEGORY_LABELS: Record<HrAccessLogCategory, string> = {
  REVEAL: "Revealed fields",
  /** Gap fix A2: opening a person's HR page, a candidate's details or an exit record (one row per viewer, record and hour). */
  VIEW: "Opened records",
  DOCUMENT: "Opened documents",
  EXPORT: "Downloads and exports",
  PAYROLL: "Payroll files",
  LOG: "This log"
};

/** D3: rows where the actor is the subject are left out unless the caller asks for them. */
export const HR_ACCESS_LOG_OWN_MODES = ["exclude", "include"] as const;
export type HrAccessLogOwnMode = (typeof HR_ACCESS_LOG_OWN_MODES)[number];

/** D4: rows per page, newest first. */
export const HR_ACCESS_LOG_PAGE_SIZE = 50;
/** D4: the default range, in days ending today (server zone), both ends included. */
export const HR_ACCESS_LOG_DEFAULT_DAYS = 30;
/** D4: the longest range, in days, both ends included. */
export const HR_ACCESS_LOG_MAX_RANGE_DAYS = 366;
/** D6: the CSV's row cap. */
export const HR_ACCESS_LOG_EXPORT_MAX_ROWS = 10_000;
/** D6: CSV downloads one person may make per hour, per workspace (shared by every API replica since gap fix A3). */
export const HR_ACCESS_LOG_EXPORTS_PER_HOUR = 10;

export const HR_ACCESS_LOG_RANGE_MESSAGE = "Choose dates no more than a year apart, with the start date first.";
export const HR_ACCESS_LOG_CURSOR_MESSAGE = "This page link has expired. Start again from the first page.";
export const HR_ACCESS_LOG_TOO_MANY_MESSAGE = "More than 10,000 rows match. Narrow the dates or the filters.";
export const HR_ACCESS_LOG_EXPORT_LIMIT_MESSAGE = "Too many downloads of the data access log. Try again in an hour.";
export const HR_ACCESS_LOG_FILTER_MESSAGE = "Choose the filters again.";
/** Gap fix A4: the page's note. Rows about the caller's own data are hidden from the caller (never from other admins). */
export const HR_ACCESS_LOG_OWN_ROWS_NOTE = "Rows about your own personal data are hidden from you. Other HR admins, if there are any, can see them.";

/** Gap fix A2: one "opened" row per viewer, record and hour, so the log does not flood. */
export const HR_ACCESS_LOG_VIEW_DEDUPE_MS = 60 * 60_000;

/** Gap fix A5: HrmsSettings.accessLogRetentionYears, the years a data access log row is kept (1-50, default 7). */
export const HR_ACCESS_LOG_RETENTION_DEFAULT_YEARS = 7;
export const HR_ACCESS_LOG_RETENTION_MIN_YEARS = 1;
export const HR_ACCESS_LOG_RETENTION_MAX_YEARS = 50;
export const HR_ACCESS_LOG_RETENTION_MESSAGE = "Keep data access log rows for 1 to 50 years.";
export const hrAccessLogRetentionYearsSchema = z
  .number(HR_ACCESS_LOG_RETENTION_MESSAGE)
  .int(HR_ACCESS_LOG_RETENTION_MESSAGE)
  .min(HR_ACCESS_LOG_RETENTION_MIN_YEARS, HR_ACCESS_LOG_RETENTION_MESSAGE)
  .max(HR_ACCESS_LOG_RETENTION_MAX_YEARS, HR_ACCESS_LOG_RETENTION_MESSAGE);

// ---------------------------------------------------------------------------------------------
// The query (D4). Strict; no z.coerce; a blank value reads as absent (a cleared filter).
// ---------------------------------------------------------------------------------------------

const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
/** A person id as the API stores it: a uuid in VARCHAR(191), ASCII letters, digits, "-" and "_". */
const ID_SHAPE = /^[A-Za-z0-9_-]{1,191}$/;
/** The opaque cursor: base64url, bounded. */
const CURSOR_SHAPE = /^[A-Za-z0-9_-]{1,400}$/;

/** A real calendar day in YYYY-MM-DD, from 1900 to 2100. */
export function isHrAccessLogDay(s: unknown): s is string {
  if (typeof s !== "string" || !DAY_SHAPE.test(s) || s < "1900-01-01" || s > "2100-12-31") return false;
  const [y, m, d] = s.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

const blankIsAbsent = (value: unknown) => (value === "" ? undefined : value);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blankIsAbsent, schema.optional());

const day = z.string(HR_ACCESS_LOG_RANGE_MESSAGE).refine(isHrAccessLogDay, HR_ACCESS_LOG_RANGE_MESSAGE);
const personId = z.string(HR_ACCESS_LOG_FILTER_MESSAGE).regex(ID_SHAPE, HR_ACCESS_LOG_FILTER_MESSAGE);
const category = z.enum(HR_ACCESS_LOG_CATEGORIES, HR_ACCESS_LOG_FILTER_MESSAGE);
const own = z.preprocess(blankIsAbsent, z.enum(HR_ACCESS_LOG_OWN_MODES, HR_ACCESS_LOG_FILTER_MESSAGE).default("exclude"));
const cursor = z.string(HR_ACCESS_LOG_CURSOR_MESSAGE).regex(CURSOR_SHAPE, HR_ACCESS_LOG_CURSOR_MESSAGE);

const filterShape = {
  from: optional(day),
  to: optional(day),
  actorId: optional(personId),
  subjectUserId: optional(personId),
  category: optional(category),
  own
};

/** GET /api/hr/access-report. */
export const hrAccessLogQuerySchema = hrStrictObject({ ...filterShape, cursor: optional(cursor) });
export type HrAccessLogQuery = z.infer<typeof hrAccessLogQuerySchema>;

/** GET /api/hr/access-report/export.csv: the same filters, no cursor (a cursor is an unknown key here). */
export const hrAccessLogExportQuerySchema = hrStrictObject(filterShape);
export type HrAccessLogExportQuery = z.infer<typeof hrAccessLogExportQuerySchema>;

// ---------------------------------------------------------------------------------------------
// The views (D3).
// ---------------------------------------------------------------------------------------------

export type HrAccessLogSubject =
  /** A person. `userId` is for the link only, never shown; "Deleted user" (linkable false) when the account is gone. */
  | { kind: "person"; userId: string; name: string; linkable: boolean }
  /** A pre-joiner: "Candidate: <name>", or "Former candidate" once erased. */
  | { kind: "candidate"; name: string }
  /** A workspace-wide file: "Whole workspace · <rows> people" (rows null when the audit row did not count them). */
  | { kind: "workspace"; rows: number | null }
  /** This log's own rows. */
  | { kind: "none" };

export type HrAccessLogHolds = "BANK_PAN" | "PAY" | "BENEFITS";
export const HR_ACCESS_LOG_HOLDS_LABELS: Record<HrAccessLogHolds, string> = { BANK_PAN: "Bank and PAN", PAY: "Pay", BENEFITS: "Family and nominees" };

export interface HrAccessLogRow {
  /** Opaque row key for React, never shown. */
  key: string;
  /** ISO 8601 instant. The page shows it in the viewer's zone ("d MMM yyyy, HH:mm"); the CSV in UTC. */
  at: string;
  /** "Deleted user" when the account is gone; a non-person actor's label (e.g. "email-intake"). */
  actor: { userId: string | null; name: string };
  category: HrAccessLogCategory;
  /** The past-tense label (D2), e.g. "Revealed a profile field". */
  label: string;
  subject: HrAccessLogSubject;
  /** A field label, a document type's name, an edition, a month or a date range; never a value. */
  detail: string | null;
  /** Pay, bank or PAN was shown or given out. `holds` says which. */
  sensitive: boolean;
  /** The badge of the page (text, not colour alone): HR_ACCESS_LOG_HOLDS_LABELS. null without one. */
  holds: HrAccessLogHolds | null;
  /** The actor is the subject ("their own data"); such rows appear only with own=include. */
  ownData: boolean;
  /** The recorded IP address, or null ("Not recorded"). */
  ip: string | null;
  /** Gap fix A1: the browser and system decoded on the server from the recorded user agent ("Chrome on Windows 10/11",
   *  "Unknown device"), or null when none was recorded ("Not recorded"). Never the raw user agent. */
  device: string | null;
}

export interface HrAccessLogPage {
  rows: HrAccessLogRow[];
  /** Pass back as `cursor` for the next page; null on the last page. A page may hold fewer than 50 rows and still have a
   *  next cursor (own=exclude scans in bounded batches). */
  nextCursor: string | null;
  /** The range actually applied (YYYY-MM-DD, server zone, both ends included): the defaults when none was sent. */
  from: string;
  to: string;
}
