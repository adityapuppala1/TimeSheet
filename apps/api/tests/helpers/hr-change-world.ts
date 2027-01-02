/**
 * An in-memory tenant for the HR maker-checker engine (services/hr-change/), in the style of
 * leave-world.ts: just enough of Prisma's surface for hr-change.service.ts to run UNMODIFIED.
 *
 * Tables: hrChangeRequest, user + userRole, role + rolePermission + permission, hrmsSettings,
 * auditLog, notification, employeeProfile (phase 2; primary key userId, updatedAt kept by the
 * world the way @updatedAt does, Prisma.DbNull stored as null), hrDocumentType and hrDocument (phase
 * 3a; unique HrDocumentType.name and .code, the HrDocument omit list of TENANT_CLIENT_OMIT, both kept
 * @updatedAt), and hrCompanyPolicy, hrCompanyPolicyVersion and hrPolicyAcknowledgement (phase 3b;
 * unique HrCompanyPolicy.singletonKey and (kind, title), HrCompanyPolicyVersion (policyId, number) and
 * documentId, HrPolicyAcknowledgement (versionId, userId), the acknowledgement's ipAddress omitted;
 * the policy row kept @updatedAt), attendanceSite (3b Task 4: the work sites a policy scope may
 * name; id and name only), and hrChecklistTemplate, hrChecklistTemplateTask, hrChecklistRun and
 * hrChecklistTask (phase 4a; unique HrChecklistTemplate.code and (kind, name), and
 * HrChecklistRun.openKey, the one-OPEN-run key; the template, run and task rows kept @updatedAt; no
 * relations, as the tables have no FKs), and hrPreJoiner (phase 4b; unique HrPreJoiner.userId, the D2
 * omit list of TENANT_CLIENT_OMIT (personalEmail, phone), kept @updatedAt) with HrChecklistRun.preJoinerId
 * (4b D10: a run's second subject, null by default), and hrProbationReview (phase 5; unique (userId,
 * checkpointDays), the worker's claim and the one-review rule, plan 5 D3/D12; the D4 omit list of
 * TENANT_CLIENT_OMIT (strengths, improvements); kept @updatedAt), and hrExit and hrRetentionCase (phase 6;
 * unique openKey on each, one open exit per person and one open case per subject, plan 6 D2/D10; the HrExit
 * omit list of TENANT_CLIENT_OMIT (reasonEnc, interviewEnc); both kept @updatedAt), with the phase 6 columns
 * HrChangeRequest.erasedAt and HrPreJoiner.erasedAt (null by default) and HrmsSettings.hrRecordRetentionYears
 * (8 by default), and payrollMonthLock and payrollMonthSnapshot (phase 7; unique PayrollMonthLock.month and
 * PayrollMonthSnapshot (month, version); the lock row kept @updatedAt, its D4 request columns null and lockForce false
 * by default), with HrChecklistRun.payrollMonth (7 D12: a run's third subject, null by default) and
 * HrmsSettings.payrollExportProfile ("GENERIC" by default). `update`/`updateMany`/`upsert` apply Prisma's atomic
 * `{ increment }` / `{ decrement }` (4a: the template version). Relation filters and nested selects go
 * through RELATIONS below
 * (`userRoles: { some: ... }`, `role: { name }`, `permissions: { some: { permission: { key } } } }`).
 *
 * The properties the concurrency and rollback tests lean on:
 *   - UNIQUE KEYS are enforced the way MySQL does (HrChangeRequest.pendingKey, NULLs never clash),
 *     with a P2002 error;
 *   - $transaction is SERIALISED (one at a time, like the FOR UPDATE row locks) and ROLLED BACK on
 *     throw (every table restored from a snapshot), so a refused write leaves no trace.
 *
 * Use with tests/helpers/tenant-context.ts#runInTenant: the real `prisma` proxy then forwards to
 * this client, and requireTenantContext() answers the org id the test chose.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

type Row = Record<string, any>;

export interface HrChangeWorld {
  hrChangeRequest: Row[];
  user: Row[];
  userRole: Row[];
  role: Row[];
  rolePermission: Row[];
  permission: Row[];
  hrmsSettings: Row[];
  auditLog: Row[];
  notification: Row[];
  employeeProfile: Row[];
  hrDocumentType: Row[];
  hrDocument: Row[];
  hrCompanyPolicy: Row[];
  hrCompanyPolicyVersion: Row[];
  hrPolicyAcknowledgement: Row[];
  /** Gap fix D3 (Lane D): a policy version's file served to a person. */
  hrPolicyVersionOpen: Row[];
  /** Gap fix D1 (Lane D): bytes held for an upload in flight (the meter row is raw SQL only, never modelled). */
  hrStorageReservation: Row[];
  attendanceSite: Row[];
  hrChecklistTemplate: Row[];
  hrChecklistTemplateTask: Row[];
  hrChecklistRun: Row[];
  hrChecklistTask: Row[];
  hrPreJoiner: Row[];
  hrProbationReview: Row[];
  hrExit: Row[];
  hrRetentionCase: Row[];
  payrollMonthLock: Row[];
  payrollMonthSnapshot: Row[];
  /** Programme phase 8, with the two tables its due dates read. */
  hrExitClearance: Row[];
  hrExitHandover: Row[];
  hrExitSettings: Row[];
  hrPayPerson: Row[];
  hrPayRecord: Row[];
  hrPayRound: Row[];
  hrPayRoundLine: Row[];
  hrPaySettings: Row[];
  holiday: Row[];
  globalPlanningSettings: Row[];
  /** Programme phase 1: the organisation, number series and approval chains (textKey and nameKey compare exactly in the database;
   *  the keys are lower case already, so this world's folding never shows). */
  hrDepartment: Row[];
  hrDesignation: Row[];
  hrGrade: Row[];
  hrOrgText: Row[];
  hrNumberSeries: Row[];
  hrApprovalChain: Row[];
  /** Programme phase 2: positions, the plan, requisitions, approval requests and the code counters. */
  hrPosition: Row[];
  hrHeadcountPlan: Row[];
  hrRequisition: Row[];
  hrApprovalRequest: Row[];
  hrApprovalStep: Row[];
  hrCodeCounter: Row[];
  /** Programme phase 3: hiring, and the emails sent to candidates. */
  hrHiringSettings: Row[];
  hrJob: Row[];
  hrCandidate: Row[];
  hrApplication: Row[];
  hrApplicationEvent: Row[];
  hrCandidateFile: Row[];
  /** Bulk résumé upload. */
  hrResumeBatch: Row[];
  hrResumeBatchItem: Row[];
  hrCandidateNotice: Row[];
  /** Programme phase 4: interviews and offers. */
  hrInterviewOfferSettings: Row[];
  hrInterview: Row[];
  hrInterviewer: Row[];
  hrScorecard: Row[];
  hrOffer: Row[];
  hrOfferVersion: Row[];
  hrOfferEvent: Row[];
  /** Programme phase 5: joining, staff letters and equipment. No settings row: the portal is off, the default. */
  hrJoiningSettings: Row[];
  hrJoinerPortal: Row[];
  hrJoinerLink: Row[];
  hrJoinerDetails: Row[];
  hrJoinerPolicyRead: Row[];
  hrJoinerQuestion: Row[];
  hrDocumentHint: Row[];
  hrJoiningPlan: Row[];
  hrBackgroundCheck: Row[];
  hrLetter: Row[];
  hrImageModelCheck: Row[];
  hrAssetSettings: Row[];
  hrAssetType: Row[];
  hrAsset: Row[];
  hrAssetIssue: Row[];
  hrAssetEvent: Row[];
  /** Programme phase 9: the roster. */
  attendanceRosterDay: Row[];
  attendanceRosterSwap: Row[];
  /** Programme phase 6: performance. */
  hrPerfSettings: Row[];
  hrPerfCycle: Row[];
  hrPerfEntry: Row[];
  hrPerfSheet: Row[];
  hrPerfGoalChange: Row[];
  hrPerfCheckIn: Row[];
  hrPerfReview: Row[];
  hrPerfPeerRequest: Row[];
  hrPerfRatingChange: Row[];
  hrPerfReminder: Row[];
  hrImprovementPlan: Row[];
  hrImprovementPlanNote: Row[];
  /** Programme phase 7: HR cases, private reports and expenses. */
  hrHelpdeskSettings: Row[];
  hrCase: Row[];
  hrCaseEvent: Row[];
  hrCaseFile: Row[];
  hrCaseSeen: Row[];
  hrPrivateCase: Row[];
  hrPrivateCaseEvent: Row[];
  hrPrivateCaseReader: Row[];
  hrPrivateCaseFile: Row[];
  hrPrivateCaseAccess: Row[];
  hrExpenseSettings: Row[];
  hrExpenseClaim: Row[];
  hrExpenseLine: Row[];
  hrExpenseReceipt: Row[];
  hrExpenseBatch: Row[];
  hrModuleSettings: Row[];
  hrAnnouncement: Row[];
  hrAnnouncementReceipt: Row[];
  hrSurvey: Row[];
  hrSurveyInvite: Row[];
  hrSurveyAnswer: Row[];
  hrSurveyNamedAnswer: Row[];
  hrTrainingCourse: Row[];
  hrTrainingSession: Row[];
  hrTrainingRule: Row[];
  hrTrainingRecord: Row[];
  hrTrainingCertificate: Row[];
  hrBenefitPlan: Row[];
  hrBenefitCost: Row[];
  hrBenefitWindow: Row[];
  hrBenefitEvent: Row[];
  hrBenefitFamilyMember: Row[];
  hrBenefitEnrolment: Row[];
  hrBenefitCovered: Row[];
  hrBenefitNominee: Row[];
  hrBenefitFile: Row[];
  hrBenefitInsurerFile: Row[];
  hrBenefitInsurerLine: Row[];
  hrLearningCourse: Row[];
  hrLearningLesson: Row[];
  hrLearningProgress: Row[];
  hrLearningAttempt: Row[];
  hrLearningPath: Row[];
  hrLearningPathEnrolment: Row[];
  hrLearningCertificate: Row[];
  hrLearningSuggestion: Row[];
  hrLearningAuthor: Row[];
  hrMediaItem: Row[];
  hrTextTag: Row[];
  hrTextMention: Row[];
  hrSalarySettings: Row[];
  hrSalaryEntry: Row[];
  hrSalaryItem: Row[];
  hrSalaryMovement: Row[];
  hrSalaryRun: Row[];
  hrSalaryResult: Row[];
  hrSalaryNote: Row[];
  hrSalaryCorrection: Row[];
  hrSalaryDeclaration: Row[];
  hrSalaryTaxChoice: Row[];
  hrSalaryClaim: Row[];
  hrSalaryPreviousIncome: Row[];
  hrSalaryProof: Row[];
  hrSalaryFile: Row[];
  hrSalarySettlement: Row[];
  hrSalaryBonusYear: Row[];
  hrSalaryBonusLine: Row[];
  hrServiceConnection: Row[];
  hrServiceRequest: Row[];
  hrServiceTask: Row[];
  hrServiceEvent: Row[];
  hrServiceFile: Row[];
  hrExpenseBatchClaim: Row[];
  hrPolicySection: Row[];
  hrPolicyText: Row[];
  emailLog: Row[];
}

