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
 *   - D8: audit metadata is { subjectUserId, documentId } and nothing else (no type, no category, no
 *     name), and no AI, search or analytics module reads this service (hr-documents-ai-boundary.test).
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
 *     The owner deletes through the self rules (their own upload, not VERIFIED), anyone else through
 *     the hr rules (hr:manage, open, not the subject). A second delete is 409 HR_DOCUMENT_DECIDED.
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
 *   - 3b D12/D13: the quota and the self-upload cap (document-quota.ts#assertHrStorageRoom) are checked before the
 *     file is written and again under the subject's lock, as a plain read. Accepted residual: uploads for DIFFERENT
 *     people lock different User rows, so concurrent ones may overshoot the quota by their combined size (each at
 *     most 10 MB, rate-limited); a workspace-wide lock would serialise every HR upload for a plan limit.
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
 *      (the 1b D10 / phase 2 D12 rule). Then the quota re-check (3b, no lock), the duplicate check, the
 *      insert and the audit row.
 * LOCK ORDER of verify, reject and delete (Task 6; lockActionTarget), the same shape:
 *   1. the document's HrDocumentType row, SHARED, so a type edit raising its protection either commits
 *      before the action reads the type or waits for the action;
 *   2. the subject's User row with the actor's, ascending, in ONE statement (lockProfileSubject; the
 *      audit insert share-locks the actor's row through its foreign key);
 *   3. a fresh read of the document and its type, the checks again, then the conditional update of the
 *      document row and the audit row.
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
  type HrDocumentMime,
  type HrDocumentQueueItem,
  type HrDocumentQueuePage,
  type HrDocumentStatus as SharedHrDocumentStatus,
  type HrDocumentUploadFields,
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
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { canonicalHrActorId, lockProfileSubject, visibleHrSubject, type HrSubjectRow } from "../hr-profile/profile.service.js";
import { assertHrmsModuleEnabled, getHrmsStatus } from "../hrms-settings.service.js";
import { assertUploadIsClean } from "../virus-scan.service.js";
import {
  healthHrDocumentTypeIds,
  hrDocumentCan,
  hrDocumentListWhere,
  hrDocumentVisibility,
  type HrDocAccessDoc,
  type HrDocAccessViewer,
  type HrDocumentVia
} from "./document-access.js";
import { checkHrUpload, hrDocumentFileName, normaliseHrUpload } from "./document-file.js";
import { noticeHrDocumentDecided } from "./document-notices.js";
import { assertHrStorageRoom } from "./document-quota.js";
import { HR_DOCUMENT_ENTITY, readHrDocumentFile, removeHrDocumentFile, writeHrDocumentFile } from "./document-store.js";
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
  createdAt: true
} as const satisfies Prisma.HrDocumentSelect;

type DocRow = Prisma.HrDocumentGetPayload<{ select: typeof VIEW_SELECT }>;

/** 3b Task 3: what another hr-side list (document-expiry.ts, the Expiring view) reads, so it can hand its rows to
 *  buildHrDocumentViews. Never an omitted column. */
export const HR_DOCUMENT_VIEW_SELECT = VIEW_SELECT;

const TYPE_SELECT = { id: true, name: true, category: true, sensitive: true, maskedCopyOnly: true } as const satisfies Prisma.HrDocumentTypeSelect;
type TypeFacts = Prisma.HrDocumentTypeGetPayload<{ select: typeof TYPE_SELECT }>;

function accessDoc(row: DocRow, userId: string, type: TypeFacts, purgePending: boolean): HrDocAccessDoc {
  return {
    userId,
    uploadedById: row.uploadedById,
    status: row.status as SharedHrDocumentStatus,
    deleted: row.deletedAt !== null,
    purged: row.purgedAt !== null,
    purgePending,
    type: { sensitive: type.sensitive, category: type.category as SharedHrDocumentCategory }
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
function viewOf(viewer: HrActor, row: DocRow, doc: HrDocAccessDoc, type: TypeFacts, via: HrDocumentVia, moduleOn: boolean, ref: (id: string | null) => HrPersonRef | null): HrDocumentView {
  const locked = hrDocumentVisibility(viewer, doc, via) === "locked";
  const category = type.category as SharedHrDocumentCategory;
  const expiresOn = row.expiresOn ? dateKey(row.expiresOn) : null;
  const serverToday = todayKeyFor(new Date(), null, serverTimezone);
  return {
    id: row.id,
    userId: doc.userId,
    type: { id: type.id, name: type.name, category, restricted: isRestrictedHrDocumentType({ sensitive: type.sensitive, category }), maskedCopyOnly: type.maskedCopyOnly },
    status: doc.status,
    fileName: row.fileName,
    mime: row.mime as HrDocumentMime,
    sizeBytes: row.sizeBytes,
    expiresOn,
    expiryState: hrDocumentExpiryState(expiresOn, serverToday),
    expiryDaysLeft: expiresOn === null ? null : hrDaysUntil(expiresOn, serverToday),
    uploadedAt: row.createdAt.toISOString(),
    uploadedBy: ref(row.uploadedById),
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    decidedBy: ref(row.decidedById),
    // A locked row is type, status and dates only.
    rejectReason: locked ? null : row.rejectReason,
    deleted: doc.deleted,
    purgePending: doc.purgePending,
    locked,
    can: hrDocumentCan(viewer, doc, via, moduleOn)
  };
}

/**
 * The open (PENDING, unexpired) DOCUMENT_PURGE requests about `ids` that `viewer` may know of: every one
 * for a holder of hr:documents:sensitive (the kind's viewPermission), else only the viewer's own (the
 * engine shows a maker their requests). Anyone else is never told a purge request exists (purgePending
 * false), as the engine hides the request itself from them.
 */
function pendingPurgeWhere(viewer: HrActor, ids: string[]): Prisma.HrChangeRequestWhereInput {
  const open: Prisma.HrChangeRequestWhereInput = { kind: "DOCUMENT_PURGE", status: "PENDING", expiresAt: { gt: new Date() }, field: { in: ids } };
  return holds(viewer, permissions.HR_DOCUMENTS_SENSITIVE) ? open : { ...open, makerId: viewer.id };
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
  const [types, purges, users] = await Promise.all([
    prisma.hrDocumentType.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.typeId))] } }, select: TYPE_SELECT }),
    prisma.hrChangeRequest.findMany({ where: pendingPurgeWhere(viewer, ids), select: { field: true } }),
    // Deactivated people included on purpose: a document uploaded or checked by them must still say who.
    prisma.user.findMany({ where: { id: { in: peopleOf(rows) } }, select: { id: true, name: true, avatarUrl: true } })
  ]);
  const typeById = new Map(types.map((t) => [t.id.toLowerCase(), t]));
  const pending = new Set(purges.map((p) => p.field.toLowerCase()));
  const names = new Map<string, HrPersonRef>(users.map((u) => [u.id.toLowerCase(), { id: u.id, name: u.name, avatarUrl: u.avatarUrl }]));
  const ref = (id: string | null) => (id ? (names.get(id.toLowerCase()) ?? null) : null);

  const out: BuiltView[] = [];
  for (const row of rows) {
    const type = typeById.get(row.typeId.toLowerCase());
    if (!type || !row.userId) continue;
    const doc = accessDoc(row, row.userId, type, pending.has(row.id.toLowerCase()));
    // Defence in depth behind hrDocumentListWhere: a hidden row leaves nothing, not even its id.
    if (hrDocumentVisibility(viewer, doc, via) === "hidden") continue;
    out.push({
      subject: ref(row.userId) ?? { id: row.userId, name: "Former user", avatarUrl: null },
      view: viewOf(viewer, row, doc, type, via, moduleOn, ref)
    });
  }
  return out;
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
  const conditions: Prisma.HrDocumentWhereInput[] = [{ userId: subject.id }, { purgedAt: null }];
  if (!withDeleted) conditions.push({ deletedAt: null });
  // The owner sees their own health documents; the hr side drops them in the query for a viewer without the key.
  if (via === "hr") conditions.push(hrDocumentListWhere(actor, await healthHrDocumentTypeIds(prisma)));
  const [rows, moduleOn] = await Promise.all([
    prisma.hrDocument.findMany({ where: { AND: conditions }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: LIST_MAX, select: VIEW_SELECT }),
    documentsModuleOn()
  ]);
  return (await buildHrDocumentViews(actor, rows, via, moduleOn)).map((b) => b.view);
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

