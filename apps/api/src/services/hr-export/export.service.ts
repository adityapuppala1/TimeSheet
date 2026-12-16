/**
 * HRMS phase 6: Download my data (spec section 7 (3); plan 6 D12, with D1, D5, D13, D14, D15).
 *
 * ONE BUILDER, TWO EDITIONS, TWO FORMATS. buildHrSubjectExport(subject, edition, viewer) returns one HrSubjectExport (shared
 * type): ordered sections of flat rows. JSON is that object; the PDF (export-pdf.ts) renders the same object, section by
 * section in the same order, so the two never drift. Every row's keys come from the SUBJECT INVENTORY
 * (hr-retention/subject-inventory.ts): the model's exportSelf / exportHr columns, each under hrExportKeyOf(column) (an id
 * column is written as what it names: "makerId" -> "maker", a person's name; "typeId" -> "type", the document type's name),
 * plus the few DERIVED keys each section declares (HR_EXPORT_SECTIONS: the account basics, the decrypted resignation reason,
 * the interview answers, the probation status, the history's actor). hr-export.test.ts fails when a row carries anything else.
 *
 * THE SELF EDITION (GET /api/hr/exports/me): any signed-in human, no module gate (D1: the right of access outlives a switch-off
 * or a downgrade). It holds the account, the HR profile, documents (never the bytes), policy acceptances, checklists where they
 * are the subject (never the notes), the HR requests they may see (never a reason, never a hidden kind: D5), their exits as D5
 * shows them (their own resignation reason; never the interview, rehireEligible or the F&F detail), probation status and days,
 * their linked pre-joiner record, and their HR history (subject-audit.ts: joined through HrPreJoiner.userId, minus every row
 * D5 hides from them; the actor is "You" or "HR team", never a name).
 * EXCLUDED, ON PURPOSE: probation reviews (plan 5 D4: the subject never sees them in TimeSphere), the exit interview, checklist
 * notes, HR request reasons and decision notes, and every request kind but PROFILE_SENSITIVE (HR_EXPORT_SELF_REQUEST_KINDS, an
 * allow-list, so a hidden kind (HR_SUBJECT_HIDDEN_KINDS) or a later one never shows).
 *
 * THE HR EDITION (GET /api/hr/exports/people/:userId): hr:view AND hr:manage, never about yourself (403 HR_EXPORT_USE_SELF). What
 * HR hands over on an access request, after reading it ("Prepared by HR ... Read it before handing it over."). It adds the
 * probation reviews (rating, recommendation, both texts, reviewer: plan 5 D4's "Download my data includes the person's reviews"
 * is met HERE, with a human check for third-party content), the exit interview, checklist notes, request reasons and decision
 * notes, and actor names. Restricted-type documents only with hr:documents:sensitive; otherwise a count line.
 *
 * TWO DELIBERATE DEVIATIONS (decisions, not slips; D12):
 *   1. MASKED ALWAYS, in both editions, whatever the requester holds (section 7 said "masked unless the requester passes a fresh
 *      reveal check"): PAN, UAN and the bank account as "XXXX" + their last 4, Aadhaar, the legal name and the date of birth as
 *      the in-app masks (profile-fields.ts#maskSensitive), the IFSC, bank name and account holder as "XXXX". A file with a full
 *      PAN in a Downloads folder is a bigger risk than one click per field; the audited in-app reveal stays the way to see one.
 *   2. Reviews only in the HR edition (see above).
 *
 * PAYROLL DAYS (plan 7 D14): both editions carry "Payroll days", the person's own row from every payroll SNAPSHOT held
 * (hr-payroll/payroll-self.ts#payrollDaysOf: snapshot figures, never live ones, never another person's row, never a lock note
 * or a send-back reason; no module gate, as above). Older versions and re-opened months are personal data still held, so they
 * are listed too, each row's "Version status" saying Current, Superseded version or Re-opened (final review SF2). The HR edition adds "Payroll versions" (every snapshot version
 * of those months: the version, the day it was locked and who locked it). The snapshots are not an HR inventory model (they
 * are wage records, kept and never anonymised: hr-retention/subject-inventory.ts), so both sections are DERIVED keys only.
 * In the HR edition both need hr:payroll on top of hr:view and hr:manage (plan 7 D13: hr:view alone sees no payroll
 * figure); without it each is an empty section with a note line, as restricted documents are.
 *
 * EVERY EXPORT IS AUDITED hr.data_exported { subjectUserId, edition, format } (an export is a PII access, for phase 8's access
 * report): ids and codes only. Plain reads, no locks (D14). Nothing AI, search or analytics imports this folder (D15).
 */
