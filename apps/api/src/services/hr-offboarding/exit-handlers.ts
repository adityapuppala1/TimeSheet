/**
 * HRMS phase 6: the exit maker-checker handlers (spec 3.2, 3.8; plan 6 D7): EXIT_INITIATE, NOTICE_WAIVE, LWD_CHANGE and
 * FNF_SIGNOFF, each registered at load through services/hr-change/registry.ts, and their request services. PROBATION_TERMINATE
 * lives in services/hr-probation/probation-terminate.handler.ts and is imported here, so handlers/index.ts stays as Task 1 left
 * it. The shared rules (the day window, one exit, the masks, the audit, the post-commit hook) are in exit-request-rules.ts.
 *
 * D7, EVERY HANDLER: module "offboarding" (403 HRMS_MODULE_OFF without it, D1); sensitive false (no fraud notice); mayMake
 * hr:manage and never the subject; the engine's checker rules (hr:approve, not the maker, not the subject, the S2 fallback);
 * field "exit", so ONE pending request per kind and person. Every readBefore refuses while a PENDING request of another
 * exit-creating kind exists (409 HR_EXIT_REQUEST_PENDING). readBefore runs at create AND again at approval, so a rule that stops
 * holding while a request waits (an exit accepted, withdrawn or completed; a day that passed) refuses the approval.
 *
 *   - EXIT_INITIATE { type: TERMINATION | END_OF_CONTRACT | OTHER, lastWorkingDate, rehireEligible }: an active human, no open
 *     exit (409 HR_EXIT_OPEN), the day rule (422 HR_EXIT_DAY_INVALID). Masks "No exit" / "Termination, last day 14 Feb 2027".
 *     Apply: createAcceptedExitTx (ACCEPTED, with the request, the maker and the checker; User.lastWorkingDate).
 *   - NOTICE_WAIVE { exitId, lastWorkingDate }: the subject's SUBMITTED exit (else 409 HR_EXIT_DECIDED), a day before its
 *     policy day (else 422 HR_EXIT_NOT_SHORT), the day rule. Masks "Notice ends <d>" / "Last day <d>". Apply:
 *     acceptSubmittedExitTx; the audit says whether the manager had accepted.
 *   - LWD_CHANGE { exitId, lastWorkingDate }: the subject's ACCEPTED exit (else 409 HR_EXIT_DECIDED), a different day (422
 *     HR_EXIT_DAY_UNCHANGED), the day rule. Masks "Last day <d>" / "Last day <d>". Apply: setExitLastDayTx. afterApproved
 *     re-dates the exit checklist (syncHrChecklistSubjectSafely, 4a's post-commit rule), then the notices.
 *   - FNF_SIGNOFF { exitId }: allowInactiveSubject (the leaver is usually deactivated by then); the subject's ACCEPTED or
 *     COMPLETED exit with the F&F inputs handed off (409 HR_EXIT_FNF_NOT_HANDED_OFF / HR_EXIT_FNF_SIGNED_OFF). Masks "Handed
 *     off" / "Signed off". Apply: SIGNED_OFF, fnfSignedOffAt, fnfSignedOffById = the checker.
 *
 * PLAN 8 R4: NOTICE_WAIVE, LWD_CHANGE and FNF_SIGNOFF refuse an ERASED person (409 HR_PERSON_ERASED, services/hr-erased.ts) first
 * in readBefore, under the engine's lock on the subject's User row, so both the create and the approval refuse.
 *
 * THE REQUEST SERVICES. EXIT_INITIATE about the caller is 403 HR_EXIT_SELF (D4; before the engine, whose maker rule would say
 * HR_NOT_MAKER). A request about an exit resolves its subject from the exit row, never from the body. An unknown exit, the
 * caller's own exit, or a caller without hr:view is the same 404 HR_EXIT_NOT_FOUND (D5: their own exit is hidden from them). Then the engine (its module gate,
 * maker rule, checker pool and refusals) in its own order.
 *
 * LOCKS (D14): the engine holds the subject's and the maker's or checker's User rows FOR UPDATE (ascending, one statement)
 * around readBefore and apply. readBefore reads the exit plainly; the apply takes the HrExit row FOR UPDATE (in the exit-writes
 * writers, or here for FNF_SIGNOFF) after those locks and re-reads it. Checklist work and notices happen only in afterApproved,
 * after the commit, in their own transactions.
 *
 * NEVER LOGGED, AUDITED OR MAILED: the request reason (it stays on the request, shown to the maker, the checkers and hr:view;
 * never to the subject, D5). The audit rows carry ids, codes, booleans and days.
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  hrExitInitiateRequestSchema,
  hrExitInitiateTypes,
  hrExitLastDayRequestSchema,
  hrExitReasonOnlySchema,
  permissions,
  type HrChangeKind,
  type HrChangeRequestView,
  type HrExitInitiateType,
  type HrExitType
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { createHrChangeRequest } from "../hr-change/hr-change.service.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { registerHrChangeHandler, type HrActor, type HrAfterApprovedContext, type HrApplyContext, type HrChangeHandler } from "../hr-change/registry.js";
import { syncHrChecklistSubjectSafely } from "../hr-checklists/checklist-sync.js";
import { HR_EXIT_ENTITY, hrExitNotFound } from "./exit-access.js";
import { noticeHrExit } from "./exit-notices.js";
import {
  HR_EXIT_FIELD,
  afterHrExitAccepted,
  assertNotOwnExit,
  assertHrExitActiveSubject,
  assertHrExitDay,
  assertNoOpenExit,
  assertNoOtherExitRequest,
  auditHrExitAccepted,
  hrExitIdOfRequest,
  hrExitMask,
  hrExitNoticeDaysOf,
  hrExitPayloadDay,
  hrExitPayloadId,
  hrExitToday,
  hrExitValue
} from "./exit-request-rules.js";
import { acceptSubmittedExitTx, createAcceptedExitTx, hrExitDecided, setExitLastDayTx } from "./exit-writes.js";
// PROBATION_TERMINATE registers itself on import (D7); handlers/index.ts imports only this file for phase 6 exits.
import "../hr-probation/probation-terminate.handler.js";

export interface HrExitInitiatePayload {
  type: HrExitInitiateType;
  lastWorkingDate: string;
  rehireEligible: boolean | null;
}
export interface HrExitDayPayload {
  exitId: string;
  lastWorkingDate: string;
}
export interface HrExitFnfPayload {
  exitId: string;
}

const dayKey = (d: Date): string => d.toISOString().slice(0, 10);

const initiatePayload: z.ZodType<HrExitInitiatePayload> = z.strictObject({
  type: z.enum(hrExitInitiateTypes),
  lastWorkingDate: hrExitPayloadDay,
  rehireEligible: z.boolean().nullable()
});
const dayPayload: z.ZodType<HrExitDayPayload> = z.strictObject({ exitId: hrExitPayloadId, lastWorkingDate: hrExitPayloadDay });
const fnfPayload: z.ZodType<HrExitFnfPayload> = z.strictObject({ exitId: hrExitPayloadId });

const mayMake = (actor: HrActor, subjectUserId: string): boolean => actor.permissions.includes(permissions.HR_MANAGE) && !sameUserId(actor.id, subjectUserId);

const EXIT_SELECT = {
  id: true,
  userId: true,
  type: true,
  status: true,
  policyLastDay: true,
  lastWorkingDate: true,
  managerAcceptedAt: true,
  fnfStatus: true
} as const;
type ExitRow = { id: string; userId: string; type: HrExitType; status: string; policyLastDay: Date | null; lastWorkingDate: Date | null; managerAcceptedAt: Date | null; fnfStatus: string };

/** The subject's exit, read plainly through `tx` (the engine holds the subject's User row). Another person's exit, or none,
 *  is the 404: a payload can never point a request about one person at another's exit. */
