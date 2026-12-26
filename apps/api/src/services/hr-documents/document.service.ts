/**
 * WHAT: the HR document service (spec 3.5, 3.11, S5, section 7; plan 3a Task 5): a person's document
 * list, the verification queue, upload and download (Task 5); verify, reject and soft delete (Task 6); the
 * checks a purge request starts with (hrDocumentPurgeTarget, Task 7: the request, its apply and the file
 * sweep are document-purge.handler.ts).
 *
 * WITH document-store.ts AND document-purge.handler.ts, THE ONLY MODULES THAT NAME THE OMITTED COLUMNS. config/prisma.ts#
 * TENANT_CLIENT_OMIT hides HrDocument.dataKeyEnc, sha256 and storageKey from every query that does not
 * ask for them by name. This file asks for them only to write a new row, to look for a duplicate
 * (sha256) and to hand a row to the store on download. No view ever carries them (D14).
 *
 * THE RULES:
 *   - D4: the uploader's file name is never stored, logged, audited or echoed. Only its extension is
 *     read, by checkHrUpload, for the agreement check; the stored and download name is generated from
 *     the TYPE name and the day (hrDocumentFileName). The scanner gets the fixed label "HR document".
 *   - D7: who sees what is document-access.ts, never re-derived here. Every hr-side list ANDs in
 *     hrDocumentListWhere (a MEDICAL document is absent from the rows a viewer without
 *     hr:documents:sensitive is served, so nothing about it is ever counted or paged), and the view
 *     builder drops any row whose visibility is still "hidden" (defence in depth: a type raised to
 *     MEDICAL between the health-type read and the list query). Filters combine through `AND: [...]`
 *     only, so a caller's typeId can never replace the notIn. Via "hr" always needs hr:view, checked
 *     here explicitly: visibleHrSubject's owner flag never grants hr-side access.
 *   - D8: audit metadata is { subjectUserId, documentId } (a pre-joiner's: { preJoinerId, documentId }) and nothing else (no
 *     type, no category, no name), and no AI, search or analytics module reads this service (hr-documents-ai-boundary.test).
 *   - D11: upload, verify and reject need the documents module (assertHrmsModuleEnabled("documents"));
 *     lists, download and delete do not, so documents on file stay readable (and a soft delete, which
 *     reduces exposure, still works) after a downgrade.
 *   - D9 (Task 6): verify and reject are hr:manage via hr, on an open document, by someone who is
 *     neither its uploader nor its subject (S5: 403 HR_DOCUMENT_SELF_CHECK, one rule for "HR uploaded
 *     it" and "it is HR's own"). The decision is a conditional update on status PENDING, not deleted,
 *     not purged: the loser of a race (another decision or a delete committed first) gets 409
 *     HR_DOCUMENT_DECIDED and writes nothing. A decision is final. The reject reason (shared
 *     hrDocumentReasonSchema) is stored on the row only: never in the audit row, a notice or a log.
 *   - D10 (Task 6): delete is soft (deletedAt, deletedById); the row and the file stay until a purge.
 *     Round 3: HR only (hr:manage, open, not the subject, the current version); the owner gets 403 and
 *     uploads a new version instead. A second delete is 409 HR_DOCUMENT_DECIDED; HR can undelete.
 *   - Round 3 VERSIONS: every version is its own row (own file, key, status), grouped by versionGroupId;
 *     exactly one is isCurrent. Lists, the queue and expiry read current rows only. A new version runs the
 *     upload path with `replaces` (the previous current row is re-checked under the same locks, then
 *     superseded in the same commit). History and restore are HR's (hr:manage via hr), never the owner's.
 *   - Every action refuses before any side effect, in an order that says nothing about a hidden
 *     document: hidden is the 404 of an unknown id, then locked (403 HR_DOCUMENT_RESTRICTED), then
 *     the rest. The same checks run again under the locks, on a fresh read.
 *   - D16: after a decision commits, noticeHrDocumentDecided (document-notices.ts) goes to the subject
 *     through runInBackground: fixed copy, never the type, the reason or a file name, and a failed
 *     notice never fails the decision.
 *   - D13: a download writes hr.document_viewed BEFORE the bytes are returned, and returns nothing when
 *     that write fails. Hidden, deleted, purged and key-less rows are the same 404 as an unknown id,
 *     decided before the store is touched; the store is handed the row's own id, never the URL's.
 *   - D14: the same file (sha256 of the stored plaintext) for the same person and type, not deleted and
 *     not purged, is refused (409 HR_DOCUMENT_DUPLICATE). Checked early (cheap, outside the transaction)
 *     and again INSIDE it under the subject's User row lock (see LOCK ORDER): (userId, typeId, sha256) is
 *     not a unique index and type share locks do not block each other, so without that lock two
 *     identical uploads at once would both be stored.
 *   - D15: the id is generated, then the file is written, then the row is inserted. If the transaction
 *     fails the file is removed (best effort, logged by id and error code); a file that survives is
 *     unreadable by construction (its data key was never stored).
 *   - 3b D12/D13 + gap fix D1: the quota and the self-upload cap are RESERVED before the file is written
 *     (document-quota.ts#reserveHrStorage, under the storage meter's row lock in its own short transaction), so two
 *     uploads for different people can no longer both take the last of the quota. The storing transaction re-checks
 *     the stored bytes under the subject's lock (a plain read) and deletes the reservation in the same commit as the
 *     row (consumeHrStorageReservation); every failure path releases it (releaseHrStorageReservation), and a crash's
 *     leftover dies after the TTL and is swept with its orphan file.
 *   - HR document changes R1/R2 (HrDocumentType.allowSeveral): a NEW document of a type that allows one is refused while the person
 *     has a live one of it (current, not deleted, not purged; a rejected one counts): 409 HR_DOCUMENT_TYPE_ON_FILE. A type that allows
 *     several needs a label, unique per person and type among the live ones whatever its case (422 HR_DOCUMENT_LABEL_REQUIRED, 409
 *     HR_DOCUMENT_LABEL_TAKEN); any other upload refuses one (422 HR_DOCUMENT_LABEL_NOT_USED). Checked early and again under the owner's
 *     lock, where two uploads for one person serialise; an undelete checks the same. A version keeps its document's label. Offers,
 *     letters, reports, the joining portal and the conversion file through their own paths and are not held to this. The label is in
 *     no audit row, notice, log or AI feature.
 *   - HR document changes R4 to R8: the owner replaces only a REJECTED document directly. For any other they ask, and the maker-checker
 *     engine decides (document-change.handler.ts). Their new file is stored at once through this upload path (UploadTarget.proposes) as
 *     a PROPOSAL: a row with proposedFor set, not current, in no version group. Every list, count and sweep reads current rows only, and
 *     readActionTarget answers 404 for a proposal, so no ordinary route verifies, rejects, deletes, purges, restores or versions one.
 *     The approval makes it the next version (applyHrDocumentReplaceTx); any other close shreds it.
 *   - After the commit the upload is never turned into a 500 or a 404: if the uploader's view cannot be
 *     built (or the row is hidden from them by a type edit that committed right after), the answer is a
 *     minimal view from the row and the type as the transaction saw them, with no actions and no names
 *     (uploadedView); the log carries the id and a code only.
 *
 * LOCK ORDER of the upload transaction (READ COMMITTED, HR_TX_OPTIONS):
 *   1. the HrDocumentType row, SHARED (lockHrDocumentTypeForUpload), then the WHOLE locked row is
 *      re-checked (archived, restricted, employeeCanUpload, hasExpiry, maskedCopyOnly), because a type
 *      edit may have committed between the early check and the lock. A protection-lowering edit
 *      (document-type.service.ts, X lock on the same row) therefore either sees this upload's document
 *      and refuses to lower, or commits first and is seen here;
 *   2. the subject's User row, EXCLUSIVE (profile.service.ts#lockProfileSubject). An upload by someone
 *      else (HR) locks the subject's and the uploader's rows together, ascending, in ONE statement,
 *      because the insert and the audit row share-lock the uploader's row through their foreign keys
 *      (the 1b D10 / phase 2 D12 rule). For a pre-joiner (4b D13): the pre-joiner row FOR UPDATE (its
 *      status re-checked), then the uploader's User row FOR UPDATE. Then the quota re-check (3b, no
 *      lock), the duplicate check, the insert and the audit row.
 * LOCK ORDER of verify, reject and delete (Task 6; lockActionTarget), the same shape:
 *   1. the document's HrDocumentType row, SHARED, so a type edit raising its protection either commits
 *      before the action reads the type or waits for the action;
 *   2. the subject's User row with the actor's, ascending, in ONE statement (lockProfileSubject; the
 *      audit insert share-locks the actor's row through its foreign key); for a pre-joiner's document (4b D13),
 *      the pre-joiner row FOR UPDATE, then the actor's User row FOR UPDATE;
 *   3. a fresh read of the document and its type, the checks again, then the conditional update of the
 *      document row and the audit row.
 * An approved DOCUMENT_CHANGE (applyHrDocumentReplaceTx, applyHrDocumentRemovalTx) runs in the engine's transaction: User rows, the
 * request row, then the document rows, and no type lock (the type is read plainly). An expiry shreds a proposal holding only the
 * request row: see onClosed in hr-change.service.ts for why that cannot deadlock.
 * The document row is locked LAST, after the User rows, as a DOCUMENT_PURGE decision does (the engine
 * locks the User rows, then its apply updates the document). Locking the document first would invert
 * that order. HrDocument has no foreign keys, so its update takes no other lock.
 * No path locks an HrDocumentType row after a User row: the type edit takes the type row and then only
 * its audit insert's share lock on its actor's User row; the 1b/2 User-row lockers (the maker-checker
 * engine, profile writes, the user PATCH) never touch a type. Anything that adds a lock on a type row
 * must take it BEFORE any User row lock, never after. Task 7's purge takes NO type lock: its apply runs in
 * the engine's decision transaction (User rows, then the request row, then the document row) and reads no
 * type at all; the purge request's visibility checks read the type without a lock, before the engine starts.
 * Contention (1205/1213, P2028/P2034) is 409 HR_REQUEST_BUSY, never a 500.
 *
 * PRE-JOINER DOCUMENTS (plan 4b D12, D13). A document belongs to a user (userId) or to a pre-joiner (preJoinerId: someone
 * offered a job who has no account yet); hrDocumentOwnerOf reads which (userId wins; neither is a policy file, never served
 * here). The rules for a pre-joiner's document:
 *   - Reached only via "hr" (document-access.ts: no "self" for a null owner, nobody is its subject): never by the pre-joiner,
 *     who has no login, never through /profile/me, never by a manager, an ADMIN or an employee. Every 3a visibility rule
 *     holds (MEDICAL hidden without hr:documents:sensitive, restricted locked), and S5 holds (the uploader may not decide).
 *   - Routes: listHrPreJoinerDocuments and uploadHrPreJoinerDocument (the pre-joiner routes); verify, reject, delete and
 *     download are the same /documents/:id actions, which read the owner from the row.
 *   - Upload, verify and reject need the pre-joiner OFFERED or ACCEPTED (409 HR_PRE_JOINER_CLOSED), checked early and again
 *     under the pre-joiner's lock. Upload also needs onboarding on, besides documents. Delete and download work in any status.
 *   - Locks: the type S, then the pre-joiner FOR UPDATE (pre-joiner-lock.ts#lockHrPreJoiner), then the actor's User row FOR
 *     UPDATE (lockProfileSubject(tx, actorId)), then the re-read. Conversion takes the pre-joiner FOR UPDATE first and never a
 *     type row, so the two never wait on each other's pre-joiner or type row; a document moved while an action waited is 409
 *     HR_REQUEST_BUSY. They can still meet on User rows (final review NIT 1): this path takes the actor's row FOR UPDATE, and
 *     conversion share-locks its actor's row and then the new account's manager's row (foreign keys), not in ascending order,
 *     while a user PATCH takes its rows FOR UPDATE ascending. That rare User-row S/X cycle is detected by InnoDB (1213), and both
 *     this path and conversion answer it as 409 HR_REQUEST_BUSY: nothing is written and a retry is safe.
 *   - Audit metadata is { preJoinerId, documentId }; no decision notice (no login); no purge request (409
 *     HR_DOCUMENT_NOT_JOINED: a DOCUMENT_PURGE needs a user subject; phase 6's retention purge covers these); not in the 3a
 *     queue or the 3b expiry sweep (both read user-owned rows only); the quota counts its bytes like any other.
 *   - Conversion re-owns the rows (moveHrPreJoinerDocumentsTx) without touching the bytes: the AADs name the document id,
 *     never the owner (document-store.ts).
 *
 * DECISIONS RECORDED (review of Task 5):
 *   - Uploading for a DEACTIVATED person via hr is allowed on purpose: exit paperwork (relieving
 *     letters, final settlement papers) is filed after deactivation. visibleHrSubject still refuses a
 *     deleted user and an AI agent (404 HR_PERSON_NOT_FOUND).
 *   - Accepted residual: when the view builder drops EVERY row of a queue page (all of them raised to
 *     MEDICAL between the health-type read and the list query, for a viewer without the documents key),
 *     the page is empty and nextCursor is null, because a cursor never names a dropped row. Later rows
 *     reappear on the next load; nothing hidden is ever served or named.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  hrDocumentMimes,
  hrDocumentReasonSchema,
  hrDocumentUploadFieldsSchema,
  hrStrictObject,
  isRestrictedHrDocumentType,
  permissions,
  hrDaysUntil,
  hrDocumentExpiryState,
  type HrDocumentCategory as SharedHrDocumentCategory,
  type HrDocumentChangeRequest,
  type HrDocumentMime,
  type HrDocumentQueueItem,
  type HrDocumentQueuePage,
  type HrDocumentStatus as SharedHrDocumentStatus,
  type HrDocumentUploadFields,
  type HrDocumentVersionView,
  type HrDocumentView,
  type HrPersonRef
} from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { HR_TX_OPTIONS, hrBeforeChanged, hrRequestPending, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { queueHrJoinerMailTx, sendHrJoinerMailsSoon } from "../hr-joining/links.js";
import { canonicalHrActorId, lockProfileSubject, visibleHrSubject, type HrSubjectRow } from "../hr-profile/profile.service.js";
import {
  assertHrPreJoinerNotErased,
  hrPreJoinerClosed,
  hrPreJoinerForbidden,
  hrPreJoinerNotFound,
  lockHrPreJoiner,
  type HrPreJoinerRow
} from "../hr-pre-joiners/pre-joiner-lock.js";
import { hrPreJoinerTransition } from "../hr-pre-joiners/pre-joiner-rules.js";
import { assertHrmsModuleEnabled, getHrmsStatus } from "../hrms-settings.service.js";
import { assertUploadIsClean } from "../virus-scan.service.js";
import {
  healthHrDocumentTypeIds,
  hrDocumentCan,
  hrDocumentListWhere,
  hrDocumentVisibility,
  isHrDocumentSubject,
  NO_HR_DOCUMENT_ACTIONS,
  type HrDocAccessDoc,
  type HrDocAccessViewer,
  type HrDocumentVia
} from "./document-access.js";
import { checkHrUpload, hrDocumentFileName, normaliseHrUpload } from "./document-file.js";
import { noticeHrDocumentDecided } from "./document-notices.js";
import { assertHrStorageRoom, consumeHrStorageReservation, releaseHrStorageReservation, holdWorkspaceStorageForHr, reserveHrStorage } from "./document-quota.js";
import type { StorageHold } from "../storage-quota.service.js";
import { HR_DOCUMENT_ENTITY, readHrDocumentFile, removeHrDocumentFile, writeHrDocumentFile, type SealedHrFile } from "./document-store.js";
import { hrDocumentTypeUnavailable, lockHrDocumentTypeForUpload, type HrDocumentTypeRow } from "./document-type.service.js";

export type { HrDocumentVia } from "./document-access.js";

/** What the upload route hands over: multer memoryStorage's buffer, the uploader's file name (read for its
 *  extension only, D4) and the multipart text fields (parsed here with hrDocumentUploadFieldsSchema). */
