/**
 * WHAT: HR key rotation for one tenant (spec 2026-12-14-hrms-design.md section 6 C9; plan 1b
 * Task 8, decision D3). Moves every value in every encrypted HR column onto the ring's active
 * version, so the old key can be removed. `scripts/hr-rekey.ts` (`npm run hr:rekey`) runs it for
 * every org; this module holds the rules and is what the tests drive.
 *
 * THE REGISTRY: HR_CIPHER_COLUMNS lists every encrypted HR column and every keyed blind index, with
 * the row's id column (`id`, or `userId` for EmployeeProfile, which is keyed by it), the AAD entity
 * and field it was written under, and its kind:
 *   - `field`: moves with reencryptHrField;
 *   - `dataKey`: a wrapped data key, moves with rewrapHrDataKey (its own sub-key, D4);
 *   - `blindIndex` (plan 2 D13): a "v<N>:<hex>" HMAC under the index sub-key. An HMAC cannot be
 *     re-encrypted, so it moves by RECOMPUTATION from its `source`, an encrypted column on the same
 *     row: decrypt the source under its own AAD, normalise it (`source.value`), and take
 *     hrBlindIndex(purpose, value, orgId) under the active version. `source.guard` is the column the
 *     compare-and-swap pins besides the index (below).
 * The two blind indexes, both purpose "bankAccount" over digitsOnly(account number):
 *   - EmployeeProfile.bankAccountIdx, from bankAccountEnc on the same row (value "digits"; guard:
 *     bankAccountEnc itself, so a bank change applied mid-run wins);
 *   - HrChangeRequest.matchIdx, set only while a PROFILE_SENSITIVE bank request is PENDING, from the
 *     sealed payload (value "bankChangePayload": envelope.ts#openPayload, the payloadHash checked, then
 *     the bank change's account number; guard: payloadHash, which a re-key never changes, while a
 *     decision clears matchIdx and so fails the swap). PROFILE_SENSITIVE and JOINING_DETAILS declare a matchIndex;
 *     hr-rekey.test.ts fails when another handler does, since its payload would need its own source.
 * Mid-rotation, lookups already match across versions (hrBlindIndexCandidates: every ring version);
 * re-keying the indexes is what keeps them matching once the old key is removed.
 * Later phases add their columns HERE and nowhere else (phase 3a: HrDocument wrapped keys; the files are
 * never touched: a re-wrapped data key opens the same file, and a purged row's NULL key is never read;
 * phase 6: HrExit.reasonEnc and interviewEnc, plain `field` columns keyed by `id`);
 * hr-rekey.test.ts fails while an `*Enc` or `*Idx` column of an `Hr*` model or of EmployeeProfile is
 * missing from it. Table, column and id-column names reach SQL only from this list (the very entries,
 * each checked by assertHrCipherColumnShape: plain identifiers, an id column of "id", "userId" or "preJoinerId"),
 * never from input.
 *
 * PER COLUMN:
 *   1. probe information_schema (a tenant not yet migrated has no table: reported, not failed);
 *   2. count rows by version prefix. A version the ring lacks, or a value that is no ciphertext at
 *      all ("malformed"), stops the whole tenant before anything is written (HR_KEY_VERSION_UNKNOWN,
 *      with the counts): the ring is missing a key, and that is the operator's call, not ours. A
 *      blind index never stops it: it is recomputed from its source, not decrypted, so one on a
 *      removed version is simply moved by step 4 (its source column is counted, and gates, itself);
 *   3. with `apply`, a KEY CHECK first, across every column before any write: up to 5 rows already on
 *      the active version must decrypt (or, when a column has none yet, up to 5 rows on older
 *      versions, each with its own key); for a blind index, the sampled rows' SOURCE must decrypt
 *      (a row without a source is left to step 4, which fails it by id). Any failure refuses the
 *      whole tenant, nothing written
 *      (HR_REKEY_KEY_MISMATCH): the ring has the right version NUMBERS but not the app's keys, which
 *      is the script run with another environment than the app's. Moving rows then would re-encrypt
 *      nothing readable, or fail every row;
 *   4. with `apply`, page by id through the rows not on the active version: re-encrypt (or, for a
 *      blind index, recompute) under the AAD rebuilt from the tenant's orgId and the row's own id
 *      column (never anything stored beside it), then a compare-and-swap
 *      `UPDATE ... WHERE <id> = ? AND BINARY col = <the value read>` (a blind index adds
 *      `AND BINARY <guard> = <the guard read>`). That single statement is the row's whole
 *      transaction: a concurrent writer wins (counted in `raced`, moved on the next run, unless a
 *      re-read shows nothing left to move: the row gone, its value cleared, as a decision clears a
 *      matchIdx, or already on the active version, counted in `skipped`), and a row that fails is
 *      counted in `failed` with its id and error code while the rest still move;
 *   5. with `verify`, decrypt every row (after the apply, when both are asked) and count failures;
 *      a blind index must EQUAL its recompute from the source under the index's own version
 *      (HR_BLIND_INDEX_MISMATCH otherwise).
 *
 * REFUSES, before any query: a ring pinned below its newest key (HR_REKEY_PINNED: that is the
 * mid-rolling-deploy state of D3, where a re-key would do nothing or try to move rows DOWN, which
 * reencryptHrField also refuses per row with HR_REKEY_DOWNGRADE), and a column that is not one of
 * the registry's own entries. No ring at all is getHrKeyRing's 503 HR_KEYS_MISSING.
 *
 * NEVER LOGS: this module prints nothing. The report carries counts, row ids and error codes only,
 * never plaintext, ciphertext or key material; a non-ciphertext value's prefix is bucketed as
 * "malformed" rather than echoed, since it may be plaintext.
 */
import { Prisma } from "@prisma/client";

import { prisma } from "../config/prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { errorCodeOf } from "../utils/error-code.js";
import {
  decryptHrField,
  getHrKeyRing,
  hrBlindIndex,
  hrBlindIndexCandidates,
  reencryptHrField,
  rewrapHrDataKey,
  unwrapHrDataKey,
  type HrAad,
  type HrKeyRing
} from "../utils/hr-crypto.js";
import { openPayload, payloadHashMatches } from "./hr-change/envelope.js";
import { BANK_INDEX_PURPOSE, digitsOnly } from "./hr-profile/profile-fields.js";

export type HrCipherKind = "field" | "dataKey" | "blindIndex";

/** How a blind index's decrypted source becomes the normalised value it is an HMAC of:
 *  - `digits`: the decrypted text, digitsOnly (EmployeeProfile.bankAccountEnc);
 *  - `bankChangePayload`: a sealed PROFILE_SENSITIVE envelope, its hash checked against the guard
 *    (payloadHash); the bank change's account number, digitsOnly;
 *  - `text`: the decrypted text as it stands (a person id on a private report). */
export type HrBlindIndexValue = "digits" | "bankChangePayload" | "text";

