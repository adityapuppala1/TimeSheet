/**
 * HRMS phase 6: THE ANONYMISER (spec section 7 (2) and its phase 6 TODOs; plan 6 D10, D11, D14). One planner
 * (planHrErase: what is due, what is kept, what blocks) and one apply (eraseHrSubjectTx) that both erase paths use:
 * the RETENTION_ERASE request for a former employee (retention-erase.handler.ts, a checker approves it) and the
 * candidate erase (pre-joiner-erase.ts). A CANDIDATE ERASE HAS NO CHECKER (D10): the engine's subject is a User and a
 * candidate never was one, so that path asks for hr:config AND hr:approve, a preview hash and the typed "ERASE".
 *
 * D11, WHAT AN ERASE DOES, only to the DUE items (retention-rules.ts):
 *   - EmployeeProfile: the row is deleted (every encrypted value, the blind index, the names, the addresses, the
 *     contacts, the blood group, previousWorkEmail and workEmailChangedAt go with it). User.dateOfBirth and gender are
 *     nulled; the rest of the User row stays (timesheets, tickets and payroll history hang off it).
 *   - HrDocument: crypto-shredded exactly as DOCUMENT_PURGE does it (purgeHrDocumentTx), fileName "Erased", label and rejectReason
 *     null. The bytes become unreadable at the commit; the file is unlinked after it (removeErasedHrDocumentFiles) or
 *     by the daily sweep.
 *   - HrExit: reasonEnc, interviewEnc and rehireEligible null, erasedAt set (type, status and days stay: attrition). The notes of its
 *     clearance and handover go with it (programme phase 8 D27).
 *   - Pay (phase 8 D27): the figures and notes of their records and of their lines in pay reviews; ids, days and reasons stay.
 *   - Salary: amounts and texts, on the clock of wage records (hr-salary/subject-record.ts); a run keeps its own numbers.
 *   - Checklists: HrChecklistRun.cancelReason and HrChecklistTask.note null on the person's runs (all closed: a blocker).
 *   - HrProbationReview: strengths, improvements, rating and recommendation null (the row stays as a stub).
 *   - HrChangeRequest (decided ones): reason "Erased", payloadEnc "", every mask, the sealed before value and the blind
 *     index null, erasedAt set (the engine then answers 409 HR_REQUEST_ERASED on a view or a reveal).
 *   - HrPreJoiner (the JOINED one linked by userId, or the candidate): name "Former candidate", contact, designation and
 *     department null, erasedAt set.
 *   - HrPolicyAcknowledgement: ipAddress null (the acceptance itself stays as proof).
 *   - Positions, requisitions and approval steps (programme phase 2 D13): the reason of a position that replaces the person and
 *     the justification of a requisition that does or that they raised become "Erased"; the notes on those requests, and the
 *     notes they wrote themselves, null. The records stay: they are the company's.
 *   - Applications (phase 3): how they knew someone they referred, and the notes they wrote on candidates, null.
 *   - HR help requests and expense claims (phase 7 D32): texts, names, comments and files; dates, amounts, categories and projects
 *     stay. Private reports are not touched, and not counted: they have their own clock (hr-private-cases/maintenance.ts).
 *   - Joining records (programme phase 5 D33): what they typed, asked and read, the plan and the background check go; an issued letter
 *     keeps its number and days. Notes on equipment they had go. The emails to their private address leave the mail log.
 *   - Buddy Chat (buddy/subject-record.ts): their messages are emptied; reactions, drafts, saved messages and buddies go. Of Private
 *     chat (buddy/private/records.ts) everything goes but the ids of their messages, for 90 days.
 *   - The hr.* audit rows about the person: the listed free-text keys removed (audit-scrub.ts), with the record items.
 * It writes hr.retention_erased { caseId, subjectKind, counts }: ids and counts, never a name. No notice goes to anyone.
 *
 * NEVER ERASED (D10), re-checked here under the caller's locks, whatever the preview said: an ACTIVE or
 * PENDING_VERIFICATION person (a reactivation that committed first wins), an open exit, an OPEN checklist run, a PENDING
 * HR request about them (other than the erase itself), a hold in force, a chat they were in that is held because of somebody
 * else (buddy/hold.ts). Each is a blocker code; an erase with any is 409
 * HR_RETENTION_BLOCKED (the first blocker's fixed text) and writes nothing. An erase whose plan hashes differently from
 * the preview HR saw is 409 HR_RETENTION_CHANGED and writes nothing. A second apply finds nothing due: counts 0.
 *
 * D14, LOCKS (the caller takes them, then calls eraseHrSubjectTx in the same transaction):
 *   - RETENTION_ERASE: the engine's User rows (subject and checker, ascending) -> the request row -> HrRetentionCase
 *     FOR UPDATE -> plain updates (profile, documents, closed runs and tasks, reviews, requests, pre-joiner, acks, audit).
 *     The person's chats come last, by id (buddy/subject-record.ts).
 *   - The candidate erase: HrPreJoiner FOR UPDATE -> HrRetentionCase FOR UPDATE -> plain updates.
 * Everything is one transaction: a failure part-way rolls back the whole erase, never a half-anonymised person.
 *
 * COVERAGE. HR_ANONYMISER_HANDLES says what this file does to every column the subject inventory marks for erasure; an
 * inventory column marked for erasure and not handled here makes every erase throw (fail closed), and
 * hr-anonymiser.test.ts pins that the list is complete.
 */