export interface HrDocumentUpload {
  buffer: Buffer;
  originalName: string;
  fields: unknown;
}

/** A download: the decrypted bytes, the stored (sniffed) MIME type and the generated file name (D4, D13). */
export interface HrDocumentDownload {
  bytes: Buffer;
  mime: HrDocumentMime;
  fileName: string;
}

/** The scanner's label (D3): fixed, because assertUploadIsClean quotes its label in its errors. */
const SCAN_LABEL = "HR document";
/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;
const LIST_MAX = 200;
const QUEUE_TAKE_DEFAULT = 25;
const QUEUE_TAKE_MAX = 50;

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
const ipOf = (actor: HrActor): AuditProvenance | undefined => (actor.ip ? { ipAddress: actor.ip } : undefined);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
/** A @db.Date column as YYYY-MM-DD (Prisma returns it at UTC midnight). */
const dateKey = (d: Date) => d.toISOString().slice(0, 10);

/* ------------------------------------------------------------------ *
 * Errors (fixed texts, stable codes; never a file name, a type name or a value)
 * ------------------------------------------------------------------ */

const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
const documentNotFound = () => new AppError(404, "Document not found.", { code: "HR_DOCUMENT_NOT_FOUND" });
const uploadForbidden = () => new AppError(403, "You can't upload documents for this person.", { code: "HR_DOCUMENT_FORBIDDEN" });
const selfTypeForbidden = () => new AppError(403, "Only HR can upload this type of document.", { code: "HR_DOCUMENT_FORBIDDEN" });
const uploadRestricted = () => new AppError(403, "You can't upload documents of this type.", { code: "HR_DOCUMENT_RESTRICTED" });
const downloadRestricted = () => new AppError(403, "You can't open documents of this type.", { code: "HR_DOCUMENT_RESTRICTED" });
const queueForbidden = () => new AppError(403, "You can't view the HR documents queue.", { code: "HR_DOCUMENT_QUEUE_FORBIDDEN" });
const expiryRequired = () => new AppError(422, "Enter the date this document expires.", { code: "HR_DOCUMENT_EXPIRY_REQUIRED" });
const expiryNotUsed = () => new AppError(422, "This document type has no expiry date.", { code: "HR_DOCUMENT_EXPIRY_NOT_USED" });
const maskConfirm = () => new AppError(422, "Confirm this is a masked copy that shows only the last 4 digits.", { code: "HR_DOCUMENT_MASK_CONFIRM" });
const duplicate = () => new AppError(409, "This file is already on this person's record.", { code: "HR_DOCUMENT_DUPLICATE" });
const typeOnFile = () => new AppError(409, "This person already has a document of this type. Upload a new version of it instead.", { code: "HR_DOCUMENT_TYPE_ON_FILE" });
const labelTaken = () => new AppError(409, "Another document of this type already has this label. Choose a different one.", { code: "HR_DOCUMENT_LABEL_TAKEN" });
const labelRequired = () => new AppError(422, "Add a label, so this document can be told apart from others of its type.", { code: "HR_DOCUMENT_LABEL_REQUIRED" });
const labelNotUsed = () => new AppError(422, "This document doesn't take a label.", { code: "HR_DOCUMENT_LABEL_NOT_USED" });
const busy = () => new AppError(409, "Someone else is changing HR documents right now. Try again.", { code: "HR_REQUEST_BUSY" });
const cursorInvalid = () => new AppError(422, "This list has changed. Reload it.", { code: "HR_CURSOR_INVALID" });
const storedRecordInvalid = () => new AppError(500, "This document's storage record is invalid.", { code: "HR_DOCUMENT_STORAGE_MISMATCH" });

/* ------------------------------------------------------------------ *
 * Rows and views
 * ------------------------------------------------------------------ */

/** What a view reads. Never an omitted column. */
const VIEW_SELECT = {
  id: true,
  userId: true,
  preJoinerId: true,
  typeId: true,
  fileName: true,
  mime: true,
  sizeBytes: true,
  status: true,
  rejectReason: true,
  expiresOn: true,
  uploadedById: true,
  decidedById: true,
  decidedAt: true,
  deletedAt: true,
  purgedAt: true,
  createdAt: true,
  versionGroupId: true,
  version: true,
  isCurrent: true,
  uploadedSizeBytes: true,
  label: true,
  proposedFor: true
} as const satisfies Prisma.HrDocumentSelect;

type DocRow = Prisma.HrDocumentGetPayload<{ select: typeof VIEW_SELECT }>;

/** 3b Task 3: what another hr-side list (document-expiry.ts, the Expiring view) reads, so it can hand its rows to
 *  buildHrDocumentViews. Never an omitted column. */
export const HR_DOCUMENT_VIEW_SELECT = VIEW_SELECT;

const TYPE_SELECT = { id: true, name: true, category: true, sensitive: true, maskedCopyOnly: true, employeeCanUpload: true, hiddenFromPerson: true, allowSeveral: true } as const satisfies Prisma.HrDocumentTypeSelect;
type TypeFacts = Prisma.HrDocumentTypeGetPayload<{ select: typeof TYPE_SELECT }>;

/** 4b D12: whom a document belongs to. A user (userId), or a pre-joiner (preJoinerId) who has no account yet. */
export type HrDocumentOwner = { kind: "user"; id: string } | { kind: "preJoiner"; id: string };

/** userId -> user; else preJoinerId -> preJoiner; else null (a policy file: never served here). */
export function hrDocumentOwnerOf(row: { userId: string | null; preJoinerId: string | null }): HrDocumentOwner | null {
  if (row.userId) return { kind: "user", id: row.userId };
  if (row.preJoinerId) return { kind: "preJoiner", id: row.preJoinerId };
  return null;
}

/** The access layer's subject: the user owner's id, or null for a pre-joiner (no "self", nobody is its subject). */
const subjectUserIdOf = (owner: HrDocumentOwner): string | null => (owner.kind === "user" ? owner.id : null);
/** The same owner: the same kind and the same id by sameUserId's rule (the collation), never two empty ids. */
const sameOwner = (a: HrDocumentOwner, b: HrDocumentOwner) => a.kind === b.kind && !!a.id && !!b.id && sameUserId(a.id, b.id);
/** The row columns that name an owner on insert. A user's upload writes exactly what 3a wrote. */
const ownerColumns = (owner: HrDocumentOwner) => (owner.kind === "user" ? { userId: owner.id } : { preJoinerId: owner.id });
/** D8 audit metadata: ids only. 4b D12: a pre-joiner's documents carry { preJoinerId, documentId }. */
const auditMetaOf = (owner: HrDocumentOwner, documentId: string) =>
  owner.kind === "user" ? { subjectUserId: owner.id, documentId } : { preJoinerId: owner.id, documentId };

/** A proposed new copy (proposedFor set), not a document of its own yet. */
const isProposal = (row: Pick<DocRow, "proposedFor">) => typeof row.proposedFor === "string";

function accessDoc(row: DocRow, userId: string | null, type: TypeFacts, purgePending: boolean, changePending = false): HrDocAccessDoc {
  return {
    userId,
    uploadedById: row.uploadedById,
    status: row.status as SharedHrDocumentStatus,
    deleted: row.deletedAt !== null,
    purged: row.purgedAt !== null,
    purgePending,
    current: row.isCurrent,
    proposal: isProposal(row),
    changePending,
    type: { sensitive: type.sensitive, category: type.category as SharedHrDocumentCategory, employeeCanUpload: type.employeeCanUpload, hiddenFromPerson: type.hiddenFromPerson }
  };
}

export interface BuiltView {
  view: HrDocumentView;
  subject: HrPersonRef;
}

/** Everyone a set of rows names: the subjects, the uploaders and the deciders. */
function peopleOf(rows: DocRow[]): string[] {
  const people = new Set<string>();
  for (const r of rows) {
    if (r.userId) people.add(r.userId);
    people.add(r.uploadedById);
    if (r.decidedById) people.add(r.decidedById);
  }
  return [...people];
}

/** One row's view, once its visibility is known not to be "hidden". */
function viewOf(viewer: HrActor, row: DocRow, doc: HrDocAccessDoc, type: TypeFacts, via: HrDocumentVia, moduleOn: boolean, ref: (id: string | null) => HrPersonRef | null, changeRequest: HrDocumentChangeRequest | null = null): HrDocumentView {
  const locked = hrDocumentVisibility(viewer, doc, via) === "locked";
  const category = type.category as SharedHrDocumentCategory;
  const expiresOn = row.expiresOn ? dateKey(row.expiresOn) : null;
  const serverToday = todayKeyFor(new Date(), null, serverTimezone);
  return {
    id: row.id,
    userId: doc.userId,
    preJoinerId: row.preJoinerId,
    type: { id: type.id, name: type.name, category, restricted: isRestrictedHrDocumentType({ sensitive: type.sensitive, category }), maskedCopyOnly: type.maskedCopyOnly },
    // A locked row is type, status and dates only.
    label: locked ? null : (row.label ?? null),
    status: doc.status,
    fileName: row.fileName,
    mime: row.mime as HrDocumentMime,
    sizeBytes: row.sizeBytes,
    originalSizeBytes: row.uploadedSizeBytes,
    version: row.version ?? 1,
    isCurrent: row.isCurrent !== false,
    expiresOn,
    expiryState: hrDocumentExpiryState(expiresOn, serverToday),
    expiryDaysLeft: expiresOn === null ? null : hrDaysUntil(expiresOn, serverToday),
    uploadedAt: row.createdAt.toISOString(),
    uploadedBy: ref(row.uploadedById),
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    decidedBy: ref(row.decidedById),
    rejectReason: locked ? null : row.rejectReason,
    deleted: doc.deleted,
    purgePending: doc.purgePending,
    changeRequest,
    locked,
    can: hrDocumentCan(viewer, doc, via, moduleOn)
  };
}