import type { HrChangeKind, Prisma } from "@prisma/client";
import {
  HR_CHANGE_KIND_LABELS,
  HR_CHECKLIST_KIND_LABELS,
  HR_CHECKLIST_OWNER_LABELS,
  HR_DOCUMENT_STATUS_LABELS,
  HR_EXIT_FNF_STATUS_LABELS,
  HR_EXIT_INTERVIEW_REASON_LABELS,
  HR_EXIT_STATUS_LABELS,
  HR_EXIT_TYPE_LABELS,
  HR_EXIT_WOULD_RETURN_LABELS,
  HR_PRE_JOINER_STATUS_LABELS,
  HR_PAYROLL_PERSON_STATUS_LABELS,
  HR_PRE_JOINER_WITHDRAW_REASON_LABELS,
  HR_PROBATION_RATING_LABELS,
  HR_PROBATION_RECOMMENDATION_LABELS,
  hrExportFormats,
  isRestrictedHrDocumentType,
  permissions,
  type HrDocumentCategory,
  type HrExitInterviewAnswers,
  type HrExportEdition,
  type HrExportFormat,
  type HrExportSection,
  type HrSubjectExport
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { audit } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrChangeVisibilityWhere } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { readExitSealed, hrExitToday } from "../hr-offboarding/exit-views.js";
import { maskSensitive } from "../hr-profile/profile-fields.js";
import { payrollDaysOf, payrollVersionHistory, type HrPayrollHeldMonth, type HrPayrollHeldVersion } from "../hr-payroll/payroll-self.js";
import { HR_SUBJECT_INVENTORY } from "../hr-retention/subject-inventory.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { renderHrExportPdf } from "./export-pdf.js";
import {
  HR_EXPORT_HISTORY_MAX,
  hrPersonHistoryWhere,
  hrSelfHistoryWhere,
  loadHrOwnAuditRefs,
  readHrSubjectHistory,
  type HrHistoryRow,
  type HrSubjectAuditScope
} from "./subject-audit.js";

type Cell = string | number | boolean | null;
type Row = Record<string, unknown>;
type ExportRow = Record<string, Cell>;

/* ------------------------------------------------------------------ *
 * The sections (one list: the JSON order and the PDF order)
 * ------------------------------------------------------------------ */

export interface HrExportSectionDef {
  key: string;
  title: string;
  /** The inventory model the rows come from, or null for a section of derived keys only. */
  model: string | null;
  /** Only in the HR edition. */
  hrOnly?: boolean;
  /** Keys that are not inventory columns, per edition, in this order after the inventory columns. */
  derived?: Partial<Record<HrExportEdition, readonly string[]>>;
}

const ACCOUNT_KEYS = ["name", "workEmail", "employeeCode", "designation", "department", "joinDate", "lastWorkingDate", "manager"] as const;
/** Plan 7 D14: one locked month of the person's own figures (payroll-self.ts), and one snapshot version (HR edition). */
const PAYROLL_KEYS = [
  "month",
  "version",
  "versionStatus",
  "lockedOn",
  "status",
  "calendarDays",
  "workingDays",
  "paidDays",
  "lopDays",
  "leave",
  "halfDays",
  "wfhDays",
  "lateMarks",
  "overtimeHours"
] as const;
const PAYROLL_VERSION_KEYS = ["month", "version", "lockedOn", "lockedBy"] as const;
const INTERVIEW_KEYS = ["interviewMainReason", "interviewWentWell", "interviewImprove", "interviewManagerSupport", "interviewWouldReturn"] as const;

export const HR_EXPORT_SECTIONS: readonly HrExportSectionDef[] = Object.freeze([
  { key: "about", title: "About this file", model: null },
  { key: "account", title: "Account", model: "User", derived: { self: ACCOUNT_KEYS, hr: ACCOUNT_KEYS } },
  { key: "profile", title: "HR profile", model: "EmployeeProfile" },
  { key: "documents", title: "Documents", model: "HrDocument" },
  { key: "policies", title: "Policy acceptances", model: "HrPolicyAcknowledgement" },
  { key: "checklists", title: "Checklists", model: "HrChecklistRun" },
  { key: "checklistTasks", title: "Checklist tasks", model: "HrChecklistTask", derived: { self: ["checklist"], hr: ["checklist"] } },
  { key: "requests", title: "HR requests", model: "HrChangeRequest" },
  { key: "exits", title: "Exit", model: "HrExit", derived: { self: ["reason"], hr: ["reason", ...INTERVIEW_KEYS] } },
  { key: "probation", title: "Probation", model: null, derived: { self: ["status", "endDate", "confirmedOn"], hr: ["status", "endDate", "confirmedOn"] } },
  { key: "probationReviews", title: "Probation reviews", model: "HrProbationReview", hrOnly: true },
  { key: "preJoiner", title: "Before joining", model: "HrPreJoiner" },
  { key: "payroll", title: "Payroll days", model: null, derived: { self: PAYROLL_KEYS, hr: PAYROLL_KEYS } },
  { key: "payrollVersions", title: "Payroll versions", model: null, hrOnly: true, derived: { hr: PAYROLL_VERSION_KEYS } },
  { key: "history", title: "HR history", model: "AuditLog", derived: { self: ["actor"] } }
]);

/** An id column is written as what it names: "makerId" -> "maker", "typeId" -> "type", "actorId" -> "actor". */
export function hrExportKeyOf(column: string): string {
  return column.endsWith("Id") ? column.slice(0, -2) : column;
}

/** The inventory columns a model's rows carry in an edition. */
export function hrExportColumns(model: string, edition: HrExportEdition): string[] {
  return HR_SUBJECT_INVENTORY.filter((c) => c.model === model && (edition === "self" ? c.exportSelf : c.exportHr)).map((c) => c.column);
}