import type { Prisma } from "@prisma/client";
import { HR_RETENTION_BLOCKER_TEXT, hrRetentionUntil, hrRetentionYearsSchema, isRestrictedHrDocumentType, type HrDocumentCategory, type HrRetentionBlocker } from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { AppError } from "../../middleware/error.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { auditTx } from "../audit.service.js";
import { erasePerfTx, perfEraseItems } from "../hr-performance/erase.js";
import { purgeHrDocumentTx, sweepPurgedHrDocumentFiles } from "../hr-documents/document-purge.handler.js";
import { countHrAuditRowsToScrub, hrAuditRowsAboutSubjectWhere, scrubHrAuditRowsTx } from "./audit-scrub.js";
import {
  HR_RETENTION_CATEGORIES,
  hrPreJoinerRetentionDay,
  hrPreJoinerRetentionPlan,
  hrRetentionHoldInForce,
  hrRetentionPlan,
  hrRetentionPreviewHash,
  type HrRecordCategory,
  type HrRetentionDocumentFact,
  type HrRetentionPlan
} from "./retention-rules.js";
import { emptyHrOffersOfJoinersTx } from "../hr-offers/erase.js";
import { eraseRosterTx, rosterEraseItems } from "../attendance-roster/subject-record.js";
import { announcementEraseItems, eraseAnnouncementsTx } from "../hr-announcements/subject-record.js";
import { eraseSurveysTx, surveyEraseItems } from "../hr-surveys/subject-record.js";
import { eraseSalaryTx, salaryEraseItems } from "../hr-salary/subject-record.js";
import { eraseTrainingTx, trainingEraseItems } from "../hr-training/subject-record.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { sweepSoon } from "../buddy/files/rows.js";
import { benefitEraseItems, eraseBenefitsTx, hasWaitingBenefitChoice } from "../hr-benefits/subject-record.js";
import { eraseLearningTx, learningEraseItems } from "../hr-learning/subject-record.js";
import { openReportsAbout } from "../buddy/reports/upkeep.js";
import { buddyEraseItems, buddyHoldsErase, eraseBuddyTx } from "../buddy/subject-record.js";
import { assetEraseItems, eraseAssetsTx } from "../hr-assets/subject-record.js";
import { eraseJoiningTx, forgetHrJoinerEmailsTx, joiningEraseItems } from "../hr-joining/subject-record.js";
import { eraseExpensesTx, expenseEraseItems, hasOpenExpenseClaim } from "../hr-expenses/subject-record.js";
import { caseEraseItems, eraseCasesTx } from "../hr-helpdesk/subject-record.js";
import { eraseExitWorkTx } from "../hr-exit-work/subject-record.js";
import { erasePayTx, inOpenPayReview, payEraseItems } from "../hr-pay/subject-record.js";
import { HR_SUBJECT_INVENTORY } from "./subject-inventory.js";

export const HR_RETENTION_CASE_ENTITY = "HrRetentionCase";
export const HR_ERASED_TEXT = "Erased";
export const HR_FORMER_CANDIDATE_NAME = "Former candidate";
const SETTINGS_ID = "global";
const DEFAULT_RECORD_YEARS = 8;

export type HrEraseSubject = { kind: "USER"; userId: string } | { kind: "PRE_JOINER"; preJoinerId: string };

/* ------------------------------------------------------------------ *
 * Errors (fixed texts, stable codes; never a name, a date or an id)
 * ------------------------------------------------------------------ */

export const hrRetentionCaseNotFound = () => new AppError(404, "Retention case not found.", { code: "HR_RETENTION_CASE_NOT_FOUND" });
export const hrRetentionForbidden = () => new AppError(403, "You can't manage HR record retention.", { code: "HR_RETENTION_FORBIDDEN" });
export const hrRetentionChanged = () => new AppError(409, "The records changed since the preview. Preview again.", { code: "HR_RETENTION_CHANGED" });
export const hrRetentionWrongSubject = () =>
  new AppError(409, "This kind of record is erased another way.", { code: "HR_RETENTION_WRONG_SUBJECT" });
export const hrRetentionBlocked = (blocker: HrRetentionBlocker) => new AppError(409, HR_RETENTION_BLOCKER_TEXT[blocker], { code: "HR_RETENTION_BLOCKED" });
export const hrRetentionInvalid = (message: string) => new AppError(422, message, { code: "HR_RETENTION_INVALID" });

/* ------------------------------------------------------------------ *
 * Coverage: what this file does to each inventory column marked for erasure
 * ------------------------------------------------------------------ */

