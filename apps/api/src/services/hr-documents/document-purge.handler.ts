/**
 * WHAT: the DOCUMENT_PURGE maker-checker handler (spec 3.5, 3.11; plan 3a D10, Task 7), the purge route's
 * service (requestHrDocumentPurge) and the daily purged-file sweep (sweepPurgedHrDocumentFiles). The 1b
 * engine (services/hr-change/) validates, seals, locks, judges the checker and audits; this file says what
 * the request is about, how it reads in the inbox, and how an approved purge is applied. Registered at
 * load; services/hr-change/handlers/index.ts imports it once.
 *
 * D10, CRYPTO-SHREDDING IS THE PURGE. Every file is encrypted with its own data key, and that key exists
 * only wrapped in HrDocument.dataKeyEnc (document-store.ts). The apply sets dataKeyEnc and sha256 to NULL
 * (with purgedAt / purgedById, and deletedAt / deletedById when the document was not deleted already,
 * COALESCE semantics: an earlier delete keeps who and when), in the engine's decision transaction. From
 * that commit on the bytes are unreadable from the live database; pre-purge database backups hold the
 * wrapped key until they age out. That holds whether or not the file is still on disk. The audit row (hr.document_purged) carries ids only: { subjectUserId, documentId,
 * requestId } (D8).
 *
 * WHY THE UNLINK IS A SWEEP. The engine has no after-commit hook, and an unlink inside the transaction would
 * lose the bytes of a document whose approval then rolled back. So the file stays until the daily
 * hr-change-expiry tick (workers/hr-change-expiry.worker.ts) runs sweepPurgedHrDocumentFiles: row-driven
 * (purged rows whose storageKey is still set), unlink, then storageKey = NULL by a conditional update.
 * Idempotent: an unlink of a missing file is success, and a cleared row is never read again.
 *
 * THE FIXED MASKS. The request's field is the document id (so one document has at most one pending purge,
 * the engine's pendingKey), its label "Document file", and its masks "Document file" (before) and "Deleted
 * for good" (after). The approvals inbox, the engine's notices and the hr.change_* audit rows therefore
 * never show a type, a category or a file name. The values the engine seals and a reveal returns are
 * `document <id>` and `purge <id>`: ids only.
 *
 * WHO SEES THE REQUEST. viewPermission is hr:documents:sensitive: the request names a document id, and a
 * MEDICAL document's very existence is hidden from anyone without that key (D7), so the engine keeps this
 * kind out of their inbox, counts and lookups (its maker excepted), and tells only checkers who hold it. Its
 * hr.change_* audit rows are hidden the same way (utils/hr-audit-visibility.ts), and never reach Ask AI.
 *
 * sensitive: false. A purge is not an account-takeover vector, so the subject gets no fraud notice (D10);
 * the maker and the checkers get the engine's ordinary notices, whose copy is the fixed label above.
 *
 * WHO ASKS: hr:manage, never the subject (mayMake; the engine's HR_NOT_MAKER), about a document they can
 * see open via hr (hrDocumentPurgeTarget: hidden -> 404, locked -> 403). The subject may be deactivated or
 * awaiting verification (allowInactiveSubject: a leaver's documents stay purgeable), never a deleted user
 * or an agent. The 1b checker rules apply, counting only checkers whose roles hold hr:approve AND
 * hr:documents:sensitive. The module is "documents": the engine gates the request and the approval (D11).
 *
 * LOCKS: the apply runs in the engine's decision transaction, which holds the subject's and the checker's
 * User rows (ascending), then the request row, then (fallback only) the settings share lock; the apply then
 * takes the document row last (its updates). It never reads or locks an HrDocumentType row: a type lock
 * after a User lock would invert the order every document action uses (document.service.ts LOCK ORDER).
 * readBefore reads the document without a lock, under the same User locks: every writer of a document row
 * (verify, reject, delete) locks the subject's User row first, so the read cannot be overtaken.
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { hrDocumentReasonSchema, permissions, type HrChangeRequestView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { auditTx } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { createHrChangeRequest } from "../hr-change/hr-change.service.js";
import { registerHrChangeHandler, type HrActor, type HrApplyContext, type HrChangeHandler } from "../hr-change/registry.js";
import { HR_DOCUMENT_ENTITY, removeHrDocumentFile } from "./document-store.js";
import { hrDocumentPurgeTarget } from "./document.service.js";

export interface HrDocumentPurgePayload {
  documentId: string;
}

const FIELD_LABEL = "Document file";
const BEFORE_MASK = "Document file";
const AFTER_MASK = "Deleted for good";
const BEFORE_PREFIX = "document ";
const AFTER_PREFIX = "purge ";
const SWEEP_BATCH = 100;

const documentNotFound = () => new AppError(404, "Document not found.", { code: "HR_DOCUMENT_NOT_FOUND" });
const decided = () => new AppError(409, "This document was already checked or removed.", { code: "HR_DOCUMENT_DECIDED" });

const payloadSchema: z.ZodType<HrDocumentPurgePayload> = z.strictObject({ documentId: z.uuid() });

/** The subject's un-purged document with that id, under the engine's User locks; else 404 (at create and again at approve). */
async function readBefore(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrDocumentPurgePayload): Promise<string> {
  const row = await tx.hrDocument.findFirst({ where: { id: payload.documentId, userId: subjectUserId, purgedAt: null, proposedFor: null }, select: { id: true } });
  if (!row) throw documentNotFound();
  return `${BEFORE_PREFIX}${row.id}`;
}