/** Every key a row of this section carries in this edition, in order. */
export function hrExportRowKeys(def: HrExportSectionDef, edition: HrExportEdition): string[] {
  const columns = def.model ? hrExportColumns(def.model, edition).map(hrExportKeyOf) : [];
  return [...columns, ...(def.derived?.[edition] ?? [])];
}

/* ------------------------------------------------------------------ *
 * Values
 * ------------------------------------------------------------------ */

const PERSON_COLUMNS = new Set([
  "makerId",
  "checkerId",
  "startedById",
  "cancelledById",
  "assigneeId",
  "doneById",
  "managerId",
  "submittedById",
  "recordedById",
  "managerAcceptedById",
  "acceptedById",
  "withdrawnById",
  "interviewById",
  "fnfHandedOffById",
  "fnfSignedOffById",
  "reviewerId",
  "actorId"
]);

const MIDNIGHT = "T00:00:00.000Z";
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
/** A @db.Date column (UTC midnight) as YYYY-MM-DD; a timestamp as its ISO string. */
const timeCell = (d: Date) => (d.toISOString().endsWith(MIDNIGHT) ? dayKey(d) : d.toISOString());
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);

/** A JSON value (an address, the emergency contacts) as one readable line. */
function jsonText(v: unknown): string {
  if (Array.isArray(v)) return v.map(jsonText).filter((s) => s !== "").join("; ");
  if (isObject(v)) return Object.values(v).filter((x) => x !== null && x !== undefined && x !== "").map(jsonText).join(", ");
  return v === null || v === undefined ? "" : String(v);
}

function plainCell(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return timeCell(v);
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  const text = jsonText(v);
  return text === "" ? null : text;
}

const last4 = (v: unknown) => (typeof v === "string" && v !== "" ? `XXXX${v}` : null);
const hidden = (v: unknown) => (typeof v === "string" && v !== "" ? "XXXX" : null);
const sensitive = (field: "legalName" | "aadhaarLast4") => (v: unknown) => (typeof v === "string" && v !== "" ? maskSensitive(field, v) : null);

/** D12: masked always, in both editions (see the header). */
const MASKS: Record<string, (v: unknown) => Cell> = {
  "User.dateOfBirth": (v) => (v instanceof Date ? maskSensitive("dateOfBirth", dayKey(v)) : null),
  "EmployeeProfile.legalName": sensitive("legalName"),
  "EmployeeProfile.aadhaarLast4": sensitive("aadhaarLast4"),
  "EmployeeProfile.panLast4": last4,
  "EmployeeProfile.uanLast4": last4,
  "EmployeeProfile.bankAccountLast4": last4,
  "EmployeeProfile.bankIfsc": hidden,
  "EmployeeProfile.bankName": hidden,
  "EmployeeProfile.accountHolderName": hidden
};

const label =
  (labels: Record<string, string>) =>
  (v: unknown): Cell =>
    v === null || v === undefined ? null : (labels[String(v)] ?? String(v));

/** Codes written as the words the app shows. */
const LABELS: Record<string, (v: unknown) => Cell> = {
  "HrChangeRequest.kind": label(HR_CHANGE_KIND_LABELS),
  "HrDocument.status": label(HR_DOCUMENT_STATUS_LABELS),
  "HrChecklistRun.kind": label(HR_CHECKLIST_KIND_LABELS),
  "HrChecklistTask.ownerRole": label(HR_CHECKLIST_OWNER_LABELS),
  "HrExit.type": label(HR_EXIT_TYPE_LABELS),
  "HrExit.status": label(HR_EXIT_STATUS_LABELS),
  "HrExit.fnfStatus": label(HR_EXIT_FNF_STATUS_LABELS),
  "HrPreJoiner.status": label(HR_PRE_JOINER_STATUS_LABELS),
  "HrPreJoiner.withdrawReason": label(HR_PRE_JOINER_WITHDRAW_REASON_LABELS),
  "HrProbationReview.rating": label(HR_PROBATION_RATING_LABELS),
  "HrProbationReview.recommendation": label(HR_PROBATION_RECOMMENDATION_LABELS)
};

/** What the id columns name: people, document types, policies and versions. */
interface Names {
  people: Map<string, string>;
  types: Map<string, { name: string; sensitive: boolean; category: HrDocumentCategory }>;
  policies: Map<string, string>;
  versions: Map<string, number>;
}

const FORMER_USER = "Former user";
const lower = (id: string) => id.toLowerCase();

function personName(names: Names, id: unknown): Cell {
  if (typeof id !== "string" || id === "") return null;
  return names.people.get(lower(id)) ?? FORMER_USER;
}

function cellOf(model: string, column: string, v: unknown, names: Names): Cell {
  const special = MASKS[`${model}.${column}`] ?? LABELS[`${model}.${column}`];
  if (special) return special(v);
  if (PERSON_COLUMNS.has(column)) return personName(names, v);
  if (column === "typeId") return typeof v === "string" ? (names.types.get(v)?.name ?? null) : null;
  if (column === "policyId") return typeof v === "string" ? (names.policies.get(v) ?? null) : null;
  if (column === "versionId") return typeof v === "string" ? (names.versions.get(v) ?? null) : null;
  return plainCell(v);
}

