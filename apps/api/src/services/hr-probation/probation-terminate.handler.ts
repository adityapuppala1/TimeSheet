/**
 * WHAT: the PROBATION_TERMINATE maker-checker handler (spec 3.7, 3.8, section 6 C5; plan 5 D10's deferred half; plan 6 D1,
 * D2, D7) and the request service behind "End employment" on the probation view (requestProbationTermination). An hr:manage
 * holder asks; an hr:approve holder other than the maker and the subject (HR_ADMIN by default, the S2 fallback) approves; the
 * approval creates an exit of type PROBATION_TERMINATION, already ACCEPTED. The probation stays unconfirmed: the person leaves.
 * Registered at load; hr-offboarding/exit-handlers.ts imports it once (handlers/index.ts imports that).
 *
 * THE REQUEST (D7). Payload `{ lastWorkingDate, rehireEligible }`, strict. Field "exit", so one pending termination per
 * person. Module "offboarding" (the engine's gate: refused without it, C5), and assertAvailable is assertProbationOn (the
 * plan capability and the probation switch), so it needs offboarding AND probation on (D1). sensitive false (no fraud notice;
 * the subject is told once the exit is theirs to see, D16). mayMake: hr:manage, never the subject. It can be asked for anyone
 * on probation, not only under a TERMINATE recommendation: the checker decides.
 *
 * THE RULES (readBefore, at create and again at approval under the engine's User lock): an active human; probation on in the
 * settings row (403 PROBATION_OFF); not confirmed (409 PROBATION_ALREADY_CONFIRMED); a probation in force (422
 * PROBATION_NO_JOIN_DATE, as the extension); no open exit (409 HR_EXIT_OPEN); no pending EXIT_INITIATE (409
 * HR_EXIT_REQUEST_PENDING); the day from today to a year ahead (422 HR_EXIT_DAY_INVALID). Masks "No exit" and "Ended during
 * probation, last day 14 Feb 2027" (never an ISO date).
 *
 * THE APPLY: (the engine ran readBefore just before, in the same transaction and under the same locks) createAcceptedExitTx (the open key is the backstop: a resignation that slipped in is 409
 * HR_EXIT_OPEN) and hr.exit_accepted { exitId, subjectUserId, type, managerAccepted: false, requestId }. afterApproved: the
 * exit checklist, then the notices (D9, D16), after the commit.
 *
 * LOCKS (D14): the engine holds the subject's (and the maker's or checker's) User rows FOR UPDATE around readBefore and apply.
 * The settings, profile, exit and request rows are read plainly; the exit row is created, never locked. The control plane
 * (assertProbationOn) runs only in assertAvailable, never under a lock. Never vi.mock probation.service.js around this file
 * (the import cycle bypasses the mock): mock plan-limits.service.js and getAttendanceSettings instead.
 *
 * NEVER LOGGED, AUDITED OR MAILED: the reason (it stays on the request, D4/D5).
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { hrProbationTerminationRequestSchema, permissions, type HrChangeRequestView } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { createHrChangeRequest } from "../hr-change/hr-change.service.js";
import { registerHrChangeHandler, type HrActor, type HrAfterApprovedContext, type HrApplyContext, type HrChangeHandler } from "../hr-change/registry.js";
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
  hrExitToday,
  hrExitValue
} from "../hr-offboarding/exit-request-rules.js";
import { createAcceptedExitTx } from "../hr-offboarding/exit-writes.js";
import { assertProbationOn, probationState } from "../probation.service.js";

export interface HrProbationTerminatePayload {
  lastWorkingDate: string;
  rehireEligible: boolean | null;
}

const KIND = "PROBATION_TERMINATE" as const;
const EXIT_TYPE = "PROBATION_TERMINATION" as const;
const FIELD_LABEL = "Employment";
/** GlobalAttendanceSettings is a singleton (attendance-settings.service.ts). */
const SETTINGS_ID = "global";
const DEFAULT_MONTHS = 3;

const toKey = (d: Date) => d.toISOString().slice(0, 10);

const payloadSchema: z.ZodType<HrProbationTerminatePayload> = z.strictObject({
  lastWorkingDate: hrExitPayloadDay,
  rehireEligible: z.boolean().nullable()
});

const probationOff = () =>
  new AppError(403, "Probation tracking is off for this workspace. A super admin can enable it in Workspace Settings → Attendance & Leave.", {
    code: "PROBATION_OFF"
  });