/** "<Model>.<column>" -> how this file erases it. "<Model>.*": handled whole (the row is deleted). */
export const HR_ANONYMISER_HANDLES: Readonly<Record<string, string>> = Object.freeze({
  "User.dateOfBirth": "nulled",
  "User.gender": "nulled",
  "EmployeeProfile.*": "row deleted",
  "HrChangeRequest.payloadEnc": "set to empty",
  "HrChangeRequest.beforeEnc": "nulled",
  "HrChangeRequest.beforeMasked": "nulled",
  "HrChangeRequest.afterMasked": "nulled",
  "HrChangeRequest.reason": "replaced by Erased",
  "HrChangeRequest.decisionNote": "nulled",
  "HrChangeRequest.decisionNoteEnc": "nulled",
  "HrChangeRequest.matchIdx": "nulled",
  "HrDocument.fileName": "replaced by Erased",
  "HrDocument.sha256": "nulled by purgeHrDocumentTx",
  "HrDocument.dataKeyEnc": "nulled by purgeHrDocumentTx (crypto-shred)",
  "HrDocument.storageKey": "nulled when the file is unlinked (removeErasedHrDocumentFiles, the daily sweep)",
  "HrDocument.rejectReason": "nulled",
  "HrDocument.label": "nulled",
  "HrPolicyAcknowledgement.ipAddress": "nulled",
  "HrChecklistRun.cancelReason": "nulled",
  "HrChecklistTask.note": "nulled",
  "HrPreJoiner.name": "replaced by Former candidate",
  "HrPreJoiner.personalEmail": "nulled",
  "HrPreJoiner.phone": "nulled",
  "HrPreJoiner.designation": "nulled",
  "HrPreJoiner.department": "nulled",
  "HrPreJoiner.employeeCodeReason": "nulled",
  "HrProbationReview.rating": "nulled",
  "HrProbationReview.recommendation": "nulled",
  "HrProbationReview.strengths": "nulled",
  "HrProbationReview.improvements": "nulled",
  "HrExit.reasonEnc": "nulled",
  "HrExit.interviewEnc": "nulled",
  "HrExit.rehireEligible": "nulled",
  "HrExitClearance.noteEnc": "nulled by eraseExitWorkTx",
  "HrExitHandover.note": "nulled by eraseExitWorkTx",
  "HrPayRecord.payEnc": "nulled by erasePayTx",
  "HrPayRecord.noteEnc": "nulled by erasePayTx",
  "HrPayRoundLine.payEnc": "nulled by erasePayTx",
  "HrPayRoundLine.noteEnc": "nulled by erasePayTx",
  "HrPosition.reason": "replaced by Erased",
  "HrRequisition.justification": "replaced by Erased",
  "HrApprovalStep.note": "nulled",
  "HrApplication.referralRelationship": "nulled",
  "HrApplication.referralNote": "nulled",
  "HrApplicationEvent.text": "nulled on their notes, rejections, referrals and offer recommendations; a message sent to a candidate stays the company's",
  "HrPerfEntry.finalRating": "nulled by erasePerfTx",
  "HrPerfEntry.acknowledgementComment": "nulled by erasePerfTx",
  "HrPerfEntry.hrNotes": "nulled by erasePerfTx",
  "HrPerfSheet.goals": "nulled by erasePerfTx",
  "HrPerfSheet.sentGoals": "nulled by erasePerfTx",
  "HrPerfSheet.note": "nulled by erasePerfTx",
  "HrPerfGoalChange.reason": "nulled by erasePerfTx",
  "HrPerfGoalChange.beforeGoals": "nulled by erasePerfTx",
  "HrPerfGoalChange.afterGoals": "nulled by erasePerfTx",
  "HrPerfGoalChange.note": "nulled by erasePerfTx",
  "HrPerfCheckIn.progress": "nulled by erasePerfTx",
  "HrPerfCheckIn.comment": "nulled by erasePerfTx",
  "HrPerfReview.content": "nulled by erasePerfTx",
  "HrPerfReview.score": "nulled by erasePerfTx",
  "HrPerfReview.workFacts": "nulled by erasePerfTx",
  "HrPerfReview.returnedNote": "nulled by erasePerfTx",
  "HrPerfPeerRequest.strengths": "nulled by erasePerfTx, in feedback about them; what they wrote stays with the colleague",
  "HrPerfPeerRequest.improvements": "nulled by erasePerfTx, in feedback about them; what they wrote stays with the colleague",
  "HrPerfRatingChange.fromRating": "nulled by erasePerfTx",
  "HrPerfRatingChange.toRating": "nulled by erasePerfTx",
  "HrPerfRatingChange.reason": "nulled by erasePerfTx",
  "HrImprovementPlan.reason": "nulled by erasePerfTx",
  "HrImprovementPlan.targets": "nulled by erasePerfTx",
  "HrImprovementPlan.support": "nulled by erasePerfTx",
  "HrImprovementPlan.extensions": "nulled by erasePerfTx",
  "HrImprovementPlan.outcome": "nulled by erasePerfTx",
  "HrImprovementPlan.outcomeNote": "nulled by erasePerfTx",
  "HrImprovementPlanNote.progress": "nulled by erasePerfTx",
  "HrImprovementPlanNote.note": "nulled by erasePerfTx",
  "HrCase.subject": "replaced by Erased",
  "HrCase.detailsEnc": "nulled by eraseCasesTx",
  "HrCase.ratingCommentEnc": "nulled by eraseCasesTx",
  "HrCaseEvent.textEnc": "nulled by eraseCasesTx, in their own cases; what they wrote on a colleague's stays with the colleague",
  "HrCaseEvent.fromText": "nulled by eraseCasesTx",
  "HrCaseEvent.toText": "nulled by eraseCasesTx",
  "HrCaseFile.nameEnc": "nulled by eraseCasesTx",
  "HrCaseFile.sha256": "nulled by eraseCasesTx",
  "HrCaseFile.dataKeyEnc": "nulled by eraseCasesTx",
  "HrExpenseClaim.title": "replaced by Erased",
  "HrExpenseClaim.returnNote": "nulled by eraseExpensesTx",
  "HrExpenseLine.note": "replaced by Erased",
  "HrExpenseLine.reason": "emptied by eraseExpensesTx",
  "HrExpenseReceipt.nameEnc": "nulled by eraseExpensesTx",
  "HrExpenseReceipt.sourceSha256": "nulled by eraseExpensesTx",
  "HrExpenseReceipt.sha256": "nulled by eraseExpensesTx",
  "HrExpenseReceipt.dataKeyEnc": "nulled by eraseExpensesTx",
  "HrJoinerLink.*": "row deleted by eraseJoiningTx",
  "HrJoinerPortal.*": "row deleted by eraseJoiningTx",
  "HrJoinerDetails.*": "row deleted by eraseJoiningTx",
  "HrJoinerPolicyRead.*": "row deleted by eraseJoiningTx",
  "HrJoinerQuestion.*": "row deleted by eraseJoiningTx",
  "HrJoiningPlan.*": "row deleted by eraseJoiningTx",
  "HrBackgroundCheck.*": "row deleted by eraseJoiningTx",
  "HrDocumentHint.*": "row deleted by purgeHrDocumentTx",
  "HrLetter.personName": "replaced by Erased; a draft is deleted",
  "HrLetter.letterEnc": "nulled by eraseJoiningTx",
  "HrLetter.payEnc": "nulled by eraseJoiningTx",
  "HrAssetIssue.note": "emptied by eraseAssetsTx",
  "HrAssetIssue.confirmNote": "emptied by eraseAssetsTx",
  "HrAssetEvent.note": "emptied by eraseAssetsTx on the moves of their equipment",
  "HrAnnouncementReceipt.*": "row deleted by eraseAnnouncementsTx",
  "HrSurveyInvite.*": "row deleted by eraseSurveysTx",
  "HrSurveyNamedAnswer.*": "row deleted by eraseSurveysTx",
  "HrTrainingRecord.*": "row deleted by eraseTrainingTx",
  "HrLearningProgress.*": "row deleted by eraseLearningTx",
  "HrLearningAttempt.*": "row deleted by eraseLearningTx",
  "HrLearningPathEnrolment.*": "row deleted by eraseLearningTx",
  "HrLearningCertificate.*": "row deleted by eraseLearningTx",
  "HrLearningSuggestion.*": "row deleted by eraseLearningTx",
  "HrLearningAuthor.*": "row deleted by eraseLearningTx",
  "HrTextMention.*": "row deleted by eraseMentionTx, and the id in the text replaced",
  "HrSalaryEntry.*": "row deleted by eraseSalaryTx",
  "HrSalaryItem.detailsEnc": "nulled by eraseSalaryTx",
  "HrSalaryMovement.amountsEnc": "nulled by eraseSalaryTx",
  "HrSalaryResult.refusalEnc": "nulled by eraseSalaryTx",
  "HrSalaryResult.inputEnc": "nulled by eraseSalaryTx",
  "HrSalaryResult.resultEnc": "nulled by eraseSalaryTx",
  "HrSalaryResult.sumsEnc": "nulled by eraseSalaryTx",
  "HrSalaryNote.*": "row deleted by eraseSalaryTx",
  "HrSalarySettlement.decisionsEnc": "nulled by eraseSalaryTx",
  "HrSalaryBonusLine.dataEnc": "nulled by eraseSalaryTx",
  "HrSalaryCorrection.detailsEnc": "nulled by eraseSalaryTx",
  "HrSalaryCorrection.noteEnc": "nulled by eraseSalaryTx",
  "HrSalaryTaxChoice.*": "row deleted by eraseSalaryTx",
  "HrSalaryDeclaration.openUntil": "nulled by eraseSalaryTx",
  "HrSalaryClaim.detailsEnc": "nulled by eraseSalaryTx",
  "HrSalaryClaim.reasonEnc": "nulled by eraseSalaryTx",
  "HrSalaryPreviousIncome.detailsEnc": "nulled by eraseSalaryTx",
  "HrSalaryPreviousIncome.reasonEnc": "nulled by eraseSalaryTx",
  "HrSalaryPreviousIncome.changeReasonEnc": "nulled by eraseSalaryTx",
  "HrSalaryProof.nameEnc": "nulled by shredProofsTx",
  "HrSalaryProof.sha256": "nulled by shredProofsTx",
  "HrSalaryProof.dataKeyEnc": "nulled by shredProofsTx",
  "HrTrainingCertificate.nameEnc": "nulled by shredCertificatesTx",
  "HrTrainingCertificate.sha256": "nulled by shredCertificatesTx",
  "HrTrainingCertificate.dataKeyEnc": "nulled by shredCertificatesTx",
  "HrBenefitEvent.*": "row deleted by eraseBenefitsTx",
  "HrBenefitFamilyMember.*": "row deleted by eraseBenefitsTx",
  "HrBenefitEnrolment.*": "row deleted by eraseBenefitsTx",
  "HrBenefitCovered.*": "row deleted by eraseBenefitsTx",
  "HrBenefitNominee.*": "row deleted by eraseBenefitsTx",
  "HrBenefitFile.nameEnc": "nulled by shredBenefitFilesTx",
  "HrBenefitFile.sha256": "nulled by shredBenefitFilesTx",
  "HrBenefitFile.dataKeyEnc": "nulled by shredBenefitFilesTx",
  "HrBenefitInsurerLine.detailsEnc": "nulled by eraseBenefitsTx",
  "AuditLog.metadata": "free-text keys removed (audit-scrub.ts)"
});