export interface HrBlindIndexSource {
  /** The encrypted column on the same row the index is computed from. */
  readonly column: string;
  /** Its AAD `field` (the entity is the column's own aadEntity). */
  readonly aadField: string;
  readonly value: HrBlindIndexValue;
  /** The column the compare-and-swap pins besides the index: the source itself, or what fixes it
   *  (payloadHash). Read with the row and compared in the UPDATE, so a concurrent change wins. */
  readonly guard: string;
}

export interface HrCipherColumn {
  readonly table: string;
  readonly column: string;
  /** The row's key: the AAD `id` and the paging/CAS column. */
  readonly idColumn: "id" | "userId" | "preJoinerId";
  /** AAD `entity` the column (a blind index: its source) was written under. */
  readonly aadEntity: string;
  /** AAD `field` the column (a blind index: its source) was written under. */
  readonly aadField: string;
  readonly kind: HrCipherKind;
  /** blindIndex only: what it is recomputed from (same row, same AAD entity). */
  readonly source?: HrBlindIndexSource;
  /** blindIndex only: the hrBlindIndex purpose. */
  readonly purpose?: string;
}

const IDENTIFIER = /^[A-Za-z]\w{0,63}$/;
const ID_COLUMNS: ReadonlySet<string> = new Set(["id", "userId", "preJoinerId"]);
const KINDS: ReadonlySet<string> = new Set<HrCipherKind>(["field", "dataKey", "blindIndex"]);
const INDEX_VALUES: ReadonlySet<string> = new Set<HrBlindIndexValue>(["digits", "bankChangePayload", "text"]);

/** Throws unless the entry is well formed: every name a plain identifier, the id column "id" or
 *  "userId", a known kind, and a source + purpose on a blind index only. Run on every registry entry
 *  at load and again before any SQL. */
export function assertHrCipherColumnShape(column: HrCipherColumn): void {
  const names = [column.table, column.column, ...(column.source ? [column.source.column, column.source.guard] : [])];
  if (!names.every((name) => typeof name === "string" && IDENTIFIER.test(name))) {
    throw new Error("An HR_CIPHER_COLUMNS entry has a table or column name that is not a plain identifier.");
  }
  if (!ID_COLUMNS.has(column.idColumn)) throw new Error('An HR_CIPHER_COLUMNS entry\'s idColumn must be "id", "userId" or "preJoinerId".');
  if (!KINDS.has(column.kind)) throw new Error("An HR_CIPHER_COLUMNS entry has an unknown kind.");
  if (column.kind !== "blindIndex") {
    if (column.source !== undefined || column.purpose !== undefined) throw new Error("Only a blindIndex HR_CIPHER_COLUMNS entry has a source or a purpose.");
    return;
  }
  const { source, purpose } = column;
  if (!source || !INDEX_VALUES.has(source.value) || source.aadField !== column.aadField) {
    throw new Error("A blindIndex HR_CIPHER_COLUMNS entry needs a source with a known value and its own aadField.");
  }
  if (typeof purpose !== "string" || purpose === "" || purpose.includes(":")) {
    throw new Error('A blindIndex HR_CIPHER_COLUMNS entry needs a purpose without ":".');
  }
}

/** Every encrypted HR column and blind index (phase 3a: HrDocument wrapped data keys; phase 6: HrExit). A blind index
 *  follows its source in this order (not required: a source decrypts under any ring version). */
