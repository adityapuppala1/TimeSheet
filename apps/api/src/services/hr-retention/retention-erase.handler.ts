/**
 * HRMS phase 6: the RETENTION_ERASE maker-checker handler (spec section 7 (2); plan 6 D10, D11, D13, D14), and the
 * route's service requestHrRetentionErase. The 1b engine validates, seals, locks, judges the checker and audits; this
 * file says what the request is about and applies it through the one anonymiser (anonymiser.ts).
 *
 * WHO. The maker holds hr:config and is not the subject (mayMake). viewPermission is hr:documents:sensitive: the erase
 * destroys restricted documents, so only checkers holding hr:approve AND that key decide it (HR_ADMIN by default, with
 * the S2 super-admin fallback), and the request is hidden from anyone without it. The subject never sees it (it is one
 * of HR_SUBJECT_HIDDEN_KINDS, D5). Module "core" (D1). sensitive: false (an erase is no takeover vector; no notice to
 * the subject, D11).
 *
 * THE SUBJECT may be deactivated (allowInactiveSubject) or DELETED (allowDeletedSubject, plan 6 Task 1): a deleted
 * former employee's HR record must still be erasable. Never an agent (the engine).
 *
 * THE PAYLOAD is { caseId, previewHash }: the case HR previewed and the hash of that preview. The field is the case id,
 * so one case has at most one erase waiting (the engine's pendingKey). Masks are fixed text: "HR record" before,
 * "Erased under the retention policy" after; the engine seals `case <id>` / `erase <id>` (ids only).
 *
 * BEFORE THE REQUEST (requestHrRetentionErase): hr:config (403 HR_RETENTION_FORBIDDEN), core on, the strict body, a
 * USER case not about the caller (404; 409 HR_RETENTION_WRONG_SUBJECT for a candidate's), and a fresh plan: a blocker
 * is 409 HR_RETENTION_BLOCKED, a hash that is not the current plan's (or nothing due) 409 HR_RETENTION_CHANGED.
 *
 * THE APPLY (the engine's decision transaction: the subject's and the checker's User rows ascending, then the request
 * row, D14): HrRetentionCase FOR UPDATE, then eraseHrSubjectTx, which re-plans under those locks and refuses a blocker
 * (a reactivation committed first wins) or a changed plan, either way rolling the whole approval back. afterApproved
 * unlinks the erased files at once (the daily sweep would, later).
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { hrRetentionEraseRequestSchema, permissions, type HrChangeRequestView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { createHrChangeRequest } from "../hr-change/hr-change.service.js";
import { registerHrChangeHandler, type HrActor, type HrApplyContext, type HrChangeHandler } from "../hr-change/registry.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { HR_ERASED_TEXT, eraseHrSubjectTx, hrRetentionBlocked, hrRetentionCaseNotFound, hrRetentionChanged, hrRetentionWrongSubject, planHrErase, removeErasedHrDocumentFiles } from "./anonymiser.js";
import { assertHrRetentionConfig, parseRetention, visibleHrRetentionCase } from "./retention-cases.js";

export interface HrRetentionErasePayload {
  caseId: string;
  previewHash: string;
}

const FIELD_LABEL = "HR record";
const BEFORE_MASK = "HR record";
const AFTER_MASK = "Erased under the retention policy";
const BEFORE_PREFIX = "case ";
const AFTER_PREFIX = "erase ";
/** What an erase request's typed reason becomes once decided (SF3): the trail stays, the free text goes. */
const ERASE_REASON_TEXT = "Erased under the retention policy";

const payloadSchema: z.ZodType<HrRetentionErasePayload> = z.strictObject({
  caseId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_.-]+$/),
  previewHash: z.string().regex(/^[0-9a-f]{64}$/)
});

/** The subject's open USER case with that id, read under the engine's User locks (at create and again at approve). */
async function readBefore(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrRetentionErasePayload): Promise<string> {
  const row = await tx.hrRetentionCase.findUnique({ where: { id: payload.caseId }, select: { id: true, subjectKind: true, subjectUserId: true, status: true } });
  if (!row) throw hrRetentionCaseNotFound();
  if (row.subjectKind !== "USER" || row.subjectUserId === null || !sameUserId(row.subjectUserId, subjectUserId)) throw hrRetentionWrongSubject();
  if (row.status === "CLOSED") throw hrRetentionChanged();
  return `${BEFORE_PREFIX}${row.id}`;
}