async function subjectExit(tx: Prisma.TransactionClient, subjectUserId: string, exitId: string): Promise<ExitRow> {
  const exit = await tx.hrExit.findUnique({ where: { id: exitId }, select: EXIT_SELECT });
  if (!exit || !sameUserId(exit.userId, subjectUserId)) throw hrExitNotFound();
  return exit as ExitRow;
}

/* ------------------------------------------------------------------ *
 * EXIT_INITIATE
 * ------------------------------------------------------------------ */

async function initiateBefore(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrExitInitiatePayload): Promise<string> {
  assertHrExitDay(payload.lastWorkingDate);
  await assertHrExitActiveSubject(tx, subjectUserId);
  await assertNoOpenExit(tx, subjectUserId);
  await assertNoOtherExitRequest(tx, subjectUserId, "EXIT_INITIATE");
  return hrExitValue.none;
}

async function initiateApply(ctx: HrApplyContext<HrExitInitiatePayload>): Promise<void> {
  const { tx, requestId, subjectUserId, makerId, checkerId, payload } = ctx;
  // readBefore ran a moment ago in this transaction, under the same locks; the open key is the backstop (409 HR_EXIT_OPEN).
  const noticeDays = await hrExitNoticeDaysOf(tx, subjectUserId);
  const { exitId } = await createAcceptedExitTx(tx, {
    userId: subjectUserId,
    type: payload.type,
    lastWorkingDate: payload.lastWorkingDate,
    noticeDays,
    rehireEligible: payload.rehireEligible,
    makerId,
    checkerId,
    requestId,
    today: hrExitToday()
  });
  await auditHrExitAccepted(tx, checkerId, { exitId, subjectUserId, type: payload.type, managerAccepted: false, requestId });
}