export const HR_CIPHER_COLUMNS: ReadonlyArray<HrCipherColumn> = Object.freeze(
  (
    [
      { table: "HrChangeRequest", column: "payloadEnc", idColumn: "id", aadEntity: "HrChangeRequest", aadField: "payload", kind: "field" },
      { table: "HrChangeRequest", column: "beforeEnc", idColumn: "id", aadEntity: "HrChangeRequest", aadField: "before", kind: "field" },
      { table: "HrChangeRequest", column: "decisionNoteEnc", idColumn: "id", aadEntity: "HrChangeRequest", aadField: "decisionNote", kind: "field" },
      {
        table: "HrChangeRequest",
        column: "matchIdx",
        idColumn: "id",
        aadEntity: "HrChangeRequest",
        aadField: "payload",
        kind: "blindIndex",
        source: { column: "payloadEnc", aadField: "payload", value: "bankChangePayload", guard: "payloadHash" },
        purpose: BANK_INDEX_PURPOSE
      },
      { table: "EmployeeProfile", column: "panEnc", idColumn: "userId", aadEntity: "EmployeeProfile", aadField: "pan", kind: "field" },
      { table: "EmployeeProfile", column: "uanEnc", idColumn: "userId", aadEntity: "EmployeeProfile", aadField: "uan", kind: "field" },
      { table: "EmployeeProfile", column: "esiEnc", idColumn: "userId", aadEntity: "EmployeeProfile", aadField: "esi", kind: "field" },
      { table: "EmployeeProfile", column: "bankAccountEnc", idColumn: "userId", aadEntity: "EmployeeProfile", aadField: "bankAccount", kind: "field" },
      {
        table: "EmployeeProfile",
        column: "bankAccountIdx",
        idColumn: "userId",
        aadEntity: "EmployeeProfile",
        aadField: "bankAccount",
        kind: "blindIndex",
        source: { column: "bankAccountEnc", aadField: "bankAccount", value: "digits", guard: "bankAccountEnc" },
        purpose: BANK_INDEX_PURPOSE
      },
      // HRMS phase 3a (plan 3a D2): each document's per-file data key, wrapped by the ring. Rotation
      // re-wraps the key and never touches the encrypted file.
      { table: "HrDocument", column: "dataKeyEnc", idColumn: "id", aadEntity: "HrDocument", aadField: "dataKey", kind: "dataKey" },
      // HRMS phase 6 (plan 6 D2, D6): an exit's resignation reason and its exit interview answers (one JSON).
      { table: "HrExit", column: "reasonEnc", idColumn: "id", aadEntity: "HrExit", aadField: "reason", kind: "field" },
      { table: "HrExit", column: "interviewEnc", idColumn: "id", aadEntity: "HrExit", aadField: "interview", kind: "field" },
      // Programme phase 3 (D9, D14): each resume's data key, wrapped as a document's is, and an application's expected pay.
      { table: "HrCandidateFile", column: "dataKeyEnc", idColumn: "id", aadEntity: "HrCandidateFile", aadField: "dataKey", kind: "dataKey" },
      { table: "HrResumeBatchItem", column: "detailsEnc", idColumn: "id", aadEntity: "HrResumeBatchItem", aadField: "details", kind: "field" },
      { table: "HrApplication", column: "expectedPayEnc", idColumn: "id", aadEntity: "HrApplication", aadField: "expectedPay", kind: "field" },
      // Programme phase 4 (D15): a requisition's pay range, and an offer version's pay and letter.
      { table: "HrRequisition", column: "budgetEnc", idColumn: "id", aadEntity: "HrRequisition", aadField: "budget", kind: "field" },
      { table: "HrOfferVersion", column: "payEnc", idColumn: "id", aadEntity: "HrOfferVersion", aadField: "pay", kind: "field" },
      { table: "HrOfferVersion", column: "letterEnc", idColumn: "id", aadEntity: "HrOfferVersion", aadField: "letter", kind: "field" },
      // Programme phase 5: what a joiner typed, questions and their answers, a background check's note, and staff letters.
      { table: "HrJoinerDetails", column: "dataEnc", idColumn: "preJoinerId", aadEntity: "HrJoinerDetails", aadField: "data", kind: "field" },
      { table: "HrJoinerPortal", column: "cannotJoinEnc", idColumn: "preJoinerId", aadEntity: "HrJoinerPortal", aadField: "cannotJoin", kind: "field" },
      { table: "HrJoinerQuestion", column: "textEnc", idColumn: "id", aadEntity: "HrJoinerQuestion", aadField: "text", kind: "field" },
      { table: "HrJoinerQuestion", column: "answerEnc", idColumn: "id", aadEntity: "HrJoinerQuestion", aadField: "answer", kind: "field" },
      { table: "HrBackgroundCheck", column: "noteEnc", idColumn: "id", aadEntity: "HrBackgroundCheck", aadField: "note", kind: "field" },
      { table: "HrLetter", column: "letterEnc", idColumn: "id", aadEntity: "HrLetter", aadField: "letter", kind: "field" },
      { table: "HrLetter", column: "payEnc", idColumn: "id", aadEntity: "HrLetter", aadField: "pay", kind: "field" },
      // Programme phase 7 (D4, D12): the texts and files of HR cases, and receipts.
      { table: "HrCase", column: "detailsEnc", idColumn: "id", aadEntity: "HrCase", aadField: "details", kind: "field" },
      { table: "HrCase", column: "ratingCommentEnc", idColumn: "id", aadEntity: "HrCase", aadField: "ratingComment", kind: "field" },
      { table: "HrCaseEvent", column: "textEnc", idColumn: "id", aadEntity: "HrCaseEvent", aadField: "text", kind: "field" },
      { table: "HrCaseFile", column: "nameEnc", idColumn: "id", aadEntity: "HrCaseFile", aadField: "name", kind: "field" },
      { table: "HrCaseFile", column: "dataKeyEnc", idColumn: "id", aadEntity: "HrCaseFile", aadField: "dataKey", kind: "dataKey" },
      { table: "HrExpenseReceipt", column: "nameEnc", idColumn: "id", aadEntity: "HrReceiptFile", aadField: "name", kind: "field" },
      { table: "HrExpenseReceipt", column: "dataKeyEnc", idColumn: "id", aadEntity: "HrReceiptFile", aadField: "dataKey", kind: "dataKey" },
      // Programme phase 8: clearance notes, pay records, and pay reviews.
      { table: "HrExitClearance", column: "noteEnc", idColumn: "id", aadEntity: "HrExitClearance", aadField: "note", kind: "field" },
      { table: "HrPayRecord", column: "payEnc", idColumn: "id", aadEntity: "HrPayRecord", aadField: "pay", kind: "field" },
      { table: "HrPayRecord", column: "noteEnc", idColumn: "id", aadEntity: "HrPayRecord", aadField: "note", kind: "field" },
      { table: "HrPayRound", column: "budgetEnc", idColumn: "id", aadEntity: "HrPayRound", aadField: "budget", kind: "field" },
      { table: "HrPayRound", column: "overBudgetNoteEnc", idColumn: "id", aadEntity: "HrPayRound", aadField: "overBudgetNote", kind: "field" },
      { table: "HrPayRoundLine", column: "payEnc", idColumn: "id", aadEntity: "HrPayRoundLine", aadField: "pay", kind: "field" },
      { table: "HrPayRoundLine", column: "noteEnc", idColumn: "id", aadEntity: "HrPayRoundLine", aadField: "note", kind: "field" },
      // Surveys: own words and the department or site of an anonymous answer, and the answers of a survey with names.
      { table: "HrSurveyAnswer", column: "textEnc", idColumn: "id", aadEntity: "HrSurveyAnswer", aadField: "text", kind: "field" },
      { table: "HrSurveyAnswer", column: "groupEnc", idColumn: "id", aadEntity: "HrSurveyAnswer", aadField: "group", kind: "field" },
      { table: "HrSurveyNamedAnswer", column: "answersEnc", idColumn: "id", aadEntity: "HrSurveyNamedAnswer", aadField: "answers", kind: "field" },
      // Training: the name and key of a certificate.
      { table: "HrTrainingCertificate", column: "nameEnc", idColumn: "id", aadEntity: "HrTrainingCertificate", aadField: "name", kind: "field" },
      { table: "HrTrainingCertificate", column: "dataKeyEnc", idColumn: "id", aadEntity: "HrTrainingCertificate", aadField: "dataKey", kind: "dataKey" },
      // Benefits.
      { table: "HrBenefitEvent", column: "detailsEnc", idColumn: "id", aadEntity: "HrBenefitEvent", aadField: "details", kind: "field" },
      { table: "HrBenefitFamilyMember", column: "detailsEnc", idColumn: "id", aadEntity: "HrBenefitFamilyMember", aadField: "details", kind: "field" },
      { table: "HrBenefitFamilyMember", column: "agreedEnc", idColumn: "id", aadEntity: "HrBenefitFamilyMember", aadField: "agreed", kind: "field" },
      { table: "HrBenefitFamilyMember", column: "pendingEnc", idColumn: "id", aadEntity: "HrBenefitFamilyMember", aadField: "pending", kind: "field" },
      { table: "HrBenefitNominee", column: "detailsEnc", idColumn: "id", aadEntity: "HrBenefitNominee", aadField: "details", kind: "field" },
      { table: "HrBenefitInsurerLine", column: "detailsEnc", idColumn: "id", aadEntity: "HrBenefitInsurerLine", aadField: "details", kind: "field" },
      { table: "HrBenefitEnrolment", column: "memberNumberEnc", idColumn: "id", aadEntity: "HrBenefitEnrolment", aadField: "memberNumber", kind: "field" },
      { table: "HrBenefitFile", column: "nameEnc", idColumn: "id", aadEntity: "HrBenefitFile", aadField: "name", kind: "field" },
      { table: "HrBenefitFile", column: "dataKeyEnc", idColumn: "id", aadEntity: "HrBenefitFile", aadField: "dataKey", kind: "dataKey" },
      // Learning: the blocks of lesson files, and the questions and answers of an attempt.
      { table: "HrLearningFilePart", column: "dataKeyEnc", idColumn: "id", aadEntity: "HrLearningFilePart", aadField: "dataKey", kind: "dataKey" },
      { table: "HrLearningAttempt", column: "sheetEnc", idColumn: "id", aadEntity: "HrLearningAttempt", aadField: "sheet", kind: "field" },
      { table: "HrLearningAttempt", column: "answersEnc", idColumn: "id", aadEntity: "HrLearningAttempt", aadField: "answers", kind: "field" },
      // Salary and tax: facts of people, amounts, results and what marks them.
      { table: "HrSalaryEntry", column: "detailsEnc", idColumn: "id", aadEntity: "HrSalaryEntry", aadField: "details", kind: "field" },
      { table: "HrSalaryEntry", column: "noteEnc", idColumn: "id", aadEntity: "HrSalaryEntry", aadField: "note", kind: "field" },
      { table: "HrSalaryItem", column: "detailsEnc", idColumn: "id", aadEntity: "HrSalaryItem", aadField: "details", kind: "field" },
      { table: "HrSalaryMovement", column: "amountsEnc", idColumn: "id", aadEntity: "HrSalaryMovement", aadField: "amounts", kind: "field" },
      { table: "HrSalaryRun", column: "saltEnc", idColumn: "id", aadEntity: "HrSalaryRun", aadField: "salt", kind: "field" },
      { table: "HrSalaryRun", column: "totalsEnc", idColumn: "id", aadEntity: "HrSalaryRun", aadField: "totals", kind: "field" },
      { table: "HrSalaryRun", column: "sentBackReasonEnc", idColumn: "id", aadEntity: "HrSalaryRun", aadField: "sentBackReason", kind: "field" },
      { table: "HrSalaryResult", column: "refusalEnc", idColumn: "id", aadEntity: "HrSalaryResult", aadField: "refusal", kind: "field" },
      { table: "HrSalaryResult", column: "inputEnc", idColumn: "id", aadEntity: "HrSalaryResult", aadField: "input", kind: "field" },
      { table: "HrSalaryResult", column: "resultEnc", idColumn: "id", aadEntity: "HrSalaryResult", aadField: "result", kind: "field" },
      { table: "HrSalaryResult", column: "sumsEnc", idColumn: "id", aadEntity: "HrSalaryResult", aadField: "sums", kind: "field" },
      { table: "HrSalaryNote", column: "noteEnc", idColumn: "id", aadEntity: "HrSalaryNote", aadField: "note", kind: "field" },
      { table: "HrSalaryCorrection", column: "detailsEnc", idColumn: "id", aadEntity: "HrSalaryCorrection", aadField: "details", kind: "field" },
      { table: "HrSalaryCorrection", column: "noteEnc", idColumn: "id", aadEntity: "HrSalaryCorrection", aadField: "note", kind: "field" },
      { table: "HrSalaryClaim", column: "detailsEnc", idColumn: "id", aadEntity: "HrSalaryClaim", aadField: "details", kind: "field" },
      { table: "HrSalaryClaim", column: "reasonEnc", idColumn: "id", aadEntity: "HrSalaryClaim", aadField: "reason", kind: "field" },
      { table: "HrSalaryPreviousIncome", column: "detailsEnc", idColumn: "id", aadEntity: "HrSalaryPreviousIncome", aadField: "details", kind: "field" },
      { table: "HrSalaryPreviousIncome", column: "reasonEnc", idColumn: "id", aadEntity: "HrSalaryPreviousIncome", aadField: "reason", kind: "field" },
      { table: "HrSalaryPreviousIncome", column: "changeReasonEnc", idColumn: "id", aadEntity: "HrSalaryPreviousIncome", aadField: "change", kind: "field" },
      { table: "HrSalaryProof", column: "nameEnc", idColumn: "id", aadEntity: "HrSalaryProof", aadField: "name", kind: "field" },
      { table: "HrSalaryProof", column: "dataKeyEnc", idColumn: "id", aadEntity: "HrSalaryProof", aadField: "dataKey", kind: "dataKey" },
      { table: "HrSalaryFile", column: "reasonEnc", idColumn: "id", aadEntity: "HrSalaryFile", aadField: "reason", kind: "field" },
      { table: "HrSalarySettlement", column: "decisionsEnc", idColumn: "id", aadEntity: "HrSalarySettlement", aadField: "decisions", kind: "field" },
      { table: "HrSalaryBonusYear", column: "decisionsEnc", idColumn: "id", aadEntity: "HrSalaryBonusYear", aadField: "decisions", kind: "field" },
      { table: "HrSalaryBonusYear", column: "replacedEnc", idColumn: "id", aadEntity: "HrSalaryBonusYear", aadField: "replaced", kind: "field" },
      { table: "HrSalaryBonusYear", column: "sentBackReasonEnc", idColumn: "id", aadEntity: "HrSalaryBonusYear", aadField: "sentBackReason", kind: "field" },
      { table: "HrSalaryBonusLine", column: "dataEnc", idColumn: "id", aadEntity: "HrSalaryBonusLine", aadField: "data", kind: "field" },
      // Outside services: the keys of a connected one, the note on a check, the report and the signed letter.
      { table: "HrServiceConnection", column: "secretsEnc", idColumn: "id", aadEntity: "HrServiceConnection", aadField: "secrets", kind: "field" },
      { table: "HrServiceConnection", column: "webhookSecretEnc", idColumn: "id", aadEntity: "HrServiceConnection", aadField: "webhookSecret", kind: "field" },
      { table: "HrServiceRequest", column: "noteEnc", idColumn: "id", aadEntity: "HrServiceRequest", aadField: "note", kind: "field" },
      { table: "HrServiceFile", column: "nameEnc", idColumn: "id", aadEntity: "HrServiceFile", aadField: "name", kind: "field" },
      { table: "HrServiceFile", column: "dataKeyEnc", idColumn: "id", aadEntity: "HrServiceFile", aadField: "dataKey", kind: "dataKey" },
      // Private reports (D13): everything in them, and the two person indexes, which follow their sealed person id.
      { table: "HrPrivateCase", column: "raisedByEnc", idColumn: "id", aadEntity: "HrPrivateCase", aadField: "raisedBy", kind: "field" },
      {
        table: "HrPrivateCase",
        column: "raisedByIdx",
        idColumn: "id",
        aadEntity: "HrPrivateCase",
        aadField: "raisedBy",
        kind: "blindIndex",
        source: { column: "raisedByEnc", aadField: "raisedBy", value: "text", guard: "raisedByEnc" },
        purpose: "privateCasePerson"
      },
      { table: "HrPrivateCase", column: "bodyEnc", idColumn: "id", aadEntity: "HrPrivateCase", aadField: "body", kind: "field" },
      { table: "HrPrivateCaseEvent", column: "bodyEnc", idColumn: "id", aadEntity: "HrPrivateCaseEvent", aadField: "body", kind: "field" },
      { table: "HrPrivateCaseReader", column: "personEnc", idColumn: "id", aadEntity: "HrPrivateCaseReader", aadField: "person", kind: "field" },
      {
        table: "HrPrivateCaseReader",
        column: "personIdx",
        idColumn: "id",
        aadEntity: "HrPrivateCaseReader",
        aadField: "person",
        kind: "blindIndex",
        source: { column: "personEnc", aadField: "person", value: "text", guard: "personEnc" },
        purpose: "privateCasePerson"
      },
      { table: "HrPrivateCaseFile", column: "metaEnc", idColumn: "id", aadEntity: "HrPrivateCaseFile", aadField: "meta", kind: "field" },
      { table: "HrPrivateCaseFile", column: "dataKeyEnc", idColumn: "id", aadEntity: "HrPrivateCaseFile", aadField: "dataKey", kind: "dataKey" },
      { table: "HrPrivateCaseAccess", column: "entryEnc", idColumn: "id", aadEntity: "HrPrivateCaseAccess", aadField: "entry", kind: "field" }
    ] satisfies HrCipherColumn[]
  ).map((column: HrCipherColumn) => {
    assertHrCipherColumnShape(column);
    return Object.freeze({ ...column, ...(column.source ? { source: Object.freeze({ ...column.source }) } : {}) });
  })
);