type Table = keyof HrChangeWorld;

/** relation name on a table -> how to reach the related rows. */
const RELATIONS: Partial<Record<Table, Record<string, { table: Table; kind: "one" | "many"; local: string; foreign: string }>>> = {
  user: {
    role: { table: "role", kind: "one", local: "roleId", foreign: "id" },
    userRoles: { table: "userRole", kind: "many", local: "id", foreign: "userId" }
  },
  userRole: {
    role: { table: "role", kind: "one", local: "roleId", foreign: "id" },
    user: { table: "user", kind: "one", local: "userId", foreign: "id" }
  },
  role: {
    permissions: { table: "rolePermission", kind: "many", local: "id", foreign: "roleId" },
    users: { table: "user", kind: "many", local: "id", foreign: "roleId" },
    heldByUsers: { table: "userRole", kind: "many", local: "id", foreign: "roleId" }
  },
  rolePermission: {
    permission: { table: "permission", kind: "one", local: "permissionId", foreign: "id" },
    role: { table: "role", kind: "one", local: "roleId", foreign: "id" }
  }
};

const UNIQUE: Partial<Record<Table, string[]>> = {
  hrChangeRequest: ["pendingKey"],
  role: ["name"],
  permission: ["key"],
  userRole: ["userId+roleId"],
  employeeProfile: ["userId"],
  hrDocumentType: ["name", "code"],
  hrCompanyPolicy: ["singletonKey", "kind+title"],
  hrCompanyPolicyVersion: ["policyId+number", "documentId"],
  hrPolicyAcknowledgement: ["versionId+userId"],
  hrPolicyVersionOpen: ["versionId+userId"],
  // 4a: the seeded template's code, (kind, name), and one OPEN run per (kind, subject) (openKey, S7).
  hrChecklistTemplate: ["code", "kind+name"],
  hrChecklistRun: ["openKey"],
  // 4b: one account per pre-joiner (D9); NULLs (not yet joined) never clash.
  hrPreJoiner: ["userId"],
  // Phase 5: one review per person and checkpoint (D3), and the reminder worker's claim (D12).
  hrProbationReview: ["userId+checkpointDays"],
  // Phase 6: one open exit per person (D2) and one open retention case per subject (D10); NULLs never clash.
  hrExit: ["openKey"],
  hrExitClearance: ["exitId+area"],
  hrExitHandover: ["exitId+kind+itemId"],
  hrPayRecord: ["liveKey", "roundId+userId"],
  hrPayRoundLine: ["roundId+userId"],
  hrRetentionCase: ["openKey"],
  // Phase 7: one lock row per month (D3), one snapshot per (month, version).
  payrollMonthLock: ["month"],
  payrollMonthSnapshot: ["month+version"],
  hrDepartment: ["code"],
  hrGrade: ["nameKey"],
  hrOrgText: ["kind+textKey"],
  hrNumberSeries: ["scope"],
  hrApprovalChain: ["kind"],
  hrPosition: ["code", "holderId"],
  hrHeadcountPlan: ["departmentId+year+quarter"],
  hrRequisition: ["code", "openKey"],
  hrApprovalRequest: ["openKey"],
  hrApprovalStep: ["requestId+sortOrder"],
  hrCodeCounter: ["scope"],
  hrJob: ["code", "requisitionId", "slug"],
  hrCandidate: ["email"],
  hrApplication: ["activeKey"],
  hrCandidateFile: ["currentKey"],
  hrResumeBatchItem: ["batchId+position"],
  hrInterview: ["openKey"],
  hrInterviewer: ["interviewId+userId"],
  hrScorecard: ["interviewId+interviewerId+version"],
  hrOffer: ["code", "openKey", "tokenHash", "preJoinerId"],
  hrOfferVersion: ["offerId+version"],
  hrJoinerLink: ["tokenHash"],
  hrJoinerDetails: ["userId"],
  hrJoinerPolicyRead: ["preJoinerId+versionId"],
  hrJoiningPlan: ["preJoinerId", "userId"],
  hrBackgroundCheck: ["preJoinerId", "userId"],
  hrLetter: ["code+version", "draftKey"],
  hrAssetType: ["name"],
  hrAsset: ["code", "serialKey"],
  hrAssetIssue: ["openKey"],
  hrPerfEntry: ["cycleId+userId"],
  hrPerfReview: ["entryId+kind"],
  hrPerfPeerRequest: ["entryId+authorId"],
  hrPerfReminder: ["cycleId+recipientId+step+day"],
  hrCase: ["code"],
  hrCaseSeen: ["caseId+personId"],
  hrPrivateCase: ["code"],
  hrExpenseClaim: ["code"],
  hrExpenseBatch: ["code"],
  hrExpenseBatchClaim: ["liveKey"],
  hrAnnouncementReceipt: ["announcementId+userId"],
  hrSurveyInvite: ["surveyId+userId"],
  hrSurveyNamedAnswer: ["surveyId+userId"],
  hrTrainingRecord: ["openKey"],
  hrBenefitCost: ["planId+level+validFrom"],
  hrBenefitEvent: ["openKey"],
  hrBenefitEnrolment: ["openKey"],
  hrBenefitCovered: ["enrolmentId+memberId"],
  hrBenefitInsurerFile: ["planId+month"],
  hrLearningProgress: ["recordId+lessonId"],
  hrLearningAttempt: ["openKey", "recordId+lessonId+number"],
  hrLearningPathEnrolment: ["pathId+userId"],
  hrLearningCertificate: ["number", "recordId"],
  hrLearningSuggestion: ["openKey"],
  hrSalaryEntry: ["liveKey"],
  hrSalaryMovement: ["itemId+runId"],
  hrSalaryRun: ["liveKey"],
  hrSalaryResult: ["calcId+userId"],
  hrSalaryNote: ["runId+userId+code"],
  hrSalaryCorrection: ["openKey"],
  hrSalaryDeclaration: ["userId+taxYear"],
  hrSalarySettlement: ["liveKey"],
  hrSalaryBonusYear: ["liveKey"],
  hrSalaryBonusLine: ["bonusId+userId"],
  hrSalaryTaxChoice: ["liveKey"],
  hrServiceRequest: ["openKey"],
  hrServiceTask: ["onceKey"],
  hrServiceEvent: ["deliveryKey"]
};

/** Tables whose primary key is not `id`: a created row gets no generated id. */
const PRIMARY_KEY: Partial<Record<Table, string>> = { employeeProfile: "userId", hrNumberSeries: "scope", hrApprovalChain: "kind", hrCodeCounter: "scope", hrCandidateNotice: "hash", hrPerfSheet: "entryId", hrPolicyText: "versionId", hrJoinerPortal: "preJoinerId", hrJoinerDetails: "preJoinerId", hrDocumentHint: "documentId", hrImageModelCheck: "model" };