/**
 * D10, THE CRYPTO-SHRED, shared by this handler's apply, the plan 6 retention erase (hr-retention/anonymiser.ts, D11) and a proposed
 * file whose request closed without an approval (document-change.handler.ts; `actorId` null when nobody did it):
 * the wrapped data key and the hash set to NULL, the free-text reject reason and the label cleared, purgedAt / purgedById set, and
 * deletedAt / deletedById set only when the document was not deleted already (COALESCE: an earlier delete keeps who and
 * when). Only an un-purged row moves; `owner`, when given, must match too. True when this call purged the row; false when
 * it was already purged (or is not the owner's). The caller holds its path's locks (the subject's User row for a purge,
 * the D14 order for an erase); this writes the document row only, and audits nothing (each caller audits its own action).
 * The file itself is unlinked after the commit (removePurgedHrDocumentFiles) or by the daily sweep.
 */
export async function purgeHrDocumentTx(
  tx: Prisma.TransactionClient,
  documentId: string,
  actorId: string | null,
  owner?: { userId: string } | { preJoinerId: string }
): Promise<boolean> {
  const now = new Date();
  const { count } = await tx.hrDocument.updateMany({
    where: { id: documentId, ...owner, purgedAt: null },
    // The reject reason is free text HR may have typed an ID number into: "Deleted for good" clears it too.
    data: { dataKeyEnc: null, sha256: null, rejectReason: null, label: null, purgedAt: now, purgedById: actorId }
  });
  if (count !== 1) return false;
  // Programme phase 5 D9: what the photo check said of it goes too.
  await tx.hrDocumentHint.deleteMany({ where: { documentId } });
  // deletedAt = COALESCE(deletedAt, now): a document deleted before keeps who deleted it and when.
  await tx.hrDocument.updateMany({ where: { id: documentId, ...owner, deletedAt: null }, data: { deletedAt: now, deletedById: actorId } });
  // Round 3: every other version of the document goes with it (same group, same owner, not yet purged).
  const row = await tx.hrDocument.findUnique({ where: { id: documentId }, select: { versionGroupId: true, userId: true, preJoinerId: true } });
  const versionIds = [documentId];
  if (row?.versionGroupId && (row.userId || row.preJoinerId)) {
    const siblings = { versionGroupId: row.versionGroupId, id: { not: documentId }, userId: row.userId, preJoinerId: row.preJoinerId };
    const others = await tx.hrDocument.findMany({ where: siblings, select: { id: true } });
    versionIds.push(...others.map((o) => o.id));
    await tx.hrDocumentHint.deleteMany({ where: { documentId: { in: others.map((o) => o.id) } } });
    await tx.hrDocument.updateMany({ where: { ...siblings, purgedAt: null }, data: { dataKeyEnc: null, sha256: null, rejectReason: null, label: null, purgedAt: now, purgedById: actorId } });
    await tx.hrDocument.updateMany({ where: { ...siblings, deletedAt: null }, data: { deletedAt: now, deletedById: actorId } });
  }
  // A new copy that was still only proposed for it goes too. Its request stays (its row is never locked here, a document row being the
  // last lock): approving it answers HR_BEFORE_CHANGED, and closing it finds nothing left to shred.
  const proposals = await tx.hrDocument.findMany({ where: { proposedFor: { in: versionIds }, purgedAt: null }, select: { id: true } });
  for (const { id } of proposals) {
    await tx.hrDocument.updateMany({ where: { id, purgedAt: null }, data: { dataKeyEnc: null, sha256: null, rejectReason: null, label: null, purgedAt: now, purgedById: actorId, deletedAt: now, deletedById: actorId } });
  }
  return true;
}

/** D10: shred the wrapped key (and the hash), mark the row purged and deleted, audit ids only. */
async function apply(ctx: HrApplyContext<HrDocumentPurgePayload>): Promise<void> {
  const { tx, requestId, subjectUserId, checkerId, payload } = ctx;
  if (!(await purgeHrDocumentTx(tx, payload.documentId, checkerId, { userId: subjectUserId }))) throw decided();
  // The checker's User row is locked by the engine, so the audit insert's foreign-key share lock is already held.
  await auditTx(tx, checkerId, "hr.document_purged", HR_DOCUMENT_ENTITY, payload.documentId, { subjectUserId, documentId: payload.documentId, requestId });
}