const VERSION_LABEL = /^v[1-9]\d{0,3}$/;
const INDEX_VERSION = /^v([1-9]\d{0,3}):/;
const MALFORMED = "malformed";
const DEFAULT_BATCH = 200;
const MAX_BATCH = 5000;
/** Ids kept per column for the printed report; the counts stay exact beyond it. */
const MAX_LISTED_FAILURES = 100;

/* ------------------------------------------------------------------ *
 * Refusals
 * ------------------------------------------------------------------ */

/** Throws 409 HR_REKEY_PINNED while HR_DATA_KEY_ACTIVE pins a version below the ring's newest (D3). */
export function assertHrRingReadyForRekey(ring: HrKeyRing): void {
  const newest = Math.max(...ring.versions());
  if (ring.active < newest) {
    throw new AppError(
      409,
      `HR_DATA_KEY_ACTIVE pins v${ring.active}, but the ring's newest key is v${newest}. Re-keying now would move nothing (or try to move v${newest} data down). Finish the rollout and unset HR_DATA_KEY_ACTIVE first.`,
      { code: "HR_REKEY_PINNED", details: { active: ring.active, newest } }
    );
  }
}

function assertRegistered(column: HrCipherColumn): void {
  // The registry's OWN entries only: a copy with the same names is still refused, so nothing built
  // at run time can reach Prisma.raw.
  if (!HR_CIPHER_COLUMNS.includes(column)) {
    throw new Error("hr:rekey only touches columns listed in HR_CIPHER_COLUMNS.");
  }
  assertHrCipherColumnShape(column);
}

