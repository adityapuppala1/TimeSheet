/**
 * WHAT: who may see `hr.*` audit rows, as a Prisma `where` fragment every audit read ANDs in.
 *
 * WHY (HRMS spec section 6, S4): ADMIN holds `audit:view` but no HR data. Without this the audit trail
 * is a side door into probation outcomes, data transfers and, later, sensitive-field changes. The rule
 * covers every `hr.*` action, the existing `hr.probation_*` and `hr.transfer_*` ones included.
 *
 * HOW IT FAILS CLOSED:
 * - The permission key decides, never the role name. A SUPER_ADMIN sees `hr.*` rows because the seed
 *   and the roles migration grant it `hr:view`, not because of who it is. A missing permission list
 *   hides them.
 * - The clause goes into the DATABASE query, always through `AND`, so a caller's own `action` filter
 *   (`?action=hr.probation_extended`, Ask AI's `action: "hr."`) narrows inside it and cannot replace
 *   it, and `take`/paging never count a row the caller will not be shown.
 *
 * WHO CALLS THIS: `controllers/audit.controller.ts` (the Audit log page), the ticket activity feed in
 * `controllers/ticket.controller.ts`, and the Ask AI `audit_log` tool in `services/ai-chat-admin-tools.ts`,
 * which also ANDs in `askAiAuditExclusion()` (no HR document, policy library, checklist, pre-joiner, probation, exit,
 * retention, export or payroll rows for any caller, 3a D8, 3b D18, 4a D16, 4b D15, 5 D14, 6 D15, 7 D16; plan 8 D8 makes it
 * every `hr.*` action and every HR table, failing closed for any `hr.*` action written later). The data access log
 * (services/hr-access-report/access-report.service.ts, plan 8 D5) ANDs in hrAuditWhere with the caller's id and own refs. Download my data
 * (services/hr-export/subject-audit.ts) reuses the caller's-own-rows rule for the person's own HR history (6 D12).
 * `tests/unit/hr-audit-visibility.test.ts` keeps the inventory of every other `auditLog` read and why
 * it is safe without this.
 */
import { Prisma, type HrChangeKind } from "@prisma/client";
import { permissions } from "@timesheet/shared";

export const HR_AUDIT_PREFIX = "hr.";

/**
 * `hr.*` actions that need `hr:approve` on top of `hr:view` (HRMS phase 2). A D10 flag names a
 * conflict between two people's requests, which only the checkers who decide them should see; an
 * `hr:view` holder who cannot approve sees every other `hr.*` row but not these.
 */
export const HR_APPROVER_ONLY_AUDIT_ACTIONS: readonly string[] = ["hr.change_flagged"];

/**
 * `hr.document_*` rows (HRMS phase 3a, decision S3) need `hr:documents:sensitive` on top of `hr:view`.
 * Their metadata is ids only (D8), but a row's very existence says a document exists, and a medical
 * document is hidden outright from an `hr:view` holder without that key (D7: absent from every list,
 * the queue and every count). So every document action, the type actions included, and every row
 * written against an `HrDocument` entity are hidden from such a viewer.
 */
export const HR_DOCUMENT_AUDIT_PREFIX = "hr.document_";
export const HR_DOCUMENT_AUDIT_ENTITY = "HrDocument";

/** The audit entity of an HR document type's rows (document-type.service.ts writes it). */
export const HR_DOCUMENT_TYPE_AUDIT_ENTITY = "HrDocumentType";

/**
 * Plan 3a Task 7: the maker-checker engine audits a DOCUMENT_PURGE request as `hr.change_*` rows on the
 * request (entity HrChangeRequest) whose metadata is `{ kind: "DOCUMENT_PURGE", field: <the document
 * id>, ... }`. Those rows say a document exists (and which one), so they are hidden exactly where the
 * document rows are. A JSON-path filter on metadata.kind (MariaDB 10.4 and MySQL 8; pinned as real SQL by
 * tests/integration/hr-documents.integration.test.ts), scoped to the request entity: a row of any other
 * entity, whatever its metadata, is never dropped by the NOT around it. A request row without a `kind`
 * compares as NULL and is hidden too, which fails closed; the engine writes `kind` on every row it audits.
 * DOCUMENT_CHANGE (HR document changes, R5) names a document in the same way and is hidden with it.
 */
export const HR_DOCUMENT_PURGE_KIND = "DOCUMENT_PURGE";
export const HR_DOCUMENT_CHANGE_KIND = "DOCUMENT_CHANGE";
const HR_CHANGE_AUDIT_ENTITY = "HrChangeRequest";