/** Tables with an @updatedAt column, which Prisma sets on every create and update. */
const UPDATED_AT: ReadonlySet<Table> = new Set<Table>([
  "employeeProfile",
  "hrDocumentType",
  "hrDocument",
  "hrCompanyPolicy",
  "hrChecklistTemplate",
  "hrChecklistRun",
  "hrChecklistTask",
  "hrPreJoiner",
  "hrProbationReview",
  "hrExit",
  "hrExitClearance",
  "hrExitHandover",
  "hrExitSettings",
  "hrPayPerson",
  "hrPayRecord",
  "hrPayRound",
  "hrPayRoundLine",
  "hrPaySettings",
  "hrRetentionCase",
  "payrollMonthLock",
  "hrDepartment",
  "hrDesignation",
  "hrGrade",
  "hrNumberSeries",
  "hrApprovalChain",
  "hrPosition",
  "hrHeadcountPlan",
  "hrRequisition",
  "hrApprovalRequest",
  "hrApprovalStep",
  "hrHiringSettings",
  "hrJob",
  "hrCandidate",
  "hrApplication",
  "hrInterviewOfferSettings",
  "hrInterview",
  "hrScorecard",
  "hrOffer",
  "hrOfferVersion",
  "hrJoiningSettings",
  "hrJoinerPortal",
  "hrJoinerDetails",
  "hrJoiningPlan",
  "hrBackgroundCheck",
  "hrLetter",
  "hrAssetSettings",
  "hrAssetType",
  "hrAsset",
  "hrAssetIssue",
  "attendanceRosterDay",
  "attendanceRosterSwap",
  "hrPerfCycle",
  "hrPerfEntry",
  "hrImprovementPlan"
]);

/** structuredClone, but a Prisma.Decimal, which that refuses and which never changes, stays itself. */
function cloned<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    if (Prisma.Decimal.isDecimal(value)) return value;
    if (Array.isArray(value)) return value.map((v) => cloned(v)) as T;
    return Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, cloned(v)])) as T;
  }
}

/** Prisma's DbNull / JsonNull write a SQL NULL; anything else is stored as given (cloned). */
function stored(data: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(data)) out[k] = v === Prisma.DbNull || v === Prisma.JsonNull ? null : cloned(v);
  return out;
}

/** Prisma's atomic number update (`{ increment: n }` / `{ decrement: n }`, e.g. 4a's template `version`). */
function atomicDelta(v: unknown): number | null {
  if (!isPlainObject(v)) return null;
  const keys = Object.keys(v);
  if (keys.length !== 1) return null;
  if (keys[0] === "increment") return Number(v.increment);
  if (keys[0] === "decrement") return -Number(v.decrement);
  return null;
}

/** An update's data applied to a row: atomic number operations against the row's current value, the rest
 *  stored as given. */
function applyUpdate(row: Row, data: Row): Row {
  const plain: Row = {};
  for (const [k, v] of Object.entries(data)) {
    const delta = atomicDelta(v);
    if (delta === null) plain[k] = v;
    // NOTE: the world treats NULL as 0 here; Prisma/SQL leave a NULL column NULL (NULL + n is NULL).
    // Every column 4a increments is NOT NULL, so the difference never shows.
    else row[k] = Number(row[k] ?? 0) + delta;
  }
  return Object.assign(row, stored(plain));
}

function stamp(table: Table, row: Row): Row {
  if (UPDATED_AT.has(table)) row.updatedAt = new Date();
  return row;
}

function newRow(table: Table, data: Row): Row {
  const pk = PRIMARY_KEY[table];
  const base: Row = pk ? { createdAt: new Date() } : { id: data.id ?? randomUUID(), createdAt: new Date() };
  return stamp(table, { ...base, ...DEFAULTS[table]?.(), ...stored(data) });
}

/** Column defaults the database fills in, so a created row reads back the way Prisma returns it. */
/** The tenant client's global omit (config/prisma.ts#TENANT_CLIENT_OMIT): these columns come back
 *  only when a `select` names them, so a path that forgets to ask for a sealed column fails here as
 *  it would in production (N3). */
const OMIT: Partial<Record<Table, string[]>> = {
  hrChangeRequest: ["payloadEnc", "beforeEnc", "decisionNoteEnc", "matchIdx"],
  user: ["dateOfBirth", "gender"],
  employeeProfile: [
    "panEnc",
    "uanEnc",
    "bankAccountEnc",
    "bankAccountIdx",
    "legalName",
    "aadhaarLast4",
    "bankIfsc",
    "bankName",
    "accountHolderName",
    "previousWorkEmail"
  ],
  hrDocument: ["dataKeyEnc", "sha256", "storageKey"],
  hrPolicyAcknowledgement: ["ipAddress"],
  // 4b D2: a pre-joiner's personal email and phone come back only when a select names them.
  hrPreJoiner: ["personalEmail", "phone"],
  // Plan 5 D4: a review's free text comes back only when a select names it.
  hrProbationReview: ["strengths", "improvements"],
  // Plan 6 D2/D6: an exit's sealed reason and interview come back only when a select names them.
  hrExit: ["reasonEnc", "interviewEnc"],
  hrExitClearance: ["noteEnc"],
  hrPayRecord: ["payEnc", "noteEnc"],
  hrPayRound: ["budgetEnc", "overBudgetNoteEnc"],
  hrPayRoundLine: ["payEnc", "noteEnc"],
  // Phase 3: contact details, what was sent, the expected pay and the sealed file come back only when a select names them.
  hrCandidate: ["email", "phone", "phoneKey"],
  hrApplication: ["sentName", "sentPhone", "expectedPayEnc", "ipHash"],
  hrCandidateFile: ["dataKeyEnc", "sha256", "storageKey"],
  hrResumeBatchItem: ["detailsEnc"],
  // Phase 4: the budget, an interviewer's own notes, the link, and the sealed pay and letter.
  hrRequisition: ["budgetEnc"],
  hrScorecard: ["notes"],
  hrOffer: ["tokenHash", "answerIpHash"],
  hrOfferVersion: ["payEnc", "letterEnc"],
  // Phase 5: a joiner's link, what they gave, asked and wrote, the background note, and a letter's text and pay.
  hrJoinerLink: ["tokenHash"],
  hrJoinerPortal: ["cannotJoinEnc"],
  hrJoinerDetails: ["dataEnc"],
  hrJoinerQuestion: ["textEnc", "answerEnc"],
  hrBackgroundCheck: ["noteEnc"],
  hrLetter: ["payEnc", "letterEnc"],
  // Phase 6: ratings, and everything typed about a person.
  hrPerfCycle: ["calibrationLog"],
  hrPerfEntry: ["finalRating", "acknowledgementComment", "hrNotes"],
  hrPerfSheet: ["goals", "sentGoals", "note"],
  hrPerfGoalChange: ["reason", "beforeGoals", "afterGoals", "note"],
  hrPerfCheckIn: ["comment"],
  hrPerfReview: ["content", "score", "workFacts", "returnedNote"],
  hrPerfPeerRequest: ["strengths", "improvements"],
  hrPerfRatingChange: ["fromRating", "toRating", "reason"],
  hrImprovementPlan: ["reason", "targets", "support", "extensions", "outcomeNote"],
  hrImprovementPlanNote: ["note"],
  // Phase 7: every sealed text and data key.
  hrCase: ["detailsEnc", "ratingCommentEnc"],
  hrCaseEvent: ["textEnc"],
  hrCaseFile: ["nameEnc", "sha256", "storageKey", "dataKeyEnc"],
  hrExpenseReceipt: ["nameEnc", "sourceSha256", "sha256", "storageKey", "dataKeyEnc"],
  hrSurveyAnswer: ["textEnc", "groupEnc"],
  hrSurveyNamedAnswer: ["answersEnc"],
  hrTrainingCertificate: ["nameEnc", "sha256", "storageKey", "dataKeyEnc"],
  hrBenefitEvent: ["detailsEnc"],
  hrBenefitFamilyMember: ["detailsEnc", "agreedEnc", "pendingEnc"],
  hrBenefitNominee: ["detailsEnc"],
  hrBenefitEnrolment: ["memberNumberEnc"],
  hrBenefitFile: ["nameEnc", "sha256", "storageKey", "dataKeyEnc"],
  hrBenefitInsurerFile: ["sha256"],
  hrBenefitInsurerLine: ["detailsEnc"],
  hrLearningAttempt: ["sheetEnc", "answersEnc"],
  hrSalaryEntry: ["detailsEnc"],
  hrSalaryItem: ["detailsEnc"],
  hrSalaryMovement: ["amountsEnc"],
  hrSalaryRun: ["saltEnc", "totalsEnc"],
  hrSalaryResult: ["inputEnc", "resultEnc", "sumsEnc"],
  hrSalaryNote: ["noteEnc"],
  hrSalaryCorrection: ["detailsEnc", "noteEnc"],
  hrSalaryClaim: ["detailsEnc", "reasonEnc"],
  hrSalaryPreviousIncome: ["detailsEnc", "reasonEnc", "changeReasonEnc"],
  hrSalaryProof: ["nameEnc", "dataKeyEnc"],
  hrSalaryFile: ["reasonEnc"],
  hrSalarySettlement: ["decisionsEnc"],
  hrSalaryBonusYear: ["decisionsEnc", "replacedEnc", "sentBackReasonEnc"],
  hrSalaryBonusLine: ["dataEnc"],
  hrServiceConnection: ["secretsEnc", "webhookSecretEnc"],
  hrServiceRequest: ["noteEnc"],
  hrServiceFile: ["nameEnc", "sha256", "storageKey", "dataKeyEnc"]
};