/** Inventory columns marked for erasure that this file does not handle. Must be empty. */
export function hrAnonymiserCoverageGaps(): string[] {
  return HR_SUBJECT_INVENTORY.filter((c) => c.erase !== "keep" && c.erase !== "candidate_rule")
    .map((c) => `${c.model}.${c.column}`)
    .filter((key) => !(key in HR_ANONYMISER_HANDLES) && !(`${key.split(".")[0]}.*` in HR_ANONYMISER_HANDLES));
}

function assertCoverage(): void {
  const gaps = hrAnonymiserCoverageGaps();
  if (gaps.length > 0) throw new Error(`The anonymiser does not handle ${gaps.length} inventory column(s): ${gaps.join(", ")}.`);
}

/* ------------------------------------------------------------------ *
 * The planner
 * ------------------------------------------------------------------ */

export interface HrErasePlanning {
  subject: HrEraseSubject;
  blockers: HrRetentionBlocker[];
  /** The day the clock starts (a former employee's exit day; a candidate's withdrawal or planned join day), or null. */
  exitDay: string | null;
  plan: HrRetentionPlan;
  previewHash: string;
  /** Whether the record period has passed, so the audit scrub runs with this erase. */
  auditDue: boolean;
  auditWhere: Prisma.AuditLogWhereInput;
  /** Whose own IP the scrub clears (the person's, D11). */
  ipActorIds: string[];
  /** For the case: the label HR sees and the employee code (never shown in an audit row). */
  label: string;
  employeeCode: string | null;
}