/** One row: the edition's inventory columns of `model` (under their export keys), then the derived values in order. */
function rowOf(def: HrExportSectionDef, edition: HrExportEdition, record: Row, names: Names, derived: Record<string, Cell> = {}): ExportRow {
  const out: ExportRow = {};
  if (def.model) {
    for (const column of hrExportColumns(def.model, edition)) out[hrExportKeyOf(column)] = cellOf(def.model, column, record[column], names);
  }
  for (const key of def.derived?.[edition] ?? []) out[key] = derived[key] ?? null;
  return out;
}

/** A Prisma select of these columns (plus the extras a join needs). */
function selectOf(columns: readonly string[], extras: readonly string[] = []): Record<string, true> {
  return Object.fromEntries([...columns, ...extras].map((c) => [c, true] as const));
}

/* ------------------------------------------------------------------ *
 * Dates for people (d MMM yyyy, UTC)
 * ------------------------------------------------------------------ */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-15" -> "15 Dec 2026". */
export function hrExportDayText(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/* ------------------------------------------------------------------ *
 * Loading
 * ------------------------------------------------------------------ */

const SUBJECT_SELECT = {
  id: true,
  name: true,
  email: true,
  employeeCode: true,
  designation: true,
  department: true,
  joinDate: true,
  lastWorkingDate: true,
  managerId: true,
  dateOfBirth: true,
  gender: true,
  probationEndDate: true,
  probationConfirmedAt: true,
  isAgent: true
} as const satisfies Prisma.UserSelect;
type Subject = Prisma.UserGetPayload<{ select: typeof SUBJECT_SELECT }>;

const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });

/** A human user of this workspace (INACTIVE and deleted ones included: a former employee's request is the usual case). */
const useSelf = () => new AppError(403, "Use Download my data on your own HR profile.", { code: "HR_EXPORT_USE_SELF" });

async function loadSubject(userId: string): Promise<Subject> {
  const subject = await prisma.user.findFirst({ where: { id: userId }, select: SUBJECT_SELECT });
  if (!subject || subject.isAgent) throw personNotFound();
  return subject;
}

interface Loaded {
  profile: Row | null;
  documents: Row[];
  restrictedHidden: number;
  acks: Row[];
  runs: Row[];
  tasks: Row[];
  requests: Row[];
  exits: Row[];
  reviews: Row[];
  preJoiner: Row | null;
  /** Plan 7 D14: null when the viewer may not see payroll figures (the HR edition without hr:payroll). */
  payroll: HrPayrollHeldMonth[] | null;
  payrollVersions: Array<{ month: string; version: number; lockedAt: Date; lockedById: string }>;
}

const asRows = (v: unknown) => v as Row[];
const asRow = (v: unknown) => v as Row | null;
const idsOf = (rows: readonly Row[], key = "id") => rows.map((r) => r[key]).filter((v): v is string => typeof v === "string" && v !== "");

/** The documents an edition lists: self = theirs, neither deleted nor purged; hr = theirs not purged, restricted types only with
 *  hr:documents:sensitive (the rest counted). */
async function loadDocuments(subjectId: string, edition: HrExportEdition, viewer: HrActor, names: Names): Promise<{ rows: Row[]; restrictedHidden: number }> {
  const where: Prisma.HrDocumentWhereInput = edition === "self" ? { userId: subjectId, purgedAt: null, deletedAt: null } : { userId: subjectId, purgedAt: null };
  const rows = asRows(
    await prisma.hrDocument.findMany({ where, select: selectOf(hrExportColumns("HrDocument", edition), ["id", "typeId"]) as Prisma.HrDocumentSelect, orderBy: { createdAt: "asc" } })
  );
  const typeIds = [...new Set(idsOf(rows, "typeId"))];
  const types = typeIds.length > 0 ? await prisma.hrDocumentType.findMany({ where: { id: { in: typeIds } }, select: { id: true, name: true, sensitive: true, category: true } }) : [];
  for (const t of types) names.types.set(t.id, { name: t.name, sensitive: t.sensitive, category: t.category as HrDocumentCategory });
  if (edition === "self" || viewer.permissions.includes(permissions.HR_DOCUMENTS_SENSITIVE)) return { rows, restrictedHidden: 0 };
  const restricted = (r: Row) => {
    const type = names.types.get(String(r.typeId));
    return !type || isRestrictedHrDocumentType(type);
  };
  return { rows: rows.filter((r) => !restricted(r)), restrictedHidden: rows.filter(restricted).length };
}