const DEFAULTS: Partial<Record<Table, () => Row>> = {
  // 4b Task 6: an account created through insertUserTx (conversion) reads back with the columns' defaults, as Prisma returns it.
  user: () => ({ deletedAt: null, isAgent: false, accountType: "EMPLOYEE", avatarUrl: null }),
  hrChangeRequest: () => ({ beforeEnc: null, beforeMasked: null, afterMasked: null, checkerId: null, status: "PENDING", decisionNote: null, decisionNoteEnc: null, viaFallback: false, flag: null, matchIdx: null, pendingKey: null, decidedAt: null, erasedAt: null }),
  // Phase 6 D10: the retention period's column default.
  // Phase 7 D9: the export profile's column default.
  hrmsSettings: () => ({ hrRecordRetentionYears: 8, payrollExportProfile: "GENERIC", positionsEnabled: false, hiringEnabled: false, performanceEnabled: false, helpdeskEnabled: false, expensesEnabled: false, assetsEnabled: false, payEnabled: false, positionRequired: false, overBudgetRule: "ANYONE" }),
  auditLog: () => ({ actorId: null, entityId: null, metadata: null, actorType: "USER", actorLabel: null, ipAddress: null }),
  employeeProfile: () => ({
    personalEmail: null,
    currentAddress: null,
    permanentAddress: null,
    emergencyContacts: null,
    bloodGroup: null,
    maritalStatus: null,
    nationality: null,
    noticePeriodDays: null,
    legalName: null,
    panEnc: null,
    panLast4: null,
    aadhaarLast4: null,
    uanEnc: null,
    uanLast4: null,
    bankAccountEnc: null,
    bankAccountLast4: null,
    bankAccountIdx: null,
    bankIfsc: null,
    bankName: null,
    accountHolderName: null,
    previousWorkEmail: null,
    workEmailChangedAt: null,
    updatedById: null
  }),
  hrDocumentType: () => ({
    code: null,
    description: null,
    uploadNotice: null,
    employeeCanUpload: true,
    requiresVerification: true,
    hasExpiry: false,
    maskedCopyOnly: false,
    sensitive: false,
    retentionYearsAfterExit: 8,
    sortOrder: 0,
    archivedAt: null,
    updatedById: null
  }),
  hrDocument: () => ({
    userId: null,
    preJoinerId: null,
    sha256: null,
    storageKey: null,
    dataKeyEnc: null,
    rejectReason: null,
    expiresOn: null,
    expiryRemindedDays: null,
    expiryReminderAttempts: 0,
    decidedById: null,
    decidedAt: null,
    deletedAt: null,
    deletedById: null,
    purgedAt: null,
    purgedById: null,
    versionGroupId: null,
    version: 1,
    isCurrent: true,
    uploadedSizeBytes: null
  }),
  hrCompanyPolicy: () => ({
    singletonKey: null,
    description: null,
    scopeEmploymentTypes: null,
    scopeSiteIds: null,
    currentVersionId: null,
    archivedAt: null,
    updatedById: null
  }),
  hrCompanyPolicyVersion: () => ({ documentId: null, body: null, changeNote: null, publishedAt: new Date() }),
  hrPolicyAcknowledgement: () => ({ acknowledgedAt: new Date(), ipAddress: null }),
  hrPolicyVersionOpen: () => ({ openedAt: new Date() }),
  hrStorageReservation: () => ({ selfUploaderId: null, createdAt: new Date() }),
  hrChecklistTemplate: () => ({ code: null, description: null, version: 1, archivedAt: null, createdById: null, updatedById: null }),
  hrChecklistTemplateTask: () => ({ description: null, ownerUserId: null, required: true, requiresDocumentTypeId: null }),
  hrChecklistRun: () => ({
    subjectUserId: null,
    preJoinerId: null,
    payrollMonth: null,
    status: "OPEN",
    openKey: null,
    cancelledById: null,
    cancelReason: null,
    completedAt: null,
    cancelledAt: null
  }),
  hrChecklistTask: () => ({
    description: null,
    assigneeId: null,
    assigneeSource: "AUTO",
    requiresDocumentTypeId: null,
    status: "TODO",
    note: null,
    doneById: null,
    doneAt: null,
    lastRemindedOn: null
  }),
  hrPreJoiner: () => ({
    personalEmail: null,
    phone: null,
    designation: null,
    department: null,
    managerId: null,
    siteId: null,
    employmentType: null,
    status: "OFFERED",
    userId: null,
    acceptedAt: null,
    joinedAt: null,
    withdrawnAt: null,
    withdrawReason: null,
    employeeCodeReason: null,
    updatedById: null,
    convertedById: null,
    erasedAt: null
  }),
  hrProbationReview: () => ({
    final: false,
    status: "PENDING",
    reviewerId: null,
    rating: null,
    recommendation: null,
    strengths: null,
    improvements: null,
    remindedAt: null,
    submittedAt: null
  }),
  hrExitClearance: () => ({ state: "OPEN", version: 1, noteEnc: null, clearedById: null, clearedAt: null, remindedOn: null }),
  hrExitHandover: () => ({ version: 1, newOwnerId: null, note: null, doneAt: null, doneById: null }),
  hrExitSettings: () => ({ clearanceOn: false }),
  hrPayPerson: () => ({ version: 0, erasedAt: null }),
  hrPayRecord: () => ({ liveKey: null, payEnc: null, noteEnc: null, offerId: null, roundId: null, endedAs: null, endedAt: null, endRequestId: null, toldOn: null, erasedAt: null }),
  hrPayRound: () => ({
    version: 1,
    cycleId: null,
    budgetEnc: null,
    overBudgetNoteEnc: null,
    managersPropose: false,
    proposeBy: null,
    askedAt: null,
    requestId: null,
    submittedById: null,
    approvedById: null,
    approvedAt: null,
    finishedAt: null
  }),
  hrPayRoundLine: () => ({ version: 1, baseRecordId: null, decision: "OPEN", effectiveFrom: null, payEnc: null, noteEnc: null, designationId: null, applied: null, leftOut: null, promotedAt: null, erasedAt: null }),
  hrPaySettings: () => ({ managersSeePay: false, employeesSeePay: true, includeInPayrollExport: false }),
  hrExit: () => ({
    status: "SUBMITTED",
    openKey: null,
    recordedById: null,
    noticeDays: null,
    policyLastDay: null,
    lastWorkingDate: null,
    managerAcceptedAt: null,
    managerAcceptedById: null,
    acceptedAt: null,
    acceptedById: null,
    requestId: null,
    makerId: null,
    withdrawnAt: null,
    withdrawnById: null,
    completedAt: null,
    deactivationBlockedAt: null,
    reasonEnc: null,
    interviewEnc: null,
    interviewAt: null,
    interviewById: null,
    rehireEligible: null,
    fnfStatus: "PENDING",
    fnfHandedOffAt: null,
    fnfHandedOffById: null,
    fnfSignedOffAt: null,
    fnfSignedOffById: null,
    clearanceRules: null,
    clearanceAskedOn: null,
    fnfDays: null,
    fnfDayKind: null,
    fnfDueOn: null,
    fnfPaidOn: null,
    fnfPaidById: null,
    fnfRemindedOn: null,
    settlementVersion: 1,
    erasedAt: null
  }),
  hrRetentionCase: () => ({
    subjectUserId: null,
    preJoinerId: null,
    openKey: null,
    status: "OPEN",
    holdReason: null,
    holdUntil: null,
    heldById: null,
    heldAt: null,
    lastErasedAt: null,
    closedAt: null
  }),
  // Phase 7 D4: the lock row's columns as Prisma returns them (status and version keep the schema defaults).
  payrollMonthLock: () => ({
    status: "LOCKED",
    version: 1,
    snapshotId: null,
    lockedById: null,
    lockedAt: null,
    unlockedById: null,
    unlockedAt: null,
    unlockReason: null,
    lockRequestedById: null,
    lockRequestedAt: null,
    lockReviewHash: null,
    lockForce: false,
    lockNote: null,
    lockReviewStaleAt: null,
    lockSentBackAt: null,
    lockSentBackById: null,
    lockSentBackReason: null,
    createdAt: new Date()
  }),
  payrollMonthSnapshot: () => ({ forced: false, pendingItems: 0, preparedById: null, createdAt: new Date() }),
  hrDepartment: () => ({ parentId: null, headId: null, costCentre: null, archivedAt: null, updatedById: null }),
  hrDesignation: () => ({ gradeId: null, jobFamily: null, archivedAt: null, updatedById: null }),
  hrGrade: () => ({ archivedAt: null, updatedById: null }),
  hrOrgText: () => ({ isName: false }),
  hrNumberSeries: () => ({ counterYear: null }),
  hrPosition: () => ({ gradeId: null, siteId: null, reportsToId: null, budgeted: false, targetDate: null, replacementForId: null, holderId: null, vacantSince: null, updatedById: null }),
  hrRequisition: () => ({ positionId: null, openKey: null, siteId: null, replacesId: null, experienceMax: null, inBudget: null, budgetEnc: null, recruiterId: null, updatedById: null }),
  hrApprovalRequest: () => ({ fallbackId: null, openKey: null, decidedAt: null }),
  hrApprovalStep: () => ({ personId: null, movedFromId: null, askedAt: null, dueAt: null, decidedAt: null, note: null }),
  hrJob: () => ({ interviewPlan: null, experienceMax: null, closeReason: null, closesOn: null, stages: null, openedAt: null, closedAt: null, updatedById: null }),
  hrCandidate: () => ({ email: null, phone: null, phoneKey: null, talentPool: false, erasedAt: null }),
  hrApplication: () => ({
    activeKey: null,
    hiredAt: null,
    sentName: null,
    sentPhone: null,
    currentCompany: null,
    currentTitle: null,
    experienceYears: null,
    noticeDays: null,
    location: null,
    expectedPayEnc: null,
    answers: null,
    noticeHash: null,
    noticeAcceptedAt: null,
    keepForOtherJobs: false,
    noticeDueAt: null,
    noticeSentAt: null,
    resumeRefused: false,
    ipHash: null,
    addedById: null,
    referredById: null,
    referralRelationship: null,
    referralNote: null,
    rejectionReasonId: null,
    rejectedAt: null,
    rejectedById: null,
    evidence: null,
    erasedAt: null
  }),
  hrApplicationEvent: () => ({ byId: null, fromStageId: null, toStageId: null, text: null }),
  hrResumeBatch: () => ({ busyUntil: null }),
  hrResumeBatchItem: () => ({ reason: null, detailsEnc: null, applicationId: null }),
  hrCandidateFile: () => ({ currentKey: null, sha256: null, storageKey: null, dataKeyEnc: null, uploadedById: null, shreddedAt: null }),
  hrInterview: () => ({ openKey: null, link: null, place: null, note: null, sequence: 0, version: 1, candidateTold: null, candidateInvited: false, noShow: null, cancelNote: null, recruiterRemindedAt: null, updatedById: null }),
  hrInterviewer: () => ({ reminders: 0, remindedAt: null, askedAt: null }),
  hrScorecard: () => ({ strengths: null, concerns: null, recommendation: null, notes: null, submittedAt: null, reopenedAt: null, reopenedById: null, reopenedReason: null }),
  hrJoinerPortal: () => ({ openedAt: null, again: null, cannotJoinAt: null, cannotJoinEnc: null, remindedAt: null, mailsDue: null, mailDueAt: null, mailAttempts: 0, accessEndedAt: null }),
  hrJoinerLink: () => ({ mailedAt: null, endedAt: null, createdById: null }),
  hrJoinerDetails: () => ({ userId: null, requestId: null, tryAt: null, attempts: 0 }),
  hrJoinerPolicyRead: () => ({ openedAt: null, acceptedAt: null }),
  hrJoinerQuestion: () => ({ askedAt: new Date(), answerEnc: null, answeredAt: null, answeredById: null }),
  hrDocumentHint: () => ({ ai: null, checkedAt: null }),
  hrJoiningPlan: () => ({ preJoinerId: null, userId: null, buddyId: null, version: 1, updatedById: null }),
  hrBackgroundCheck: () => ({ preJoinerId: null, userId: null, agreedAt: null, noteEnc: null, reportDocumentId: null, version: 1 }),
  hrLetter: () => ({
    filingTriedAt: null,
    draftKey: null,
    seen: 1,
    preJoinerId: null,
    userId: null,
    skillCategory: null,
    contractEndsOn: null,
    confirmedOn: null,
    usesPay: false,
    letterEnc: null,
    payEnc: null,
    issuedAt: null,
    issuedById: null,
    documentId: null,
    filedAt: null,
    erasedAt: null,
    updatedById: null
  }),
  hrAssetSettings: () => ({ keepersEnabled: false }),
  hrAssetType: () => ({ archivedAt: null }),
  hrAsset: () => ({ serialKey: null, purchasedOn: null, cost: null, warrantyEndsOn: null, siteId: null, reservedUserId: null, reservedPreJoinerId: null, version: 1, updatedById: null }),
  hrAssetIssue: () => ({ openKey: null, issuedById: null, dueBackOn: null, confirmedAt: null, confirmRemindedAt: null, remindedOn: null, returnedOn: null, receivedById: null, conditionIn: null, ended: null }),
  hrAssetEvent: () => ({ byId: null }),
  hrOffer: () => ({
    positionId: null,
    openKey: null,
    version: 1,
    seen: 1,
    tokenHash: null,
    sentAt: null,
    openedAt: null,
    answeredAt: null,
    answerIpHash: null,
    recordedById: null,
    recordedHow: null,
    declineReason: null,
    declineNote: null,
    withdrawNote: null,
    preJoinerId: null,
    positionFilled: null,
    letterDocumentId: null,
    letterFiledAt: null,
    erasedAt: null,
    updatedById: null
  }),
  hrOfferVersion: () => ({ gradeId: null, siteId: null, contractEndsOn: null, payEnc: null, letterEnc: null, submittedAt: null, submittedById: null, sentAt: null, outcome: null }),
  hrOfferEvent: () => ({ byId: null }),
  hrPerfCycle: () => ({ version: 1, scale: null, competencies: null, calibrationLog: null, openedById: null, openedAt: null, closedById: null, closedAt: null }),
  hrPerfEntry: () => ({ reviewerNamed: false, version: 1, departmentId: null, departmentName: null, gradeId: null, goalsLeftOut: false, finalRating: null, lockedAt: null, publishedAt: null, acknowledgedAt: null, acknowledgementComment: null, hrNotes: null, managerToldId: null, erasedAt: null }),
  hrPerfSheet: () => ({ version: 0, goals: null, sentGoals: null, savedAt: null, submittedAt: null, decidedAt: null, decidedById: null, note: null }),
  hrPerfGoalChange: () => ({ reason: null, beforeGoals: null, afterGoals: null, decidedAt: null, decidedById: null, note: null }),
  hrPerfCheckIn: () => ({ progress: null, comment: null }),
  hrPerfReview: () => ({ version: 0, content: null, score: null, workFacts: null, byId: null, savedAt: null, submittedAt: null, returnedNote: null }),
  hrPerfPeerRequest: () => ({ version: 0, strengths: null, improvements: null }),
  hrPerfRatingChange: () => ({ fromRating: null, toRating: null, reason: null }),
  hrImprovementPlan: () => ({ version: 1, reason: null, targets: null, support: null, startedById: null, startedAt: null, readAt: null, extensions: null, outcome: null, outcomeNote: null, closedById: null, closedAt: null, erasedAt: null }),
  hrImprovementPlanNote: () => ({ progress: null, note: null }),
  hrCase: () => ({ version: 1, assigneeId: null, dueAt: null, minutesLeft: null, waitingSince: null, remindedAt: null, escalatedAt: null, resolvedAt: null, closedAt: null, rating: null, ratingCommentEnc: null, personNewsAt: null, deskNewsAt: null, erasedAt: null }),
  hrCaseEvent: () => ({ byId: null, textEnc: null, fromText: null, toText: null }),
  hrCaseFile: () => ({ eventId: null, shreddedAt: null }),
  hrPrivateCaseFile: () => ({ shreddedAt: null }),
  hrExpenseClaim: () => ({ projectId: null, version: 1, total: null, billableTotal: null, rates: [], submittedAt: null, approvedAt: null, paidAt: null, returnedAt: null, returnedById: null, returnNote: null, erasedAt: null }),
  hrExpenseLine: () => ({ rate: null, converted: null, units: null, billable: false }),
  hrExpenseReceipt: () => ({ shreddedAt: null }),
  hrTrainingRecord: () => ({ status: "ASSIGNED", dueOn: null, sessionId: null, completedOn: null, expiresOn: null, returnNote: "", perfEntryId: null, goalId: null, version: 1 }),
  hrTrainingCertificate: () => ({ shreddedAt: null }),
  hrBenefitEnrolment: () => ({ planId: null, level: null, costId: null, currency: null, employeeAmount: null, employerAmount: null, allowanceAmount: null, occasionId: null, openKey: null, endsOn: null, endReason: null, leftOn: null, leftFinal: false, deskToldAt: null, rejectReason: null, decidedById: null, decidedAt: null, memberNumberEnc: null, version: 1 }),
  hrBenefitFamilyMember: () => ({ agreedEnc: null, pendingEnc: null, removedAt: null, version: 1 }),
  hrBenefitFile: () => ({ shreddedAt: null }),
  hrLearningProgress: () => ({ doneAt: null, positionSeconds: 0, extraAttempts: 0, scorm: null }),
  hrLearningAttempt: () => ({ openKey: null, answersEnc: null, endsAt: null, finishedAt: null, scorePercent: null, passed: null, late: false }),
  hrLearningPathEnrolment: () => ({ status: "ACTIVE", ruleId: null, completedAt: null, doneToldAt: null }),
  hrLearningCertificate: () => ({ expiresOn: null }),
  hrLearningSuggestion: () => ({ openKey: null, note: "", status: "OPEN", answeredAt: null }),
  hrSalaryItem: () => ({ version: 1, fromRunId: null, erasedAt: null }),
  hrSalaryResult: () => ({ erasedAt: null, refusalCode: null, refusalText: null }),
  hrSalaryDeclaration: () => ({ version: 0, submittedAt: null, openUntil: null, openedById: null, erasedAt: null }),
  hrServiceConnection: () => ({ testedAt: null, testCode: null, version: 1 }),
  hrServiceRequest: () => ({ applicationId: null, offerId: null, offerVersion: null, url: null, externalId: null, sentHash: null, checks: null, consentOn: null, consentHow: null, consentById: null, consentWithdrawnOn: null, maybeSent: false, result: null, noteEnc: null, errorCode: null, openKey: null, openedOn: null, doneAt: null, version: 1 }),
  hrServiceTask: () => ({ status: "WAITING", attempts: 0, externalId: null, lockedUntil: null, errorCode: null, doneAt: null }),
  hrServiceEvent: () => ({ requestId: null, code: null, byId: null, deliveryKey: null }),
  hrServiceFile: () => ({ shreddedAt: null, filedDocumentId: null })
};