/** The probation half of the rules, read through `tx` under the engine's User lock (the settings row plainly). */
async function assertOnProbation(tx: Prisma.TransactionClient, subjectUserId: string, today: string): Promise<void> {
  // One after the other: a transaction client runs one statement at a time.
  const person = await tx.user.findUnique({ where: { id: subjectUserId }, select: { joinDate: true, probationEndDate: true, probationConfirmedAt: true } });
  const settings = await tx.globalAttendanceSettings.findUnique({ where: { id: SETTINGS_ID }, select: { probationEnabled: true, probationMonths: true } });
  if (!settings?.probationEnabled) throw probationOff();
  if (!person) throw new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
  if (person.probationConfirmedAt) {
    throw new AppError(409, "Their employment is already confirmed; there is no probation to end.", { code: "PROBATION_ALREADY_CONFIRMED" });
  }
  const facts = {
    joinDate: person.joinDate ? toKey(person.joinDate) : null,
    probationEndDate: person.probationEndDate ? toKey(person.probationEndDate) : null,
    confirmedAt: null
  };
  const { endDate } = probationState(facts, Number(settings.probationMonths ?? DEFAULT_MONTHS), today, 0);
  if (!endDate) throw new AppError(422, "Set their join date first, so the probation has a start.", { code: "PROBATION_NO_JOIN_DATE" });
}

/** D7: every rule, through `tx` under the engine's locks. Returns the sealed "before" ("none": no exit). */
async function readBefore(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrProbationTerminatePayload): Promise<string> {
  const today = hrExitToday();
  assertHrExitDay(payload.lastWorkingDate, today);
  await assertHrExitActiveSubject(tx, subjectUserId);
  await assertOnProbation(tx, subjectUserId, today);
  await assertNoOpenExit(tx, subjectUserId);
  await assertNoOtherExitRequest(tx, subjectUserId, KIND);
  return hrExitValue.none;
}

async function apply(ctx: HrApplyContext<HrProbationTerminatePayload>): Promise<void> {
  const { tx, requestId, subjectUserId, makerId, checkerId, payload } = ctx;
  // The engine ran readBefore a moment ago in this transaction, under the same User locks; the open key backstops the rest.
  const noticeDays = await hrExitNoticeDaysOf(tx, subjectUserId);
  const { exitId } = await createAcceptedExitTx(tx, {
    userId: subjectUserId,
    type: EXIT_TYPE,
    lastWorkingDate: payload.lastWorkingDate,
    noticeDays,
    rehireEligible: payload.rehireEligible,
    makerId,
    checkerId,
    requestId,
    today: hrExitToday()
  });
  await auditHrExitAccepted(tx, checkerId, { exitId, subjectUserId, type: EXIT_TYPE, managerAccepted: false, requestId });
}

async function afterApproved(ctx: HrAfterApprovedContext<HrProbationTerminatePayload>): Promise<void> {
  const exitId = await hrExitIdOfRequest(ctx.requestId);
  if (exitId !== null) await afterHrExitAccepted(exitId, ctx.checkerId);
}

/** kind PROBATION_TERMINATE, module "offboarding", sensitive false; field "exit"; D7 in full. */
export const PROBATION_TERMINATE_HANDLER: HrChangeHandler<HrProbationTerminatePayload> = {
  kind: KIND,
  module: "offboarding",
  sensitive: false,
  payloadSchema,
  field: () => HR_EXIT_FIELD,
  fieldLabel: () => FIELD_LABEL,
  mayMake: (actor, subjectUserId) => actor.permissions.includes(permissions.HR_MANAGE) && !sameUserId(actor.id, subjectUserId),
  readBefore,
  after: (payload) => hrExitValue.created(EXIT_TYPE, payload.lastWorkingDate),
  mask: (value) => hrExitMask(value),
  apply,
  // Lazy: never a top-level use of probation.service.ts's exports (the import-cycle rule).
  assertAvailable: () => assertProbationOn(),
  afterApproved
};

registerHrChangeHandler(PROBATION_TERMINATE_HANDLER);

/** D7: parse (strict, fixed messages), the D4 self rule (403 HR_EXIT_SELF), then createHrChangeRequest: the engine's module gate, assertAvailable and refusals pass
 *  through in its order. */
export async function requestProbationTermination(actor: HrActor, subjectUserId: string, body: unknown): Promise<HrChangeRequestView> {
  const { lastWorkingDate, rehireEligible, reason } = hrProbationTerminationRequestSchema.parse(body);
  assertNotOwnExit(actor, subjectUserId);
  return createHrChangeRequest(actor, { kind: KIND, subjectUserId, payload: { lastWorkingDate, rehireEligible }, reason });
}