export interface HrPlanOptions {
  /** The case as read (by the caller, under its lock when erasing): its hold is a blocker. */
  caseRow: { status: string; holdUntil: Date | null } | null;
  /** The approved RETENTION_ERASE request applying this erase: not one of its own items. */
  excludeRequestId?: string;
  now?: Date;
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const EMPTY_PLAN: HrRetentionPlan = { due: [], kept: [], nextDueOn: null };

async function recordYearsOf(db: Prisma.TransactionClient): Promise<number> {
  // A plain read (never getHrmsSettings' lazy create inside someone's transaction); a missing or bad row is the default.
  const row = await db.hrmsSettings.findUnique({ where: { id: SETTINGS_ID }, select: { hrRecordRetentionYears: true } });
  const parsed = hrRetentionYearsSchema.safeParse(row?.hrRecordRetentionYears);
  return parsed.success ? parsed.data : DEFAULT_RECORD_YEARS;
}

interface TypeFact {
  id: string;
  name: string;
  category: string;
  sensitive: boolean;
  retentionYearsAfterExit: number;
}

async function documentFacts(db: Prisma.TransactionClient, docs: readonly { id: string; typeId: string }[], fallbackYears: number): Promise<HrRetentionDocumentFact[]> {
  const typeIds = [...new Set(docs.map((d) => d.typeId))];
  const types: TypeFact[] =
    typeIds.length === 0
      ? []
      : await db.hrDocumentType.findMany({ where: { id: { in: typeIds } }, select: { id: true, name: true, category: true, sensitive: true, retentionYearsAfterExit: true } });
  const byId = new Map(types.map((t) => [t.id.toLowerCase(), t]));
  return docs.map((d) => {
    const t = byId.get(d.typeId.toLowerCase());
    // An unknown type is never named and keeps the record period (fail closed on naming, never on keeping less).
    if (!t) return { id: d.id, typeYears: fallbackYears, typeName: "", restricted: true };
    return { id: d.id, typeYears: t.retentionYearsAfterExit, typeName: t.name, restricted: isRestrictedHrDocumentType({ sensitive: t.sensitive, category: t.category as HrDocumentCategory }) };
  });
}

/** The person's checklist runs (theirs, or the pre-joiner records' runs) and tasks: blockers and note items. */
async function checklistFacts(db: Prisma.TransactionClient, where: Prisma.HrChecklistRunWhereInput) {
  const runs = await db.hrChecklistRun.findMany({ where, select: { id: true, status: true, cancelReason: true } });
  const runIds = runs.map((r) => r.id);
  const tasks = runIds.length === 0 ? [] : await db.hrChecklistTask.findMany({ where: { runId: { in: runIds } }, select: { id: true, note: true } });
  return {
    open: runs.some((r) => r.status === "OPEN"),
    runIds,
    taskIds: tasks.map((t) => t.id),
    items: [
      ...runs.filter((r) => r.status !== "OPEN" && r.cancelReason !== null).map((r) => `run:${r.id}`),
      ...tasks.filter((t) => t.note !== null).map((t) => `task:${t.id}`)
    ]
  };
}

/** Timeline entries of an application that hold what a member of staff wrote themselves. */
const OWN_WORDS = ["NOTE", "REJECTED", "APPLIED_AGAIN", "OFFER_ADVICE"] as const;

/** What positions, requisitions, approval notes and applications still say about the person, or in their words (phase 2 and 3 D13). */
async function hiringItems(db: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const [positions, requisitions] = await Promise.all([
    db.hrPosition.findMany({ where: { replacementForId: userId }, select: { id: true, reason: true } }),
    db.hrRequisition.findMany({ where: { OR: [{ replacesId: userId }, { requestedById: userId }] }, select: { id: true, justification: true } })
  ]);
  const [referrals, written] = await Promise.all([
    db.hrApplication.findMany({ where: { referredById: userId, OR: [{ referralRelationship: { not: null } }, { referralNote: { not: null } }] }, select: { id: true } }),
    db.hrApplicationEvent.findMany({ where: { byId: userId, kind: { in: [...OWN_WORDS] }, text: { not: null } }, select: { id: true } })
  ]);
  const requests = await db.hrApprovalRequest.findMany({ where: { subjectId: { in: [...positions, ...requisitions].map((r) => r.id) } }, select: { id: true } });
  const steps = await db.hrApprovalStep.findMany({ where: { note: { not: null }, OR: [{ personId: userId }, { requestId: { in: requests.map((r) => r.id) } }] }, select: { id: true } });
  return [
    ...positions.filter((p) => p.reason !== HR_ERASED_TEXT).map((p) => `position:${p.id}`),
    ...requisitions.filter((r) => r.justification !== HR_ERASED_TEXT).map((r) => `requisition:${r.id}`),
    ...steps.map((s) => `step:${s.id}`),
    ...referrals.map((a) => `referral:${a.id}`),
    ...written.map((e) => `entry:${e.id}`)
  ];
}

/** OPEN_EXIT, OPEN_RUN and PENDING_REQUEST, in that order. Any PENDING request of another kind blocks, even one past its
 *  expiresAt: it is still PENDING until the engine flips it, and an erase must not race its decision (a RETENTION_ERASE
 *  request never blocks its own erase). */
function userRecordBlockers(f: {
  exits: readonly { status: string }[];
  openRun: boolean;
  requests: readonly { status: string; kind: string }[];
  /** Phase 8 D27: a line of theirs in a pay review that is not finished waits for a decision too. */
  openPayReview: boolean;
  /** A benefits choice that nobody has decided. */
  waitingBenefit: boolean;
}): HrRetentionBlocker[] {
  const out: HrRetentionBlocker[] = [];
  if (f.exits.some((e) => e.status === "SUBMITTED" || e.status === "ACCEPTED")) out.push("OPEN_EXIT");
  if (f.openRun) out.push("OPEN_RUN");
  if (f.openPayReview || f.waitingBenefit || f.requests.some((r) => r.status === "PENDING" && r.kind !== "RETENTION_ERASE")) out.push("PENDING_REQUEST");
  return out;
}

/** HELD while the case's hold is in force (an expired hold no longer blocks; the sweep releases it). */
function holdBlocker(caseRow: HrPlanOptions["caseRow"], today: string): HrRetentionBlocker[] {
  if (!caseRow) return [];
  const holdUntil = caseRow.holdUntil ? dayKey(caseRow.holdUntil) : null;
  return hrRetentionHoldInForce({ status: caseRow.status, holdUntil }, today) ? ["HELD"] : [];
}

async function planUser(db: Prisma.TransactionClient, userId: string, today: string, opts: HrPlanOptions): Promise<HrErasePlanning | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    // dateOfBirth and gender are omitted by the tenant client: asked for by name.
    select: { id: true, name: true, employeeCode: true, status: true, deletedAt: true, isAgent: true, lastWorkingDate: true, dateOfBirth: true, gender: true }
  });
  if (!user || user.isAgent) return null;
  const id = user.id;
  const blockers: HrRetentionBlocker[] = [];
  const formerEmployee = user.deletedAt !== null || user.status === "INACTIVE";
  if (!formerEmployee) blockers.push("ACTIVE");

  const [recordYears, exits, preJoiners, profile, reviews, requests, acks, hiring, performance, helpdesk, expenses] = await Promise.all([
    recordYearsOf(db),
    db.hrExit.findMany({ where: { userId: id }, select: { id: true, status: true, lastWorkingDate: true, erasedAt: true } }),
    db.hrPreJoiner.findMany({ where: { userId: id }, select: { id: true, erasedAt: true } }),
    db.employeeProfile.findUnique({ where: { userId: id }, select: { userId: true } }),
    db.hrProbationReview.findMany({ where: { userId: id }, select: { id: true, rating: true, recommendation: true, strengths: true, improvements: true } }),
    db.hrChangeRequest.findMany({ where: { subjectUserId: id }, select: { id: true, kind: true, status: true, erasedAt: true } }),
    db.hrPolicyAcknowledgement.findMany({ where: { userId: id, ipAddress: { not: null } }, select: { id: true } }),
    hiringItems(db, id),
    perfEraseItems(db, id),
    caseEraseItems(db, id),
    expenseEraseItems(db, id)
  ]);
  const preJoinerIds = preJoiners.map((p) => p.id);
  const [joining, assets, roster, pay, openPayReview, announcements, surveys, training, benefits, waitingBenefit, learning, salary, buddyChat, chatReports] = await Promise.all([
    joiningEraseItems(db, { userId: id, preJoinerIds }),
    assetEraseItems(db, id),
    rosterEraseItems(db, id),
    payEraseItems(db, id),
    inOpenPayReview(db, id),
    announcementEraseItems(db, id),
    surveyEraseItems(db, id),
    trainingEraseItems(db, id),
    benefitEraseItems(db, id),
    hasWaitingBenefitChoice(db, id),
    learningEraseItems(db, id),
    salaryEraseItems(db, id),
    buddyEraseItems(db, id),
    openReportsAbout(db, id)
  ]);
  const checklists = await checklistFacts(db, { OR: [{ subjectUserId: id }, ...(preJoinerIds.length > 0 ? [{ preJoinerId: { in: preJoinerIds } }] : [])] });
  blockers.push(...userRecordBlockers({ exits, openRun: checklists.open, requests, openPayReview, waitingBenefit }), ...((await hasOpenExpenseClaim(db, id)) ? (["OPEN_CLAIM"] as const) : []), ...holdBlocker(opts.caseRow, today));
  if (await buddyHoldsErase(db, id, buddyChat, today)) blockers.push("CHAT_HELD");

  const documents = await db.hrDocument.findMany({
    where: { OR: [{ userId: id }, ...(preJoinerIds.length > 0 ? [{ preJoinerId: { in: preJoinerIds } }] : [])] },
    select: { id: true, typeId: true, purgedAt: true, fileName: true }
  });

  // D10: the clock starts at the LATER of the latest COMPLETED exit's last day and, for a former employee,
  // User.lastWorkingDate (someone who left, was rehired and left again without a new exit record: the later day wins).
  const days = exits.filter((e) => e.status === "COMPLETED" && e.lastWorkingDate !== null).map((e) => dayKey(e.lastWorkingDate as Date));
  if (user.lastWorkingDate && formerEmployee) days.push(dayKey(user.lastWorkingDate));
  days.sort((a, b) => a.localeCompare(b));
  const exitDay = days.at(-1) ?? null;

  const records: Partial<Record<HrRecordCategory, string[]>> = {
    profile: [...(profile ? ["EmployeeProfile"] : []), ...(user.dateOfBirth !== null || user.gender !== null ? ["User"] : [])],
    exits: exits.filter((e) => e.erasedAt === null && e.status !== "SUBMITTED" && e.status !== "ACCEPTED").map((e) => e.id),
    checklists: checklists.items,
    probation_reviews: reviews.filter((r) => r.rating !== null || r.recommendation !== null || r.strengths !== null || r.improvements !== null).map((r) => r.id),
    // A RETENTION_ERASE request is the record of an erase (a case id and a hash, no personal data): it is kept.
    change_requests: requests.filter((r) => r.status !== "PENDING" && r.kind !== "RETENTION_ERASE" && r.erasedAt === null && r.id !== opts.excludeRequestId).map((r) => r.id),
    pre_joiner: preJoiners.filter((p) => p.erasedAt === null).map((p) => p.id),
    acknowledgements: acks.map((a) => a.id),
    hiring,
    performance,
    helpdesk,
    expenses,
    joining,
    assets,
    roster,
    pay,
    announcements,
    surveys,
    training,
    benefits,
    learning,
    buddy_chat: buddyChat,
    chat_reports: chatReports
  };
  const erasable = documents.filter((d) => d.purgedAt === null || d.fileName !== HR_ERASED_TEXT);
  const facts = await documentFacts(db, erasable, recordYears);
  const plan = exitDay === null ? EMPTY_PLAN : hrRetentionPlan({ exitDay, recordYears, documents: facts, records, timed: salary.map((s) => ({ category: "salary" as const, ...s })) }, today);
  const auditWhere = hrAuditRowsAboutSubjectWhere(id, preJoinerIds, {
    EmployeeProfile: [id],
    HrExit: exits.map((e) => e.id),
    HrProbationReview: reviews.map((r) => r.id),
    HrChangeRequest: requests.map((r) => r.id),
    HrDocument: documents.map((d) => d.id),
    HrChecklistRun: checklists.runIds,
    HrChecklistTask: checklists.taskIds
  });
  return {
    subject: { kind: "USER", userId: id },
    blockers,
    exitDay,
    plan,
    previewHash: hrRetentionPreviewHash(plan.due.map((i) => i.id)),
    auditDue: exitDay !== null && hrRetentionUntil(exitDay, recordYears) <= today,
    auditWhere,
    ipActorIds: [id],
    label: user.name,
    employeeCode: user.employeeCode
  };
}