function documentPurgeChangeRows(): Prisma.AuditLogWhereInput {
  return { entity: HR_CHANGE_AUDIT_ENTITY, OR: [HR_DOCUMENT_PURGE_KIND, HR_DOCUMENT_CHANGE_KIND].map((kind) => ({ metadata: { path: "$.kind", equals: kind } })) };
}

/**
 * Plan 3b D18: the policy library's audit rows. Every one is written against the `HrCompanyPolicy` entity
 * (hr-policy-library/*: hr.policy_* and hr.privacy_notice_*); an acceptance row carries the person's IP in
 * the audit IP column, and says who accepted which policy when. The version and acknowledgement table
 * names are listed too, so a future row written against them is already out (fails closed).
 */
export const HR_POLICY_AUDIT_PREFIXES: readonly string[] = ["hr.policy_", "hr.privacy_notice_"];
export const HR_POLICY_AUDIT_ENTITIES: readonly string[] = ["HrCompanyPolicy", "HrCompanyPolicyVersion", "HrPolicyAcknowledgement"];

/**
 * Plan 4a D16: the checklist engine's audit rows. Every one is `hr.checklist_*` (runs, tasks, templates, re-dating and the
 * run reopen `hr.checklist_reopened`), written against one of the three checklist entities. Ids only, but they say who
 * joins when, who was asked to do what for them, and what was blocked or skipped. The entities are listed too, so a
 * future row written against them under another action is already out (fails closed).
 */
export const HR_CHECKLIST_AUDIT_PREFIX = "hr.checklist_";
export const HR_CHECKLIST_AUDIT_ENTITIES: readonly string[] = ["HrChecklistTemplate", "HrChecklistTemplateTask", "HrChecklistRun", "HrChecklistTask"];

/**
 * Plan 4b D15: the pre-joiner rows. Every one is `hr.pre_joiner_*` (created, updated, accepted, withdrawn, converted), written
 * against the `HrPreJoiner` entity, with ids, counts, enum codes or field names only. A pre-joiner is a person who is not a user
 * yet (D2): their rows say who was offered a job, when, and why they did not join. The entity is listed too, so a future row
 * written against it under another action is already out (fails closed). The run move at conversion is `hr.checklist_moved`,
 * already covered by the checklist prefix; conversion's account row is `user.created`, which stays (ADMIN's Audit log shows it).
 */
export const HR_PRE_JOINER_AUDIT_PREFIX = "hr.pre_joiner_";
export const HR_PRE_JOINER_AUDIT_ENTITY = "HrPreJoiner";

/**
 * Plan 5 D14: probation. Every probation action is `hr.probation_*`: the 7.6 `hr.probation_confirmed` and `hr.probation_extended`
 * (their metadata keeps the confirm note and the legacy extend reason, D4), the extension apply's `hr.probation_extended
 * { from, to, requestId }` and `hr.probation_review_submitted { reviewId, subjectUserId, checkpointDays }`. A PREFIX, so a new
 * probation action is out the day it is written. The review table is listed too (fails closed), and so are the engine's
 * `hr.change_*` rows about a PROBATION_EXTEND request (their masks name the dates; the reason lives on the request) and, so phase 6
 * needs no change here, a PROBATION_TERMINATE one. The Audit log page shows these rows to hr:view holders (S4),
 * except, to each, the ones about themselves (plan 5 D4, hrOwnSubjectRows below).
 */
export const HR_PROBATION_AUDIT_PREFIX = "hr.probation_";
export const HR_PROBATION_AUDIT_ENTITY = "HrProbationReview";
/** The probation change kinds, defined once: this exclusion, and the maker-checker engine's rule that a person never reads a
 *  probation request about themselves (hr-change.service.ts, plan 5 D4). Here, not in services/hr-change/, because Ask AI's
 *  audit tool imports this file and must never reach that folder (hr-documents-ai-boundary.test.ts). */
export const HR_PROBATION_CHANGE_KINDS: readonly HrChangeKind[] = ["PROBATION_EXTEND", "PROBATION_TERMINATE"];

/** Plan 6 D5: every kind a person never reads about themselves (unless they made it): the probation kinds and the exit and
 *  retention kinds. Defined once, here for the same reason as HR_PROBATION_CHANGE_KINDS; the engine's hrOwnHiddenWhere and
 *  maySee read it. The audit rules below (Ask AI and the caller's own rows) read it too. */