const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v);
/**
 * The comparable form of a value. Strings compare the way every column does under the tables'
 * utf8mb4_unicode_ci collation, a PAD SPACE collation: CASE-INSENSITIVELY and IGNORING TRAILING
 * SPACES. `WHERE id = 'SUBJECT'` and `WHERE id = 'subject '` both find the row whose id is
 * "subject", and the row they return carries the canonical "subject". The B1 tests lean on this: the
 * engine must use the id the database returned, never the id the caller typed.
 */
const cmp = (a: unknown) => (a instanceof Date ? a.getTime() : typeof a === "string" ? a.toLowerCase().replace(/ +$/, "") : a);
/** The range operators, as predicates. */
const RANGE: Record<string, (a: number, b: number) => boolean> = { lte: (a, b) => a <= b, gte: (a, b) => a >= b, lt: (a, b) => a < b, gt: (a, b) => a > b };

export function emptyHrWorld(): HrChangeWorld {
  return {
    hrChangeRequest: [],
    user: [],
    userRole: [],
    role: [],
    rolePermission: [],
    permission: [],
    hrmsSettings: [],
    auditLog: [],
    notification: [],
    employeeProfile: [],
    hrDocumentType: [],
    hrDocument: [],
    hrCompanyPolicy: [],
    hrCompanyPolicyVersion: [],
    hrPolicyAcknowledgement: [],
    hrPolicyVersionOpen: [],
    hrStorageReservation: [],
    attendanceSite: [],
    hrChecklistTemplate: [],
    hrChecklistTemplateTask: [],
    hrChecklistRun: [],
    hrChecklistTask: [],
    hrPreJoiner: [],
    hrProbationReview: [],
    hrExit: [],
    hrRetentionCase: [],
    payrollMonthLock: [],
    payrollMonthSnapshot: [],
    hrExitClearance: [],
    hrExitHandover: [],
    hrExitSettings: [],
    hrPayPerson: [],
    hrPayRecord: [],
    hrPayRound: [],
    hrPayRoundLine: [],
    hrPaySettings: [],
    holiday: [],
    globalPlanningSettings: [],
    hrDepartment: [],
    hrDesignation: [],
    hrGrade: [],
    hrOrgText: [],
    hrNumberSeries: [],
    hrApprovalChain: [],
    hrPosition: [],
    hrHeadcountPlan: [],
    hrRequisition: [],
    hrApprovalRequest: [],
    hrApprovalStep: [],
    hrCodeCounter: [],
    hrHiringSettings: [],
    hrJob: [],
    hrCandidate: [],
    hrApplication: [],
    hrApplicationEvent: [],
    hrCandidateFile: [],
    hrResumeBatch: [],
    hrResumeBatchItem: [],
    hrCandidateNotice: [],
    hrInterviewOfferSettings: [],
    hrInterview: [],
    hrInterviewer: [],
    hrScorecard: [],
    hrOffer: [],
    hrOfferVersion: [],
    hrOfferEvent: [],
    hrJoiningSettings: [],
    hrJoinerPortal: [],
    hrJoinerLink: [],
    hrJoinerDetails: [],
    hrJoinerPolicyRead: [],
    hrJoinerQuestion: [],
    hrDocumentHint: [],
    hrJoiningPlan: [],
    hrBackgroundCheck: [],
    hrLetter: [],
    hrImageModelCheck: [],
    hrAssetSettings: [],
    hrAssetType: [],
    hrAsset: [],
    hrAssetIssue: [],
    hrAssetEvent: [],
    attendanceRosterDay: [],
    attendanceRosterSwap: [],
    hrPerfSettings: [],
    hrPerfCycle: [],
    hrPerfEntry: [],
    hrPerfSheet: [],
    hrPerfGoalChange: [],
    hrPerfCheckIn: [],
    hrPerfReview: [],
    hrPerfPeerRequest: [],
    hrPerfRatingChange: [],
    hrPerfReminder: [],
    hrImprovementPlan: [],
    hrImprovementPlanNote: [],
    hrHelpdeskSettings: [],
    hrCase: [],
    hrCaseEvent: [],
    hrCaseFile: [],
    hrCaseSeen: [],
    hrPrivateCase: [],
    hrPrivateCaseEvent: [],
    hrPrivateCaseReader: [],
    hrPrivateCaseFile: [],
    hrPrivateCaseAccess: [],
    hrExpenseSettings: [],
    hrExpenseClaim: [],
    hrExpenseLine: [],
    hrExpenseReceipt: [],
    hrExpenseBatch: [],
    hrModuleSettings: [],
    hrAnnouncement: [],
    hrAnnouncementReceipt: [],
    hrSurvey: [],
    hrSurveyInvite: [],
    hrSurveyAnswer: [],
    hrSurveyNamedAnswer: [],
    hrTrainingCourse: [],
    hrTrainingSession: [],
    hrTrainingRule: [],
    hrTrainingRecord: [],
    hrTrainingCertificate: [],
    hrBenefitPlan: [],
    hrBenefitCost: [],
    hrBenefitWindow: [],
    hrBenefitEvent: [],
    hrBenefitFamilyMember: [],
    hrBenefitEnrolment: [],
    hrBenefitCovered: [],
    hrBenefitNominee: [],
    hrBenefitFile: [],
    hrBenefitInsurerFile: [],
    hrBenefitInsurerLine: [],
    hrLearningCourse: [],
    hrLearningLesson: [],
    hrLearningProgress: [],
    hrLearningAttempt: [],
    hrLearningPath: [],
    hrLearningPathEnrolment: [],
    hrLearningCertificate: [],
    hrLearningSuggestion: [],
    hrLearningAuthor: [],
    hrMediaItem: [],
    hrTextTag: [],
    hrTextMention: [],
    hrSalarySettings: [],
    hrSalaryEntry: [],
    hrSalaryItem: [],
    hrSalaryMovement: [],
    hrSalaryRun: [],
    hrSalaryResult: [],
    hrSalaryNote: [],
    hrSalaryCorrection: [],
    hrSalaryDeclaration: [],
    hrSalaryTaxChoice: [],
    hrSalaryClaim: [],
    hrSalaryPreviousIncome: [],
    hrSalaryProof: [],
    hrSalaryFile: [],
    hrSalarySettlement: [],
    hrSalaryBonusYear: [],
    hrSalaryBonusLine: [],
    hrServiceConnection: [],
    hrServiceRequest: [],
    hrServiceTask: [],
    hrServiceEvent: [],
    hrServiceFile: [],
    hrExpenseBatchClaim: [],
    hrPolicySection: [],
    hrPolicyText: [],
    emailLog: []
  };
}