async function planPreJoiner(db: Prisma.TransactionClient, preJoinerId: string, today: string, opts: HrPlanOptions): Promise<HrErasePlanning | null> {
  const row = await db.hrPreJoiner.findUnique({
    where: { id: preJoinerId },
    select: { id: true, name: true, status: true, withdrawnAt: true, plannedJoinDate: true, erasedAt: true, userId: true }
  });
  if (!row) return null;
  const blockers: HrRetentionBlocker[] = [];
  // A JOINED candidate is a person now: erased with their user (D10), never alone.
  if (row.status === "JOINED" || row.userId !== null) blockers.push("ACTIVE");
  const checklists = await checklistFacts(db, { preJoinerId: row.id });
  if (checklists.open) blockers.push("OPEN_RUN");
  blockers.push(...holdBlocker(opts.caseRow, today));
  const withdrawnOn = row.withdrawnAt ? todayKeyFor(row.withdrawnAt, null, serverTimezone) : null;
  const retentionDay = hrPreJoinerRetentionDay({ status: row.status, withdrawnOn, plannedJoinDate: dayKey(row.plannedJoinDate) });
  const documents = await db.hrDocument.findMany({ where: { preJoinerId: row.id, userId: null }, select: { id: true, typeId: true, purgedAt: true, fileName: true } });
  const erasable = documents.filter((d) => d.purgedAt === null || d.fileName !== HR_ERASED_TEXT);
  const facts = await documentFacts(db, erasable, DEFAULT_RECORD_YEARS);
  const records: Partial<Record<HrRecordCategory, string[]>> = { pre_joiner: row.erasedAt === null ? [row.id] : [], checklists: checklists.items, joining: await joiningEraseItems(db, { userId: null, preJoinerIds: [row.id] }) };
  const plan = retentionDay === null ? EMPTY_PLAN : hrPreJoinerRetentionPlan({ retentionDay, documents: facts, records }, today);
  return {
    subject: { kind: "PRE_JOINER", preJoinerId: row.id },
    blockers,
    exitDay: withdrawnOn ?? dayKey(row.plannedJoinDate),
    plan,
    previewHash: hrRetentionPreviewHash(plan.due.map((i) => i.id)),
    auditDue: retentionDay !== null && retentionDay <= today,
    auditWhere: hrAuditRowsAboutSubjectWhere(null, [row.id], { HrDocument: documents.map((d) => d.id), HrChecklistRun: checklists.runIds, HrChecklistTask: checklists.taskIds }),
    ipActorIds: [],
    label: row.name,
    employeeCode: null
  };
}