/* ------------------------------------------------------------------ *
 * Per-kind operations
 * ------------------------------------------------------------------ */

export interface HrCipherOps {
  /** The value under the active version (the same string when already there). */
  move(value: string, aad: HrAad, ring: HrKeyRing): string;
  /** Throws unless the value opens under `aad`. */
  check(value: string, aad: HrAad, ring: HrKeyRing): void;
}

/** The kinds that move value by value; a blindIndex is recomputed from its source instead. */
export type HrCipherValueKind = Exclude<HrCipherKind, "blindIndex">;

const OPS: Record<HrCipherValueKind, HrCipherOps> = {
  field: {
    move: (value, aad, ring) => reencryptHrField(value, aad, ring),
    check: (value, aad, ring) => {
      decryptHrField(value, aad, ring);
    }
  },
  dataKey: {
    move: (value, aad, ring) => rewrapHrDataKey(value, aad, ring),
    check: (value, aad, ring) => {
      unwrapHrDataKey(value, aad, ring).fill(0);
    }
  }
};

export function hrCipherOps(kind: HrCipherValueKind): HrCipherOps {
  return OPS[kind];
}

/* ------------------------------------------------------------------ *
 * Blind indexes (plan 2 D13)
 * ------------------------------------------------------------------ */

/** One row of a blind-index column: the index (`value`), its source ciphertext and its guard. */
export interface HrBlindIndexRow {
  id: string;
  source: string | null;
  guard: string | null;
}

function sourceInvalid(): AppError {
  return new AppError(500, "This row's blind index has no usable source value.", { code: "HR_REKEY_SOURCE_INVALID" });
}

/** The bank change's account number inside a sealed PROFILE_SENSITIVE payload, digits only. Only the
 *  structure the index needs is read (a later tightening of the payload schema must not stop a key
 *  rotation; the engine re-parses at approve). */
function bankChangeAccount(payloadEnc: string, payloadHash: string, aad: HrAad, ring: HrKeyRing): string {
  const opened = openPayload(payloadEnc, aad, ring);
  if (!payloadHashMatches(opened.hash, payloadHash)) {
    throw new AppError(500, "This HR request's stored change is damaged.", { code: "HR_PAYLOAD_INTEGRITY" });
  }
  const payload = opened.payload as { field?: unknown; value?: { accountNumber?: unknown } | null; bank?: { accountNumber?: unknown } | null } | null;
  if (payload === null || typeof payload !== "object") throw sourceInvalid();
  // JOINING_DETAILS holds all fields by name, a profile change one field and its value.
  const bank = payload.field === undefined ? payload.bank : payload.field === "bank" && payload.value;
  if (!bank || typeof bank !== "object") throw sourceInvalid();
  const account = bank.accountNumber;
  if (typeof account !== "string") throw sourceInvalid();
  return digitsOnly(account);
}

/** The normalised value a blind-index row is an HMAC of, from its decrypted source. Throws an
 *  AppError with a code (never the value) when the source is missing, damaged or not of its shape. */
function blindIndexSourceValue(column: HrCipherColumn, row: HrBlindIndexRow, orgId: string, ring: HrKeyRing): string {
  const source = column.source;
  if (column.kind !== "blindIndex" || !source) throw new Error("Not a blindIndex HR_CIPHER_COLUMNS entry.");
  if (row.source === null || row.guard === null) throw sourceInvalid();
  const aad: HrAad = { orgId, entity: column.aadEntity, id: row.id, field: source.aadField };
  let value: string;
  if (source.value === "bankChangePayload") value = bankChangeAccount(row.source, row.guard, aad, ring);
  else {
    const text = decryptHrField(row.source, aad, ring);
    value = source.value === "digits" ? digitsOnly(text) : text;
  }
  if (value === "") throw sourceInvalid();
  return value;
}

/**
 * A blind-index row's index recomputed from its source: under `version` (default the ring's active
 * one). Exported so the tests can pin it to what the writers compute (the PROFILE_SENSITIVE handler's
 * matchIndex and apply). Throws HR_KEY_VERSION_UNKNOWN for a version the ring lacks.
 */
export function recomputeHrBlindIndex(column: HrCipherColumn, row: HrBlindIndexRow, orgId: string, ring: HrKeyRing, version: number = ring.active): string {
  const value = blindIndexSourceValue(column, row, orgId, ring);
  const purpose = column.purpose!;
  if (version === ring.active) return hrBlindIndex(purpose, value, orgId, ring);
  const index = hrBlindIndexCandidates(purpose, value, orgId, ring).find((candidate) => candidate.startsWith(`v${version}:`));
  if (!index) throw new AppError(500, `Key version v${version} is not in the HR key ring.`, { code: "HR_KEY_VERSION_UNKNOWN" });
  return index;
}

/** Key check (step 3) for a blind-index row: its source decrypts under its AAD. Writes nothing. */
function checkBlindIndexSource(column: HrCipherColumn, row: HrBlindIndexRow, orgId: string, ring: HrKeyRing): void {
  const source = column.source!;
  if (row.source === null) return; // no source to test the keys with: step 4 fails the row by id
  decryptHrField(row.source, { orgId, entity: column.aadEntity, id: row.id, field: source.aadField }, ring);
}