async function loadPolicies(subjectId: string, edition: HrExportEdition, names: Names): Promise<Row[]> {
  const acks = asRows(
    await prisma.hrPolicyAcknowledgement.findMany({
      where: { userId: subjectId },
      select: selectOf(hrExportColumns("HrPolicyAcknowledgement", edition), ["policyId", "versionId"]) as Prisma.HrPolicyAcknowledgementSelect,
      orderBy: { acknowledgedAt: "asc" }
    })
  );
  const policyIds = [...new Set(idsOf(acks, "policyId"))];
  const versionIds = [...new Set(idsOf(acks, "versionId"))];
  const [policies, versions] = await Promise.all([
    policyIds.length > 0 ? prisma.hrCompanyPolicy.findMany({ where: { id: { in: policyIds } }, select: { id: true, title: true } }) : [],
    versionIds.length > 0 ? prisma.hrCompanyPolicyVersion.findMany({ where: { id: { in: versionIds } }, select: { id: true, number: true } }) : []
  ]);
  for (const p of policies) names.policies.set(p.id, p.title);
  for (const v of versions) names.versions.set(v.id, v.number);
  return acks;
}

async function loadChecklists(subjectId: string, edition: HrExportEdition): Promise<{ runs: Row[]; tasks: Row[] }> {
  const runs = asRows(
    await prisma.hrChecklistRun.findMany({
      where: { subjectUserId: subjectId },
      select: selectOf(hrExportColumns("HrChecklistRun", edition), ["id"]) as Prisma.HrChecklistRunSelect,
      orderBy: { createdAt: "asc" }
    })
  );
  const runIds = idsOf(runs);
  const tasks =
    runIds.length > 0
      ? asRows(
          await prisma.hrChecklistTask.findMany({
            where: { runId: { in: runIds } },
            select: selectOf(hrExportColumns("HrChecklistTask", edition), ["id", "runId"]) as Prisma.HrChecklistTaskSelect,
            orderBy: [{ runId: "asc" }, { sortOrder: "asc" }]
          })
        )
      : [];
  return { runs, tasks };
}

/** D12: the only request kinds the self edition lists, as My HR profile does (listSubjectHrChanges with PROFILE_SENSITIVE). An
 *  ALLOW-list: a kind added later (an exit, retention or probation one, or any other) is out until someone decides it may show. */
export const HR_EXPORT_SELF_REQUEST_KINDS: readonly HrChangeKind[] = ["PROFILE_SENSITIVE"];

/** D5, D12: the self edition lists only the allowed kinds; HR's lists every request about the person the viewer may read
 *  (hrChangeVisibilityWhere: a DOCUMENT_PURGE needs hr:documents:sensitive, as on the approvals queue). */
async function loadRequests(subjectId: string, edition: HrExportEdition, viewer: HrActor): Promise<Row[]> {
  const visible = edition === "hr" ? hrChangeVisibilityWhere(viewer.permissions, viewer.id) : null;
  const where: Prisma.HrChangeRequestWhereInput =
    edition === "self"
      ? { subjectUserId: subjectId, kind: { in: [...HR_EXPORT_SELF_REQUEST_KINDS] } }
      : { AND: [{ subjectUserId: subjectId }, ...(visible ? [visible] : [])] };
  return asRows(
    await prisma.hrChangeRequest.findMany({
      where,
      select: selectOf(hrExportColumns("HrChangeRequest", edition), ["id"]) as Prisma.HrChangeRequestSelect,
      orderBy: { createdAt: "asc" }
    })
  );
}

/** Plan 7 D13, D14: the self edition always; the HR edition only for an hr:payroll holder. */
const showsPayroll = (edition: HrExportEdition, viewer: HrActor) => edition === "self" || viewer.permissions.includes(permissions.HR_PAYROLL);

async function loadAll(subject: Subject, edition: HrExportEdition, viewer: HrActor, names: Names): Promise<Loaded> {
  const id = subject.id;
  const withPayroll = showsPayroll(edition, viewer);
  const [profile, documents, acks, checklists, requests, exits, reviews, preJoiner, payroll] = await Promise.all([
    prisma.employeeProfile.findUnique({ where: { userId: id }, select: selectOf(hrExportColumns("EmployeeProfile", edition)) as Prisma.EmployeeProfileSelect }),
    loadDocuments(id, edition, viewer, names),
    loadPolicies(id, edition, names),
    loadChecklists(id, edition),
    loadRequests(id, edition, viewer),
    prisma.hrExit.findMany({ where: { userId: id }, select: selectOf(hrExportColumns("HrExit", edition), ["id", "type"]) as Prisma.HrExitSelect, orderBy: { createdAt: "asc" } }),
    edition === "hr"
      ? prisma.hrProbationReview.findMany({
          where: { userId: id },
          select: selectOf(hrExportColumns("HrProbationReview", edition), ["id"]) as Prisma.HrProbationReviewSelect,
          orderBy: { checkpointDays: "asc" }
        })
      : [],
    prisma.hrPreJoiner.findFirst({ where: { userId: id }, select: selectOf(hrExportColumns("HrPreJoiner", edition), ["id"]) as Prisma.HrPreJoinerSelect }),
    withPayroll ? payrollDaysOf(id) : null
  ]);
  const payrollVersions = edition === "hr" && payroll ? await payrollVersionHistory([...new Set(payroll.map((m) => m.month))]) : [];
  return {
    profile: asRow(profile),
    documents: documents.rows,
    restrictedHidden: documents.restrictedHidden,
    acks,
    runs: checklists.runs,
    tasks: checklists.tasks,
    requests,
    exits: asRows(exits),
    reviews: asRows(reviews),
    preJoiner: asRow(preJoiner),
    payroll,
    payrollVersions
  };
}

