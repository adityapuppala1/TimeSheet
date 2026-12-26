/**
 * WHAT: the DOCUMENT_CHANGE maker-checker handler (docs/superpowers/plans/2026-12-26-hr-document-changes.md R4 to R10): a person asks
 * for one of their OWN documents to be replaced (a new file) or removed, and HR decides. This file holds the handler, the two requests
 * (requestHrDocumentReplace, requestHrDocumentRemoval), the two documents behind a request (getHrDocumentChange), and the daily sweep of
 * proposals nobody asked about (sweepUnrequestedHrDocumentProposals). Registered at load; hr-change/handlers/index.ts imports it once.
 * Who may ask and what an approval writes live in document.service.ts, beside the locks they share with HR's own actions.
 *
 * WHO: the subject and nobody else (mayMake). HR replaces and deletes documents directly. viewPermission is hr:documents:sensitive, as a
 * purge's: the request names a document id, and a medical document's existence is hidden without that key. Its audit rows are hidden the
 * same way (utils/hr-audit-visibility.ts) and never reach Ask AI.
 *
 * WHAT THE INBOX SAYS: fixed words only. The field is the document id (one waiting request per document, the engine's pendingKey), the
 * label "HR document", the masks "Document on file" and "New copy" or "Removed". Never a type, a label or a file name. The sealed values
 * are ids: `document <id>`, `replace <id> <proposed id>`, `remove <id>`.
 *
 * THE PROPOSED FILE (R6) is stored BEFORE the request, through the normal upload path, as an HrDocument row with proposedFor set. It ends
 * in one of three ways:
 *   - approved: it becomes the document's next version (applyHrDocumentReplaceTx);
 *   - rejected, cancelled or expired: onClosed shreds its data key in the closing transaction (purgeHrDocumentTx); the daily purged-file
 *     sweep unlinks the bytes. No HR key is needed for that;
 *   - never asked about: when create refuses, the request function shreds it at once; after a crash in between, the daily sweep does, once
 *     it is an hour old and no request waits.
 *
 * WHICH PROPOSAL A CLOSING REQUEST OWNS. A new request stores its file first, and its create may then expire a stale request about the same
 * document: that close must not take the new file. So onClosed shreds only proposals stored no later than its own request (both times come
 * from the process that made them).
 *
 * LOCKS. Approve: the engine's User rows and request row, then document rows. onClosed: the request row (and the User rows, but not in an
 * expiry), then the proposal by its primary key. The sweep: one proposal row, in its own transaction, and no other lock. So a document row
 * is always the last lock taken, and none of these can wait on each other in a circle (hr-change.service.ts, onClosed).
 */
import type { Prisma } from "@prisma/client";
import { z, ZodError } from "zod";
import { hrDocumentReasonSchema, hrDocumentReplaceFieldsSchema, permissions, type HrChangeRequestView, type HrDocumentChangeView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { assertHrChangeDecidable, createHrChangeRequest, hrBeforeChanged, openVisibleHrChange } from "../hr-change/hr-change.service.js";
import { registerHrChangeHandler, type HrActor, type HrApplyContext, type HrChangeHandler, type HrClosedContext } from "../hr-change/registry.js";
import { purgeHrDocumentTx } from "./document-purge.handler.js";
import {
  applyHrDocumentRemovalTx,
  applyHrDocumentReplaceTx,
  HR_DOCUMENT_CHANGE_MASK,
  hrDocumentChangeTarget,
  hrDocumentViewsByIds,
  storeHrDocumentProposal,
  type HrDocumentUpload
} from "./document.service.js";

export type HrDocumentChangePayload = { action: "REPLACE"; documentId: string; proposedId: string } | { action: "REMOVE"; documentId: string };

const KIND = "DOCUMENT_CHANGE";
const BEFORE_PREFIX = "document ";
const REPLACE_PREFIX = "replace ";
const REMOVE_PREFIX = "remove ";
/** A proposal this old with no waiting request is a crash's leftover: a request follows its file within seconds. */
const UNREQUESTED_AFTER_MS = 60 * 60 * 1000;
const SWEEP_BATCH = 100;

const payloadSchema: z.ZodType<HrDocumentChangePayload> = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("REPLACE"), documentId: z.uuid(), proposedId: z.uuid() }),
  z.strictObject({ action: z.literal("REMOVE"), documentId: z.uuid() })
]);