function mask(value: string): string {
  if (value.startsWith(BEFORE_PREFIX)) return BEFORE_MASK;
  if (value.startsWith(AFTER_PREFIX)) return AFTER_MASK;
  return "XXXX";
}

/** kind DOCUMENT_PURGE, module "documents", sensitive false, payloadSchema z.strictObject({ documentId: uuid }).
 *  field(p) = p.documentId; fieldLabel() = "Document file"; mayMake: hr:manage AND !sameUserId(actor.id, subject).
 *  readBefore: the subject's un-purged row with that id -> `document ${id}`, else 404 HR_DOCUMENT_NOT_FOUND.
 *  after(p) = `purge ${p.documentId}`; mask: a value starting "document " -> "Document file", "purge " -> "Deleted for good".
 *  apply (decision tx, subject locked): updateMany WHERE id, userId = subject, purgedAt null SET dataKeyEnc null, sha256 null,
 *  purgedAt now, purgedById checker, deletedAt = COALESCE(deletedAt, now), deletedById = COALESCE(deletedById, checker)
 *  (count 0 -> 409 HR_DOCUMENT_DECIDED); auditTx hr.document_purged { subjectUserId, documentId, requestId }. */
export const DOCUMENT_PURGE_HANDLER: HrChangeHandler<HrDocumentPurgePayload> = {
  kind: "DOCUMENT_PURGE",
  module: "documents",
  sensitive: false,
  viewPermission: permissions.HR_DOCUMENTS_SENSITIVE,
  // A leaver's documents must stay purgeable: a deactivated or unverified subject is fine (never a
  // deleted user or an agent). The maker and the checker are still active humans (the engine).
  allowInactiveSubject: true,
  payloadSchema,
  field: (payload) => payload.documentId,
  fieldLabel: () => FIELD_LABEL,
  // Both ids are the database's canonical ones (the engine's B1).
  mayMake: (actor, subjectUserId) => actor.permissions.includes(permissions.HR_MANAGE) && !sameUserId(actor.id, subjectUserId),
  readBefore,
  after: (payload) => `${AFTER_PREFIX}${payload.documentId}`,
  mask,
  apply
};

registerHrChangeHandler(DOCUMENT_PURGE_HANDLER);

/** The purge route's service: the document visible and open via hr to the actor (404 / 403 HR_DOCUMENT_RESTRICTED), not purged,
 *  hrDocumentReasonSchema; then createHrChangeRequest(actor, { kind: "DOCUMENT_PURGE", subjectUserId, payload: { documentId }, reason }). */
export async function requestHrDocumentPurge(actor: HrActor, documentId: string, body: unknown): Promise<HrChangeRequestView> {
  // Strict, fixed messages; parsed first (a refusal here says nothing about any document).
  const { reason } = hrDocumentReasonSchema.parse(body);
  const target = await hrDocumentPurgeTarget(actor, documentId);
  return createHrChangeRequest(actor, { kind: "DOCUMENT_PURGE", subjectUserId: target.subjectUserId, payload: { documentId: target.documentId }, reason });
}

/** Per org: rows with purgedAt set and storageKey not null, keyset by id in batches of 100: removeHrDocumentFile, then
 *  updateMany WHERE id AND storageKey = <read> SET storageKey null. One failing row is logged by id and code and skipped. Returns the count removed.
 *  `owner` narrows it to one person's documents (plan 6: the retention erase unlinks at once, after its commit). */
export async function sweepPurgedHrDocumentFiles(owner?: { userId: string } | { preJoinerId: string }): Promise<number> {
  let removed = 0;
  let afterId: string | null = null;
  for (;;) {
    const rows: Array<{ id: string; storageKey: string | null }> = await prisma.hrDocument.findMany({
      where: { ...owner, purgedAt: { not: null }, storageKey: { not: null }, ...(afterId === null ? {} : { id: { gt: afterId } }) },
      orderBy: { id: "asc" },
      take: SWEEP_BATCH,
      // storageKey is omitted by the tenant client: asked for by name.
      select: { id: true, storageKey: true }
    });
    for (const row of rows) {
      if (row.storageKey === null) continue;
      try {
        await removeHrDocumentFile(row.storageKey, row.id);
        const { count } = await prisma.hrDocument.updateMany({
          where: { id: row.id, storageKey: row.storageKey, purgedAt: { not: null } },
          data: { storageKey: null }
        });
        removed += count;
      } catch (error) {
        console.error(`[hr-documents] purged-file sweep skipped document ${row.id}: ${errorCodeOf(error)}`);
      }
    }
    if (rows.length < SWEEP_BATCH) return removed;
    afterId = rows[rows.length - 1].id;
  }
}