/** D11 under D14: the case FOR UPDATE after the engine's locks, then the one anonymiser. */
async function apply(ctx: HrApplyContext<HrRetentionErasePayload>): Promise<void> {
  const { tx, requestId, subjectUserId, checkerId, payload } = ctx;
  await tx.$queryRaw`SELECT id FROM \`HrRetentionCase\` WHERE id = ${payload.caseId} FOR UPDATE`;
  await eraseHrSubjectTx(tx, { kind: "USER", userId: subjectUserId }, payload.previewHash, checkerId, hrChecklistToday(), { caseId: payload.caseId, requestId });
  await scrubEraseRequestText(tx, subjectUserId);
}

/**
 * Task 5 review SF3: the reason the maker typed and the checker's note are free text that could name the person. Every
 * decided RETENTION_ERASE request about them (this one, APPROVED by the engine's claim just before apply, and any earlier
 * one, rejected or expired) keeps its trail (kind, case id, maker, checker, times, status) with fixed text in place of
 * both. In the same transaction: the approval and the scrub commit together.
 */
async function scrubEraseRequestText(tx: Prisma.TransactionClient, subjectUserId: string): Promise<void> {
  const decided: Prisma.HrChangeRequestWhereInput = { subjectUserId, kind: "RETENTION_ERASE", status: { not: "PENDING" } };
  await tx.hrChangeRequest.updateMany({ where: decided, data: { reason: ERASE_REASON_TEXT } });
  await tx.hrChangeRequest.updateMany({ where: { ...decided, decisionNote: { not: null } }, data: { decisionNote: HR_ERASED_TEXT } });
}

function mask(value: string): string {
  if (value.startsWith(BEFORE_PREFIX)) return BEFORE_MASK;
  if (value.startsWith(AFTER_PREFIX)) return AFTER_MASK;
  return "XXXX";
}

export const RETENTION_ERASE_HANDLER: HrChangeHandler<HrRetentionErasePayload> = {
  kind: "RETENTION_ERASE",
  module: "core",
  sensitive: false,
  viewPermission: permissions.HR_DOCUMENTS_SENSITIVE,
  allowInactiveSubject: true,
  allowDeletedSubject: true,
  payloadSchema,
  field: (payload) => payload.caseId,
  fieldLabel: () => FIELD_LABEL,
  mayMake: (actor, subjectUserId) => actor.permissions.includes(permissions.HR_CONFIG) && !sameUserId(actor.id, subjectUserId),
  readBefore,
  after: (payload) => `${AFTER_PREFIX}${payload.caseId}`,
  mask,
  apply,
  // Somebody may have written for years in Buddy Chat, and all of it goes in the one transaction.
  longApply: {
    timeoutMs: 120_000,
    tooLong: { code: "HR_ERASE_TOO_LONG", message: "This person has so much data that erasing it took too long, so nothing was erased. Try again at a quieter time." }
  },
  // After the commit: the bytes are unreadable already; the files go now rather than overnight.
  afterApproved: async (ctx) => {
    await removeErasedHrDocumentFiles({ kind: "USER", userId: ctx.subjectUserId });
  }
};

registerHrChangeHandler(RETENTION_ERASE_HANDLER);

/** The erase-request route's service (see the header). */
export async function requestHrRetentionErase(actor: HrActor, caseId: string, body: unknown, now: Date = new Date()): Promise<HrChangeRequestView> {
  assertHrRetentionConfig(actor);
  const { previewHash, reason } = parseRetention(hrRetentionEraseRequestSchema, body);
  await assertHrmsModuleEnabled("core");
  const row = await visibleHrRetentionCase(actor, caseId);
  if (row.subjectKind !== "USER" || !row.subjectUserId) throw hrRetentionWrongSubject();
  if (row.status === "CLOSED") throw hrRetentionChanged();
  const planning = await planHrErase(prisma, { kind: "USER", userId: row.subjectUserId }, hrChecklistToday(now), { caseRow: row, now });
  if (!planning) throw hrRetentionWrongSubject();
  if (planning.blockers.length > 0) throw hrRetentionBlocked(planning.blockers[0]);
  if (planning.plan.due.length === 0 || planning.previewHash !== previewHash) throw hrRetentionChanged();
  return createHrChangeRequest(actor, { kind: "RETENTION_ERASE", subjectUserId: row.subjectUserId, payload: { caseId: row.id, previewHash }, reason });
}