function relatedRows(world: HrChangeWorld, table: Table, row: Row, key: string): { kind: "one" | "many"; rows: Row[]; table: Table } | null {
  const rel = RELATIONS[table]?.[key];
  if (!rel) return null;
  const rows = world[rel.table].filter((r) => cmp(r[rel.foreign]) === cmp(row[rel.local]));
  return { kind: rel.kind, rows, table: rel.table };
}

function matchScalar(value: unknown, cond: unknown): boolean {
  if (cond === undefined) return true;
  if (cond === null) return value === null || value === undefined;
  if (isPlainObject(cond)) {
    for (const [op, arg] of Object.entries(cond)) {
      const v = cmp(value) as number;
      const a = cmp(arg) as number;
      if (["lt", "lte", "gt", "gte"].includes(op) && (value === null || value === undefined)) return false;
      if (op === "in" && !(arg as unknown[]).map(cmp).includes(cmp(value))) return false;
      if (op === "notIn" && (arg as unknown[]).map(cmp).includes(cmp(value))) return false;
      if (op === "not" && (arg === null ? value === null || value === undefined : isPlainObject(arg) ? matchScalar(value, arg) : cmp(value) === cmp(arg))) return false;
      if (op === "equals" && cmp(value) !== cmp(arg)) return false;
      // LIKE under the case-insensitive collation (Prisma escapes the wildcards); `mode` is ignored.
      if (op === "contains" && !(typeof value === "string" && value.toLowerCase().includes(String(arg).toLowerCase()))) return false;
      if (op === "startsWith" && !(typeof value === "string" && value.toLowerCase().startsWith(String(arg).toLowerCase()))) return false;
      if (op === "endsWith" && !(typeof value === "string" && value.toLowerCase().endsWith(String(arg).toLowerCase()))) return false;
      if (RANGE[op] && !RANGE[op](v, a)) return false;
    }
    return true;
  }
  return cmp(value) === cmp(cond);
}