/**
 * The open (PENDING, unexpired) DOCUMENT_PURGE and DOCUMENT_CHANGE requests about `ids` that `viewer` may know of: every one
 * for a holder of hr:documents:sensitive (both kinds' viewPermission), else only the viewer's own (the
 * engine shows a maker their requests). Anyone else is never told a purge request exists (purgePending
 * false), as the engine hides the request itself from them.
 */
function openRequestsWhere(viewer: HrActor, ids: string[]): Prisma.HrChangeRequestWhereInput {
  const open: Prisma.HrChangeRequestWhereInput = { kind: { in: ["DOCUMENT_PURGE", "DOCUMENT_CHANGE"] }, status: "PENDING", expiresAt: { gt: new Date() }, field: { in: ids } };
  return holds(viewer, permissions.HR_DOCUMENTS_SENSITIVE) ? open : { ...open, makerId: viewer.id };
}

/** The fixed masks of a DOCUMENT_CHANGE request's new value (document-change.handler.ts): never a type or a file name. The masked
 *  copy is stored in clear, so a list knows what was asked without opening a sealed payload. */
export const HR_DOCUMENT_CHANGE_MASK = { REPLACE: "New copy", REMOVE: "Removed" } as const;

const OPEN_REQUEST_SELECT = { id: true, kind: true, field: true, createdAt: true, makerId: true, afterMasked: true } as const satisfies Prisma.HrChangeRequestSelect;
type OpenRequest = Prisma.HrChangeRequestGetPayload<{ select: typeof OPEN_REQUEST_SELECT }>;

/** The waiting change of each document, keyed by document id. One more query, and only when a replacement waits. The proposal of a
 *  request is the newest one stored before it was made (a crash can leave an older one behind until the daily sweep). */
async function changeRequestsOf(viewer: HrActor, requests: OpenRequest[]): Promise<Map<string, HrDocumentChangeRequest>> {
  const changes = requests.filter((r) => r.kind === "DOCUMENT_CHANGE");
  const replaced = changes.filter((r) => r.afterMasked !== HR_DOCUMENT_CHANGE_MASK.REMOVE).map((r) => r.field);
  const proposals = replaced.length === 0 ? [] : await prisma.hrDocument.findMany({
    where: { proposedFor: { in: replaced }, purgedAt: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, proposedFor: true, createdAt: true }
  });
  const proposalOf = (r: OpenRequest) => proposals.find((p) => p.proposedFor?.toLowerCase() === r.field.toLowerCase() && p.createdAt <= r.createdAt)?.id ?? null;
  return new Map(changes.map((r) => {
    const remove = r.afterMasked === HR_DOCUMENT_CHANGE_MASK.REMOVE;
    return [r.field.toLowerCase(), {
      id: r.id,
      action: remove ? "REMOVE" : "REPLACE",
      requestedAt: r.createdAt.toISOString(),
      proposedDocumentId: remove ? null : proposalOf(r),
      canCancel: sameUserId(viewer.id, r.makerId)
    }];
  }));
}

/**
 * The views of `rows` for `viewer`, in the rows' order, reading the types, the people and the pending
 * purges in ONE query each (no N+1). A row whose visibility is "hidden" is DROPPED (defence in depth
 * behind hrDocumentListWhere: no id, no type name, nothing). A row without an owner or whose type is
 * gone is dropped too (fail closed). A locked row is type, status and dates only: no reject reason.
 */
export async function buildHrDocumentViews(viewer: HrActor, rows: DocRow[], via: HrDocumentVia, moduleOn: boolean): Promise<BuiltView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [types, requests, users, joiners] = await Promise.all([
    prisma.hrDocumentType.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.typeId))] } }, select: TYPE_SELECT }),
    prisma.hrChangeRequest.findMany({ where: openRequestsWhere(viewer, ids), select: OPEN_REQUEST_SELECT }),
    // Deactivated people included on purpose: a document uploaded or checked by them must still say who.
    prisma.user.findMany({ where: { id: { in: peopleOf(rows) } }, select: { id: true, name: true, avatarUrl: true } }),
    preJoinerNamesOf(rows)
  ]);
  const typeById = new Map(types.map((t) => [t.id.toLowerCase(), t]));
  const pending = new Set(requests.filter((r) => r.kind === "DOCUMENT_PURGE").map((r) => r.field.toLowerCase()));
  const changes = await changeRequestsOf(viewer, requests);
  const names = new Map<string, HrPersonRef>(users.map((u) => [u.id.toLowerCase(), { id: u.id, name: u.name, avatarUrl: u.avatarUrl }]));
  const ref = (id: string | null) => (id ? (names.get(id.toLowerCase()) ?? null) : null);

  const out: BuiltView[] = [];
  for (const row of rows) {
    const type = typeById.get(row.typeId.toLowerCase());
    const owner = hrDocumentOwnerOf(row);
    if (!type || !owner) continue;
    const change = changes.get(row.id.toLowerCase()) ?? null;
    const doc = accessDoc(row, subjectUserIdOf(owner), type, pending.has(row.id.toLowerCase()), change !== null);
    // Defence in depth behind hrDocumentListWhere: a hidden row leaves nothing, not even its id. A pre-joiner's
    // document is hidden via self for everyone (4b D12), so it never reaches a /profile/me list.
    if (hrDocumentVisibility(viewer, doc, via) === "hidden") continue;
    out.push({ subject: subjectRefOf(owner, ref, joiners), view: viewOf(viewer, row, doc, type, via, moduleOn, ref, change) });
  }
  return out;
}

/** The views of these documents of one person, keyed by id: the two sides of a DOCUMENT_CHANGE request. One that is gone, hidden from
 *  the viewer or somebody else's has no entry. */
export async function hrDocumentViewsByIds(viewer: HrActor, ids: string[], ownerUserId: string, via: HrDocumentVia): Promise<Map<string, HrDocumentView>> {
  const [rows, moduleOn] = await Promise.all([prisma.hrDocument.findMany({ where: { id: { in: ids }, userId: ownerUserId }, select: VIEW_SELECT }), documentsModuleOn()]);
  return new Map((await buildHrDocumentViews(viewer, rows, via, moduleOn)).map((b) => [b.view.id, b.view]));
}

/** 4b D12: the names of the pre-joiners `rows` belong to (id and name only, never the personal email or phone, D2), in ONE
 *  query, and none at all when every row is a user's (so a 3a list reads exactly what it read before). */
async function preJoinerNamesOf(rows: DocRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((r) => (!r.userId && r.preJoinerId ? [r.preJoinerId] : [])))];
  if (ids.length === 0) return new Map();
  const found = await prisma.hrPreJoiner.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  return new Map(found.map((p) => [p.id.toLowerCase(), p.name]));
}

/** The person a document is about: the user's ref, or for a pre-joiner a ref with no avatar (no account, so no picture). */
function subjectRefOf(owner: HrDocumentOwner, ref: (id: string | null) => HrPersonRef | null, joiners: Map<string, string>): HrPersonRef {
  if (owner.kind === "user") return ref(owner.id) ?? { id: owner.id, name: "Former user", avatarUrl: null };
  return { id: owner.id, name: joiners.get(owner.id.toLowerCase()) ?? "Former joiner", avatarUrl: null };
}

async function documentsModuleOn(): Promise<boolean> {
  return (await getHrmsStatus()).enabled.documents;
}

/**
 * The subject of a per-person route, or 404 HR_PERSON_NOT_FOUND (one answer for an unknown id, an AI
 * agent, a deleted user and someone the caller may not see). "self": only the owner. "hr": hr:view,
 * checked here explicitly: the owner flag never opens the hr side (G).
 */
async function routeSubject(actor: HrActor, subjectUserId: unknown, via: HrDocumentVia): Promise<{ subject: HrSubjectRow; owner: boolean }> {
  const found = await visibleHrSubject(actor, subjectUserId);
  if (via === "self" ? !found.owner : !holds(actor, permissions.HR_VIEW)) throw personNotFound();
  return found;
}

/* ------------------------------------------------------------------ *
 * Lists
 * ------------------------------------------------------------------ */

// validate() discards its parse, so a query string arrives as text. hrStrictObject: fixed messages only.
const listQuery = hrStrictObject({ includeDeleted: z.enum(["true", "false"], "Choose whether to include deleted documents.").optional() });

/** via self: the subject is the actor (owner). via hr: visibleHrSubject + hr:view. Not deleted (and via hr, includeDeleted: "true" adds deleted
 *  ones for hr:manage). Never purged. Hidden ones are dropped by the query (hrDocumentListWhere), never filtered after a count. Newest first, at most 200.
 *  Someone the caller may not see, via either family, is 404 HR_PERSON_NOT_FOUND, the same as an unknown id. */
export async function listHrDocuments(actor: HrActor, subjectUserId: string, via: HrDocumentVia, query: unknown): Promise<HrDocumentView[]> {
  const q = listQuery.parse(query ?? {});
  const { subject } = await routeSubject(actor, subjectUserId, via);
  const withDeleted = via === "hr" && q.includeDeleted === "true" && holds(actor, permissions.HR_MANAGE);
  const conditions: Prisma.HrDocumentWhereInput[] = [{ userId: subject.id }, { purgedAt: null }, { isCurrent: { not: false } }];
  if (!withDeleted) conditions.push({ deletedAt: null });
  // The owner sees their own health documents; the hr side drops them in the query for a viewer without the key.
  if (via === "hr") conditions.push(hrDocumentListWhere(actor, await healthHrDocumentTypeIds(prisma)));
  const [rows, moduleOn] = await Promise.all([
    prisma.hrDocument.findMany({ where: { AND: conditions }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: LIST_MAX, select: VIEW_SELECT }),
    documentsModuleOn()
  ]);
  return (await buildHrDocumentViews(actor, rows, via, moduleOn)).map((b) => b.view);
}

/** 4b D4: the pre-joiner an hr-side read is about, or 404 HR_PRE_JOINER_NOT_FOUND (one answer for an unknown id and for a
 *  caller without hr:view). A plain read of the id only: never the personal email or the phone (D2). */
async function visiblePreJoinerId(actor: HrActor, preJoinerId: unknown): Promise<string> {
  if (!holds(actor, permissions.HR_VIEW) || !validId(preJoinerId)) throw hrPreJoinerNotFound();
  const row = await prisma.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: { id: true } });
  if (!row) throw hrPreJoinerNotFound();
  return row.id;
}

/** hr:view (404 HR_PRE_JOINER_NOT_FOUND otherwise, the same as unknown). The pre-joiner's documents, not deleted (includeDeleted "true" for
 *  hr:manage), never purged, hrDocumentListWhere applied; newest first, at most 200. No module gate. Only rows the pre-joiner still OWNS
 *  (userId null: hrDocumentOwnerOf's rule), so a row a conversion moved is never listed here. */
export async function listHrPreJoinerDocuments(actor: HrActor, preJoinerId: string, query: unknown): Promise<HrDocumentView[]> {
  const q = listQuery.parse(query ?? {});
  const ownerId = await visiblePreJoinerId(actor, preJoinerId);
  const conditions: Prisma.HrDocumentWhereInput[] = [{ preJoinerId: ownerId }, { userId: null }, { purgedAt: null }, { isCurrent: { not: false } }];
  if (!(q.includeDeleted === "true" && holds(actor, permissions.HR_MANAGE))) conditions.push({ deletedAt: null });
  conditions.push(hrDocumentListWhere(actor, await healthHrDocumentTypeIds(prisma)));
  const [rows, moduleOn] = await Promise.all([
    prisma.hrDocument.findMany({ where: { AND: conditions }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: LIST_MAX, select: VIEW_SELECT }),
    documentsModuleOn()
  ]);
  return (await buildHrDocumentViews(actor, rows, "hr", moduleOn)).map((b) => b.view);
}

const TAKE_MESSAGE = `Enter a page size of 1 to ${QUEUE_TAKE_MAX}.`;
const queueQuery = hrStrictObject({
  cursor: z.string("This list has changed. Reload it.").min(1, "This list has changed. Reload it.").max(ID_MAX, "This list has changed. Reload it.").optional(),
  take: z
    .union([z.number(TAKE_MESSAGE), z.string(TAKE_MESSAGE).regex(/^\d{1,3}$/, TAKE_MESSAGE).transform(Number)], TAKE_MESSAGE)
    .pipe(z.number(TAKE_MESSAGE).int(TAKE_MESSAGE).min(1, TAKE_MESSAGE).max(QUEUE_TAKE_MAX, TAKE_MESSAGE))
    .optional(),
  typeId: z.string("Choose a document type.").min(1, "Choose a document type.").max(ID_MAX, "Choose a document type.").optional()
});