/** Every person an id column names, by lowercase id. */
async function loadPeople(subject: Subject, loaded: Loaded, history: readonly HrHistoryRow[], names: Names): Promise<void> {
  const ids = new Set<string>();
  const collect = (rows: readonly Row[]) => {
    for (const row of rows) for (const [k, v] of Object.entries(row)) if (PERSON_COLUMNS.has(k) && typeof v === "string" && v !== "") ids.add(lower(v));
  };
  collect([...loaded.requests, ...loaded.runs, ...loaded.tasks, ...loaded.exits, ...loaded.reviews]);
  if (loaded.preJoiner) collect([loaded.preJoiner]);
  for (const h of history) if (h.actorId) ids.add(lower(h.actorId));
  for (const v of loaded.payrollVersions) if (v.lockedById) ids.add(lower(v.lockedById));
  if (subject.managerId) ids.add(lower(subject.managerId));
  if (ids.size === 0) return;
  const users = await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } });
  for (const u of users) names.people.set(lower(u.id), u.name);
}

/* ------------------------------------------------------------------ *
 * Derived values
 * ------------------------------------------------------------------ */

function accountDerived(subject: Subject, names: Names): Record<string, Cell> {
  return {
    name: subject.name,
    workEmail: subject.email,
    employeeCode: subject.employeeCode,
    designation: subject.designation,
    department: subject.department,
    joinDate: subject.joinDate ? dayKey(subject.joinDate) : null,
    lastWorkingDate: subject.lastWorkingDate ? dayKey(subject.lastWorkingDate) : null,
    manager: personName(names, subject.managerId)
  };
}

function interviewDerived(answers: HrExitInterviewAnswers | null): Record<string, Cell> {
  if (!answers) return {};
  return {
    interviewMainReason: HR_EXIT_INTERVIEW_REASON_LABELS[answers.mainReason] ?? answers.mainReason,
    interviewWentWell: answers.wentWell,
    interviewImprove: answers.improve,
    interviewManagerSupport: answers.managerSupport,
    interviewWouldReturn: HR_EXIT_WOULD_RETURN_LABELS[answers.wouldReturn] ?? answers.wouldReturn
  };
}

/** D5: the resignation reason in both editions (the subject's own words); the interview in the HR edition only. */
async function exitDerived(exit: Row, edition: HrExportEdition): Promise<Record<string, Cell>> {
  const sealed = await readExitSealed(prisma, String(exit.id));
  const reason = exit.type === "RESIGNATION" ? sealed.reason : null;
  return edition === "hr" ? { reason, ...interviewDerived(sealed.interview) } : { reason };
}

/** Probation from the stored days alone (no settings read: D1, the export has no module gate). */
function probationDerived(subject: Subject, today: string): Record<string, Cell> | null {
  const end = subject.probationEndDate ? dayKey(subject.probationEndDate) : null;
  const confirmed = subject.probationConfirmedAt ? dayKey(subject.probationConfirmedAt) : null;
  if (!end && !confirmed) return null;
  let status = "Ended, not confirmed";
  if (confirmed) status = "Confirmed";
  else if (end && end >= today) status = "On probation";
  return { status, endDate: end, confirmedOn: confirmed };
}

/** Final review SF2: every snapshot held is listed, so each row says which one it is. */
const HELD_LABELS: Record<HrPayrollHeldVersion, string> = { CURRENT: "Current", SUPERSEDED: "Superseded version", REOPENED: "Re-opened" };

/** Plan 7 D14: one snapshot's row as the app shows it ("November 2026", "Active", "Casual leave 1; Sick leave 0.5"). */
function payrollDerived(m: HrPayrollHeldMonth): Record<string, Cell> {
  return {
    month: payrollMonthLabel(m.month),
    version: m.version,
    versionStatus: HELD_LABELS[m.held],
    lockedOn: m.lockedAt.slice(0, 10),
    status: HR_PAYROLL_PERSON_STATUS_LABELS[m.status] ?? m.status,
    calendarDays: m.calendarDays,
    workingDays: m.workingDays,
    paidDays: m.paidDays,
    lopDays: m.lopDays,
    leave: m.leave.length > 0 ? m.leave.map((l) => `${l.name} ${l.days}`).join("; ") : null,
    halfDays: m.halfDays,
    wfhDays: m.wfhDays,
    lateMarks: m.lateMarks,
    overtimeHours: m.overtimeHours
  };
}

const PAYROLL_HIDDEN = (what: string) => `${what} are not listed: that needs payroll access.`;

function payrollSections(loaded: Loaded, edition: HrExportEdition, names: Names): Record<"payroll" | "payrollVersions", HrExportSection> {
  const days = defOf("payroll");
  const versions = defOf("payrollVersions");
  if (loaded.payroll === null) {
    return { payroll: section(days, [], PAYROLL_HIDDEN("Payroll days")), payrollVersions: section(versions, [], PAYROLL_HIDDEN("Payroll versions")) };
  }
  return {
    payroll: section(days, loaded.payroll.map((m) => rowOf(days, edition, {}, names, payrollDerived(m)))),
    payrollVersions: section(
      versions,
      loaded.payrollVersions.map((v) =>
        rowOf(versions, edition, {}, names, { month: payrollMonthLabel(v.month), version: v.version, lockedOn: dayKey(v.lockedAt), lockedBy: personName(names, v.lockedById) })
      )
    )
  };
}