async function acceptedByRequest(ctx: HrAfterApprovedContext<unknown>): Promise<void> {
  const exitId = await hrExitIdOfRequest(ctx.requestId);
  if (exitId !== null) await afterHrExitAccepted(exitId, ctx.checkerId);
}

export const EXIT_INITIATE_HANDLER: HrChangeHandler<HrExitInitiatePayload> = {
  kind: "EXIT_INITIATE",
  module: "offboarding",
  sensitive: false,
  payloadSchema: initiatePayload,
  field: () => HR_EXIT_FIELD,
  fieldLabel: () => "Exit",
  mayMake,
  readBefore: initiateBefore,
  after: (payload) => hrExitValue.created(payload.type, payload.lastWorkingDate),
  mask: (value) => hrExitMask(value),
  apply: initiateApply,
  afterApproved: acceptedByRequest
};

/* ------------------------------------------------------------------ *
 * NOTICE_WAIVE
 * ------------------------------------------------------------------ */

const notShort = () => new AppError(422, "This day keeps the full notice. Accept the exit instead.", { code: "HR_EXIT_NOT_SHORT" });

/** The waiver's rules; returns the exit as read. */
async function waiverExit(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrExitDayPayload): Promise<ExitRow> {
  await assertHrUserNotErased(tx, subjectUserId);
  assertHrExitDay(payload.lastWorkingDate);
  await assertHrExitActiveSubject(tx, subjectUserId);
  const exit = await subjectExit(tx, subjectUserId, payload.exitId);
  if (exit.status !== "SUBMITTED") throw hrExitDecided();
  // No notice rule, or a day on or after the policy day: nothing to waive (the direct accept takes it).
  if (exit.policyLastDay === null || payload.lastWorkingDate >= dayKey(exit.policyLastDay)) throw notShort();
  await assertNoOtherExitRequest(tx, subjectUserId, null);
  return exit;
}

async function waiverBefore(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrExitDayPayload): Promise<string> {
  const exit = await waiverExit(tx, subjectUserId, payload);
  return hrExitValue.notice(dayKey(exit.policyLastDay as Date));
}

async function waiverApply(ctx: HrApplyContext<HrExitDayPayload>): Promise<void> {
  const { tx, requestId, subjectUserId, makerId, checkerId, payload } = ctx;
  // readBefore ran a moment ago under the same locks; the writer below re-checks the status under the exit's own lock.
  const exit = await subjectExit(tx, subjectUserId, payload.exitId);
  // Locks the HrExit row FOR UPDATE and re-reads it: anything but SUBMITTED by now is 409 HR_EXIT_DECIDED.
  await acceptSubmittedExitTx(tx, exit.id, { lastWorkingDate: payload.lastWorkingDate, acceptedById: checkerId, requestId });
  await tx.hrExit.update({ where: { id: exit.id }, data: { makerId } });
  await auditHrExitAccepted(tx, checkerId, { exitId: exit.id, subjectUserId, type: exit.type, managerAccepted: exit.managerAcceptedAt !== null, requestId });
}