/** What waits in the verification queue: of listed people, the current version of each document. */
const IN_QUEUE: Prisma.HrDocumentWhereInput[] = [{ status: "PENDING" }, { deletedAt: null }, { purgedAt: null }, { isCurrent: { not: false } }, { userId: { not: null } }];
/** How many the queue holds for this viewer (programme phase 9). The caller has checked hr:view. */
export async function countHrDocumentQueue(actor: HrActor): Promise<number> {
  // hr:documents:sensitive reads every type: which of them are medical is then not asked.
  const medical = holds(actor, permissions.HR_DOCUMENTS_SENSITIVE) ? [] : await healthHrDocumentTypeIds(prisma);
  return prisma.hrDocument.count({ where: { AND: [...IN_QUEUE, hrDocumentListWhere(actor, medical)] } });
}

/** hr:view (403 HR_DOCUMENT_QUEUE_FORBIDDEN). PENDING, not deleted, across people, oldest first (createdAt, id); cursor = the last item's id;
 *  take 1-50 (default 25); typeId narrows to one type. hrDocumentListWhere applies (ANDed, so a MEDICAL typeId finds nothing without the key).
 *  A cursor that names no row the viewer may see is 422 HR_CURSOR_INVALID. */
export async function listHrDocumentQueue(actor: HrActor, query: unknown): Promise<HrDocumentQueuePage> {
  if (!holds(actor, permissions.HR_VIEW)) throw queueForbidden();
  const q = queueQuery.parse(query ?? {});
  const take = q.take ?? QUEUE_TAKE_DEFAULT;
  const listWhere = hrDocumentListWhere(actor, await healthHrDocumentTypeIds(prisma));
  const conditions: Prisma.HrDocumentWhereInput[] = [...IN_QUEUE, listWhere];
  if (q.typeId !== undefined) conditions.push({ typeId: q.typeId });
  if (q.cursor !== undefined) {
    // Through the same visibility clause: a cursor naming a hidden document is the same answer as an unknown one.
    const c = await prisma.hrDocument.findFirst({ where: { AND: [{ id: q.cursor }, listWhere] }, select: { id: true, createdAt: true } });
    if (!c) throw cursorInvalid();
    conditions.push({ OR: [{ createdAt: { gt: c.createdAt } }, { createdAt: c.createdAt, id: { gt: c.id } }] });
  }
  const [rows, moduleOn] = await Promise.all([
    prisma.hrDocument.findMany({ where: { AND: conditions }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: take + 1, select: VIEW_SELECT }),
    documentsModuleOn()
  ]);
  const built = await buildHrDocumentViews(actor, rows.slice(0, take), "hr", moduleOn);
  const items: HrDocumentQueueItem[] = built.map((b) => ({ ...b.view, subject: b.subject }));
  // The cursor is the last SERVED item, never a row the view builder dropped (its id must not leave).
  const nextCursor = rows.length > take && items.length > 0 ? items[items.length - 1].id : null;
  return { items, nextCursor };
}

/* ------------------------------------------------------------------ *
 * Upload
 * ------------------------------------------------------------------ */

/**
 * Everything an upload needs of its type, judged on `type` (the early read, and again on the row read under
 * the share lock: carry-over A). Missing, archived or POLICY_ACK (3b) -> 422 HR_DOCUMENT_TYPE_UNAVAILABLE;
 * via self without employeeCanUpload -> 403 HR_DOCUMENT_FORBIDDEN; via hr on a restricted type without
 * hr:documents:sensitive -> 403 HR_DOCUMENT_RESTRICTED; the expiry and masked-copy rules -> 422.
 */
function assertTypeAllows(actor: HrActor, type: HrDocumentTypeRow | null, via: HrDocumentVia, fields: HrDocumentUploadFields): asserts type is HrDocumentTypeRow {
  if (!type || type.archivedAt !== null || type.category === "POLICY_ACK") throw hrDocumentTypeUnavailable();
  if (via === "self" && !type.employeeCanUpload) throw selfTypeForbidden();
  const restricted = isRestrictedHrDocumentType({ sensitive: type.sensitive, category: type.category as SharedHrDocumentCategory });
  if (via === "hr" && restricted && !holds(actor, permissions.HR_DOCUMENTS_SENSITIVE)) throw uploadRestricted();
  if (type.hasExpiry && fields.expiresOn === undefined) throw expiryRequired();
  if (!type.hasExpiry && fields.expiresOn !== undefined) throw expiryNotUsed();
  if (type.maskedCopyOnly && fields.maskedCopyConfirmed !== "true") throw maskConfirm();
}

/** D14: the same file for the same person and type, on file (not deleted, not purged, not rejected: re-uploading after a
 *  rejection is the way forward). Reads sha256 by name (omitted). */
async function assertNotDuplicate(db: Prisma.TransactionClient, owner: HrDocumentOwner, typeId: string, sha256: string): Promise<void> {
  const clash = await db.hrDocument.findFirst({
    where: { ...ownerColumns(owner), typeId, sha256, deletedAt: null, purgedAt: null, proposedFor: null, status: { not: "REJECTED" } },
    select: { id: true }
  });
  if (clash) throw duplicate();
}

/** R2: a label belongs to a NEW document of a type that allows several, and only there. */
function assertLabelFits(type: Pick<HrDocumentTypeRow, "allowSeveral">, label: string | undefined, isNew: boolean): void {
  if (isNew && type.allowSeveral) {
    if (label === undefined) throw labelRequired();
  } else if (label !== undefined) throw labelNotUsed();
}

const labelKey = (label: string) => label.trim().toLowerCase();

/** R1/R2: room for one more live document of the type on this person's record. A plain read: the caller holds the owner's lock, or is
 *  only sparing a file the lock would refuse. `exceptId`: the document being brought back. */
async function assertRoomForDocument(db: Prisma.TransactionClient, owner: HrDocumentOwner, type: { id: string; allowSeveral: boolean }, label: string | null, exceptId?: string): Promise<void> {
  const live = await db.hrDocument.findMany({
    where: { ...ownerColumns(owner), typeId: type.id, isCurrent: { not: false }, deletedAt: null, purgedAt: null, proposedFor: null, ...(exceptId === undefined ? {} : { id: { not: exceptId } }) },
    select: { id: true, label: true }
  });
  if (!type.allowSeveral && live.length > 0) throw typeOnFile();
  if (label !== null && live.some((d) => typeof d.label === "string" && labelKey(d.label) === labelKey(label))) throw labelTaken();
}

/** Who an upload is for and how its transaction locks the owner (after the type's share lock): steps 4-10 are the same for both owners. */
interface UploadTarget {
  owner: HrDocumentOwner;
  via: HrDocumentVia;
  /** The uploader's canonical id. */
  actorId: string;
  /** The plan's quota (3b D12), from the documents gate. */
  storageMb: number;
  /** 3b D13: set only for a person uploading to their own record. */
  selfUploaderId: string | null;
  /** The owner's lock(s) and re-checks, taken right after the type's share lock (LOCK ORDER). */
  lockOwner: (tx: Prisma.TransactionClient) => Promise<void>;
  /** Round 3: a new version of this document (its current row's id). Absent, with `proposes`: a new document (version 1 of its own group). */
  replaces?: string;
  /** R6: a proposed new copy of this document, waiting for a decision. Never together with `replaces`. */
  proposes?: string;
}

/** Steps 1-10 of plan 3a Task 5, in order; each refusal happens before any write unless noted. Returns the uploader's view. */
export async function uploadHrDocument(actor: HrActor, subjectUserId: string, via: HrDocumentVia, upload: HrDocumentUpload): Promise<HrDocumentView> {
  // 1. The text fields (strict, fixed messages).
  const fields = hrDocumentUploadFieldsSchema.parse(upload.fields);
  // 2. The subject: the owner via self; via hr, hr:view (else the person 404) and hr:manage.
  const { subject, owner } = await routeSubject(actor, subjectUserId, via);
  if (via === "hr" && !holds(actor, permissions.HR_MANAGE)) throw uploadForbidden();
  // D7: hr:manage uploads for OTHERS. Their own file goes through /profile/me under the owner rules
  // (employeeCanUpload, and a second person to verify), never via the HR route.
  if (via === "hr" && owner) throw uploadForbidden();
  const actorId = await canonicalHrActorId(actor, subject, owner);
  // 3. D11. The status it returns carries the plan's quota (3b D12), reused under the locks below.
  const status = await assertHrmsModuleEnabled("documents");
  return storeHrUpload(actor, upload, fields, {
    owner: { kind: "user", id: subject.id },
    via,
    actorId,
    storageMb: status.documentStorageMb,
    // 3b D13: only a person uploading to their own record is held to the self-upload cap.
    selfUploaderId: via === "self" ? subject.id : null,
    // D14 under concurrency: type share locks never block each other and (userId, typeId, sha256) is not unique, so
    // two identical uploads serialise HERE. At READ COMMITTED the duplicate check sees the other one once it has committed.
    // HR's upload locks the uploader's row with the subject's, ascending, in one statement: its insert and audit
    // share-lock the uploader's row through the uploadedById and actorId foreign keys (the D10/D12 rule).
    lockOwner: (tx) => lockProfileSubject(tx, subject.id, actorId)
  });
}

/**
 * 4b D12: the 3a upload via "hr" with a PRE-JOINER as owner. hr:manage + hr:view (403 HR_PRE_JOINER_FORBIDDEN); onboarding AND
 * documents on (403 HRMS_MODULE_OFF); the pre-joiner known (404 HR_PRE_JOINER_NOT_FOUND) and OFFERED or ACCEPTED (409
 * HR_PRE_JOINER_CLOSED), checked again under its lock. LOCK ORDER (D13): the type S, then the pre-joiner FOR UPDATE (a conversion
 * holding it makes this wait, then see JOINED and refuse: the file never lands on a joined pre-joiner), then the actor's User row
 * FOR UPDATE (its insert and audit share-lock it through their foreign keys). The duplicate check is on (preJoinerId, typeId, sha256);
 * no self-upload cap (HR uploads on the person's behalf). Audit hr.document_uploaded { preJoinerId, documentId }.
 */
export async function uploadHrPreJoinerDocument(actor: HrActor, preJoinerId: string, upload: HrDocumentUpload): Promise<HrDocumentView> {
  if (!(holds(actor, permissions.HR_MANAGE) && holds(actor, permissions.HR_VIEW))) throw hrPreJoinerForbidden();
  const fields = hrDocumentUploadFieldsSchema.parse(upload.fields);
  await assertHrmsModuleEnabled("onboarding");
  const status = await assertHrmsModuleEnabled("documents");
  const actorId = await canonicalViewerId(actor, hrPreJoinerForbidden);
  const joiner = await openPreJoiner(prisma, preJoinerId);
  return storeHrUpload(actor, upload, fields, {
    owner: { kind: "preJoiner", id: joiner.id },
    via: "hr",
    actorId,
    storageMb: status.documentStorageMb,
    selfUploaderId: null,
    lockOwner: async (tx) => {
      const locked = await lockHrPreJoiner(tx, joiner.id, "update");
      assertHrPreJoinerNotErased(locked);
      assertPreJoinerOpen(locked.status);
      await lockProfileSubject(tx, actorId);
    }
  });
}

/** A pre-joiner a document may be filed on or decided for: known (404 HR_PRE_JOINER_NOT_FOUND) and OFFERED or ACCEPTED (409
 *  HR_PRE_JOINER_CLOSED; an erased one 409 HR_PERSON_ERASED, plan 6 D20). A plain read (no lock): the transaction checks again
 *  under lockHrPreJoiner. */
async function openPreJoiner(db: Prisma.TransactionClient, preJoinerId: unknown): Promise<{ id: string }> {
  if (!validId(preJoinerId)) throw hrPreJoinerNotFound();
  const row = await db.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: { id: true, status: true, erasedAt: true } });
  if (!row) throw hrPreJoinerNotFound();
  // Plan 6 D20 first: an erased candidate is read-only, whatever its status.
  assertHrPreJoinerNotErased(row);
  assertPreJoinerOpen(row.status);
  return { id: row.id };
}