/** "hr.document_uploaded" -> "Document uploaded". */
export function hrAuditActionText(action: string): string {
  const words = action.replace(/^hr\./, "").replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** D12: the self edition never names another person: "You", "HR team", or "System" for a row no person wrote. */
function selfActor(actorId: string | null, subjectId: string): string {
  if (!actorId) return "System";
  return sameUserId(actorId, subjectId) ? "You" : "HR team";
}

/* ------------------------------------------------------------------ *
 * The builder
 * ------------------------------------------------------------------ */

const NOTHING = "Nothing on record.";

function section(def: HrExportSectionDef, rows: ExportRow[], note: string | null = null): HrExportSection {
  return { key: def.key, title: def.title, rows, note: rows.length === 0 && note === null ? NOTHING : note };
}

function aboutNote(edition: HrExportEdition, today: string): string {
  const day = hrExportDayText(today);
  if (edition === "hr") return `Prepared by HR on ${day} on the person's request. Read it before handing it over.`;
  return `Your HR record from TimeSphere, made on ${day}. Sensitive numbers show only their last 4 digits. Your document files download from My documents.`;
}

function scopeOf(subject: Subject, loaded: Loaded, own: HrSubjectAuditScope["own"], edition: HrExportEdition): HrSubjectAuditScope {
  const ownRowIds: Record<string, readonly string[]> = {
    HrDocument: idsOf(loaded.documents),
    HrChecklistRun: idsOf(loaded.runs),
    HrChecklistTask: idsOf(loaded.tasks),
    HrChangeRequest: idsOf(loaded.requests)
  };
  if (edition === "hr") {
    ownRowIds.HrExit = idsOf(loaded.exits);
    ownRowIds.HrProbationReview = idsOf(loaded.reviews);
    ownRowIds.HrRetentionCase = own.retentionCaseIds;
  }
  return { userId: subject.id, preJoinerIds: loaded.preJoiner ? [String(loaded.preJoiner.id)] : [], ownRowIds, own };
}

async function loadHistory(subject: Subject, loaded: Loaded, edition: HrExportEdition, viewer: HrActor): Promise<HrHistoryRow[]> {
  const scope = scopeOf(subject, loaded, await loadHrOwnAuditRefs(subject.id), edition);
  const where = edition === "self" ? hrSelfHistoryWhere(scope) : hrPersonHistoryWhere(scope, viewer, await loadHrOwnAuditRefs(viewer.id));
  return readHrSubjectHistory(where);
}

function historySection(def: HrExportSectionDef, history: readonly HrHistoryRow[], subjectId: string, edition: HrExportEdition, names: Names): HrExportSection {
  const shown = history.slice(0, HR_EXPORT_HISTORY_MAX);
  const rows = shown.map((h) =>
    rowOf(def, edition, { action: hrAuditActionText(h.action), createdAt: h.createdAt, actorId: h.actorId }, names, { actor: selfActor(h.actorId, subjectId) })
  );
  const note = history.length > HR_EXPORT_HISTORY_MAX ? `Showing the latest ${HR_EXPORT_HISTORY_MAX} entries.` : null;
  return section(def, rows, note);
}

const defOf = (key: string): HrExportSectionDef => HR_EXPORT_SECTIONS.find((d) => d.key === key)!;

/** The section list for one edition, in HR_EXPORT_SECTIONS order. */
async function sectionsOf(subject: Subject, loaded: Loaded, history: readonly HrHistoryRow[], edition: HrExportEdition, names: Names, today: string): Promise<HrExportSection[]> {
  const rows = (key: string, records: readonly Row[]) => records.map((r) => rowOf(defOf(key), edition, r, names));
  const runName = new Map(loaded.runs.map((r) => [String(r.id), plainCell(r.templateName)]));
  const exitRows: ExportRow[] = [];
  for (const exit of loaded.exits) exitRows.push(rowOf(defOf("exits"), edition, exit, names, await exitDerived(exit, edition)));
  const probation = probationDerived(subject, today);
  const restrictedNote =
    loaded.restrictedHidden > 0 ? `${loaded.restrictedHidden} restricted documents are not listed: that needs restricted-documents access.` : null;
  const built: Record<string, HrExportSection> = {
    about: { key: "about", title: defOf("about").title, rows: [], note: aboutNote(edition, today) },
    account: section(defOf("account"), [rowOf(defOf("account"), edition, subject as unknown as Row, names, accountDerived(subject, names))]),
    profile: section(defOf("profile"), rows("profile", loaded.profile ? [loaded.profile] : [])),
    documents: section(defOf("documents"), rows("documents", loaded.documents), restrictedNote),
    policies: section(defOf("policies"), rows("policies", loaded.acks)),
    checklists: section(defOf("checklists"), rows("checklists", loaded.runs)),
    checklistTasks: section(
      defOf("checklistTasks"),
      loaded.tasks.map((t) => rowOf(defOf("checklistTasks"), edition, t, names, { checklist: runName.get(String(t.runId)) ?? null }))
    ),
    requests: section(defOf("requests"), rows("requests", loaded.requests)),
    exits: section(defOf("exits"), exitRows),
    probation: section(defOf("probation"), probation ? [rowOf(defOf("probation"), edition, {}, names, probation)] : []),
    probationReviews: section(defOf("probationReviews"), rows("probationReviews", loaded.reviews)),
    preJoiner: section(defOf("preJoiner"), rows("preJoiner", loaded.preJoiner ? [loaded.preJoiner] : [])),
    ...payrollSections(loaded, edition, names),
    history: historySection(defOf("history"), history, subject.id, edition, names)
  };
  return HR_EXPORT_SECTIONS.filter((d) => edition === "hr" || !d.hrOnly).map((d) => built[d.key]);
}

/** D12. One HrSubjectExport for `subjectUserId` in `edition`, as `viewer` may read it. The caller has already checked who may
 *  ask (exportMyHrData / exportPersonHrData); this reads, never writes. */
export async function buildHrSubjectExport(subjectUserId: string, edition: HrExportEdition, viewer: HrActor, now: Date = new Date()): Promise<HrSubjectExport> {
  const subject = await loadSubject(subjectUserId);
  // The HR edition is never about its viewer (D13), judged on the loaded row's canonical id.
  if (edition === "hr" && sameUserId(viewer.id, subject.id)) throw useSelf();
  const names: Names = { people: new Map(), types: new Map(), policies: new Map(), versions: new Map() };
  const loaded = await loadAll(subject, edition, viewer, names);
  const history = await loadHistory(subject, loaded, edition, viewer);
  await loadPeople(subject, loaded, history, names);
  const today = hrExitToday(now);
  return { edition, generatedAt: now.toISOString(), sections: await sectionsOf(subject, loaded, history, edition, names, today) };
}

/* ------------------------------------------------------------------ *
 * The two exports (the routes' services)
 * ------------------------------------------------------------------ */

export interface HrExportFile {
  fileName: string;
  contentType: string;
  body: Buffer;
}

const invalidFormat = () => new AppError(422, "Choose JSON or PDF.", { code: "HR_EXPORT_INVALID" });

function parseFormat(format: unknown): HrExportFormat {
  if (typeof format === "string" && (hrExportFormats as readonly string[]).includes(format)) return format as HrExportFormat;
  throw invalidFormat();
}

async function fileOf(data: HrSubjectExport, base: string, format: HrExportFormat, today: string): Promise<HrExportFile> {
  const fileName = `${base}-${today}.${format}`;
  if (format === "pdf") return { fileName, contentType: "application/pdf", body: await renderHrExportPdf(data) };
  return { fileName, contentType: "application/json; charset=utf-8", body: Buffer.from(JSON.stringify(data, null, 2), "utf8") };
}

/** GET /exports/me: the self edition, for any signed-in human (S8), no module gate (D1). Audited after the build. */
export async function exportMyHrData(actor: HrActor, format: unknown, now: Date = new Date()): Promise<HrExportFile> {
  const chosen = parseFormat(format);
  const data = await buildHrSubjectExport(actor.id, "self", actor, now);
  const file = await fileOf(data, "my-hr-data", chosen, hrExitToday(now));
  await audit(actor.id, "hr.data_exported", "User", actor.id, { subjectUserId: actor.id, edition: "self", format: chosen }, actor.ip ? { ipAddress: actor.ip } : undefined);
  return file;
}

/** GET /exports/people/:userId: the HR edition (hr:view AND hr:manage, D13), never about yourself. Audited after the build. */
export async function exportPersonHrData(actor: HrActor, userId: string, format: unknown, now: Date = new Date()): Promise<HrExportFile> {
  if (!actor.permissions.includes(permissions.HR_VIEW) || !actor.permissions.includes(permissions.HR_MANAGE)) throw new AppError(403, "Forbidden");
  const chosen = parseFormat(format);
  // The self rule on the LOADED row's id, never the route's: the id column's collation pads trailing spaces and folds width, so
  // "<own id> " finds the caller's own row (Task 6 review). buildHrSubjectExport checks it again on the row it loads.
  const subjectUserId = (await loadSubject(userId)).id;
  if (sameUserId(actor.id, subjectUserId)) throw useSelf();
  const data = await buildHrSubjectExport(subjectUserId, "hr", actor, now);
  const file = await fileOf(data, "hr-record", chosen, hrExitToday(now));
  await audit(actor.id, "hr.data_exported", "User", subjectUserId, { subjectUserId, edition: "hr", format: chosen }, actor.ip ? { ipAddress: actor.ip } : undefined);
  return file;
}

/* ------------------------------------------------------------------ *
 * Gap fix C3: the pieces the candidate export reuses (candidate-export.ts), so the two never drift
 * ------------------------------------------------------------------ */

export type HrExportNames = Names;
export const hrExportParts = { rowOf, section, selectOf, plainCell, personName, fileOf, parseFormat, idsOf, PERSON_COLUMNS } as const;