/* ------------------------------------------------------------------ *
 * The report
 * ------------------------------------------------------------------ */

export interface HrRekeyFailure {
  id: string;
  /** An error code (HR_DECRYPT_FAILED, HR_KEY_VERSION_UNKNOWN, ...), never a message. */
  code: string;
}

export interface HrRekeyColumnReport {
  table: string;
  column: string;
  kind: HrCipherKind;
  /** The tenant has no such table/column yet (not migrated): nothing to do. */
  tableMissing: boolean;
  /** Non-null rows per version ("v1", "v2", ...); a value that is no ciphertext counts as "malformed". */
  byVersion: Record<string, number>;
  /** Rows on a version the ring lacks, plus malformed ones. Any makes the tenant refuse. Always 0 for
   *  a blind index: it is recomputed from its source, whose own column gates the run. */
  unknown: number;
  /** Rows not on the active version, as counted before any write. */
  toMove: number;
  rewritten: number;
  /** Changed by someone else between read and write; left alone, moved on the next run. */
  raced: number;
  /** Lost the compare-and-swap, but the row has nothing left to move (gone, its value cleared, or
   *  already on the active version): not pending, unlike `raced`. */
  skipped: number;
  failed: number;
  failures: HrRekeyFailure[];
  verified: number;
  verifyFailed: number;
  verifyFailures: HrRekeyFailure[];
}

export interface HrRekeyReport {
  orgSlug: string;
  activeVersion: number;
  apply: boolean;
  verify: boolean;
  /** Set when the tenant was refused before any write: rows on a version the ring lacks, or a ring
   *  whose keys do not open this tenant's rows (the wrong environment). */
  refused: { code: "HR_KEY_VERSION_UNKNOWN" | "HR_REKEY_KEY_MISMATCH"; message: string } | null;
  columns: HrRekeyColumnReport[];
}

export interface HrRekeyOptions {
  apply: boolean;
  verify?: boolean;
  /** Rows per page; default 200. */
  batchSize?: number;
  /** Tests only; the script uses the configured ring. */
  ring?: HrKeyRing;
  /** A subset of HR_CIPHER_COLUMNS (its own entries); default all of it. */
  columns?: ReadonlyArray<HrCipherColumn>;
}

function emptyColumnReport(column: HrCipherColumn): HrRekeyColumnReport {
  return {
    table: column.table,
    column: column.column,
    kind: column.kind,
    tableMissing: false,
    byVersion: {},
    unknown: 0,
    toMove: 0,
    rewritten: 0,
    raced: 0,
    skipped: 0,
    failed: 0,
    failures: [],
    verified: 0,
    verifyFailed: 0,
    verifyFailures: []
  };
}

function listFailure(list: HrRekeyFailure[], id: string, error: unknown): void {
  if (list.length < MAX_LISTED_FAILURES) list.push({ id, code: errorCodeOf(error) });
}

/* ------------------------------------------------------------------ *
 * SQL (identifiers only from the registry; every value is a bound parameter)
 * ------------------------------------------------------------------ */

const quoted = (name: string) => Prisma.raw(`\`${name}\``);
/** Case- and pad-exact comparison of a version prefix: a _ci collation would fold "V1" into "v1". */
const BIN = Prisma.raw("COLLATE utf8mb4_bin");

async function columnExists(column: HrCipherColumn): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ n: bigint | number }>>(
    Prisma.sql`SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${column.table} AND COLUMN_NAME = ${column.column}`
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

async function countByVersion(column: HrCipherColumn): Promise<Map<string, number>> {
  const t = quoted(column.table);
  const c = quoted(column.column);
  // The alias must not be a column name: some of these tables have a `version` column, and GROUP BY takes the column first.
  const rows = await prisma.$queryRaw<Array<{ keyVersionLabel: string | null; n: bigint | number }>>(
    Prisma.sql`SELECT SUBSTRING_INDEX(${c}, ':', 1) ${BIN} AS keyVersionLabel, COUNT(*) AS n FROM ${t} WHERE ${c} IS NOT NULL GROUP BY keyVersionLabel`
  );
  const counts = new Map<string, number>();
  for (const row of rows) {
    // Only a version-shaped prefix is kept as a label: anything else may be plaintext.
    const label = typeof row.keyVersionLabel === "string" && VERSION_LABEL.test(row.keyVersionLabel) ? row.keyVersionLabel : MALFORMED;
    counts.set(label, (counts.get(label) ?? 0) + Number(row.n));
  }
  return counts;
}

/** Rows whose version prefix is (`on`) or is not (`notOn`) the given label. */
type VersionFilter = { on: string } | { notOn: string };

/** One page row: the id, the column's value and, for a blind index, its source and guard. */
interface PageRow extends HrBlindIndexRow {
  value: string;
}

/** The next page after `afterId`, by the id column; with a filter, only rows whose prefix matches it.
 *  A blind index also reads its source and guard columns from the same row. */
async function page(column: HrCipherColumn, afterId: string, limit: number, filter?: VersionFilter): Promise<PageRow[]> {
  const t = quoted(column.table);
  const c = quoted(column.column);
  const id = quoted(column.idColumn);
  const prefix = Prisma.sql`SUBSTRING_INDEX(${c}, ':', 1) ${BIN}`;
  let versionFilter = Prisma.empty;
  if (filter && "on" in filter) versionFilter = Prisma.sql` AND ${prefix} = ${filter.on}`;
  else if (filter) versionFilter = Prisma.sql` AND ${prefix} <> ${filter.notOn}`;
  const extra = column.source ? Prisma.sql`, ${quoted(column.source.column)} AS source, ${quoted(column.source.guard)} AS guard` : Prisma.empty;
  const rows = await prisma.$queryRaw<Array<{ id: string; value: string; source?: string | null; guard?: string | null }>>(
    Prisma.sql`SELECT ${id} AS id, ${c} AS value${extra} FROM ${t} WHERE ${c} IS NOT NULL AND ${id} > ${afterId}${versionFilter} ORDER BY ${id} LIMIT ${limit}`
  );
  return rows.map((row) => ({ id: row.id, value: row.value, source: row.source ?? null, guard: row.guard ?? null }));
}

/** 1 when the row still held `previous` (and, for a blind index, its guard still held `guard`) and now
 *  holds `next`; 0 when someone changed either first.
 *  `BINARY col = ?` compares bytes: ciphertext is base64url, which a _ci collation would fold, and
 *  unlike `COLLATE utf8mb4_bin` it works whatever the column's charset (MariaDB refuses a utf8mb4
 *  collation on a column of another charset). */
async function compareAndSwap(column: HrCipherColumn, id: string, previous: string, next: string, guard?: string): Promise<number> {
  const t = quoted(column.table);
  const c = quoted(column.column);
  let guardSql = Prisma.empty;
  if (column.source) {
    if (guard === undefined) throw new Error("A blind index is only swapped together with its guard.");
    guardSql = Prisma.sql` AND BINARY ${quoted(column.source.guard)} = ${guard}`;
  }
  return prisma.$executeRaw(
    Prisma.sql`UPDATE ${t} SET ${c} = ${next} WHERE ${quoted(column.idColumn)} = ${id} AND BINARY ${c} = ${previous}${guardSql}`
  );
}

/** The column's value on one row now: null when the row is gone or the value is NULL. */
async function currentValue(column: HrCipherColumn, id: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ value: string | null }>>(
    Prisma.sql`SELECT ${quoted(column.column)} AS value FROM ${quoted(column.table)} WHERE ${quoted(column.idColumn)} = ${id}`
  );
  return rows[0]?.value ?? null;
}