/** D10/D11: the plan for one person, read through `db` (a transaction under the D14 locks when erasing; prisma for a
 *  preview or the sweep). Null for an unknown subject or an AI agent. */
export async function planHrErase(db: Prisma.TransactionClient, subject: HrEraseSubject, today: string, opts: HrPlanOptions): Promise<HrErasePlanning | null> {
  return subject.kind === "USER" ? planUser(db, subject.userId, today, opts) : planPreJoiner(db, subject.preJoinerId, today, opts);
}

/** The audit rows a scrub would change now (the preview's line); 0 when the record period has not passed. */
export async function hrAuditScrubCount(db: Prisma.TransactionClient, planning: HrErasePlanning): Promise<number> {
  return planning.auditDue ? countHrAuditRowsToScrub(db, planning.auditWhere, planning.ipActorIds) : 0;
}

/* ------------------------------------------------------------------ *
 * The apply
 * ------------------------------------------------------------------ */

type Counts = Record<string, number>;

function emptyCounts(): Counts {
  return Object.fromEntries([...HR_RETENTION_CATEGORIES, "audit"].map((c) => [c, 0]));
}

async function eraseProfile(tx: Prisma.TransactionClient, userId: string, rowIds: readonly string[]): Promise<void> {
  const held = await tx.employeeProfile.findUnique({ where: { userId }, select: { personalEmail: true } });
  await forgetHrJoinerEmailsTx(tx, [userId], [held?.personalEmail]);
  if (rowIds.includes("EmployeeProfile")) await tx.employeeProfile.deleteMany({ where: { userId } });
  if (rowIds.includes("User")) await tx.user.update({ where: { id: userId }, data: { dateOfBirth: null, gender: null }, select: { id: true } });
}

async function eraseDocuments(tx: Prisma.TransactionClient, ids: readonly string[], actorId: string): Promise<void> {
  for (const id of ids) {
    await purgeHrDocumentTx(tx, id, actorId);
    await tx.hrDocument.update({ where: { id }, data: { fileName: HR_ERASED_TEXT, rejectReason: null, label: null }, select: { id: true } });
  }
}

async function eraseChecklists(tx: Prisma.TransactionClient, rowIds: readonly string[]): Promise<void> {
  const runIds = rowIds.filter((r) => r.startsWith("run:")).map((r) => r.slice(4));
  const taskIds = rowIds.filter((r) => r.startsWith("task:")).map((r) => r.slice(5));
  if (runIds.length > 0) await tx.hrChecklistRun.updateMany({ where: { id: { in: runIds }, status: { not: "OPEN" } }, data: { cancelReason: null } });
  if (taskIds.length > 0) await tx.hrChecklistTask.updateMany({ where: { id: { in: taskIds } }, data: { note: null } });
}

async function eraseHiring(tx: Prisma.TransactionClient, rowIds: readonly string[]): Promise<void> {
  const idsOf = (kind: string) => ({ id: { in: rowIds.filter((r) => r.startsWith(`${kind}:`)).map((r) => r.slice(kind.length + 1)) } });
  await tx.hrPosition.updateMany({ where: idsOf("position"), data: { reason: HR_ERASED_TEXT } });
  await tx.hrRequisition.updateMany({ where: idsOf("requisition"), data: { justification: HR_ERASED_TEXT } });
  await tx.hrApprovalStep.updateMany({ where: idsOf("step"), data: { note: null } });
  await tx.hrApplication.updateMany({ where: idsOf("referral"), data: { referralRelationship: null, referralNote: null } });
  await tx.hrApplicationEvent.updateMany({ where: idsOf("entry"), data: { text: null } });
}

/** One category's due rows, erased per D11. */
async function eraseCategory(tx: Prisma.TransactionClient, category: string, rowIds: string[], ctx: { userId: string | null; actorId: string; now: Date }): Promise<void> {
  const ids = { in: rowIds };
  switch (category) {
    case "profile":
      if (ctx.userId) await eraseProfile(tx, ctx.userId, rowIds);
      return;
    case "documents":
      return eraseDocuments(tx, rowIds, ctx.actorId);
    case "exits":
      await tx.hrExit.updateMany({ where: { id: ids }, data: { reasonEnc: null, interviewEnc: null, rehireEligible: null, erasedAt: ctx.now } });
      return eraseExitWorkTx(tx, rowIds);
    case "checklists":
      return eraseChecklists(tx, rowIds);
    case "probation_reviews":
      await tx.hrProbationReview.updateMany({ where: { id: ids }, data: { rating: null, recommendation: null, strengths: null, improvements: null } });
      return;
    case "change_requests":
      await tx.hrChangeRequest.updateMany({
        where: { id: ids, status: { not: "PENDING" } },
        data: { reason: HR_ERASED_TEXT, decisionNote: null, decisionNoteEnc: null, payloadEnc: "", beforeEnc: null, beforeMasked: null, afterMasked: null, matchIdx: null, erasedAt: ctx.now }
      });
      return;
    case "pre_joiner":
      await forgetHrJoinerEmailsTx(tx, rowIds, (await tx.hrPreJoiner.findMany({ where: { id: ids }, select: { personalEmail: true } })).map((p) => p.personalEmail));
      await tx.hrPreJoiner.updateMany({
        where: { id: ids },
        data: { name: HR_FORMER_CANDIDATE_NAME, personalEmail: null, phone: null, designation: null, department: null, employeeCodeReason: null, erasedAt: ctx.now }
      });
      // Programme phase 4 D30: the offer that brought them in, after the pre-joiner as conversion does. Its columns are "candidate_rule" in the inventory.
      await emptyHrOffersOfJoinersTx(tx, rowIds, ctx.now);
      return;
    case "acknowledgements":
      await tx.hrPolicyAcknowledgement.updateMany({ where: { id: ids }, data: { ipAddress: null } });
      return;
    case "hiring":
      return eraseHiring(tx, rowIds);
    case "performance":
      return erasePerfTx(tx, rowIds, ctx.now);
    case "helpdesk":
      return eraseCasesTx(tx, rowIds, HR_ERASED_TEXT, ctx.now);
    case "expenses":
      return eraseExpensesTx(tx, rowIds, HR_ERASED_TEXT, ctx.now);
    case "joining":
      return eraseJoiningTx(tx, rowIds, HR_ERASED_TEXT, ctx.now);
    case "assets":
      return eraseAssetsTx(tx, rowIds);
    case "roster":
      return eraseRosterTx(tx, rowIds);
    case "pay":
      return erasePayTx(tx, rowIds, ctx.now);
    case "announcements":
      return eraseAnnouncementsTx(tx, rowIds);
    case "surveys":
      return eraseSurveysTx(tx, rowIds);
    case "training":
      return eraseTrainingTx(tx, rowIds, ctx.now);
    case "benefits":
      return eraseBenefitsTx(tx, rowIds, ctx.now);
    case "learning":
      if (ctx.userId) await eraseLearningTx(tx, ctx.userId);
      return;
    case "salary":
      return eraseSalaryTx(tx, rowIds, ctx.now);
    case "buddy_chat":
      if (ctx.userId) await eraseBuddyTx(tx, ctx.userId, ctx.now);
      return;
    case "chat_reports":
      // They go with the chats (eraseBuddyTx), which are always due with them.
      return;
    default:
      throw new Error("Unknown retention category.");
  }
}