export const HR_SUBJECT_HIDDEN_KINDS: readonly HrChangeKind[] = [
  ...HR_PROBATION_CHANGE_KINDS,
  "EXIT_INITIATE",
  "NOTICE_WAIVE",
  "LWD_CHANGE",
  "FNF_SIGNOFF",
  "RETENTION_ERASE",
  // Programme phase 8 D18: nobody learns of a pay change before its first day.
  "PAY_RECORD"
];

/** The engine's rows about a request of a hidden kind (probation, exit, retention): the documentPurgeChangeRows JSON-path
 *  pattern, one clause per kind. */
function hiddenKindChangeRows(): Prisma.AuditLogWhereInput[] {
  return HR_SUBJECT_HIDDEN_KINDS.map((kind) => ({ entity: HR_CHANGE_AUDIT_ENTITY, metadata: { path: "$.kind", equals: kind } }));
}

/**
 * Plan 6 D15: the exit rows. Every one is `hr.exit_*` (submitted, recorded, manager_accepted, accepted, withdrawn, rescinded,
 * interview_recorded, fnf_handed_off, fnf_signed_off, last_day_changed, completed, deactivation_blocked), written against the
 * `HrExit` entity with the exit's id; ids, codes and days only (never a reason or an answer, D6). A PREFIX, so a new exit action
 * is out the day it is written; the entity is listed too (fails closed).
 */
export const HR_EXIT_AUDIT_PREFIX = "hr.exit_";
export const HR_EXIT_AUDIT_ENTITY = "HrExit";
/** Plan 6 D15: the retention rows (`hr.retention_*`: case_opened, held, released, previewed, erased), written against the
 *  `HrRetentionCase` entity with the case's id; ids, codes and counts only. */
export const HR_RETENTION_AUDIT_PREFIX = "hr.retention_";
export const HR_RETENTION_AUDIT_ENTITY = "HrRetentionCase";
/** Plan 6 D12: Download my data's row, `hr.data_exported { subjectUserId, edition, format }` (an export is a PII access). */
export const HR_EXPORT_AUDIT_ACTION = "hr.data_exported";

/**
 * Plan 8 D2: the personal-data access actions the data access log shows (services/hr-access-report/access-actions.ts adds each
 * one's category, label and subject). Defined HERE, not in that folder, because Ask AI's audit tool imports this file and must
 * never reach services/hr-access-report/ (hr-documents-ai-boundary.test.ts); access-actions.ts re-exports it. Every one is
 * dropped from Ask AI (D8): a reveal row says who looked at whose bank field.
 */
export const HR_ACCESS_LOG_ACTIONS = [
  "hr.profile_revealed",
  "hr.change_revealed",
  "hr.document_viewed",
  "hr.data_exported",
  "hr.transfer_exported",
  "hr.payroll_exported",
  "hr.payroll_sensitive_exported",
  "hr.payroll_fnf_exported",
  "hr.access_log_viewed",
  "hr.access_log_exported",
  // Gap fix A2: opening a person's HR page, a candidate's details or an exit record (one row per viewer, record and hour).
  "hr.profile_viewed",
  "hr.pre_joiner_viewed",
  "hr.exit_viewed",
  // Programme phase 6 (D18, D23): HR opened a submitted review, or downloaded a cycle.
  "hr.performance_review_viewed",
  "hr.performance_exported",
  // Programme phase 7 D5: a file of an HR case, a receipt, or the payment list of a batch was opened.
  "hr.case_file_opened",
  "hr.expense_receipt_opened",
  "hr.expense_batch_downloaded",
  // Programme phase 5: what a joiner filled in, a background check, a letter with pay or as a file, the equipment list.
  "hr.joining_details_viewed",
  "hr.background_check_viewed",
  "hr.letter_viewed",
  "hr.letter_downloaded",
  "hr.assets_exported",
  // Programme phase 9 D14.
  "hr.report_downloaded",
  "hr.report_opened",
  // Programme phase 8 D17: somebody's pay was read, or left the server in a file.
  "hr.pay_viewed",
  "hr.pay_review_viewed",
  "hr.pay_review_exported",
  "hr.payroll_pay_exported",
  // Benefits: every opening of somebody's family, nominees or card, and what left in a file.
  "hr.benefits_viewed",
  "hr.benefits_card_opened",
  "hr.benefits_insurer_previewed",
  "hr.benefits_insurer_downloaded",
  "hr.payroll_benefits_exported",
  // Salary and tax: a person's result was opened, or a month was compared with the provider's file, or a list with pay in it was opened.
  "hr.salary_result_viewed",
  "hr.salary_year_data_viewed",
  "hr.salary_compared",
  "hr.salary_list_viewed",
  // Tax declarations: one was opened, or a proof in it.
  "hr.salary_declaration_viewed",
  "hr.salary_proof_opened",
  // What leaves in a file: a payslip somebody else opened, the files of a month, and those with whole bank or identity numbers.
  "hr.salary_payslip_downloaded",
  "hr.salary_file_made",
  "hr.salary_file_numbers",
  // Gap fix A5: the nightly worker's note that it deleted rows past the keep period (a system row, counts and a day only).
  "hr.access_log_pruned"
] as const;
export type HrAccessLogAction = (typeof HR_ACCESS_LOG_ACTIONS)[number];