/* ------------------------------------------------------------------ *
 * The run
 * ------------------------------------------------------------------ */

async function eachPage(
  column: HrCipherColumn,
  batchSize: number,
  filter: VersionFilter | undefined,
  visit: (row: PageRow) => Promise<void>
): Promise<void> {
  let afterId = "";
  for (;;) {
    const rows = await page(column, afterId, batchSize, filter);
    for (const row of rows) await visit(row);
    if (rows.length < batchSize) return;
    afterId = rows.at(-1)!.id;
  }
}

/** The row's value on the active version: re-encrypted (field, dataKey) or recomputed (blindIndex). */
function movedValue(column: HrCipherColumn, row: PageRow, ring: HrKeyRing, orgId: string): string {
  if (column.kind === "blindIndex") return recomputeHrBlindIndex(column, row, orgId, ring);
  return hrCipherOps(column.kind).move(row.value, { orgId, entity: column.aadEntity, id: row.id, field: column.aadField }, ring);
}

/** Throws unless the row is sound: a ciphertext opens under its AAD; a blind index equals its
 *  recompute under its own version (HR_BLIND_INDEX_MISMATCH). */
function checkValue(column: HrCipherColumn, row: PageRow, ring: HrKeyRing, orgId: string): void {
  if (column.kind !== "blindIndex") {
    hrCipherOps(column.kind).check(row.value, { orgId, entity: column.aadEntity, id: row.id, field: column.aadField }, ring);
    return;
  }
  const version = INDEX_VERSION.exec(row.value);
  if (!version) throw new AppError(500, "This blind index is not on a key version.", { code: "HR_KEY_VERSION_UNKNOWN" });
  if (recomputeHrBlindIndex(column, row, orgId, ring, Number(version[1])) !== row.value) {
    throw new AppError(500, "This blind index does not match its source value.", { code: "HR_BLIND_INDEX_MISMATCH" });
  }
}

async function applyColumn(column: HrCipherColumn, report: HrRekeyColumnReport, ring: HrKeyRing, orgId: string, batchSize: number): Promise<void> {
  await eachPage(column, batchSize, { notOn: `v${ring.active}` }, async (row) => {
    let next: string;
    try {
      next = movedValue(column, row, ring, orgId);
    } catch (error) {
      report.failed += 1;
      listFailure(report.failures, row.id, error);
      return;
    }
    if (next === row.value) return; // already active (cannot happen past the filter; never write it back)
    // A blind index's guard is non-null here: movedValue refused a row without one.
    const changed = await compareAndSwap(column, row.id, row.value, next, column.source ? (row.guard ?? undefined) : undefined);
    if (changed === 1) report.rewritten += 1;
    else if (await leftNothingToMove(column, row.id, ring)) report.skipped += 1;
    else report.raced += 1;
  });
}

/** After a lost compare-and-swap: true when the row no longer holds anything to move (gone, its value
 *  cleared, e.g. a decision clearing a matchIdx, or already rewritten on the active version), so it
 *  counts as skipped rather than raced and does not keep the exit code at 3. */
async function leftNothingToMove(column: HrCipherColumn, id: string, ring: HrKeyRing): Promise<boolean> {
  const now = await currentValue(column, id);
  return now === null || now.startsWith(`v${ring.active}:`);
}

async function verifyColumn(column: HrCipherColumn, report: HrRekeyColumnReport, ring: HrKeyRing, orgId: string, batchSize: number): Promise<void> {
  await eachPage(column, batchSize, undefined, async (row) => {
    try {
      checkValue(column, row, ring, orgId);
      report.verified += 1;
    } catch (error) {
      report.verifyFailed += 1;
      listFailure(report.verifyFailures, row.id, error);
    }
  });
}

/** Rows sampled per column by the key check (step 3 of the header). */
const KEY_CHECK_SAMPLE = 5;

/**
 * Step 3 of the header: decrypts up to KEY_CHECK_SAMPLE rows already on the active version, or, when
 * the column has none, up to KEY_CHECK_SAMPLE older rows with their own key. Resolves to the number
 * that failed (0 = this ring opens this column's data). Writes nothing.
 */
async function keyCheckFailures(column: HrCipherColumn, ring: HrKeyRing, orgId: string): Promise<number> {
  const active = `v${ring.active}`;
  let sample = await page(column, "", KEY_CHECK_SAMPLE, { on: active });
  if (sample.length === 0) sample = await page(column, "", KEY_CHECK_SAMPLE, { notOn: active });
  let failures = 0;
  for (const row of sample) {
    try {
      // A blind index is checked through its source (header step 3); a ciphertext opens itself.
      if (column.kind === "blindIndex") checkBlindIndexSource(column, row, orgId, ring);
      else hrCipherOps(column.kind).check(row.value, { orgId, entity: column.aadEntity, id: row.id, field: column.aadField }, ring);
    } catch {
      failures += 1;
    }
  }
  return failures;
}

/** Step 3 over every column, before ANY column is written: a mismatch leaves the tenant untouched. */
async function keyMismatchRefusal(
  columns: ReadonlyArray<HrCipherColumn>,
  report: HrRekeyReport,
  ring: HrKeyRing,
  orgId: string
): Promise<HrRekeyReport["refused"]> {
  const mismatched: string[] = [];
  for (const [index, column] of columns.entries()) {
    const columnReport = report.columns[index];
    if (columnReport.tableMissing || columnReport.toMove === 0) continue;
    const failures = await keyCheckFailures(column, ring, orgId);
    if (failures > 0) mismatched.push(`${column.table}.${column.column} (${failures} sampled value(s))`);
  }
  if (mismatched.length === 0) return null;
  return {
    code: "HR_REKEY_KEY_MISMATCH",
    message: `This ring's keys do not open existing values in ${mismatched.join(", ")}. Run hr:rekey with the app's own environment (e.g. docker compose exec api ...); nothing was re-keyed in this workspace.`
  };
}

/** Counts one column by version (step 1-2 of the header); tableMissing when the tenant lacks it. */
async function countColumn(column: HrCipherColumn, ring: HrKeyRing): Promise<HrRekeyColumnReport> {
  const report = emptyColumnReport(column);
  if (!(await columnExists(column))) {
    report.tableMissing = true;
    return report;
  }
  const active = `v${ring.active}`;
  const known = new Set(ring.versions().map((version) => `v${version}`));
  // A blind index is never decrypted, only recomputed from its source, so an index on a removed (or
  // unreadable) version is just one more to move: its source column, counted on its own, gates the run.
  const gates = column.kind !== "blindIndex";
  for (const [label, n] of await countByVersion(column)) {
    report.byVersion[label] = n;
    if (gates && !known.has(label)) report.unknown += n;
    if (label !== active) report.toMove += n;
  }
  return report;
}