/** Steps 4-10 of the upload, for either owner (the caller has run steps 1-3: the fields, who, the gates). */
async function storeHrUpload(actor: HrActor, upload: HrDocumentUpload, fields: HrDocumentUploadFields, target: UploadTarget): Promise<HrDocumentView> {
  const { owner, via, actorId, selfUploaderId } = target;
  const isNew = target.replaces === undefined && target.proposes === undefined;
  // 4. The type, early (re-checked in full under the share lock below).
  const early = await prisma.hrDocumentType.findUnique({ where: { id: fields.typeId } });
  assertTypeAllows(actor, early, via, fields);
  assertLabelFits(early, fields.label, isNew);
  if (isNew) await assertRoomForDocument(prisma, owner, early, fields.label ?? null);
  // 5. The file: sniff + extension agreement, the scanner (fixed label), the image re-encode, then its hash.
  const { mime } = checkHrUpload(upload.buffer, upload.originalName);
  await assertUploadIsClean(upload.buffer, SCAN_LABEL);
  const bytes = await normaliseHrUpload(upload.buffer, mime);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  // 6. D14.
  await assertNotDuplicate(prisma, owner, early.id, sha256);
  // 6b. 3b D12/D13 + gap fix D1: the quota and the self cap, RESERVED before any write (the id first: the reservation and
  // the file's AAD both need it). Every failure from here releases the reservation.
  const id = randomUUID();
  await reserveHrStorage({ documentId: id, quotaMb: target.storageMb, bytes: bytes.length, selfUploaderId });
  // 6c. Storage phase B: the workspace's total limit too (a refusal gives the HR reservation back).
  const workspaceHold: StorageHold = await holdWorkspaceStorageForHr(id, bytes.length);
  // 7. D2/D15: the file.
  let sealed: SealedHrFile;
  try {
    sealed = await writeHrDocumentFile(id, bytes);
  } catch (error) {
    await releaseHrStorageReservation(id);
    await workspaceHold.release();
    throw error;
  }
  // 8. The row, under the type's share lock and the owner's lock(s).
  let row: DocRow;
  let typeAtLock: TypeFacts;
  try {
    ({ row, typeAtLock } = await prisma.$transaction(async (tx) => {
      // LOCK ORDER (header): the type row (S) FIRST, then the owner's lock(s) (the subject's User row X; or the pre-joiner
      // X then the actor's User row X), then the insert and the audit. Two identical uploads serialise on the owner's lock.
      const type = await lockHrDocumentTypeForUpload(tx, early.id);
      assertTypeAllows(actor, type, via, fields);
      assertLabelFits(type, fields.label, isNew);
      await target.lockOwner(tx);
      if (isNew) await assertRoomForDocument(tx, owner, type, fields.label ?? null);
      // 3b D12/D13 again, on usage as it is now (a plain read, no new lock; the status read before the transaction).
      // A refusal throws, so the catch below removes the file this upload wrote (D15).
      await assertHrStorageRoom(tx, target.storageMb, sealed.sizeBytes, selfUploaderId);
      await assertNotDuplicate(tx, owner, type.id, sealed.sha256);
      // Gap fix D1: the reservation goes in the same commit as the row (gone or dead: 409 HR_REQUEST_BUSY, rolled back).
      await consumeHrStorageReservation(tx, id);
      const place = await placeOfUploadTx(tx, id, target, type.id, fields.label ?? null);
      const created = await tx.hrDocument.create({
        data: {
          id,
          ...place,
          uploadedSizeBytes: upload.buffer.length,
          ...ownerColumns(owner),
          typeId: type.id,
          fileName: hrDocumentFileName(type.name, todayKeyFor(new Date(), null, serverTimezone), mime),
          mime,
          sizeBytes: sealed.sizeBytes,
          sha256: sealed.sha256,
          storageKey: sealed.storageKey,
          dataKeyEnc: sealed.dataKeyEnc,
          // A proposal waits for its request, whatever the type says.
          status: type.requiresVerification || target.proposes !== undefined ? "PENDING" : "NOT_REQUIRED",
          expiresOn: fields.expiresOn === undefined ? null : new Date(`${fields.expiresOn}T00:00:00.000Z`),
          uploadedById: actorId
        },
        select: VIEW_SELECT
      });
      await auditTx(tx, actorId, uploadAction(target), HR_DOCUMENT_ENTITY, id, auditMetaOf(owner, id), ipOf(actor));
      const facts: TypeFacts = { id: type.id, name: type.name, category: type.category, sensitive: type.sensitive, maskedCopyOnly: type.maskedCopyOnly, employeeCanUpload: type.employeeCanUpload, hiddenFromPerson: type.hiddenFromPerson, allowSeveral: type.allowSeveral };
      return { row: created, typeAtLock: facts };
    }, HR_TX_OPTIONS));
  } catch (error) {
    // 9. D15: the file goes too (best effort; the log carries the id and a code only).
    await removeHrDocumentFile(sealed.storageKey, id).catch((removeError: unknown) => {
      console.error(`[hr-documents] could not remove the file of failed upload ${id}: ${errorCodeOf(removeError)}`);
    });
    // Gap fix D1: the rolled-back transaction put the reservation back; give it up (never throws).
    await releaseHrStorageReservation(id);
    await workspaceHold.release();
    if (isHrLockContention(error)) throw busy();
    throw error;
  }
  // Storage phase B: the meter moves to the sealed size (never throws).
  await workspaceHold.settle(sealed.sizeBytes);
  // 10. The view. The upload has COMMITTED: from here nothing turns it into a 500 or a 404.
  return committedView(actor, row, typeAtLock, via, "upload");
}

const uploadAction = (target: UploadTarget): string => {
  if (target.proposes !== undefined) return "hr.document_change_proposed";
  return target.replaces === undefined ? "hr.document_uploaded" : "hr.document_version_uploaded";
};

/** Where the stored file goes: version 1 of its own document, the next version of one, or beside one as a proposal. */
async function placeOfUploadTx(tx: Prisma.TransactionClient, id: string, target: UploadTarget, typeId: string, label: string | null) {
  // createdAt from this process's clock, as the request's is: a proposal is found by being older than its request.
  if (target.proposes !== undefined) return { proposedFor: target.proposes, versionGroupId: null, isCurrent: false, createdAt: new Date() };
  if (target.replaces !== undefined) return { ...(await supersedeCurrentTx(tx, target.replaces, target.owner, typeId)), isCurrent: true };
  return { versionGroupId: id, version: 1, isCurrent: true, label };
}

/**
 * The actor's view of a document whose upload, verify or reject has just committed. Normally buildHrDocumentViews (the same
 * view any list serves). If that throws (a failed name read), or drops the row (a type edit that was waiting on this
 * transaction's share lock committed in between and the row is now hidden from this actor), the answer is a MINIMAL
 * view built from the row and the type exactly as this transaction saw them under its lock: what the actor just did,
 * never anything newer. It names nobody (uploadedBy and decidedBy null) and offers no actions; the log carries the id
 * and a code only. The next list applies D7 to the rows as they are then.
 */
async function committedView(actor: HrActor, row: DocRow, typeAtLock: TypeFacts, via: HrDocumentVia, what: "upload" | "verify" | "reject" | "restore" | "undelete"): Promise<HrDocumentView> {
  let reason: string;
  try {
    const [built] = await buildHrDocumentViews(actor, [row], via, true);
    if (built) return built.view;
    reason = "HIDDEN_AFTER_COMMIT";
  } catch (error) {
    reason = errorCodeOf(error);
  }
  console.error(`[hr-documents] ${what} ${row.id} is stored; its view fell back to the minimal one: ${reason}`);
  const owner = hrDocumentOwnerOf(row);
  const doc = accessDoc(row, owner ? subjectUserIdOf(owner) : null, typeAtLock, false);
  return { ...viewOf(actor, row, doc, typeAtLock, via, true, () => null), rejectReason: null, can: NO_HR_DOCUMENT_ACTIONS };
}

/* ------------------------------------------------------------------ *
 * Download
 * ------------------------------------------------------------------ */

/** The actor's canonical id (1b B1) for the audit row; an actor the database does not know is the document 404 (or `refuse`). */
async function canonicalViewerId(actor: HrActor, refuse: () => AppError = documentNotFound): Promise<string> {
  if (!validId(actor.id)) throw refuse();
  const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!row) throw refuse();
  return row.id;
}

const isServedMime = (mime: string): mime is HrDocumentMime => (hrDocumentMimes as readonly string[]).includes(mime);

/** The caller is the owner (self rules) or reaches it via hr; visibility hidden or no such row -> 404 HR_DOCUMENT_NOT_FOUND "Document not found.";
 *  locked -> 403 HR_DOCUMENT_RESTRICTED "You can't open documents of this type."; deleted -> 404. Audit hr.document_viewed BEFORE returning. No module gate.
 *  Purged, or missing its storage key, wrapped key or hash, is the same 404, decided before the store is touched. */
export async function downloadHrDocument(actor: HrActor, documentId: string): Promise<HrDocumentDownload> {
  if (!validId(documentId)) throw documentNotFound();
  const row = await prisma.hrDocument.findUnique({
    where: { id: documentId },
    // The three omitted columns, asked for by name: only the store reads them.
    select: { ...VIEW_SELECT, storageKey: true, dataKeyEnc: true, sha256: true }
  });
  const owner = row ? hrDocumentOwnerOf(row) : null;
  if (!row || !owner) throw documentNotFound();
  const type = await prisma.hrDocumentType.findUnique({ where: { id: row.typeId }, select: TYPE_SELECT });
  if (!type) throw documentNotFound();
  const doc = accessDoc(row, subjectUserIdOf(owner), type, false);
  // A proposal (R6) opens for its owner, and via hr for whoever decides or manages documents: hrDocumentVisibility judges it.
  // The owner reads through the self rules; anyone else through the hr rules (hr:view, the documents key). A pre-joiner's
  // document has no user owner (4b D12), so everyone reads it through the hr rules: never the pre-joiner, never a manager.
  const via: HrDocumentVia = isHrDocumentSubject(actor.id, doc) ? "self" : "hr";
  const visibility = hrDocumentVisibility(actor, doc, via);
  if (visibility === "hidden" || doc.deleted || doc.purged) throw documentNotFound();
  // Round 3: an older version is HR's (hr:manage via hr). For anyone else it is the 404 of an unknown id.
  if (visibility === "open" && !hrDocumentCan(actor, doc, via, true).download) throw documentNotFound();
  if (!row.storageKey || !row.dataKeyEnc || !row.sha256) throw documentNotFound();
  if (visibility === "locked") throw downloadRestricted();
  // The stored (sniffed) type, never a client's: a row that does not hold one of ours serves nothing.
  if (!isServedMime(row.mime)) throw storedRecordInvalid();
  const actorId = await canonicalViewerId(actor);

  // The row's own id (never the URL's spelling) builds the AAD and the path.
  const bytes = await readHrDocumentFile({ id: row.id, storageKey: row.storageKey, dataKeyEnc: row.dataKeyEnc, sha256: row.sha256 });
  try {
    // D13: a view that cannot be recorded does not happen.
    await auditTx(prisma, actorId, "hr.document_viewed", HR_DOCUMENT_ENTITY, row.id, auditMetaOf(owner, row.id), ipOf(actor));
  } catch (error) {
    bytes.fill(0);
    throw error;
  }
  return { bytes, mime: row.mime, fileName: row.fileName };
}

/* ------------------------------------------------------------------ *
 * Verify, reject, delete (Task 6)
 * ------------------------------------------------------------------ */

const selfCheck = () =>
  new AppError(403, "Someone other than the uploader or the person it belongs to must check this document.", { code: "HR_DOCUMENT_SELF_CHECK" });
const decided = () => new AppError(409, "This document was already checked or removed.", { code: "HR_DOCUMENT_DECIDED" });
const decideForbidden = () => new AppError(403, "You can't check HR documents.", { code: "HR_DOCUMENT_FORBIDDEN" });
const deleteForbidden = () => new AppError(403, "You can't delete this document.", { code: "HR_DOCUMENT_FORBIDDEN" });
const actionRestricted = () => new AppError(403, "You can't change documents of this type.", { code: "HR_DOCUMENT_RESTRICTED" });
const purgeForbidden = () => new AppError(403, "You can't ask for HR documents to be deleted for good.", { code: "HR_DOCUMENT_FORBIDDEN" });

/** A document an action is about, as one read (outside or inside the transaction) saw it. */
interface ActionTarget {
  row: DocRow;
  /** 4b D12: a user, or a pre-joiner (no account: never "self", nobody is its subject). */
  owner: HrDocumentOwner;
  type: TypeFacts;
  doc: HrDocAccessDoc;
}

/** The row and its type; a row with no owner (a policy file), a proposal (R6: only its request acts on it) or a row whose type is gone
 *  is the 404 (fail closed). */