/**
 * Plan 8 D8 (from the Task 4 privacy review): Ask AI drops EVERY `hr.*` action unless it is listed here, so an `hr.*` action
 * written later is out the day it is written (fails closed). Before phase 8 the exclusion was a list of per-module prefixes,
 * which let `hr.profile_updated`, `hr.profile_revealed`, the `hr.change_*` rows of a PROFILE_SENSITIVE request,
 * `hr.settings_updated` and `hr.transfer_*` through to the chat for an hr:view holder. Empty on purpose: spec 3.12, Ask AI
 * gets no HR data in v1. Adding an action here is a product decision, pinned by hr-audit-visibility.test.ts.
 */
export const ASK_AI_ALLOWED_HR_AUDIT_ACTIONS: readonly string[] = [];
/** Plan 8 D8: every HR table's rows, whatever their action says (the `Hr*` tables and the profile). */
export const HR_AUDIT_ENTITY_PREFIX = "Hr";
export const HR_PROFILE_AUDIT_ENTITY = "EmployeeProfile";

/** Every `hr.*` action except the (empty) allowlist. */
function everyHrActionExceptAllowed(): Prisma.AuditLogWhereInput {
  if (ASK_AI_ALLOWED_HR_AUDIT_ACTIONS.length === 0) return { action: { startsWith: HR_AUDIT_PREFIX } };
  return { action: { startsWith: HR_AUDIT_PREFIX, notIn: [...ASK_AI_ALLOWED_HR_AUDIT_ACTIONS] } };
}

/**
 * Plan 7 D16: payroll. Every HRMS payroll action is `hr.payroll_*` (lock_requested, lock_sent_back, lock_cancelled,
 * month_locked, exported, sensitive_exported, fnf_exported, changes_viewed, lock_enforced), with months, versions, counts,
 * codes and hashes only. The legacy single-person path's `attendance.payroll_*` rows (exported, register_exported,
 * month_locked, month_unlocked) are payroll too once HRMS exists, so Ask AI drops them as well (harmless while the module is
 * off). PREFIXES, so a new payroll action is out the day it is written; the entities are listed too (fails closed): the lock
 * row, the snapshot, and the legacy export's `PayrollReport`. And the engine's `hr.change_*` rows about a PAYROLL_REOPEN
 * request (a workspace-scope request whose field is the month). The Audit log page keeps showing them to hr:view holders (S4).
 */
export const HR_PAYROLL_AUDIT_PREFIX = "hr.payroll_";
export const ATTENDANCE_PAYROLL_AUDIT_PREFIX = "attendance.payroll_";
export const HR_PAYROLL_AUDIT_ENTITIES: readonly string[] = ["PayrollMonthLock", "PayrollMonthSnapshot", "PayrollReport"];
const HR_PAYROLL_REOPEN_KIND: HrChangeKind = "PAYROLL_REOPEN";

/**
 * Plan 6 D5: the caller's own exits and retention cases, by id. The exit and retention rows name their subject only through
 * their entity id (the worker's hr.exit_completed and every hr.retention_* row carry no subjectUserId), so the Audit log page
 * loads these ids first (services/hr-export/subject-audit.ts#loadHrOwnAuditRefs: plain reads, never from input) and passes them
 * to hrAuditWhere. Without them every exit and retention row is hidden from the caller (fails closed).
 */
export interface HrOwnAuditRefs {
  exitIds: readonly string[];
  retentionCaseIds: readonly string[];
  /** Programme phase 5 D16: their documents of a type that is never shown to them (HrDocumentType.hiddenFromPerson). */
  hiddenDocumentIds: readonly string[];
  /** Programme phase 5 D16: the checks on them. A row from before they joined names no user, so the check's id decides. */
  backgroundCheckIds: readonly string[];
}

/** The rows on the caller's hidden documents and background checks, whatever the action, and the engine's rows about deleting such a
 *  document (metadata.field is its id). Without `own`, every row of the kind (fails closed). */