export interface HrEraseOptions {
  /** The case, already locked FOR UPDATE by the caller (D14). */
  caseId: string;
  /** The RETENTION_ERASE request being applied (not erased by itself). */
  requestId?: string;
  /** Refuse (409 HR_RETENTION_CHANGED) when nothing is due: the candidate erase-now, which has no request to check it. */
  requireDue?: boolean;
  now?: Date;
}

/** The case being erased: it exists (404), is not CLOSED (409 CHANGED) and is about this subject (409 WRONG_SUBJECT). */
async function openCaseOf(tx: Prisma.TransactionClient, caseId: string, subject: HrEraseSubject) {
  const caseRow = await tx.hrRetentionCase.findUnique({
    where: { id: caseId },
    select: { id: true, status: true, subjectKind: true, subjectUserId: true, preJoinerId: true, holdUntil: true }
  });
  if (!caseRow) throw hrRetentionCaseNotFound();
  if (caseRow.status === "CLOSED") throw hrRetentionChanged();
  const target = subject.kind === "USER" ? caseRow.subjectUserId : caseRow.preJoinerId;
  const wanted = subject.kind === "USER" ? subject.userId : subject.preJoinerId;
  if (caseRow.subjectKind !== subject.kind || target === null || target.toLowerCase() !== wanted.toLowerCase()) throw hrRetentionWrongSubject();
  return caseRow;
}

/** What remains after an erase: the kept items' earliest day (the case's next due day), or nothing (the case closes). */
async function moveCaseOn(tx: Prisma.TransactionClient, caseId: string, planning: HrErasePlanning, now: Date): Promise<string | null> {
  const nextDueOn = planning.plan.kept.reduce<string | null>((min, k) => (min === null || k.until < min ? k.until : min), null);
  const exitDay = planning.exitDay ? { exitDay: new Date(`${planning.exitDay}T00:00:00Z`) } : {};
  await tx.hrRetentionCase.update({
    where: { id: caseId },
    data:
      nextDueOn === null
        ? { status: "CLOSED", openKey: null, closedAt: now, lastErasedAt: now }
        : { nextDueOn: new Date(`${nextDueOn}T00:00:00Z`), lastErasedAt: now, ...exitDay },
    select: { id: true }
  });
  return nextDueOn;
}

/**
 * D11, THE ONE APPLY. The caller holds the D14 locks (the case among them) and passes the hash from the preview HR saw.
 * Re-plans under those locks, refuses a blocker (409 HR_RETENTION_BLOCKED) or a changed plan (409 HR_RETENTION_CHANGED),
 * erases every due item, scrubs the audit rows when the record period has passed, moves the case on (a later nextDueOn
 * while longer-kept items remain, else CLOSED) and writes hr.retention_erased { caseId, subjectKind, counts }.
 */
export async function eraseHrSubjectTx(
  tx: Prisma.TransactionClient,
  subject: HrEraseSubject,
  expectedHash: string,
  actorId: string,
  today: string,
  opts: HrEraseOptions
): Promise<{ counts: Record<string, number>; nextDueOn: string | null }> {
  assertCoverage();
  const now = opts.now ?? new Date();
  const caseRow = await openCaseOf(tx, opts.caseId, subject);

  const planning = await planHrErase(tx, subject, today, { caseRow, excludeRequestId: opts.requestId, now });
  if (!planning) throw hrRetentionWrongSubject();
  if (planning.blockers.length > 0) throw hrRetentionBlocked(planning.blockers[0]);
  if (planning.previewHash !== expectedHash) throw hrRetentionChanged();
  if (opts.requireDue && planning.plan.due.length === 0 && !planning.auditDue) throw hrRetentionChanged();

  const counts = emptyCounts();
  const byCategory = new Map<string, string[]>();
  for (const item of planning.plan.due) byCategory.set(item.category, [...(byCategory.get(item.category) ?? []), item.rowId]);
  const userId = planning.subject.kind === "USER" ? planning.subject.userId : null;
  const erase = async (category: string, rowIds: string[]) => {
    await eraseCategory(tx, category, rowIds, { userId, actorId, now });
    counts[category] = rowIds.length;
  };
  // Chats last: they stay locked until this transaction is over, and people are writing in them.
  const chats = byCategory.get("buddy_chat");
  byCategory.delete("buddy_chat");
  for (const [category, rowIds] of byCategory) await erase(category, rowIds);
  if (planning.auditDue) counts.audit = await scrubHrAuditRowsTx(tx, planning.auditWhere, planning.ipActorIds);
  if (chats) await erase("buddy_chat", chats);

  const nextDueOn = await moveCaseOn(tx, caseRow.id, planning, now);
  await auditTx(tx, actorId, "hr.retention_erased", HR_RETENTION_CASE_ENTITY, caseRow.id, { caseId: caseRow.id, subjectKind: subject.kind, counts });
  return { counts, nextDueOn };
}

/** After an erase COMMITTED: unlink the person's purged files at once (the daily sweep would, later). Never throws: a
 *  failure is logged by code by the sweep, and the bytes are unreadable already (their key is gone). */
export async function removeErasedHrDocumentFiles(subject: HrEraseSubject): Promise<number> {
  const owner = subject.kind === "USER" ? { userId: subject.userId } : { preJoinerId: subject.preJoinerId };
  // Their files in Buddy Chat: the keys went with the transaction, the bytes go now.
  if (subject.kind === "USER") sweepSoon(requireTenantContext().orgId);
  return sweepPurgedHrDocumentFiles(owner).catch(() => 0);
}