export function matchWhere(world: HrChangeWorld, table: Table, row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (key === "OR") {
      if (!(cond as Record<string, unknown>[]).some((w) => matchWhere(world, table, row, w))) return false;
      continue;
    }
    if (key === "AND") {
      const all = Array.isArray(cond) ? cond : [cond];
      if (!(all as Record<string, unknown>[]).every((w) => matchWhere(world, table, row, w))) return false;
      continue;
    }
    if (key === "NOT") {
      const all = Array.isArray(cond) ? cond : [cond];
      if ((all as Record<string, unknown>[]).some((w) => matchWhere(world, table, row, w))) return false;
      continue;
    }
    const rel = relatedRows(world, table, row, key);
    if (rel) {
      const c = cond as Record<string, unknown>;
      const target = rel.table;
      if (rel.kind === "many") {
        if ("some" in c && !rel.rows.some((r) => matchWhere(world, target, r, c.some as Record<string, unknown>))) return false;
        if ("none" in c && rel.rows.some((r) => matchWhere(world, target, r, c.none as Record<string, unknown>))) return false;
        if ("every" in c && !rel.rows.every((r) => matchWhere(world, target, r, c.every as Record<string, unknown>))) return false;
      } else {
        const inner = "is" in c ? (c.is as Record<string, unknown>) : c;
        if (!rel.rows[0] || !matchWhere(world, target, rel.rows[0], inner)) return false;
      }
      continue;
    }
    // A compound key: { interviewId_userId: { interviewId, userId } }.
    if (key.includes("_") && !(key in row)) {
      if (!matchWhere(world, table, row, cond as Record<string, unknown>)) return false;
      continue;
    }
    if (!matchScalar(row[key], cond)) return false;
  }
  return true;
}

/** select = ONLY the named fields (nested through RELATIONS); include = the whole row plus relations. */
function shape(world: HrChangeWorld, table: Table, row: Row | undefined, args: { select?: Row; include?: Row; omit?: Row }): Row | null {
  if (!row) return null;
  const nested = (key: string, spec: unknown) => {
    const rel = relatedRows(world, table, row, key);
    if (!rel) return undefined;
    const sub = spec === true ? {} : (spec as Row);
    const shapeOne = (r: Row) => shape(world, rel.table, r, { select: sub.select, include: sub.include });
    let list = rel.rows;
    if (sub.where) list = list.filter((r) => matchWhere(world, rel.table, r, sub.where));
    return rel.kind === "many" ? list.map(shapeOne) : list[0] ? shapeOne(list[0]) : null;
  };
  if (args.select) {
    const out: Row = {};
    for (const [k, v] of Object.entries(args.select)) {
      if (!v) continue;
      out[k] = RELATIONS[table]?.[k] ? nested(k, v) : cloned(row[k]);
    }
    return out;
  }
  const out: Row = cloned(row);
  for (const k of OMIT[table] ?? []) if (args.omit?.[k] !== false) delete out[k];
  for (const [k, v] of Object.entries(args.include ?? {})) if (v) out[k] = nested(k, v);
  return out;
}

function p2002(table: Table, target: string) {
  return Object.assign(new Error(`Unique constraint failed on ${target}`), { code: "P2002", meta: { modelName: table, target: [target] } });
}

/** MySQL semantics: a unique index ignores rows where any of its columns is NULL. */
function uniqueCheck(table: Table, rows: Row[], row: Row) {
  for (const k of UNIQUE[table] ?? []) {
    const cols = k.split("+");
    if (cols.some((c) => row[c] == null)) continue;
    if (rows.some((r) => r !== row && cols.every((c) => cmp(r[c]) === cmp(row[c])))) throw p2002(table, k);
  }
}

function sortBy(list: Row[], orderBy: unknown): Row[] {
  const orders = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []) as Record<string, "asc" | "desc">[];
  return [...list].sort((a, b) => {
    for (const o of orders) {
      const [k, dir] = Object.entries(o)[0];
      const x = cmp(a[k]) as number;
      const y = cmp(b[k]) as number;
      if (x === y || (x == null && y == null)) continue;
      // MySQL: NULL sorts before every value ascending, after every value descending.
      const less = x == null ? true : y == null ? false : x < y;
      return (less ? -1 : 1) * (dir === "desc" ? -1 : 1);
    }
    return 0;
  });
}

/** Every call, by "<table>.<method>", so a test can count queries (the no-N+1 checks). */
export type CallLog = string[];

function model(world: HrChangeWorld, table: Table, calls: CallLog) {
  const rows = () => world[table];
  const log = (m: string) => calls.push(`${table}.${m}`);
  const find = (where?: Row) => rows().filter((r) => matchWhere(world, table, r, where));
  return {
    findUnique: async (args: { where: Row; select?: Row; include?: Row }) => (log("findUnique"), shape(world, table, find(args.where)[0], args)),
    /** 4b Task 6: prepareUserCreate reads the role row this way. Missing -> Prisma's P2025. */
    findUniqueOrThrow: async (args: { where: Row; select?: Row; include?: Row }) => {
      log("findUniqueOrThrow");
      const row = find(args.where)[0];
      if (!row) throw Object.assign(new Error("No record was found for a query."), { code: "P2025" });
      return shape(world, table, row, args);
    },
    findFirst: async (args: { where?: Row; select?: Row; include?: Row; orderBy?: unknown } = {}) => (log("findFirst"), shape(world, table, sortBy(find(args.where), args.orderBy)[0], args)),
    findMany: async (args: { where?: Row; select?: Row; include?: Row; omit?: Row; orderBy?: unknown; take?: number; skip?: number } = {}) => {
      log("findMany");
      const list = sortBy(find(args.where), args.orderBy).slice(args.skip ?? 0, (args.skip ?? 0) + (args.take ?? 1e9));
      return list.map((r) => shape(world, table, r, args));
    },
    count: async (args: { where?: Row } = {}) => (log("count"), find(args.where).length),
    /** `_sum` and `_max`, the way SQL SUM answers: NULL over no rows, NULL values skipped (3b quota). */
    aggregate: async (args: { where?: Row; _sum?: Row; _max?: Row } = {}) => {
      log("aggregate");
      const hit = find(args.where);
      const out: Row = {};
      if (args._sum) {
        const sums: Row = {};
        for (const [k, on] of Object.entries(args._sum)) {
          if (!on) continue;
          const values = hit.map((r) => r[k]).filter((v) => v !== null && v !== undefined);
          sums[k] = values.length === 0 ? null : values.reduce((s: number, v) => s + Number(v), 0);
        }
        out._sum = sums;
      }
      if (args._max) {
        out._max = Object.fromEntries(
          Object.keys(args._max).map((k) => [k, hit.map((r) => r[k] ?? null).reduce((a, b) => (b !== null && (a === null || (cmp(b) as number) > (cmp(a) as number)) ? b : a), null)])
        );
      }
      return out;
    },
    /** `by` + `_max` and/or `_count`, with `having` on a `_max` and `orderBy` on a `_max` (3b Expiring view: each person and
     *  type's latest expiry; 4a: each template's task count). NULLs are skipped by MAX and by COUNT(column), as SQL does
     *  (`_count: { _all: true }` is COUNT(*)); NULL keys form their own group. */
    groupBy: async (args: { by: string[]; where?: Row; _max?: Row; _count?: Row; having?: Row; orderBy?: Row | Row[]; take?: number }) => {
      log("groupBy");
      const groups = new Map<string, Row[]>();
      for (const r of find(args.where)) {
        const key = args.by.map((k) => String(cmp(r[k]))).join("\u0000");
        groups.set(key, [...(groups.get(key) ?? []), r]);
      }
      let out: Row[] = [...groups.values()].map((members) => {
        const g: Row = Object.fromEntries(args.by.map((k) => [k, members[0][k]]));
        if (args._max) {
          g._max = {};
          for (const [k, on] of Object.entries(args._max)) {
            if (!on) continue;
            const values = members.map((m) => m[k]).filter((v) => v !== null && v !== undefined);
            g._max[k] = values.length === 0 ? null : values.reduce((a, b) => ((cmp(b) as number) > (cmp(a) as number) ? b : a));
          }
        }
        if (args._count) {
          g._count = {};
          for (const [k, on] of Object.entries(args._count)) {
            if (on) g._count[k] = k === "_all" ? members.length : members.filter((m) => m[k] !== null && m[k] !== undefined).length;
          }
        }
        return g;
      });
      for (const [field, cond] of Object.entries(args.having ?? {})) out = out.filter((g) => matchScalar(g._max?.[field], (cond as Row)._max));
      const orders: Row[] = [args.orderBy ?? []].flat();
      out.sort((a, b) => {
        for (const o of orders) {
          const [field, dir] = Object.entries(o._max as Row)[0];
          const x = cmp(a._max[field]) as number;
          const y = cmp(b._max[field]) as number;
          if (x === y) continue;
          return (x < y ? -1 : 1) * (dir === "desc" ? -1 : 1);
        }
        return 0;
      });
      return out.slice(0, args.take ?? 1e9).map((g) => cloned(g));
    },
    create: async (args: { data: Row; select?: Row; include?: Row }) => {
      log("create");
      const row = newRow(table, args.data);
      uniqueCheck(table, rows(), row);
      rows().push(row);
      return shape(world, table, row, args);
    },
    /** All or nothing, as one INSERT statement is (3b Task 5: dispatchInAppToMany's notification rows). */
    createMany: async (args: { data: Row[]; skipDuplicates?: boolean }) => {
      log("createMany");
      const created = args.data.map((data) => newRow(table, data));
      if (args.skipDuplicates) {
        const kept = created.filter((row) => {
          try {
            uniqueCheck(table, [...rows(), row], row);
          } catch {
            return false;
          }
          rows().push(row);
          return true;
        });
        return { count: kept.length };
      }
      const all = [...rows(), ...created];
      for (const row of created) uniqueCheck(table, all, row);
      rows().push(...created);
      return { count: created.length };
    },
    update: async (args: { where: Row; data: Row; select?: Row }) => {
      log("update");
      const r = find(args.where)[0];
      if (!r) throw Object.assign(new Error("Record to update not found."), { code: "P2025" });
      const before = { ...r };
      stamp(table, applyUpdate(r, args.data));
      try {
        uniqueCheck(table, rows(), r);
      } catch (e) {
        Object.keys(r).forEach((k) => delete r[k]);
        Object.assign(r, before);
        throw e;
      }
      return shape(world, table, r, args);
    },
    updateMany: async (args: { where?: Row; data: Row }) => {
      log("updateMany");
      const hit = find(args.where);
      // One statement: all rows or none. A row that would break a unique key (4a: a conditional
      // updateMany setting an openKey another OPEN run holds) fails the whole statement with P2002,
      // and every row is restored, as update() does for its one row.
      const before = hit.map((r) => ({ ...r }));
      try {
        for (const r of hit) stamp(table, applyUpdate(r, args.data));
        for (const r of hit) uniqueCheck(table, rows(), r);
      } catch (e) {
        hit.forEach((r, i) => {
          Object.keys(r).forEach((k) => delete r[k]);
          Object.assign(r, before[i]);
        });
        throw e;
      }
      return { count: hit.length };
    },
    upsert: async (args: { where: Row; create: Row; update: Row; select?: Row; include?: Row }) => {
      log("upsert");
      const r = find(args.where)[0];
      if (r) return shape(world, table, stamp(table, applyUpdate(r, args.update)), args);
      const row = newRow(table, args.create);
      uniqueCheck(table, rows(), row);
      rows().push(row);
      return shape(world, table, row, args);
    },
    deleteMany: async (args: { where?: Row } = {}) => {
      log("deleteMany");
      const keep = rows().filter((r) => !matchWhere(world, table, r, args.where));
      const count = rows().length - keep.length;
      rows().splice(0, rows().length, ...keep);
      return { count };
    }
  };
}