function ownHiddenRecordRows(own: HrOwnAuditRefs | undefined): Prisma.AuditLogWhereInput[] {
  if (!own) return [{ entity: { in: [HR_DOCUMENT_AUDIT_ENTITY, HR_BACKGROUND_CHECK_AUDIT_ENTITY] } }, documentPurgeChangeRows()];
  return [
    { entity: HR_DOCUMENT_AUDIT_ENTITY, entityId: { in: [...own.hiddenDocumentIds] } },
    { entity: HR_BACKGROUND_CHECK_AUDIT_ENTITY, entityId: { in: [...own.backgroundCheckIds] } },
    ...own.hiddenDocumentIds.map((id) => ({ AND: [documentPurgeChangeRows(), { metadata: { path: "$.field", equals: id } }] }))
  ];
}

/** The `prefix` rows about the caller's own `entity` rows: entity = `entity` and entityId among `ids`. A row of that prefix on
 *  another entity is hidden too (fails closed), and so is every row of the prefix when `ids` is absent. A NULL entityId compares
 *  as NULL, which NOT turns into hidden: never open. */
function ownEntityRows(prefix: string, entity: string, ids: readonly string[] | undefined): Prisma.AuditLogWhereInput {
  if (!ids) return { action: { startsWith: prefix } };
  return { action: { startsWith: prefix }, OR: [{ entity: { not: entity } }, { entityId: { in: [...ids] } }] };
}

/** Programme phase 6 D2, D23: HR never acts on, or watches, their own review or improvement plan. Every row on these two tables names
 *  its person in metadata.subjectUserId. Rows about a cycle (HrPerfCycle) name nobody and stay. */
export const HR_PERFORMANCE_SUBJECT_ENTITIES: readonly string[] = ["HrPerfEntry", "HrImprovementPlan"];

/** Programme phase 6 D17: that somebody has an improvement plan is known to hr:config, its manager and the person, so its rows need
 *  hr:config on top of hr:view, on the Audit log page and in HR's edition of a person's file. By table and by action (fails closed). */
export const HR_IMPROVEMENT_PLAN_AUDIT_ENTITIES: readonly string[] = ["HrImprovementPlan", "HrImprovementPlanNote"];
export const HR_IMPROVEMENT_PLAN_AUDIT_PREFIX = "hr.performance_plan_";

/** Programme phase 7 D6: nobody is the desk of their own case, so its rows (a note, an escalation, who has it) are not theirs to see. */
export const HR_CASE_AUDIT_ENTITY = "HrCase";

/** Programme phase 8 D17: a change of somebody's pay is not theirs to see before its first day. Every row on these tables names metadata.subjectUserId. */
export const HR_PAY_SUBJECT_ENTITIES: readonly string[] = ["HrPayPerson", "HrPayRecord"];
/** The line of a pay review about somebody (on the HrPayRound row): the same. */
export const HR_PAY_LINE_AUDIT_PREFIX = "hr.pay_line_";
/** ... and that pay changed at all is known to hr:pay only. By action, by table and by the kinds of the change engine (fails closed). */
export const HR_PAY_AUDIT_PREFIX = "hr.pay_";
/** In SQL the "_" of the prefix stands for any one character, so it takes "hr.payroll_..." too. Those rows are not about somebody's pay
 *  record and stay: they are taken out by name. */
const payActionRows = (): Prisma.AuditLogWhereInput => ({ AND: [{ action: { startsWith: HR_PAY_AUDIT_PREFIX } }, { NOT: { action: { startsWith: "hr.payroll" } } }] });
/** Salary and tax: that a salary was worked out, corrected or taken back is known to hr:pay at most, whatever the row says. */
export const HR_SALARY_AUDIT_PREFIX = "hr.salary_";
export const HR_SALARY_AUDIT_ENTITY_PREFIX = "HrSalary";
/** Every row on these names metadata.subjectUserId, null when it is about nobody: what is entered or corrected about somebody is not theirs to read here. */
export const HR_SALARY_SUBJECT_ENTITIES: readonly string[] = ["HrSalaryEntry", "HrSalaryItem", "HrSalaryResult", "HrSalaryNote", "HrSalaryCorrection", "HrSalaryDeclaration", "HrSalarySettlement"];
const salaryRows = (): Prisma.AuditLogWhereInput[] => [{ action: { startsWith: HR_SALARY_AUDIT_PREFIX } }, { entity: { startsWith: HR_SALARY_AUDIT_ENTITY_PREFIX } }];
export const HR_PAY_AUDIT_ENTITIES: readonly string[] = [...HR_PAY_SUBJECT_ENTITIES, "HrPayRound"];
const HR_PAY_KINDS: readonly HrChangeKind[] = ["PAY_RECORD", "PAY_ROUND"];
/** Every row but the engine's rows about a pay request. NULL-safe: a request row without a kind is not about pay (the engine writes the
 *  kind on every row; a test pins that) and stays as visible as it was, where a bare NOT would drop it. */