async function readActionTarget(db: Prisma.TransactionClient, documentId: string): Promise<ActionTarget> {
  const row = await db.hrDocument.findUnique({ where: { id: documentId }, select: VIEW_SELECT });
  const owner = row ? hrDocumentOwnerOf(row) : null;
  if (!row || !owner || isProposal(row)) throw documentNotFound();
  const type = await db.hrDocumentType.findUnique({ where: { id: row.typeId }, select: TYPE_SELECT });
  if (!type) throw documentNotFound();
  return { row, owner, type, doc: accessDoc(row, subjectUserIdOf(owner), type, false) };
}

/**
 * Who may verify or reject (D7, D9, S5), judged on one read; the canonical viewer id. In this order, so
 * nothing about a hidden document is ever said: hidden (no hr:view, purged, MEDICAL without the documents
 * key) -> the 404 of an unknown id; locked -> 403 HR_DOCUMENT_RESTRICTED; no hr:manage -> 403
 * HR_DOCUMENT_FORBIDDEN; the uploader or the subject -> 403 HR_DOCUMENT_SELF_CHECK; deleted or no longer
 * PENDING -> 409 HR_DOCUMENT_DECIDED. hrDocumentCan has the last word (moduleOn: the caller asserted it).
 * A pre-joiner's document has no subject (4b D12), so only the uploader rule applies to it.
 */
function assertMayDecide(viewer: HrDocAccessViewer, target: ActionTarget): void {
  const visibility = hrDocumentVisibility(viewer, target.doc, "hr");
  if (visibility === "hidden") throw documentNotFound();
  if (visibility === "locked") throw actionRestricted();
  if (!viewer.permissions.includes(permissions.HR_MANAGE)) throw decideForbidden();
  if (sameUserId(viewer.id, target.doc.uploadedById) || isHrDocumentSubject(viewer.id, target.doc)) throw selfCheck();
  if (target.doc.deleted || target.doc.status !== "PENDING" || target.doc.current === false) throw decided();
  if (!hrDocumentCan(viewer, target.doc, "hr", true).verify) throw decideForbidden();
}

/**
 * Who may delete (D7, D10), judged on one read. Via self (the viewer owns it): hidden (a deleted one) -> 404,
 * else the owner's rule (they uploaded it, it is not VERIFIED) or 403 HR_DOCUMENT_FORBIDDEN. Via hr: hidden
 * -> 404, locked -> 403 HR_DOCUMENT_RESTRICTED, no hr:manage -> 403 HR_DOCUMENT_FORBIDDEN (BEFORE the 409, so
 * someone who may not delete is never told a document was already deleted), already deleted -> 409
 * HR_DOCUMENT_DECIDED, else hrDocumentCan (hr:manage, not the subject) or 403 HR_DOCUMENT_FORBIDDEN. No module
 * gate (D11).
 */
function assertMayDelete(viewer: HrDocAccessViewer, target: ActionTarget, via: HrDocumentVia): void {
  const visibility = hrDocumentVisibility(viewer, target.doc, via);
  if (visibility === "hidden") throw documentNotFound();
  if (visibility === "locked") throw actionRestricted();
  // Round 3: the owner never deletes (they upload a new version instead); HR needs hr:manage.
  if (via === "self" || !viewer.permissions.includes(permissions.HR_MANAGE)) throw deleteForbidden();
  if (target.doc.deleted || target.doc.current === false) throw decided();
  if (!hrDocumentCan(viewer, target.doc, via, true).delete) throw deleteForbidden();
}

/** 4b D12: a pre-joiner's document is verified or rejected only while the pre-joiner is OFFERED or ACCEPTED (409 HR_PRE_JOINER_CLOSED). */
function assertPreJoinerOpen(status: HrPreJoinerRow["status"]): void {
  if (hrPreJoinerTransition(status, "upload") !== "ok") throw hrPreJoinerClosed();
}

/**
 * The action transaction's locks, in the LOCK ORDER of the header: the type row SHARED first (an edit raising
 * the type's protection either commits before this reads the type, or waits for this to commit), then the
 * owner: a user's document locks the subject's User row with the actor's, ascending, in one statement (the
 * audit insert share-locks the actor's row through its foreign key; the same order as the upload and as a
 * DOCUMENT_PURGE decision, whose engine locks the User rows before its apply updates the document); a
 * pre-joiner's document (4b D13) locks the pre-joiner row FOR UPDATE, then the actor's User row FOR UPDATE.
 * Then the target is read again: at READ COMMITTED that read sees every decision, delete, type edit and
 * conversion that committed while this waited. A document whose owner or type is no longer the one the locks
 * were taken for (a conversion moved it to the new account) is 409 HR_REQUEST_BUSY: the locks held are the
 * wrong ones, and trying again takes the right ones. `requireOpenJoiner` (verify, reject): the pre-joiner, as
 * read under its lock, must still be OFFERED or ACCEPTED (409 HR_PRE_JOINER_CLOSED; a missing row is 404
 * HR_PRE_JOINER_NOT_FOUND). Delete (false) works in any status (D12), so it takes the same FOR UPDATE statement but
 * reads no status: a pre-joiner row that is gone does not stop the soft delete of its document.
 */
async function lockActionTarget(tx: Prisma.TransactionClient, early: ActionTarget, actorId: string, requireOpenJoiner: boolean): Promise<ActionTarget> {
  await tx.$queryRaw`SELECT id FROM \`HrDocumentType\` WHERE id = ${early.row.typeId} LOCK IN SHARE MODE`;
  let joinerStatus: HrPreJoinerRow["status"] | null = null;
  if (early.owner.kind === "user") {
    await lockProfileSubject(tx, early.owner.id, actorId);
  } else {
    if (requireOpenJoiner) {
      const locked = await lockHrPreJoiner(tx, early.owner.id, "update");
      assertHrPreJoinerNotErased(locked);
      joinerStatus = locked.status;
    }
    else await tx.$queryRaw`SELECT id FROM \`HrPreJoiner\` WHERE id = ${early.owner.id} FOR UPDATE`;
    await lockProfileSubject(tx, actorId);
  }
  const current = await readActionTarget(tx, early.row.id);
  if (!sameOwner(current.owner, early.owner) || current.row.typeId !== early.row.typeId) throw busy();
  if (requireOpenJoiner && joinerStatus !== null) assertPreJoinerOpen(joinerStatus);
  return current;
}

/** An action's transaction: contention (1205/1213, P2028/P2034) is 409 HR_REQUEST_BUSY, never a 500. */
async function actionTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(fn, HR_TX_OPTIONS);
  } catch (error) {
    if (isHrLockContention(error)) throw busy();
    throw error;
  }
}

/** Verify or reject: the same gates, locks and race rule (D9); only the outcome and the reason differ. */
async function decideHrDocument(actor: HrActor, documentId: string, outcome: "VERIFIED" | "REJECTED", rejectReason: string | null): Promise<HrDocumentView> {
  if (!validId(documentId)) throw documentNotFound();
  const actorId = await canonicalViewerId(actor);
  const viewer = { id: actorId, permissions: actor.permissions };
  // Every refusal before any side effect: no lock, no write, no notice.
  const early = await readActionTarget(prisma, documentId);
  assertMayDecide(viewer, early);
  // 4b D12: a pre-joiner's document only while they are OFFERED or ACCEPTED (a plain read; checked again under the lock).
  if (early.owner.kind === "preJoiner") await openPreJoiner(prisma, early.owner.id);
  // D11, after the visibility check so a hidden document stays the 404 of an unknown id.
  await assertHrmsModuleEnabled("documents");

  const { row, type, owner } = await actionTransaction(async (tx) => {
    const current = await lockActionTarget(tx, early, actorId, true);
    assertMayDecide(viewer, current);
    // D9: the conditional update is the race rule. A decision or delete that committed first leaves count 0.
    const { count } = await tx.hrDocument.updateMany({
      where: { id: current.row.id, status: "PENDING", deletedAt: null, purgedAt: null, isCurrent: { not: false } },
      data: { status: outcome, decidedById: actorId, decidedAt: new Date(), rejectReason }
    });
    if (count !== 1) throw decided();
    const action = outcome === "VERIFIED" ? "hr.document_verified" : "hr.document_rejected";
    // D8: ids only, never the reason, the type or a name.
    await auditTx(tx, actorId, action, HR_DOCUMENT_ENTITY, current.row.id, auditMetaOf(current.owner, current.row.id), ipOf(actor));
    const updated = await tx.hrDocument.findUnique({ where: { id: current.row.id }, select: VIEW_SELECT });
    if (!updated) throw decided();
    // Programme phase 5 D9: a joiner is asked for a new copy by mail, if they have a joining page.
    if (outcome === "REJECTED" && current.owner.kind === "preJoiner") await queueHrJoinerMailTx(tx, current.owner.id, "AGAIN");
    return { row: updated, type: current.type, owner: current.owner };
  });
  // D16: after the commit, never awaited, never able to fail the decision (it logs and swallows its own errors).
  // The subject as read under the locks, never the early read's. 4b D12: a pre-joiner has no login, so no notice.
  if (owner.kind === "user") runInBackground(noticeHrDocumentDecided(owner.id, row.id, outcome), "hr-document-notice");
  else if (outcome === "REJECTED") sendHrJoinerMailsSoon(owner.id);
  return committedView(actor, row, type, "hr", outcome === "VERIFIED" ? "verify" : "reject");
}

/** hr:manage via hr; visibility open; viewer is neither uploader nor subject (403 HR_DOCUMENT_SELF_CHECK
 *  "Someone other than the uploader or the person it belongs to must check this document."); documents enabled.
 *  updateMany WHERE id AND status PENDING AND deletedAt null -> count 0 is 409 HR_DOCUMENT_DECIDED "This document was already checked or removed."
 *  Sets VERIFIED, decidedById (canonical), decidedAt; audit hr.document_verified { subjectUserId, documentId } in the same tx;
 *  after commit runInBackground(noticeHrDocumentDecided(..., "VERIFIED")). A pre-joiner's document (4b D12): the pre-joiner OFFERED or
 *  ACCEPTED (409 HR_PRE_JOINER_CLOSED), audit { preJoinerId, documentId }, no notice. */
export async function verifyHrDocument(actor: HrActor, documentId: string): Promise<HrDocumentView> {
  return decideHrDocument(actor, documentId, "VERIFIED", null);
}

/** Same gates and race rule; body hrDocumentReasonSchema; sets REJECTED + rejectReason; audit hr.document_rejected { subjectUserId, documentId }
 *  (or { preJoinerId, documentId }; never the reason). */
export async function rejectHrDocument(actor: HrActor, documentId: string, body: unknown): Promise<HrDocumentView> {
  // Strict, fixed messages; parsed first (a refusal here says nothing about any document).
  const { reason } = hrDocumentReasonSchema.parse(body);
  return decideHrDocument(actor, documentId, "REJECTED", reason);
}

/** The soft delete, for HR's delete and an approved removal: the current row, then every other version of the document (round 3: no older
 *  one stays downloadable or restorable behind a deleted one). False when someone deleted or replaced it first; nothing is written then. */
async function softDeleteTx(tx: Prisma.TransactionClient, row: { id: string; versionGroupId: string | null }, owner: HrDocumentOwner, actorId: string): Promise<boolean> {
  const data = { deletedAt: new Date(), deletedById: actorId };
  const { count } = await tx.hrDocument.updateMany({ where: { id: row.id, deletedAt: null, isCurrent: { not: false } }, data });
  if (count !== 1) return false;
  await tx.hrDocument.updateMany({ where: { AND: [groupWhere(groupOf(row), owner), { deletedAt: null }] }, data });
  return true;
}

/** hrDocumentCan(...).delete for the viewer (via self when the actor owns it, else via hr), else 404 for hidden / 403 HR_DOCUMENT_FORBIDDEN;
 *  updateMany WHERE deletedAt null (count 0 -> 409 HR_DOCUMENT_DECIDED); sets deletedAt, deletedById; audit hr.document_deleted. No module gate (D11).
 *  A pre-joiner's document is deleted via hr in any pre-joiner status (a soft delete reduces exposure, 4b D12). */
export async function deleteHrDocument(actor: HrActor, documentId: string): Promise<void> {
  if (!validId(documentId)) throw documentNotFound();
  const actorId = await canonicalViewerId(actor);
  const viewer = { id: actorId, permissions: actor.permissions };
  const early = await readActionTarget(prisma, documentId);
  // The owner acts through the self rules; anyone else through the hr rules (no owner shortcut via hr).
  const via: HrDocumentVia = isHrDocumentSubject(actorId, early.doc) ? "self" : "hr";
  assertMayDelete(viewer, early, via);

  await actionTransaction(async (tx) => {
    const current = await lockActionTarget(tx, early, actorId, false);
    assertMayDelete(viewer, current, via);
    if (!(await softDeleteTx(tx, current.row, current.owner, actorId))) throw decided();
    await auditTx(tx, actorId, "hr.document_deleted", HR_DOCUMENT_ENTITY, current.row.id, auditMetaOf(current.owner, current.row.id), ipOf(actor));
  });
}