export const NOTICE_WAIVE_HANDLER: HrChangeHandler<HrExitDayPayload> = {
  kind: "NOTICE_WAIVE",
  module: "offboarding",
  sensitive: false,
  payloadSchema: dayPayload,
  field: () => HR_EXIT_FIELD,
  fieldLabel: () => "Notice period",
  mayMake,
  readBefore: waiverBefore,
  after: (payload) => hrExitValue.last(payload.lastWorkingDate),
  mask: (value) => hrExitMask(value),
  apply: waiverApply,
  afterApproved: (ctx) => afterHrExitAccepted(ctx.payload.exitId, ctx.checkerId)
};

/* ------------------------------------------------------------------ *
 * LWD_CHANGE
 * ------------------------------------------------------------------ */

const sameDay = () => new AppError(422, "That is already their last working day.", { code: "HR_EXIT_DAY_UNCHANGED" });

async function lastDayBefore(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrExitDayPayload): Promise<string> {
  await assertHrUserNotErased(tx, subjectUserId);
  assertHrExitDay(payload.lastWorkingDate);
  await assertHrExitActiveSubject(tx, subjectUserId);
  const exit = await subjectExit(tx, subjectUserId, payload.exitId);
  if (exit.status !== "ACCEPTED" || exit.lastWorkingDate === null) throw hrExitDecided();
  const current = dayKey(exit.lastWorkingDate);
  if (current === payload.lastWorkingDate) throw sameDay();
  await assertNoOtherExitRequest(tx, subjectUserId, null);
  return hrExitValue.last(current);
}

async function lastDayApply(ctx: HrApplyContext<HrExitDayPayload>): Promise<void> {
  const { tx, requestId, subjectUserId, checkerId, payload } = ctx;
  // readBefore ran a moment ago under the same locks (the engine compared its value with the sealed one).
  // Locks the HrExit row FOR UPDATE and re-reads it (a completion or rescind that committed first wins).
  const { from } = await setExitLastDayTx(tx, payload.exitId, payload.lastWorkingDate);
  await auditTx(tx, checkerId, "hr.exit_last_day_changed", HR_EXIT_ENTITY, payload.exitId, {
    exitId: payload.exitId,
    subjectUserId,
    from,
    to: payload.lastWorkingDate,
    requestId
  });
}

/** 4a's post-commit rule: the exit checklist re-dates to the new day; then the notices (D16). Neither throws. */
async function lastDayAfter(ctx: HrAfterApprovedContext<HrExitDayPayload>): Promise<void> {
  await syncHrChecklistSubjectSafely(ctx.subjectUserId);
  await noticeHrExit("last_day_changed", ctx.payload.exitId, ctx.checkerId);
}

export const LWD_CHANGE_HANDLER: HrChangeHandler<HrExitDayPayload> = {
  kind: "LWD_CHANGE",
  module: "offboarding",
  sensitive: false,
  payloadSchema: dayPayload,
  field: () => HR_EXIT_FIELD,
  fieldLabel: () => "Last working day",
  mayMake,
  readBefore: lastDayBefore,
  after: (payload) => hrExitValue.last(payload.lastWorkingDate),
  mask: (value) => hrExitMask(value),
  apply: lastDayApply,
  afterApproved: lastDayAfter
};

/* ------------------------------------------------------------------ *
 * FNF_SIGNOFF
 * ------------------------------------------------------------------ */

const FNF_EXIT_STATUSES: readonly string[] = ["ACCEPTED", "COMPLETED"];

function assertFnfReady(exit: { status: string; fnfStatus: string }): void {
  if (!FNF_EXIT_STATUSES.includes(exit.status)) throw hrExitDecided();
  if (exit.fnfStatus === "SIGNED_OFF") throw new AppError(409, "The full and final settlement is already signed off.", { code: "HR_EXIT_FNF_SIGNED_OFF" });
  if (exit.fnfStatus !== "HANDED_OFF") throw new AppError(409, "Hand off the full and final settlement inputs first.", { code: "HR_EXIT_FNF_NOT_HANDED_OFF" });
}

async function fnfBefore(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrExitFnfPayload): Promise<string> {
  await assertHrUserNotErased(tx, subjectUserId);
  const exit = await subjectExit(tx, subjectUserId, payload.exitId);
  assertFnfReady(exit);
  await assertNoOtherExitRequest(tx, subjectUserId, null);
  return "HANDED_OFF";
}