function noPayRequestRows(): Prisma.AuditLogWhereInput {
  const kinds = HR_PAY_KINDS.map((kind) => ({ metadata: { path: "$.kind", equals: kind } }));
  return { OR: [{ entity: { not: HR_CHANGE_AUDIT_ENTITY } }, { metadata: { path: "$.kind", equals: Prisma.DbNull } }, { NOT: { OR: kinds } }] };
}

/** Benefits: who has which cover, and that somebody reported a life event, is known to hr:benefits only. By action and by table (fails closed). */
export const HR_BENEFITS_AUDIT_PREFIX = "hr.benefits_";
export const HR_BENEFITS_AUDIT_ENTITY_PREFIX = "HrBenefit";

/** Programme phase 5 D16: nobody learns from the log that a check on them is kept. Every row on this table names metadata.subjectUserId (null before joining). */
export const HR_BACKGROUND_CHECK_AUDIT_ENTITY = "HrBackgroundCheck";

/** Gap fix C2's row, HR recording a former employee's exit day (services/hr-retention/retention-exit-date.ts writes it, with
 *  metadata.subjectUserId). A literal here so this file imports nothing from services/; a test pins the two together. */
export const HR_FORMER_EMPLOYEE_EXIT_DATE_AUDIT_ACTION = "hr.former_employee_exit_date_set";

/**
 * Plan 5 D4 and plan 6 D5 on the Audit log page (and in the person's own Download my data): the rows ABOUT the caller which an hr:view holder must not read about themselves
 * (their reviews, their confirm note, the dates and decisions of an extension asked about them). How each names its subject:
 *   - an `hr.probation_*` row on the `User` entity (confirmed, extended, end_frozen): `entityId`;
 *   - an `hr.probation_*` row on any other entity (`hr.probation_review_submitted` on HrProbationReview): `metadata.subjectUserId`;
 *   - the engine's `hr.change_*` rows about a request of a HIDDEN kind (HR_SUBJECT_HIDDEN_KINDS: the probation, exit and retention
 *     kinds, plan 6 D5): `metadata.subjectUserId` (requested, approved, rejected, cancelled, expired and revealed write it);
 *   - plan 6 D5: an `hr.exit_*` row on one of the caller's exits, an `hr.retention_*` row on one of the caller's retention cases
 *     (by entity id, `own`; ownEntityRows). Without `own`, every exit and retention row (fails closed).
 *   - final review fix: `hr.former_employee_exit_date_set` (HR recording a former employee's exit day): `metadata.subjectUserId`
 *     (the action name is the scalar beside it; one without the path is hidden from every hr:view holder).
 *   - programme phase 5 D16: every row on one of their documents they are never shown, and on a background check on them (by entity
 *     id, `own`; ownHiddenRecordRows): opening the report would otherwise tell them that there is one.
 * NULL, AND FAILING CLOSED: a JSON path missing from a row compares as NULL, and NOT(NULL) drops the row for EVERY caller. So each
 * JSON comparison sits beside a scalar one that is FALSE for the rows it must leave alone (entity not User for the second branch,
 * the request entity and a probation kind for the third): a row of those shapes WITHOUT a subjectUserId is hidden from every hr:view
 * holder, never shown to its subject. `callerId` is the canonical User id (req.user.id); the JSON comparison is exact.
 */