/** At create and again at approve, under the engine's User locks: the document is still the subject's current one, and the proposed copy is
 *  still there. Otherwise HR replaced, deleted or purged it meanwhile. */
async function readBefore(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrDocumentChangePayload): Promise<string> {
  const live = { userId: subjectUserId, deletedAt: null, purgedAt: null };
  const current = await tx.hrDocument.findFirst({ where: { ...live, id: payload.documentId, isCurrent: true, proposedFor: null }, select: { id: true } });
  if (!current) throw hrBeforeChanged();
  if (payload.action === "REPLACE") {
    const proposed = await tx.hrDocument.findFirst({ where: { ...live, id: payload.proposedId, proposedFor: payload.documentId }, select: { id: true } });
    if (!proposed) throw hrBeforeChanged();
  }
  return `${BEFORE_PREFIX}${current.id}`;
}

function mask(value: string): string {
  if (value.startsWith(BEFORE_PREFIX)) return "Document on file";
  if (value.startsWith(REPLACE_PREFIX)) return HR_DOCUMENT_CHANGE_MASK.REPLACE;
  if (value.startsWith(REMOVE_PREFIX)) return HR_DOCUMENT_CHANGE_MASK.REMOVE;
  return "XXXX";
}

async function apply({ tx, requestId, subjectUserId, checkerId, payload }: HrApplyContext<HrDocumentChangePayload>): Promise<void> {
  const change = { requestId, userId: subjectUserId, checkerId, documentId: payload.documentId };
  if (payload.action === "REPLACE") await applyHrDocumentReplaceTx(tx, { ...change, proposedId: payload.proposedId });
  else await applyHrDocumentRemovalTx(tx, change);
}

/** R8. Read first, then shredded one by one by primary key, so no other document row is ever locked. */
async function onClosed(tx: Prisma.TransactionClient, { requestId, subjectUserId, field }: HrClosedContext): Promise<void> {
  const request = await tx.hrChangeRequest.findUnique({ where: { id: requestId }, select: { createdAt: true } });
  if (!request) return;
  const proposals = await tx.hrDocument.findMany({ where: { proposedFor: field, userId: subjectUserId, purgedAt: null, createdAt: { lte: request.createdAt } }, select: { id: true } });
  for (const { id } of proposals) await purgeHrDocumentTx(tx, id, null, { userId: subjectUserId });
}

export const DOCUMENT_CHANGE_HANDLER: HrChangeHandler<HrDocumentChangePayload> = {
  kind: KIND,
  module: "documents",
  sensitive: false,
  viewPermission: permissions.HR_DOCUMENTS_SENSITIVE,
  subjectLink: "/app/profile/hr",
  payloadSchema,
  field: (payload) => payload.documentId,
  fieldLabel: () => "HR document",
  // Both ids are the database's canonical ones (the engine's B1).
  mayMake: (actor, subjectUserId) => sameUserId(actor.id, subjectUserId),
  readBefore,
  after: (payload) => (payload.action === "REPLACE" ? `${REPLACE_PREFIX}${payload.documentId} ${payload.proposedId}` : `${REMOVE_PREFIX}${payload.documentId}`),
  mask,
  apply,
  onClosed
};

registerHrChangeHandler(DOCUMENT_CHANGE_HANDLER);

/** A proposal whose request was not made: its key goes at once. Never throws (the refusal is what the person must see; the sweep is the
 *  backstop); the log carries the id and a code only. */
async function shredProposal(proposedId: string, userId: string): Promise<void> {
  try {
    await prisma.$transaction((tx) => purgeHrDocumentTx(tx, proposedId, null, { userId }));
  } catch (error) {
    console.error(`[hr-documents] could not discard proposed document ${proposedId}: ${errorCodeOf(error)}`);
  }
}

/** Did create refuse before it wrote anything? Its refusals are AppErrors and ZodErrors, all of them before the commit. Anything else may
 *  have come after it, so a waiting request about the document keeps the file. When that cannot be read, the sweep decides later. */
async function nothingWasAsked(error: unknown, documentId: string): Promise<boolean> {
  if (error instanceof AppError || error instanceof ZodError) return true;
  return prisma.hrChangeRequest.findFirst({ where: { kind: KIND, field: documentId, status: "PENDING" }, select: { id: true } }).then((open) => open === null, () => false);
}

/**
 * R4/R10: the owner asks for a new copy of a document that is not rejected. Everything cheap is judged before the file is stored: the form,
 * the document (hrDocumentChangeTarget), and whether anybody could decide (409 HR_NO_CHECKER). The upload path's own refusals follow, then
 * the engine's.
 */