/** hr:view (403 HR_DOCUMENT_QUEUE_FORBIDDEN). PENDING, not deleted, across people, oldest first (createdAt, id); cursor = the last item's id;
 *  take 1-50 (default 25); typeId narrows to one type. hrDocumentListWhere applies (ANDed, so a MEDICAL typeId finds nothing without the key).
 *  A cursor that names no row the viewer may see is 422 HR_CURSOR_INVALID. */
export async function listHrDocumentQueue(actor: HrActor, query: unknown): Promise<HrDocumentQueuePage> {
  if (!holds(actor, permissions.HR_VIEW)) throw queueForbidden();
  const q = queueQuery.parse(query ?? {});
  const take = q.take ?? QUEUE_TAKE_DEFAULT;
  const listWhere = hrDocumentListWhere(actor, await healthHrDocumentTypeIds(prisma));
  const conditions: Prisma.HrDocumentWhereInput[] = [{ status: "PENDING" }, { deletedAt: null }, { purgedAt: null }, { userId: { not: null } }, listWhere];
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
async function assertNotDuplicate(db: Prisma.TransactionClient, userId: string, typeId: string, sha256: string): Promise<void> {
  const clash = await db.hrDocument.findFirst({
    where: { userId, typeId, sha256, deletedAt: null, purgedAt: null, status: { not: "REJECTED" } },
    select: { id: true }
  });
  if (clash) throw duplicate();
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
  // 3b D13: only a person uploading to their own record is held to the self-upload cap.
  const selfUploaderId = via === "self" ? subject.id : null;
  // 4. The type, early (re-checked in full under the share lock below).
  const early = await prisma.hrDocumentType.findUnique({ where: { id: fields.typeId } });
  assertTypeAllows(actor, early, via, fields);
  // 5. The file: sniff + extension agreement, the scanner (fixed label), the image re-encode, then its hash.
  const { mime } = checkHrUpload(upload.buffer, upload.originalName);
  await assertUploadIsClean(upload.buffer, SCAN_LABEL);
  const bytes = await normaliseHrUpload(upload.buffer, mime);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  // 6. D14.
  await assertNotDuplicate(prisma, subject.id, early.id, sha256);
  // 6b. 3b D12/D13: the quota and the self cap, before any write.
  await assertHrStorageRoom(prisma, status.documentStorageMb, bytes.length, selfUploaderId);
  // 7. D2/D15: the id first (the file's AAD needs it), then the file.
  const id = randomUUID();
  const sealed = await writeHrDocumentFile(id, bytes);
  // 8. The row, under the type's share lock and the subject's row lock.
  let row: DocRow;
  let typeAtLock: TypeFacts;
  try {
    ({ row, typeAtLock } = await prisma.$transaction(async (tx) => {
      // LOCK ORDER (header): the type row (S) FIRST, then the subject's User row (X), then the insert and the audit.
      const type = await lockHrDocumentTypeForUpload(tx, early.id);
      assertTypeAllows(actor, type, via, fields);
      // D14 under concurrency: type share locks never block each other and (userId, typeId, sha256) is not unique, so
      // two identical uploads serialise HERE. At READ COMMITTED the check below sees the other one once it has committed.
      // HR's upload locks the uploader's row with the subject's, ascending, in one statement: its insert and audit
      // share-lock the uploader's row through the uploadedById and actorId foreign keys (the D10/D12 rule).
      await lockProfileSubject(tx, subject.id, actorId);
      // 3b D12/D13 again, on usage as it is now (a plain read, no new lock; the status read before the transaction).
      // A refusal throws, so the catch below removes the file this upload wrote (D15).
      await assertHrStorageRoom(tx, status.documentStorageMb, sealed.sizeBytes, selfUploaderId);
      await assertNotDuplicate(tx, subject.id, type.id, sealed.sha256);
      const created = await tx.hrDocument.create({
        data: {
          id,
          userId: subject.id,
          typeId: type.id,
          fileName: hrDocumentFileName(type.name, todayKeyFor(new Date(), null, serverTimezone), mime),
          mime,
          sizeBytes: sealed.sizeBytes,
          sha256: sealed.sha256,
          storageKey: sealed.storageKey,
          dataKeyEnc: sealed.dataKeyEnc,
          status: type.requiresVerification ? "PENDING" : "NOT_REQUIRED",
          expiresOn: fields.expiresOn === undefined ? null : new Date(`${fields.expiresOn}T00:00:00.000Z`),
          uploadedById: actorId
        },
        select: VIEW_SELECT
      });
      await auditTx(tx, actorId, "hr.document_uploaded", HR_DOCUMENT_ENTITY, id, { subjectUserId: subject.id, documentId: id }, ipOf(actor));
      const facts: TypeFacts = { id: type.id, name: type.name, category: type.category, sensitive: type.sensitive, maskedCopyOnly: type.maskedCopyOnly };
      return { row: created, typeAtLock: facts };
    }, HR_TX_OPTIONS));
  } catch (error) {
    // 9. D15: the file goes too (best effort; the log carries the id and a code only).
    await removeHrDocumentFile(sealed.storageKey, id).catch((removeError: unknown) => {
      console.error(`[hr-documents] could not remove the file of failed upload ${id}: ${errorCodeOf(removeError)}`);
    });
    if (isHrLockContention(error)) throw busy();
    throw error;
  }
  // 10. The view. The upload has COMMITTED: from here nothing turns it into a 500 or a 404.
  return committedView(actor, row, typeAtLock, via, "upload");
}

/** No actions: the fallback view offers none (the next list derives them from the rows as they are then). */
const NO_ACTIONS: HrDocumentView["can"] = { download: false, verify: false, reject: false, delete: false, requestPurge: false };

/**
 * The actor's view of a document whose upload, verify or reject has just committed. Normally buildHrDocumentViews (the same
 * view any list serves). If that throws (a failed name read), or drops the row (a type edit that was waiting on this
 * transaction's share lock committed in between and the row is now hidden from this actor), the answer is a MINIMAL
 * view built from the row and the type exactly as this transaction saw them under its lock: what the actor just did,
 * never anything newer. It names nobody (uploadedBy and decidedBy null) and offers no actions; the log carries the id
 * and a code only. The next list applies D7 to the rows as they are then.
 */
async function committedView(actor: HrActor, row: DocRow, typeAtLock: TypeFacts, via: HrDocumentVia, what: "upload" | "verify" | "reject"): Promise<HrDocumentView> {
  let reason: string;
  try {
    const [built] = await buildHrDocumentViews(actor, [row], via, true);
    if (built) return built.view;
    reason = "HIDDEN_AFTER_COMMIT";
  } catch (error) {
    reason = errorCodeOf(error);
  }
  console.error(`[hr-documents] ${what} ${row.id} is stored; its view fell back to the minimal one: ${reason}`);
  const doc = accessDoc(row, row.userId ?? "", typeAtLock, false);
  return { ...viewOf(actor, row, doc, typeAtLock, via, true, () => null), rejectReason: null, can: NO_ACTIONS };
}

/* ------------------------------------------------------------------ *
 * Download
 * ------------------------------------------------------------------ */

/** The actor's canonical id (1b B1) for the audit row; an actor the database does not know is the document 404. */
async function canonicalViewerId(actor: HrActor): Promise<string> {
  if (!validId(actor.id)) throw documentNotFound();
  const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!row) throw documentNotFound();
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
  if (!row?.userId) throw documentNotFound();
  const type = await prisma.hrDocumentType.findUnique({ where: { id: row.typeId }, select: TYPE_SELECT });
  if (!type) throw documentNotFound();
  // The owner reads through the self rules; anyone else through the hr rules (hr:view, the documents key).
  const via: HrDocumentVia = sameUserId(actor.id, row.userId) ? "self" : "hr";
  const doc = accessDoc(row, row.userId, type, false);
  const visibility = hrDocumentVisibility(actor, doc, via);
  if (visibility === "hidden" || doc.deleted || doc.purged) throw documentNotFound();
  if (!row.storageKey || !row.dataKeyEnc || !row.sha256) throw documentNotFound();
  if (visibility === "locked") throw downloadRestricted();
  // The stored (sniffed) type, never a client's: a row that does not hold one of ours serves nothing.
  if (!isServedMime(row.mime)) throw storedRecordInvalid();
  const actorId = await canonicalViewerId(actor);

  // The row's own id (never the URL's spelling) builds the AAD and the path.
  const bytes = await readHrDocumentFile({ id: row.id, storageKey: row.storageKey, dataKeyEnc: row.dataKeyEnc, sha256: row.sha256 });
  try {
    // D13: a view that cannot be recorded does not happen.
    await auditTx(prisma, actorId, "hr.document_viewed", HR_DOCUMENT_ENTITY, row.id, { subjectUserId: row.userId, documentId: row.id }, ipOf(actor));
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
  subjectId: string;
  type: TypeFacts;
  doc: HrDocAccessDoc;
}

/** The row and its type; a row without an owner (4b pre-joiners) or whose type is gone is the 404 (fail closed). */
async function readActionTarget(db: Prisma.TransactionClient, documentId: string): Promise<ActionTarget> {
  const row = await db.hrDocument.findUnique({ where: { id: documentId }, select: VIEW_SELECT });
  if (!row?.userId) throw documentNotFound();
  const type = await db.hrDocumentType.findUnique({ where: { id: row.typeId }, select: TYPE_SELECT });
  if (!type) throw documentNotFound();
  return { row, subjectId: row.userId, type, doc: accessDoc(row, row.userId, type, false) };
}

/**
 * Who may verify or reject (D7, D9, S5), judged on one read; the canonical viewer id. In this order, so
 * nothing about a hidden document is ever said: hidden (no hr:view, purged, MEDICAL without the documents
 * key) -> the 404 of an unknown id; locked -> 403 HR_DOCUMENT_RESTRICTED; no hr:manage -> 403
 * HR_DOCUMENT_FORBIDDEN; the uploader or the subject -> 403 HR_DOCUMENT_SELF_CHECK; deleted or no longer
 * PENDING -> 409 HR_DOCUMENT_DECIDED. hrDocumentCan has the last word (moduleOn: the caller asserted it).
 */
function assertMayDecide(viewer: HrDocAccessViewer, target: ActionTarget): void {
  const visibility = hrDocumentVisibility(viewer, target.doc, "hr");
  if (visibility === "hidden") throw documentNotFound();
  if (visibility === "locked") throw actionRestricted();
  if (!viewer.permissions.includes(permissions.HR_MANAGE)) throw decideForbidden();
  if (sameUserId(viewer.id, target.doc.uploadedById) || sameUserId(viewer.id, target.subjectId)) throw selfCheck();
  if (target.doc.deleted || target.doc.status !== "PENDING") throw decided();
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
  if (via === "hr" && !viewer.permissions.includes(permissions.HR_MANAGE)) throw deleteForbidden();
  if (target.doc.deleted) throw decided();
  if (!hrDocumentCan(viewer, target.doc, via, true).delete) throw deleteForbidden();
}

/**
 * The action transaction's locks, in the LOCK ORDER of the header: the type row SHARED first (an edit raising
 * the type's protection either commits before this reads the type, or waits for this to commit), then the
 * subject's User row with the actor's, ascending, in one statement (the audit insert share-locks the actor's
 * row through its foreign key; the same order as the upload and as a DOCUMENT_PURGE decision, whose engine
 * locks the User rows before its apply updates the document). Then the target is read again: at READ
 * COMMITTED that read sees every decision, delete and type edit that committed while this waited. A document
 * whose owner or type is no longer the one the locks were taken for (a later phase's conversion moving it, say)
 * is 409 HR_REQUEST_BUSY: the locks held are the wrong ones, and trying again takes the right ones.
 */
async function lockActionTarget(tx: Prisma.TransactionClient, early: ActionTarget, actorId: string): Promise<ActionTarget> {
  await tx.$queryRaw`SELECT id FROM \`HrDocumentType\` WHERE id = ${early.row.typeId} LOCK IN SHARE MODE`;
  await lockProfileSubject(tx, early.subjectId, actorId);
  const current = await readActionTarget(tx, early.row.id);
  if (current.subjectId !== early.subjectId || current.row.typeId !== early.row.typeId) throw busy();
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
  // D11, after the visibility check so a hidden document stays the 404 of an unknown id.
  await assertHrmsModuleEnabled("documents");

  const { row, type, subjectId } = await actionTransaction(async (tx) => {
    const current = await lockActionTarget(tx, early, actorId);
    assertMayDecide(viewer, current);
    // D9: the conditional update is the race rule. A decision or delete that committed first leaves count 0.
    const { count } = await tx.hrDocument.updateMany({
      where: { id: current.row.id, status: "PENDING", deletedAt: null, purgedAt: null },
      data: { status: outcome, decidedById: actorId, decidedAt: new Date(), rejectReason }
    });
    if (count !== 1) throw decided();
    const action = outcome === "VERIFIED" ? "hr.document_verified" : "hr.document_rejected";
    // D8: ids only, never the reason, the type or a name.
    await auditTx(tx, actorId, action, HR_DOCUMENT_ENTITY, current.row.id, { subjectUserId: current.subjectId, documentId: current.row.id }, ipOf(actor));
    const updated = await tx.hrDocument.findUnique({ where: { id: current.row.id }, select: VIEW_SELECT });
    if (!updated) throw decided();
    return { row: updated, type: current.type, subjectId: current.subjectId };
  });
  // D16: after the commit, never awaited, never able to fail the decision (it logs and swallows its own errors).
  // The subject as read under the locks, never the early read's.
  runInBackground(noticeHrDocumentDecided(subjectId, row.id, outcome), "hr-document-notice");
  return committedView(actor, row, type, "hr", outcome === "VERIFIED" ? "verify" : "reject");
}

/** hr:manage via hr; visibility open; viewer is neither uploader nor subject (403 HR_DOCUMENT_SELF_CHECK
 *  "Someone other than the uploader or the person it belongs to must check this document."); documents enabled.
 *  updateMany WHERE id AND status PENDING AND deletedAt null -> count 0 is 409 HR_DOCUMENT_DECIDED "This document was already checked or removed."
 *  Sets VERIFIED, decidedById (canonical), decidedAt; audit hr.document_verified { subjectUserId, documentId } in the same tx;
 *  after commit runInBackground(noticeHrDocumentDecided(..., "VERIFIED")). */
export async function verifyHrDocument(actor: HrActor, documentId: string): Promise<HrDocumentView> {
  return decideHrDocument(actor, documentId, "VERIFIED", null);
}

/** Same gates and race rule; body hrDocumentReasonSchema; sets REJECTED + rejectReason; audit hr.document_rejected { subjectUserId, documentId } (never the reason). */
export async function rejectHrDocument(actor: HrActor, documentId: string, body: unknown): Promise<HrDocumentView> {
  // Strict, fixed messages; parsed first (a refusal here says nothing about any document).
  const { reason } = hrDocumentReasonSchema.parse(body);
  return decideHrDocument(actor, documentId, "REJECTED", reason);
}

/** hrDocumentCan(...).delete for the viewer (via self when the actor owns it, else via hr), else 404 for hidden / 403 HR_DOCUMENT_FORBIDDEN;
 *  updateMany WHERE deletedAt null (count 0 -> 409 HR_DOCUMENT_DECIDED); sets deletedAt, deletedById; audit hr.document_deleted. No module gate (D11). */
export async function deleteHrDocument(actor: HrActor, documentId: string): Promise<void> {
  if (!validId(documentId)) throw documentNotFound();
  const actorId = await canonicalViewerId(actor);
  const viewer = { id: actorId, permissions: actor.permissions };
  const early = await readActionTarget(prisma, documentId);
  // The owner acts through the self rules; anyone else through the hr rules (no owner shortcut via hr).
  const via: HrDocumentVia = sameUserId(actorId, early.subjectId) ? "self" : "hr";
  assertMayDelete(viewer, early, via);

  await actionTransaction(async (tx) => {
    const current = await lockActionTarget(tx, early, actorId);
    assertMayDelete(viewer, current, via);
    const where: Prisma.HrDocumentWhereInput = { id: current.row.id, deletedAt: null };
    // The owner's rule holds in the update too: never a document HR verified in the meantime.
    if (via === "self") where.status = { not: "VERIFIED" };
    const { count } = await tx.hrDocument.updateMany({ where, data: { deletedAt: new Date(), deletedById: actorId } });
    if (count !== 1) throw decided();
    await auditTx(tx, actorId, "hr.document_deleted", HR_DOCUMENT_ENTITY, current.row.id, { subjectUserId: current.subjectId, documentId: current.row.id }, ipOf(actor));
  });
}

/* ------------------------------------------------------------------ *
 * The purge request's document (Task 7, D10)
 * ------------------------------------------------------------------ */

/**
 * The document a DOCUMENT_PURGE request (document-purge.handler.ts#requestHrDocumentPurge) may be made about,
 * judged via hr (no owner shortcut), in the order that says nothing about a hidden document: an invalid or
 * unknown id, a purged one (D7: hidden) and a MEDICAL one without hr:documents:sensitive -> the 404 of an unknown
 * id; locked -> 403 HR_DOCUMENT_RESTRICTED; no hr:manage -> 403 HR_DOCUMENT_FORBIDDEN. Deleted or not (D10).
 * Returns the database's ids (B1). The subject-is-maker rule, the pending key and the module gate are the
 * engine's (createHrChangeRequest), so their codes are the engine's own.
 */
export async function hrDocumentPurgeTarget(actor: HrActor, documentId: string): Promise<{ documentId: string; subjectUserId: string }> {
  if (!validId(documentId)) throw documentNotFound();
  const actorId = await canonicalViewerId(actor);
  const target = await readActionTarget(prisma, documentId);
  const visibility = hrDocumentVisibility({ id: actorId, permissions: actor.permissions }, target.doc, "hr");
  if (visibility === "hidden") throw documentNotFound();
  if (visibility === "locked") throw actionRestricted();
  if (!holds(actor, permissions.HR_MANAGE)) throw purgeForbidden();
  return { documentId: target.row.id, subjectUserId: target.subjectId };
}