export function hrOwnSubjectRows(callerId: string, own?: HrOwnAuditRefs): Prisma.AuditLogWhereInput {
  const aboutCaller: Prisma.AuditLogWhereInput = { metadata: { path: "$.subjectUserId", equals: callerId } };
  return {
    OR: [
      { action: { startsWith: HR_PROBATION_AUDIT_PREFIX }, entity: "User", entityId: callerId },
      { AND: [{ action: { startsWith: HR_PROBATION_AUDIT_PREFIX }, entity: { not: "User" } }, aboutCaller] },
      // Final review fix: HR recording a former employee's exit day (gap fix C2) is HR's administrative action about them.
      { AND: [{ action: HR_FORMER_EMPLOYEE_EXIT_DATE_AUDIT_ACTION }, aboutCaller] },
      { AND: [{ entity: { in: [...HR_PERFORMANCE_SUBJECT_ENTITIES] } }, aboutCaller] },
      { AND: [{ entity: HR_CASE_AUDIT_ENTITY }, aboutCaller] },
      { AND: [{ entity: HR_BACKGROUND_CHECK_AUDIT_ENTITY }, aboutCaller] },
      { AND: [{ entity: { in: [...HR_PAY_SUBJECT_ENTITIES] } }, aboutCaller] },
      { AND: [{ action: { startsWith: HR_PAY_LINE_AUDIT_PREFIX } }, aboutCaller] },
      { AND: [{ entity: { in: [...HR_SALARY_SUBJECT_ENTITIES] } }, aboutCaller] },
      ...hiddenKindChangeRows().map((rows) => ({ AND: [rows, aboutCaller] })),
      ownEntityRows(HR_EXIT_AUDIT_PREFIX, HR_EXIT_AUDIT_ENTITY, own?.exitIds),
      ownEntityRows(HR_RETENTION_AUDIT_PREFIX, HR_RETENTION_AUDIT_ENTITY, own?.retentionCaseIds),
      ...ownHiddenRecordRows(own)
    ]
  };
}

/**
 * What Ask AI's `audit_log` tool ANDs in for EVERY caller, on top of `hrAuditWhere` (plan 3a D8, plan 3b
 * D18, plan 4a D16, plan 4b D15 and plan 5 D14: no HR document, policy acceptance, policy library, checklist, pre-joiner
 * or probation row reaches any AI feature, whoever asks; plan 6 D15 adds exits, retention and exports): no `hr.document_*` action
 * (the type actions included), no `hr.policy_*`, `hr.privacy_notice_*`, `hr.checklist_*`, `hr.pre_joiner_*`, `hr.probation_*`,
 * `hr.exit_*`, `hr.retention_*` or `hr.data_exported` action, no row written against an `HrDocument`, `HrDocumentType`, policy
 * library, checklist, `HrPreJoiner`, `HrProbationReview`, `HrExit` or `HrRetentionCase` entity, and no maker-checker row about a
 * DOCUMENT_PURGE (plan 3a Task 7) request or a request of a hidden kind (HR_SUBJECT_HIDDEN_KINDS: PROBATION_EXTEND,
 * PROBATION_TERMINATE, plan 5 D14; EXIT_INITIATE, NOTICE_WAIVE, LWD_CHANGE, FNF_SIGNOFF, RETENTION_ERASE, plan 6 D15). Plan 7 D16 adds
 * payroll: no `hr.payroll_*` or `attendance.payroll_*` action, no PayrollMonthLock / PayrollMonthSnapshot / PayrollReport row, and
 * no row about a PAYROLL_REOPEN request. Plan 8 D8 adds every HR_ACCESS_LOG_ACTIONS action by name and then, failing closed,
 * EVERY `hr.*` action (except ASK_AI_ALLOWED_HR_AUDIT_ACTIONS, empty) and every row written against an `Hr*` table or the
 * EmployeeProfile entity; the older clauses stay so each phase's rule still reads where it was decided. Unlike `hrAuditWhere`
 * it ignores the caller's keys: a holder of every key
 * still gets none of these rows from the chat, and reads them on the Audit log page instead. A fresh
 * object on every call.
 */
export function askAiAuditExclusion(): Prisma.AuditLogWhereInput {
  return {
    NOT: {
      OR: [
        { action: { startsWith: HR_DOCUMENT_AUDIT_PREFIX } },
        ...HR_POLICY_AUDIT_PREFIXES.map((prefix) => ({ action: { startsWith: prefix } })),
        { action: { startsWith: HR_CHECKLIST_AUDIT_PREFIX } },
        { action: { startsWith: HR_PRE_JOINER_AUDIT_PREFIX } },
        { action: { startsWith: HR_PROBATION_AUDIT_PREFIX } },
        { action: { startsWith: HR_EXIT_AUDIT_PREFIX } },
        { action: { startsWith: HR_RETENTION_AUDIT_PREFIX } },
        { action: { startsWith: HR_EXPORT_AUDIT_ACTION } },
        { action: { startsWith: HR_PAYROLL_AUDIT_PREFIX } },
        { action: { startsWith: ATTENDANCE_PAYROLL_AUDIT_PREFIX } },
        {
          entity: {
            in: [
              HR_DOCUMENT_AUDIT_ENTITY,
              HR_DOCUMENT_TYPE_AUDIT_ENTITY,
              ...HR_POLICY_AUDIT_ENTITIES,
              ...HR_CHECKLIST_AUDIT_ENTITIES,
              HR_PRE_JOINER_AUDIT_ENTITY,
              HR_PROBATION_AUDIT_ENTITY,
              HR_EXIT_AUDIT_ENTITY,
              HR_RETENTION_AUDIT_ENTITY,
              ...HR_PAYROLL_AUDIT_ENTITIES
            ]
          }
        },
        documentPurgeChangeRows(),
        ...hiddenKindChangeRows(),
        { entity: HR_CHANGE_AUDIT_ENTITY, metadata: { path: "$.kind", equals: HR_PAYROLL_REOPEN_KIND } },
        { action: { in: [...HR_ACCESS_LOG_ACTIONS] } },
        everyHrActionExceptAllowed(),
        { entity: { startsWith: HR_AUDIT_ENTITY_PREFIX } },
        { entity: HR_PROFILE_AUDIT_ENTITY }
      ]
    }
  };
}