export async function requestHrDocumentReplace(actor: HrActor, documentId: string, upload: HrDocumentUpload): Promise<HrChangeRequestView> {
  const { reason, ...fields } = hrDocumentReplaceFieldsSchema.parse(upload.fields);
  const target = await hrDocumentChangeTarget(actor, documentId, "requestReplace");
  await assertHrChangeDecidable(KIND, target.userId, target.userId);
  const proposedId = await storeHrDocumentProposal(actor, target, upload, fields);
  try {
    return await createHrChangeRequest(actor, { kind: KIND, subjectUserId: target.userId, payload: { action: "REPLACE", documentId: target.documentId, proposedId }, reason });
  } catch (error) {
    if (await nothingWasAsked(error, target.documentId)) await shredProposal(proposedId, target.userId);
    throw error;
  }
}

/** R4/R10: the owner asks for a document that is not rejected to be removed. */
export async function requestHrDocumentRemoval(actor: HrActor, documentId: string, body: unknown): Promise<HrChangeRequestView> {
  const { reason } = hrDocumentReasonSchema.parse(body);
  const target = await hrDocumentChangeTarget(actor, documentId, "requestRemoval");
  return createHrChangeRequest(actor, { kind: KIND, subjectUserId: target.userId, payload: { action: "REMOVE", documentId: target.documentId }, reason });
}

/**
 * R10: the two documents behind a request, for whoever may see it (else its 404). Each is judged as a document too, through the caller's own
 * rules (self for the person who asked, hr for anyone else): one that is shredded, deleted for good or hidden from them is null.
 */
export async function getHrDocumentChange(actor: HrActor, requestId: string): Promise<HrDocumentChangeView> {
  const { subjectUserId, payload } = await openVisibleHrChange(actor, requestId, KIND);
  const change = payloadSchema.parse(payload);
  const proposedId = change.action === "REPLACE" ? change.proposedId : null;
  const ids = proposedId === null ? [change.documentId] : [change.documentId, proposedId];
  const views = await hrDocumentViewsByIds(actor, ids, subjectUserId, sameUserId(actor.id, subjectUserId) ? "self" : "hr");
  return { action: change.action, current: views.get(change.documentId) ?? null, proposed: proposedId === null ? null : (views.get(proposedId) ?? null) };
}

/**
 * Per org, daily: shreds proposals older than an hour that no waiting request is about. The row is claimed by an update that still needs
 * proposedFor, and only then is the request looked for: an approval clears proposedFor in its own commit, so a proposal that became a
 * version is never shredded. One failing row is logged by id and code and skipped. Returns the count shredded.
 */
export async function sweepUnrequestedHrDocumentProposals(now: Date = new Date()): Promise<number> {
  const before = new Date(now.getTime() - UNREQUESTED_AFTER_MS);
  let shredded = 0;
  let afterId: string | null = null;
  for (;;) {
    const rows: Array<{ id: string; proposedFor: string | null }> = await prisma.hrDocument.findMany({
      where: { proposedFor: { not: null }, purgedAt: null, createdAt: { lt: before }, ...(afterId === null ? {} : { id: { gt: afterId } }) },
      orderBy: { id: "asc" },
      take: SWEEP_BATCH,
      select: { id: true, proposedFor: true }
    });
    for (const row of rows) {
      try {
        if (await sweepProposal(row.id, row.proposedFor!)) shredded += 1;
      } catch (error) {
        console.error(`[hr-documents] proposal sweep skipped document ${row.id}: ${errorCodeOf(error)}`);
      }
    }
    if (rows.length < SWEEP_BATCH) return shredded;
    afterId = rows[rows.length - 1].id;
  }
}

async function sweepProposal(id: string, proposedFor: string): Promise<boolean> {
  // Read outside the transaction first, so a proposal that is simply waiting is never locked or touched.
  const waiting = { where: { kind: KIND, field: proposedFor, status: "PENDING" }, select: { id: true } } as const;
  if (await prisma.hrChangeRequest.findFirst(waiting)) return false;
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.hrDocument.updateMany({ where: { id, proposedFor, purgedAt: null }, data: { isCurrent: false } });
    if (count !== 1 || (await tx.hrChangeRequest.findFirst(waiting))) return false;
    return purgeHrDocumentTx(tx, id, null);
  });
}