/* ------------------------------------------------------------------ *
 * The purge request's document (Task 7, D10)
 * ------------------------------------------------------------------ */

const notJoined = () =>
  new AppError(409, "This person hasn't joined. Delete the document instead; the retention rule removes it later.", { code: "HR_DOCUMENT_NOT_JOINED" });

/**
 * The document a DOCUMENT_PURGE request (document-purge.handler.ts#requestHrDocumentPurge) may be made about,
 * judged via hr (no owner shortcut), in the order that says nothing about a hidden document: an invalid or
 * unknown id, a purged one (D7: hidden) and a MEDICAL one without hr:documents:sensitive -> the 404 of an unknown
 * id; locked -> 403 HR_DOCUMENT_RESTRICTED; no hr:manage -> 403 HR_DOCUMENT_FORBIDDEN. Deleted or not (D10).
 * A pre-joiner's document -> 409 HR_DOCUMENT_NOT_JOINED (4b D12: a DOCUMENT_PURGE needs a user subject; phase 6's
 * retention purge covers it). Returns the database's ids (B1). The subject-is-maker rule, the pending key and the
 * module gate are the engine's (createHrChangeRequest), so their codes are the engine's own.
 */
export async function hrDocumentPurgeTarget(actor: HrActor, documentId: string): Promise<{ documentId: string; subjectUserId: string }> {
  if (!validId(documentId)) throw documentNotFound();
  const actorId = await canonicalViewerId(actor);
  const target = await readActionTarget(prisma, documentId);
  const visibility = hrDocumentVisibility({ id: actorId, permissions: actor.permissions }, target.doc, "hr");
  if (visibility === "hidden") throw documentNotFound();
  if (visibility === "locked") throw actionRestricted();
  if (!holds(actor, permissions.HR_MANAGE)) throw purgeForbidden();
  if (target.owner.kind !== "user") throw notJoined();
  // Round 3: a purge is asked of the current version and removes every version (purgeHrDocumentTx).
  if (target.row.isCurrent === false) throw decided();
  return { documentId: target.row.id, subjectUserId: target.owner.id };
}

/* ------------------------------------------------------------------ *
 * Conversion's move (4b D9 step 5, D12)
 * ------------------------------------------------------------------ */

/**
 * Conversion (plan 4b Task 6), the pre-joiner already FOR UPDATE in the caller's transaction (D13): every row the pre-joiner
 * owns (deleted and purged ones too: they are still the person's record) -> userId = userId, preJoinerId = null. Returns the
 * count. Never touches the bytes: the file's AAD and its wrapped key's AAD are `orgId|HrDocument|<document id>|...` (3a D12,
 * document-store.ts), with no owner in them, so a moved file decrypts and downloads exactly as before.
 *
 * Only rows with userId null are moved (hrDocumentOwnerOf's rule: a row that names a user is that user's), so a malformed row
 * can never be re-owned from one account to another. The document actions lock the pre-joiner row FOR UPDATE too, so an upload,
 * a decision or a delete either commits before this (and is moved) or waits and then sees the move (409 HR_PRE_JOINER_CLOSED
 * for an upload, HR_REQUEST_BUSY for an action on a moved row).
 */
export async function moveHrPreJoinerDocumentsTx(tx: Prisma.TransactionClient, preJoinerId: string, userId: string): Promise<number> {
  // Programme phase 5 D9: what they sent themselves stays their own upload, so nobody checks their own file.
  await tx.hrDocument.updateMany({ where: { preJoinerId, uploadedById: preJoinerId }, data: { uploadedById: userId } });
  const { count } = await tx.hrDocument.updateMany({ where: { preJoinerId, userId: null }, data: { userId, preJoinerId: null } });
  return count;
}

/* ------------------------------------------------------------------ *
 * Round 3: versions, history, restore, undelete
 * ------------------------------------------------------------------ */

const versionForbidden = () => new AppError(403, "You can't upload a new version of this document.", { code: "HR_DOCUMENT_FORBIDDEN" });
const historyForbidden = () => new AppError(403, "Only HR can see a document's versions.", { code: "HR_DOCUMENT_FORBIDDEN" });
const restoreForbidden = () => new AppError(403, "You can't restore this document.", { code: "HR_DOCUMENT_FORBIDDEN" });
const notAVersion = () => new AppError(409, "This version is already the current one, or can't be restored.", { code: "HR_DOCUMENT_DECIDED" });

/** A row's group: its versionGroupId, or its own id (a row stored before versions, never back-filled). */
const groupOf = (row: { id: string; versionGroupId: string | null }) => row.versionGroupId ?? row.id;

/** The rows of one group that still belong to `owner` (defence in depth: a group never spans owners). */
const groupWhere = (groupId: string, owner: HrDocumentOwner): Prisma.HrDocumentWhereInput => ({
  OR: [{ versionGroupId: groupId }, { id: groupId, versionGroupId: null }],
  ...ownerColumns(owner),
  ...(owner.kind === "preJoiner" ? { userId: null } : {})
});

/**
 * Inside the upload transaction, under the type's share lock and the owner's lock(s): the document being replaced is read again
 * and must still be the owner's current, un-deleted, un-purged version of the same type (else 409 HR_DOCUMENT_DECIDED: someone
 * replaced, deleted or purged it meanwhile). Every version of its group stops being current; the new row's group, number and label (R2).
 */
async function supersedeCurrentTx(tx: Prisma.TransactionClient, replacesId: string, owner: HrDocumentOwner, typeId: string): Promise<{ versionGroupId: string; version: number; label: string | null }> {
  const previous = await tx.hrDocument.findUnique({ where: { id: replacesId }, select: VIEW_SELECT });
  const previousOwner = previous ? hrDocumentOwnerOf(previous) : null;
  if (!previous || !previousOwner || !sameOwner(previousOwner, owner) || previous.typeId !== typeId) throw busy();
  if (previous.isCurrent === false || previous.deletedAt !== null || previous.purgedAt !== null) throw decided();
  const groupId = groupOf(previous);
  const top = await tx.hrDocument.findFirst({ where: groupWhere(groupId, owner), orderBy: { version: "desc" }, select: { version: true } });
  // Before the new row is inserted as current: the unique index on currentGroupKey allows one current row per group.
  await tx.hrDocument.updateMany({ where: { AND: [groupWhere(groupId, owner), { isCurrent: { not: false } }] }, data: { isCurrent: false } });
  // A legacy row with no group joins the group under its own id.
  if (previous.versionGroupId === null) await tx.hrDocument.update({ where: { id: previous.id }, data: { versionGroupId: groupId }, select: { id: true } });
  return { versionGroupId: groupId, version: (top?.version ?? previous.version ?? 1) + 1, label: previous.label ?? null };
}

/** The owner's document as their request to change it was judged. */
export interface HrDocumentChangeTarget {
  documentId: string;
  /** The owner, who asks. */
  userId: string;
  typeId: string;
  storageMb: number;
}

const changeForbidden = () => new AppError(403, "You can't ask for this document to be changed.", { code: "HR_DOCUMENT_FORBIDDEN" });

/** 409 HR_REQUEST_PENDING while a DOCUMENT_CHANGE waits. Under the owner's User lock nobody can add one: the engine's create takes it too. */
async function assertNoOpenChange(db: Prisma.TransactionClient, documentId: string): Promise<void> {
  const open = await db.hrChangeRequest.findFirst({ where: { kind: "DOCUMENT_CHANGE", field: documentId, status: "PENDING", expiresAt: { gt: new Date() } }, select: { id: true } });
  if (open) throw hrRequestPending();
}

/** Under the owner's lock: the document is still theirs to act on (nobody asked, decided, replaced or deleted meanwhile). */
async function assertOwnerStillMay(tx: Prisma.TransactionClient, viewer: HrDocAccessViewer, documentId: string, action: "newVersion" | "requestReplace"): Promise<void> {
  const target = await readActionTarget(tx, documentId);
  await assertNoOpenChange(tx, documentId);
  if (!hrDocumentCan(viewer, target.doc, "self", true)[action]) throw decided();
}

/**
 * R4: the document its OWNER asks to have replaced or removed. In this order, saying nothing about a hidden document: hidden -> the 404 of
 * an unknown id; not the owner -> 403 HR_DOCUMENT_FORBIDDEN; an older version -> 409 HR_DOCUMENT_DECIDED; the module (403 HRMS_*); a request
 * already waiting -> 409 HR_REQUEST_PENDING; a type employees may not upload, or a rejected document (they upload a new version instead) ->
 * 403 HR_DOCUMENT_FORBIDDEN. Writes nothing.
 */
export async function hrDocumentChangeTarget(actor: HrActor, documentId: string, action: "requestReplace" | "requestRemoval"): Promise<HrDocumentChangeTarget> {
  if (!validId(documentId)) throw documentNotFound();
  const actorId = await canonicalViewerId(actor);
  const viewer = { id: actorId, permissions: actor.permissions };
  const { row, doc } = await readActionTarget(prisma, documentId);
  const self = isHrDocumentSubject(actorId, doc);
  if (hrDocumentVisibility(viewer, doc, self ? "self" : "hr") === "hidden") throw documentNotFound();
  if (!self) throw changeForbidden();
  if (doc.current === false) throw decided();
  const status = await assertHrmsModuleEnabled("documents");
  await assertNoOpenChange(prisma, row.id);
  if (!hrDocumentCan(viewer, doc, "self", true)[action]) throw changeForbidden();
  return { documentId: row.id, userId: actorId, typeId: row.typeId, storageMb: status.documentStorageMb };
}

/** R6: stores the proposed file through the whole upload path (sniff, scan, duplicate, quota, encryption), with the document's own type.
 *  Judged again under the owner's lock. Returns the proposal's id; the caller makes the request, or shreds it. */
export async function storeHrDocumentProposal(actor: HrActor, target: HrDocumentChangeTarget, upload: HrDocumentUpload, fields: Omit<HrDocumentUploadFields, "typeId" | "label">): Promise<string> {
  const view = await storeHrUpload(actor, upload, { ...fields, typeId: target.typeId }, {
    owner: { kind: "user", id: target.userId },
    via: "self",
    actorId: target.userId,
    storageMb: target.storageMb,
    selfUploaderId: target.userId,
    proposes: target.documentId,
    lockOwner: async (tx) => {
      await lockProfileSubject(tx, target.userId, target.userId);
      await assertOwnerStillMay(tx, { id: target.userId, permissions: actor.permissions }, target.documentId, "requestReplace");
    }
  });
  return view.id;
}

interface ApprovedHrDocumentChange {
  requestId: string;
  userId: string;
  checkerId: string;
  documentId: string;
}

/** R7, in the engine's decision transaction (User rows and the request row held): the proposal becomes the document's next version, checked
 *  by the approval. Anything that changed since the request was made is HR_BEFORE_CHANGED. */
export async function applyHrDocumentReplaceTx(tx: Prisma.TransactionClient, change: ApprovedHrDocumentChange & { proposedId: string }): Promise<void> {
  const { requestId, userId, checkerId, documentId, proposedId } = change;
  const proposal = { id: proposedId, userId, proposedFor: documentId, purgedAt: null };
  const row = await tx.hrDocument.findFirst({ where: proposal, select: { typeId: true } });
  if (!row) throw hrBeforeChanged();
  const place = await supersedeCurrentTx(tx, documentId, { kind: "user", id: userId }, row.typeId);
  // A plain read, never a lock: a type lock after a User lock would invert the order of every document action.
  const type = await tx.hrDocumentType.findUnique({ where: { id: row.typeId }, select: { requiresVerification: true } });
  const { count } = await tx.hrDocument.updateMany({
    where: proposal,
    data: { ...place, isCurrent: true, proposedFor: null, status: type?.requiresVerification === false ? "NOT_REQUIRED" : "VERIFIED", decidedById: checkerId, decidedAt: new Date() }
  });
  if (count !== 1) throw hrBeforeChanged();
  await auditTx(tx, checkerId, "hr.document_replaced", HR_DOCUMENT_ENTITY, proposedId, { subjectUserId: userId, documentId: proposedId, requestId });
}

/** R7, in the same transaction: the document goes as HR's own delete does it. */
export async function applyHrDocumentRemovalTx(tx: Prisma.TransactionClient, change: ApprovedHrDocumentChange): Promise<void> {
  const { requestId, userId, checkerId, documentId } = change;
  const row = await tx.hrDocument.findFirst({ where: { id: documentId, userId, proposedFor: null }, select: { id: true, versionGroupId: true } });
  if (!row || !(await softDeleteTx(tx, row, { kind: "user", id: userId }, checkerId))) throw hrBeforeChanged();
  await auditTx(tx, checkerId, "hr.document_deleted", HR_DOCUMENT_ENTITY, documentId, { subjectUserId: userId, documentId, requestId });
}