/** True only when the caller's resolved permission keys include `hr:view` exactly. */
export function canSeeHrAudit(permissionKeys: readonly string[] | null | undefined): boolean {
  return Array.isArray(permissionKeys) && permissionKeys.includes(permissions.HR_VIEW);
}

/**
 * Plan 8 R3: `callerId` is REQUIRED (pass req.user.id, or an explicit null with a comment saying why the read hands no person
 * their own rows), so tsc finds any reader that would skip the own-row rule.
 * Without `hr:view`: `{ NOT: { action: { startsWith: "hr." } } }`. With it, `{ NOT: <hrOwnSubjectRows> }` when `callerId` is given
 * (plan 5 D4, plan 6 D5: the caller's own probation, hidden-kind request, exit and retention rows; every route that hands audit
 * rows to a person passes req.user.id; `own` are the caller's exit and retention case ids, without which every exit and
 * retention row is hidden), and one clause
 * per key it lacks:
 * `{ NOT: { action: { in: [approver-only] } } }` without `hr:approve`, and
 * `{ NOT: { OR: [{ action: { startsWith: "hr.document_" } }, { entity: "HrDocument" }, <purge request rows>] } }`
 * without `hr:documents:sensitive`, and the improvement plan rows without `hr:config` (programme phase 6 D17) (the purge request rows: plan 3a Task 7, documentPurgeChangeRows). No clause is `{}`, one is that clause, two are `{ AND: [both] }`. Always
 * combined through AND by the caller.
 */
export function hrAuditWhere(permissionKeys: readonly string[] | null | undefined, callerId: string | null, own?: HrOwnAuditRefs): Prisma.AuditLogWhereInput {
  if (!canSeeHrAudit(permissionKeys)) return { NOT: { action: { startsWith: HR_AUDIT_PREFIX } } };
  const clauses: Prisma.AuditLogWhereInput[] = [];
  if (callerId) clauses.push({ NOT: hrOwnSubjectRows(callerId, own) });
  if (!permissionKeys?.includes(permissions.HR_APPROVE)) clauses.push({ NOT: { action: { in: [...HR_APPROVER_ONLY_AUDIT_ACTIONS] } } });
  if (!permissionKeys?.includes(permissions.HR_DOCUMENTS_SENSITIVE)) {
    clauses.push({ NOT: { OR: [{ action: { startsWith: HR_DOCUMENT_AUDIT_PREFIX } }, { entity: HR_DOCUMENT_AUDIT_ENTITY }, documentPurgeChangeRows()] } });
  }
  if (!permissionKeys?.includes(permissions.HR_PAY)) {
    clauses.push({ NOT: { OR: [payActionRows(), { entity: { in: [...HR_PAY_AUDIT_ENTITIES] } }, ...salaryRows()] } }, noPayRequestRows());
  }
  if (!permissionKeys?.includes(permissions.HR_CONFIG)) {
    clauses.push({ NOT: { OR: [{ entity: { in: [...HR_IMPROVEMENT_PLAN_AUDIT_ENTITIES] } }, { action: { startsWith: HR_IMPROVEMENT_PLAN_AUDIT_PREFIX } }] } });
  }
  if (!permissionKeys?.includes(permissions.HR_BENEFITS)) {
    clauses.push({ NOT: { OR: [{ action: { startsWith: HR_BENEFITS_AUDIT_PREFIX } }, { entity: { startsWith: HR_BENEFITS_AUDIT_ENTITY_PREFIX } }] } });
  }
  if (clauses.length === 0) return {};
  return clauses.length === 1 ? clauses[0] : { AND: clauses };
}