/** One raw statement: the template text with "?" for each value, and the values (a Prisma.join
 *  list flattened), so a test can check which rows were locked, how, and in what order. */
export interface RawStatement {
  sql: string;
  values: unknown[];
}

export interface HrWorldClient {
  client: Record<string, any>;
  calls: CallLog;
  raw: RawStatement[];
}

/** A tagged-template call ($queryRaw`...`) as text plus flattened values. */
function rawStatement(strings: TemplateStringsArray | string[], values: unknown[]): RawStatement {
  const flat: unknown[] = [];
  for (const v of values) {
    const inner = (v as { values?: unknown[] } | null)?.values;
    if (Array.isArray(inner)) flat.push(...inner);
    else flat.push(v);
  }
  return { sql: [...strings].join("?").replace(/\s+/g, " ").trim(), values: flat };
}

export function hrWorldClient(world: HrChangeWorld): HrWorldClient {
  const calls: CallLog = [];
  const raw: RawStatement[] = [];
  let lock: Promise<unknown> = Promise.resolve();
  const tables = Object.keys(world) as Table[];
  const client: Record<string, any> = Object.fromEntries(tables.map((t) => [t, model(world, t, calls)]));
  // Nobody here has ever chatted: the export and the erase of Buddy Chat are tested on a real database (tests/integration/buddy-upkeep).
  const noRows = { findMany: async () => [], findFirst: async () => null, findUnique: async () => null, count: async () => 0 };
  for (const table of ["buddyChat", "buddyChatMember", "buddyMessage", "buddyReaction", "buddyDraft", "buddySaved", "buddyContact", "buddyMention", "buddyPersonChoice", "buddyRulesAccepted", "buddyReport", "buddyReportCopy", "buddyReportEvent", "buddyFile", "buddyBlob", "buddyPendingSend", "buddyPin", "buddyReportFile", "buddyInvestigation", "buddyInvestigationPerson", "buddyInvestigationApproval", "buddyInvestigationApprover", "buddyInvestigationProposal", "buddyPrivatePerson", "buddyPrivateDevice", "buddyPrivateEvent", "buddyPrivateChat", "buddyPrivateMessage"]) client[table] = noRows;
  // Nor has a device that gets notifications, unless a test brings one.
  for (const table of ["pushDevice", "pushPersonChoice", "pushApproval", "deviceKey"]) client[table] ??= noRows;
  // Row locks (SELECT ... FOR UPDATE / FOR SHARE) are what the serialised $transaction already
  // models; the statements are recorded in `raw` so a test can check the lock order (D10), the
  // settings share lock (N6) and the HrDocumentType locks (3a: FOR UPDATE before a type edit counts
  // documents, LOCK IN SHARE MODE on the upload path, then the upload's User-row FOR UPDATE), and the
  // 3b HrCompanyPolicy locks (D15: FOR UPDATE before a publish, edit or archive, LOCK IN SHARE MODE
  // before an acceptance; always before any User row), and the 4a checklist locks (D11: template ->
  // run -> task -> User; HrChecklistTemplate LOCK IN SHARE MODE on a start and FOR UPDATE on an edit or
  // archive, HrChecklistRun FOR UPDATE on every task action, cancel and sync, the sync's User LOCK IN
  // SHARE MODE read of the subject, and never a User row FOR UPDATE on a 4a path), and the 4b pre-joiner locks
  // (D13: the HrPreJoiner row FIRST, FOR UPDATE on an edit, accept, withdraw, convert or document action, LOCK
  // IN SHARE MODE on a start for a pre-joiner and the pre-joiner sync; then template -> run -> task -> User).
  client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => (calls.push("$queryRaw"), raw.push(rawStatement(strings, values)), []);
  client.$executeRaw = async () => (calls.push("$executeRaw"), 0);
  client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => {
    const run = lock.then(async () => {
      calls.push("$transaction");
      const snapshot = cloned(world);
      try {
        return await fn(client);
      } catch (error) {
        for (const t of tables) world[t].splice(0, world[t].length, ...snapshot[t]);
        throw error;
      }
    });
    lock = run.catch(() => undefined);
    return run;
  };
  return { client, calls, raw };
}

/* ------------------------------ builders ------------------------------ */

/** The hr:* grants as seeded (prisma/seed.ts#tenantRoleGrants and 20261214100000_hrms_roles). */
export const HR_GRANTS: Record<string, string[]> = {
  SUPER_ADMIN: ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll", "hr:hiring"],
  HR_ADMIN: ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll", "hr:hiring"],
  HR: ["hr:view", "hr:manage", "hr:documents:sensitive", "hr:payroll"],
  ADMIN: [],
  MANAGER: [],
  TEAM_LEAD: [],
  EMPLOYEE: [],
  RECRUITER: ["hr:hiring"]
};

export const roleId = (name: string) => `role-${name}`;

/** Every role and its hr:* grants. */
export function seedHrRoles(world: HrChangeWorld): void {
  const keys = [...new Set(Object.values(HR_GRANTS).flat())];
  for (const key of keys) world.permission.push({ id: `perm-${key}`, key });
  for (const [name, grants] of Object.entries(HR_GRANTS)) {
    world.role.push({ id: roleId(name), name });
    for (const key of grants) world.rolePermission.push({ roleId: roleId(name), permissionId: `perm-${key}` });
  }
}

/** An ACTIVE human whose active role is `role`, also holding `held` (UserRole rows, the active one included). */
export function addHrUser(world: HrChangeWorld, u: { id: string; role: string; held?: string[] } & Row): Row {
  const { held = [], role, ...rest } = u;
  const row: Row = {
    name: `Person ${u.id}`,
    email: `${u.id}@example.test`,
    status: "ACTIVE",
    deletedAt: null,
    isAgent: false,
    accountType: "EMPLOYEE",
    avatarUrl: null,
    designation: null,
    department: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...rest,
    roleId: roleId(role)
  };
  world.user.push(row);
  for (const name of new Set([role, ...held])) world.userRole.push({ id: `ur-${u.id}-${name}`, userId: u.id, roleId: roleId(name) });
  return row;
}

/** The permissions a user's ACTIVE role grants (what req.user.permissions carries). */
export function permissionsOf(role: string): string[] {
  return [...(HR_GRANTS[role] ?? [])];
}

export function setFallback(world: HrChangeWorld, on: boolean): void {
  const row = world.hrmsSettings.find((r) => r.id === "global");
  if (row) row.checkerFallbackToSuperAdmin = on;
  else world.hrmsSettings.push({ id: "global", enabled: true, checkerFallbackToSuperAdmin: on, updatedById: null, updatedAt: new Date(), createdAt: new Date() });
}