/**
 * Round 3: a new version of a document. The owner (via self: the type must let employees upload, the document current and not
 * deleted, and since R4 REJECTED with no change request waiting: 409 HR_REQUEST_PENDING; for any other they ask HR) or HR (via hr: hr:view + hr:manage, open, not the subject). A pre-joiner's document: HR only, the pre-joiner OFFERED or
 * ACCEPTED, onboarding on. In this order, saying nothing about a hidden document: hidden -> the 404 of an unknown id; locked -> 403
 * HR_DOCUMENT_RESTRICTED; not allowed -> 403 HR_DOCUMENT_FORBIDDEN; an older version, a deleted one -> 409 HR_DOCUMENT_DECIDED.
 * The file then runs the whole upload path (sniff, scan, compression, duplicate, quota, encryption) with the document's own type;
 * the previous version is re-checked and superseded inside the upload's transaction (supersedeCurrentTx). Audit
 * hr.document_version_uploaded { subjectUserId | preJoinerId, documentId }.
 */
export async function uploadHrDocumentVersion(actor: HrActor, documentId: string, upload: HrDocumentUpload): Promise<HrDocumentView> {
  if (!validId(documentId)) throw documentNotFound();
  const actorId = await canonicalViewerId(actor);
  const viewer = { id: actorId, permissions: actor.permissions };
  const early = await readActionTarget(prisma, documentId);
  const via: HrDocumentVia = isHrDocumentSubject(actorId, early.doc) ? "self" : "hr";
  const visibility = hrDocumentVisibility(viewer, early.doc, via);
  if (visibility === "hidden") throw documentNotFound();
  if (visibility === "locked") throw actionRestricted();
  if (via === "hr" && !holds(actor, permissions.HR_MANAGE)) throw versionForbidden();
  if (early.doc.deleted || early.doc.current === false) throw decided();
  // The document's own type, whatever the form says: a version never changes the type.
  const raw = upload.fields !== null && typeof upload.fields === "object" ? (upload.fields as Record<string, unknown>) : {};
  const fields = hrDocumentUploadFieldsSchema.parse({ ...raw, typeId: early.row.typeId });
  if (early.owner.kind === "preJoiner") await assertHrmsModuleEnabled("onboarding");
  const status = await assertHrmsModuleEnabled("documents");
  if (via === "self") await assertNoOpenChange(prisma, early.row.id);
  if (!hrDocumentCan(viewer, early.doc, via, true).newVersion) throw versionForbidden();
  const owner = early.owner;
  if (owner.kind === "preJoiner") await openPreJoiner(prisma, owner.id);
  return storeHrUpload(actor, upload, fields, {
    owner,
    via,
    actorId,
    storageMb: status.documentStorageMb,
    selfUploaderId: via === "self" && owner.kind === "user" ? owner.id : null,
    replaces: early.row.id,
    lockOwner: async (tx) => {
      if (owner.kind === "user") {
        await lockProfileSubject(tx, owner.id, actorId);
        if (via === "self") await assertOwnerStillMay(tx, viewer, early.row.id, "newVersion");
        return;
      }
      const locked = await lockHrPreJoiner(tx, owner.id, "update");
      assertHrPreJoinerNotErased(locked);
      assertPreJoinerOpen(locked.status);
      await lockProfileSubject(tx, actorId);
    }
  });
}

/** Round 3: who may see a document's history or restore a version, judged on its CURRENT row: via hr only (the subject, even an HR
 *  holder, reads through self and is refused). hidden -> 404; locked -> 403 HR_DOCUMENT_RESTRICTED; else `allowed` or 403. */
function assertHrVersionAccess(viewer: HrDocAccessViewer, target: ActionTarget, allowed: (can: HrDocumentView["can"]) => boolean, refuse: () => AppError): void {
  const via: HrDocumentVia = isHrDocumentSubject(viewer.id, target.doc) ? "self" : "hr";
  const visibility = hrDocumentVisibility(viewer, target.doc, via);
  if (visibility === "hidden") throw documentNotFound();
  if (visibility === "locked") throw actionRestricted();
  if (!allowed(hrDocumentCan(viewer, target.doc, via, true))) throw refuse();
}

/** The current row of `target`'s group (the target itself when it is current). A group with no current row is 409 HR_REQUEST_BUSY. */
async function currentOfGroup(db: Prisma.TransactionClient, target: ActionTarget): Promise<ActionTarget> {
  if (target.row.isCurrent !== false) return target;
  const current = await db.hrDocument.findFirst({ where: { AND: [groupWhere(groupOf(target.row), target.owner), { isCurrent: { not: false } }] }, select: { id: true } });
  if (!current) throw busy();
  return readActionTarget(db, current.id);
}

/**
 * Round 3: a document's versions, newest first (HR only: hr:view + hr:manage via hr, judged on the current version; the owner, and
 * an HR holder on their own document, get 403 HR_DOCUMENT_FORBIDDEN; anyone who may not see it the 404 of an unknown id). `documentId`
 * may name any version. Who uploaded each and when, its status, who decided and why (the reason is HR's to read here, as on the row).
 */
export async function listHrDocumentVersions(actor: HrActor, documentId: string): Promise<HrDocumentVersionView[]> {
  if (!validId(documentId)) throw documentNotFound();
  const actorId = await canonicalViewerId(actor);
  const viewer = { id: actorId, permissions: actor.permissions };
  const early = await readActionTarget(prisma, documentId);
  const current = await currentOfGroup(prisma, early);
  assertHrVersionAccess(viewer, current, (can) => can.history, historyForbidden);
  const rows = await prisma.hrDocument.findMany({
    where: groupWhere(groupOf(current.row), current.owner),
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
    take: LIST_MAX,
    select: VIEW_SELECT
  });
  const people = await prisma.user.findMany({ where: { id: { in: peopleOf(rows) } }, select: { id: true, name: true, avatarUrl: true } });
  const names = new Map<string, HrPersonRef>(people.map((u) => [u.id.toLowerCase(), { id: u.id, name: u.name, avatarUrl: u.avatarUrl }]));
  const ref = (id: string | null) => (id ? (names.get(id.toLowerCase()) ?? null) : null);
  return rows.map((r) => ({
    id: r.id,
    version: r.version,
    isCurrent: r.isCurrent !== false,
    status: r.status as SharedHrDocumentStatus,
    mime: r.mime as HrDocumentMime,
    sizeBytes: r.sizeBytes,
    originalSizeBytes: r.uploadedSizeBytes,
    uploadedAt: r.createdAt.toISOString(),
    uploadedBy: ref(r.uploadedById),
    decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
    decidedBy: ref(r.decidedById),
    rejectReason: r.purgedAt === null ? r.rejectReason : null,
    deleted: r.deletedAt !== null,
    purged: r.purgedAt !== null
  }));
}

/**
 * Round 3: make an older version the current one again (HR only: can.restoreVersion on the current version: hr:manage via hr,
 * open, live, module on, not the subject). The version must be of the same group, not current, not deleted, not purged (409
 * HR_DOCUMENT_DECIDED otherwise). Locks as verify/reject (the type S, then the owner, then a re-read); a pre-joiner must still be
 * OFFERED or ACCEPTED. Audit hr.document_version_restored { subjectUserId | preJoinerId, documentId }. Returns the restored view.
 */
export async function restoreHrDocumentVersion(actor: HrActor, versionId: string): Promise<HrDocumentView> {
  if (!validId(versionId)) throw documentNotFound();
  const actorId = await canonicalViewerId(actor);
  const viewer = { id: actorId, permissions: actor.permissions };
  const version = await readActionTarget(prisma, versionId);
  const early = await currentOfGroup(prisma, version);
  assertHrVersionAccess(viewer, early, (can) => can.restoreVersion, restoreForbidden);
  if (version.row.isCurrent !== false || version.doc.deleted || version.doc.purged) throw notAVersion();
  if (early.owner.kind === "preJoiner") await openPreJoiner(prisma, early.owner.id);
  await assertHrmsModuleEnabled("documents");

  const { row, type } = await actionTransaction(async (tx) => {
    const current = await lockActionTarget(tx, early, actorId, true);
    assertHrVersionAccess(viewer, current, (can) => can.restoreVersion, restoreForbidden);
    if (current.row.isCurrent === false) throw busy();
    const again = await readActionTarget(tx, version.row.id);
    if (!sameOwner(again.owner, current.owner) || groupOf(again.row) !== groupOf(current.row)) throw busy();
    if (again.row.isCurrent !== false || again.doc.deleted || again.doc.purged) throw notAVersion();
    const group = groupWhere(groupOf(current.row), current.owner);
    // The old current row stops being current FIRST: the unique index on currentGroupKey allows one current row per group.
    await tx.hrDocument.updateMany({ where: { AND: [group, { isCurrent: { not: false } }] }, data: { isCurrent: false } });
    // A restored file is reviewed again, as a re-upload is: never a rejected (or stale-verified) file current unchecked.
    const typeNow = await tx.hrDocumentType.findUnique({ where: { id: again.row.typeId }, select: { requiresVerification: true } });
    if (!typeNow) throw busy();
    const { count } = await tx.hrDocument.updateMany({
      where: { id: again.row.id, deletedAt: null, purgedAt: null },
      data: { isCurrent: true, status: typeNow.requiresVerification ? "PENDING" : "NOT_REQUIRED", decidedById: null, decidedAt: null, rejectReason: null }
    });
    if (count !== 1) throw notAVersion();
    await auditTx(tx, actorId, "hr.document_version_restored", HR_DOCUMENT_ENTITY, again.row.id, auditMetaOf(again.owner, again.row.id), ipOf(actor));
    const updated = await tx.hrDocument.findUnique({ where: { id: again.row.id }, select: VIEW_SELECT });
    if (!updated) throw notAVersion();
    return { row: updated, type: again.type };
  });
  return committedView(actor, row, type, "hr", "restore");
}

/**
 * Round 3: bring back a soft-deleted document (HR only: can.undelete: hr:manage via hr, open, current, deleted, not the subject).
 * Every un-purged version of its group comes back with it (delete took them all). A purged document is gone for good: purged is
 * hidden, so it is the 404 of an unknown id, before any other check. R1/R2 hold here too: 409 HR_DOCUMENT_TYPE_ON_FILE when the person
 * has another live document of a type that allows one, HR_DOCUMENT_LABEL_TAKEN when its label is in use. Audit hr.document_undeleted. No module gate (as delete).
 */
export async function undeleteHrDocument(actor: HrActor, documentId: string): Promise<HrDocumentView> {
  if (!validId(documentId)) throw documentNotFound();
  const actorId = await canonicalViewerId(actor);
  const viewer = { id: actorId, permissions: actor.permissions };
  const early = await readActionTarget(prisma, documentId);
  const check = (target: ActionTarget) => {
    assertHrVersionAccess(viewer, target, (can) => can.history, restoreForbidden);
    if (!target.doc.deleted || target.doc.current === false) throw decided();
    if (!hrDocumentCan(viewer, target.doc, "hr", true).undelete) throw restoreForbidden();
  };
  check(early);
  await assertRoomForDocument(prisma, early.owner, early.type, early.row.label ?? null, early.row.id);
  const { row, type } = await actionTransaction(async (tx) => {
    const current = await lockActionTarget(tx, early, actorId, false);
    check(current);
    await assertRoomForDocument(tx, current.owner, current.type, current.row.label ?? null, current.row.id);
    const { count } = await tx.hrDocument.updateMany({
      where: { id: current.row.id, deletedAt: { not: null }, purgedAt: null, isCurrent: { not: false } },
      data: { deletedAt: null, deletedById: null }
    });
    if (count !== 1) throw decided();
    // Delete took the whole group (deleteHrDocument): bring every un-purged version back with it.
    await tx.hrDocument.updateMany({
      where: { AND: [groupWhere(groupOf(current.row), current.owner), { deletedAt: { not: null } }, { purgedAt: null }] },
      data: { deletedAt: null, deletedById: null }
    });
    await auditTx(tx, actorId, "hr.document_undeleted", HR_DOCUMENT_ENTITY, current.row.id, auditMetaOf(current.owner, current.row.id), ipOf(actor));
    const updated = await tx.hrDocument.findUnique({ where: { id: current.row.id }, select: VIEW_SELECT });
    if (!updated) throw decided();
    return { row: updated, type: current.type };
  });
  return committedView(actor, row, type, "hr", "undelete");
}