async function fnfApply(ctx: HrApplyContext<HrExitFnfPayload>): Promise<void> {
  const { tx, requestId, subjectUserId, checkerId, payload } = ctx;
  // D14: the HrExit row FOR UPDATE after the engine's User locks, then re-read under it.
  await tx.$queryRaw`SELECT id FROM \`HrExit\` WHERE id = ${payload.exitId} FOR UPDATE`;
  const locked = await subjectExit(tx, subjectUserId, payload.exitId);
  assertFnfReady(locked);
  await tx.hrExit.update({ where: { id: locked.id }, data: { fnfStatus: "SIGNED_OFF", fnfSignedOffAt: new Date(), fnfSignedOffById: checkerId } });
  await auditTx(tx, checkerId, "hr.exit_fnf_signed_off", HR_EXIT_ENTITY, locked.id, { exitId: locked.id, subjectUserId, requestId });
}

export const FNF_SIGNOFF_HANDLER: HrChangeHandler<HrExitFnfPayload> = {
  kind: "FNF_SIGNOFF",
  module: "offboarding",
  sensitive: false,
  payloadSchema: fnfPayload,
  field: () => HR_EXIT_FIELD,
  fieldLabel: () => "Full and final settlement",
  mayMake,
  readBefore: fnfBefore,
  after: () => "SIGNED_OFF",
  mask: (value) => hrExitMask(value),
  apply: fnfApply,
  allowInactiveSubject: true
};

registerHrChangeHandler(EXIT_INITIATE_HANDLER);
registerHrChangeHandler(NOTICE_WAIVE_HANDLER);
registerHrChangeHandler(LWD_CHANGE_HANDLER);
registerHrChangeHandler(FNF_SIGNOFF_HANDLER);

/* ------------------------------------------------------------------ *
 * The request services
 * ------------------------------------------------------------------ */

/** D5: the subject of a request about an exit comes from the exit row. Unknown, the caller's own, or a caller without hr:view:
 *  the same 404. */
async function exitSubjectFor(actor: HrActor, exitId: string): Promise<{ id: string; userId: string }> {
  const exit = await prisma.hrExit.findUnique({ where: { id: exitId }, select: { id: true, userId: true } });
  if (!exit || sameUserId(actor.id, exit.userId) || !actor.permissions.includes(permissions.HR_VIEW)) throw hrExitNotFound();
  return exit;
}

/** D7: HR asks to end someone's employment (termination, end of contract, other). */
export async function requestExitInitiate(actor: HrActor, userId: string, body: unknown): Promise<HrChangeRequestView> {
  const { type, lastWorkingDate, rehireEligible, reason } = hrExitInitiateRequestSchema.parse(body);
  assertNotOwnExit(actor, userId);
  return createHrChangeRequest(actor, { kind: "EXIT_INITIATE", subjectUserId: userId, payload: { type, lastWorkingDate, rehireEligible }, reason });
}

async function requestExitDay(actor: HrActor, kind: HrChangeKind, exitId: string, body: unknown): Promise<HrChangeRequestView> {
  const { lastWorkingDate, reason } = hrExitLastDayRequestSchema.parse(body);
  const exit = await exitSubjectFor(actor, exitId);
  return createHrChangeRequest(actor, { kind, subjectUserId: exit.userId, payload: { exitId: exit.id, lastWorkingDate }, reason });
}

/** D3, D7: a resignation accepted with a day that cuts the notice short. */
export async function requestNoticeWaiver(actor: HrActor, exitId: string, body: unknown): Promise<HrChangeRequestView> {
  return requestExitDay(actor, "NOTICE_WAIVE", exitId, body);
}

/** D3, D7: an accepted exit's last working day moved, either way. */
export async function requestLastDayChange(actor: HrActor, exitId: string, body: unknown): Promise<HrChangeRequestView> {
  return requestExitDay(actor, "LWD_CHANGE", exitId, body);
}

/** D7: the F&F settlement signed off, after HR handed the inputs off. */
export async function requestFnfSignoff(actor: HrActor, exitId: string, body: unknown): Promise<HrChangeRequestView> {
  const { reason } = hrExitReasonOnlySchema.parse(body);
  const exit = await exitSubjectFor(actor, exitId);
  return createHrChangeRequest(actor, { kind: "FNF_SIGNOFF", subjectUserId: exit.userId, payload: { exitId: exit.id }, reason });
}