function checkedBatchSize(batchSize: number | undefined): number {
  const size = batchSize ?? DEFAULT_BATCH;
  if (!Number.isInteger(size) || size < 1 || size > MAX_BATCH) {
    throw new Error(`hr:rekey batch size must be a whole number from 1 to ${MAX_BATCH}.`);
  }
  return size;
}

/** Re-keys the CURRENT tenant (tenant context required). See the header for the rules. */
export async function rekeyHrData(opts: HrRekeyOptions): Promise<HrRekeyReport> {
  const ring = opts.ring ?? getHrKeyRing();
  assertHrRingReadyForRekey(ring);
  const columns = opts.columns ?? HR_CIPHER_COLUMNS;
  columns.forEach(assertRegistered);
  const batchSize = checkedBatchSize(opts.batchSize);
  const { orgId, orgSlug } = requireTenantContext();
  const verify = opts.verify ?? false;
  const report: HrRekeyReport = { orgSlug, activeVersion: ring.active, apply: opts.apply, verify, refused: null, columns: [] };

  // Count everything first: a tenant with rows on a version the ring lacks is refused whole.
  // Sequential on purpose: one tenant connection, one column at a time.
  for (const column of columns) report.columns.push(await countColumn(column, ring));

  const unknown = report.columns.reduce((sum, c) => sum + c.unknown, 0);
  if (unknown > 0) {
    report.refused = {
      code: "HR_KEY_VERSION_UNKNOWN",
      message: `${unknown} value(s) are on a key version this ring does not have (or are not HR ciphertext). Put the missing key back in HR_DATA_KEYS; nothing was re-keyed in this workspace.`
    };
    return report;
  }

  if (opts.apply) {
    report.refused = await keyMismatchRefusal(columns, report, ring, orgId);
    if (report.refused) return report;
  }

  for (const [index, column] of columns.entries()) {
    const columnReport = report.columns[index];
    if (columnReport.tableMissing) continue;
    if (opts.apply && columnReport.toMove > 0) await applyColumn(column, columnReport, ring, orgId, batchSize);
    if (verify) await verifyColumn(column, columnReport, ring, orgId, batchSize);
  }
  return report;
}

/** True when the run must exit non-zero: a refusal, a failed row or a failed verification. */
export function hrRekeyReportFailed(report: HrRekeyReport): boolean {
  return report.refused !== null || report.columns.some((c) => c.failed > 0 || c.verifyFailed > 0);
}

/** Rows still not on the active version after this run: `raced` after an apply (failed rows are a
 *  failure of their own), `toMove` on a dry run. */
export function hrRekeyPendingRows(report: HrRekeyReport): number {
  return report.columns.reduce((sum, c) => sum + (report.apply ? c.raced : c.toMove), 0);
}

/**
 * The script's exit code: 1 when any workspace failed or was refused; else 3 when any row is still
 * not on the active version (see hrRekeyPendingRows); 0 only when everything is on the active
 * version. (2, a bad argument, is decided before any report exists.)
 */
export function hrRekeyExitCode(reports: ReadonlyArray<HrRekeyReport>, failedWorkspaces: number): 0 | 1 | 3 {
  if (failedWorkspaces > 0 || reports.some(hrRekeyReportFailed)) return 1;
  return reports.some((report) => hrRekeyPendingRows(report) > 0) ? 3 : 0;
}

/**
 * The control-plane filter for the workspaces the script visits: every one not archived, and archived
 * ones that still have a database row (archiving can be reversed, so their data must move too).
 * A workspace without a database is still listed and skipped by the script.
 */
export const HR_REKEY_ORG_WHERE = Object.freeze({
  OR: [{ status: { not: "ARCHIVED" as const } }, { database: { isNot: null } }]
});

function failureLines(prefix: string, label: string, total: number, list: HrRekeyFailure[]): string[] {
  if (total === 0) return [];
  const lines = list.map((f) => `${prefix}   ${label} row ${f.id}: ${f.code}`);
  if (total > list.length) lines.push(`${prefix}   ... and ${total - list.length} more`);
  return lines;
}

function columnLine(report: HrRekeyReport, c: HrRekeyColumnReport): string {
  const head = `${report.orgSlug} ${c.table}.${c.column}${c.kind === "blindIndex" ? " (blind index)" : ""}`;
  if (c.tableMissing) return `${head} (no such table or column yet; nothing to do)`;
  const versions = Object.keys(c.byVersion)
    .sort((a, b) => a.localeCompare(b))
    .map((label) => `${label}=${c.byVersion[label]}`);
  const parts = [head, ...(versions.length ? versions : ["empty"])];
  if (report.apply) parts.push(`rewritten=${c.rewritten}`, `raced=${c.raced}`, `skipped=${c.skipped}`, `failed=${c.failed}`);
  else parts.push(`to-move=${c.toMove}`);
  if (report.verify) parts.push(`verified=${c.verified}`, `verify-failed=${c.verifyFailed}`);
  return parts.join(" ");
}

/** One line per column (`<org> HrChangeRequest.payloadEnc v1=3 v2=10 rewritten=3 failed=0`), then failed ids. */
export function formatHrRekeyReport(report: HrRekeyReport): string[] {
  const lines: string[] = [];
  for (const c of report.columns) {
    lines.push(columnLine(report, c), ...failureLines(report.orgSlug, "failed", c.failed, c.failures), ...failureLines(report.orgSlug, "verify failed", c.verifyFailed, c.verifyFailures));
  }
  if (report.refused) lines.push(`${report.orgSlug} REFUSED ${report.refused.code}: ${report.refused.message}`);
  return lines;
}

/* ------------------------------------------------------------------ *
 * Command line
 * ------------------------------------------------------------------ */

export interface HrRekeyArgs {
  apply: boolean;
  verify: boolean;
  batchSize: number;
  help: boolean;
}

function parseBatchSize(text: string | undefined): number {
  if (text === undefined || !/^\d+$/.test(text) || Number(text) < 1 || Number(text) > MAX_BATCH) {
    throw new Error(`--batch-size must be a whole number from 1 to ${MAX_BATCH}.`);
  }
  return Number(text);
}

/** `--apply`, `--verify`, `--batch-size=<n>` (or `--batch-size <n>`), `--help`. Throws on anything else. */
export function parseHrRekeyArgs(argv: string[]): HrRekeyArgs {
  const args: HrRekeyArgs = { apply: false, verify: false, batchSize: DEFAULT_BATCH, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") args.apply = true;
    else if (arg === "--verify") args.verify = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg.startsWith("--batch-size=")) args.batchSize = parseBatchSize(arg.slice("--batch-size=".length));
    else if (arg === "--batch-size") {
      i += 1;
      args.batchSize = parseBatchSize(argv[i]);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}
