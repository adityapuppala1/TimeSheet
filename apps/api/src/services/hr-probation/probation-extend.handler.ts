/**
 * WHAT: the PROBATION_EXTEND maker-checker handler (spec 3.2, 3.7, section 6 C5; plan 5 D6, D7) and the
 * request service behind "Request extension" (requestProbationExtension). With People (HR) core on and
 * probation on, a probation end date moves only through here: an hr:manage holder asks, and an hr:approve
 * holder other than the maker and the subject (by default HR_ADMIN, with the S2 super-admin fallback)
 * approves. The 1b engine (services/hr-change/) validates, seals, locks, judges the checker and audits; this
 * file says what the request is about, how it reads in the inbox, and how an approved extension is applied.
 * Registered at load; services/hr-change/handlers/index.ts imports it once.
 *
 * D6, THE REQUEST. Payload `{ endDate: "YYYY-MM-DD" }`, strict. The field is "probationEndDate", so at most
 * one extension waits per person (the engine's pendingKey, S7). Module "core"; sensitive false (no fraud
 * notice to the subject: the outcome notice tells them, D11); no viewPermission; active subjects only.
 * mayMake: hr:manage, never the subject. ADMIN without hr:manage cannot ask (C5: "extend through a request").
 *
 * D6, THE RULES (readBefore, at create and again at approve, and re-checked by the apply): probation off in
 * the settings row 403 PROBATION_OFF; already confirmed 409 PROBATION_ALREADY_CONFIRMED; no end in force 422
 * PROBATION_NO_JOIN_DATE; an open exit 409 HR_EXIT_OPEN (plan 6 D7); not after the current end 422 PROBATION_END_NOT_LATER; more than
 * HR_PROBATION_EXTEND_MAX_DAYS after the server's today 422 PROBATION_END_TOO_FAR. The texts are 7.6's without
 * the name or the date they quoted (Global Constraints: new texts quote neither). readBefore returns the end in
 * force; the engine compares it at approval with the one sealed at creation, so a join-date edit, a months
 * change or another extension in between is 409 HR_BEFORE_CHANGED.
 *
 * THE MASKS: "Ends 31 Dec 2026" (UTC). Never the ISO text, so the engine's checkedMask accepts it. A probation
 * date is not a spec 3.4 sensitive value; the checker needs it in clear to decide.
 *
 * D7, THE HOOKS. assertAvailable is assertProbationOn (the plan capability and the probation switch), run by
 * the engine before create's and approve's transaction, so a downgrade or probation switched off stops an
 * approval; the request stays closable (reject and cancel never ask). afterApproved sends the outcome notice
 * (noticeProbationExtended, D11) with `reason: null` (the reason was written for the checker, never the
 * subject), `from` being the engine's `before` (the end in force the approval replaced).
 *
 * D10, NO PROBATION_TERMINATE HERE. Phase 6 built it: hr-probation/probation-terminate.handler.ts (plan 6 D7), an
 * approved termination creating an ACCEPTED HrExit of type PROBATION_TERMINATION.
 *
 * LOCKS (D13): the engine holds the subject's (and the maker's or checker's) User row FOR UPDATE around
 * readBefore and apply. The apply reads the GlobalAttendanceSettings row PLAINLY (never locked: a lock on it
 * after a User lock would invert the settings writers' order) and writes only the subject's already-locked
 * User row, then the audit row (the checker's User row is locked, so its FK share lock is already held). The
 * control plane (assertProbationOn) is called only by the engine's assertAvailable and the request service,
 * never under a lock.
 *
 * NEVER LOGGED, AUDITED OR MAILED: the reason (it stays on the request, D4). hr.probation_extended carries
 * { from, to, requestId } only.
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { HR_PROBATION_EXTEND_MAX_DAYS, hrProbationExtensionRequestSchema, permissions, type HrChangeRequestView } from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { auditTx } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { createHrChangeRequest } from "../hr-change/hr-change.service.js";
import { registerHrChangeHandler, type HrActor, type HrAfterApprovedContext, type HrApplyContext, type HrChangeHandler } from "../hr-change/registry.js";
import { addDaysKey } from "../leave-calc.js";
import { assertProbationOn, probationState } from "../probation.service.js";
import { noticeProbationExtended } from "./probation-notices.js";
import { hasOpenHrExit } from "./probation-access.js";
import { COUNTED_PEOPLE } from "../people-visibility.service.js";
import { hrExitOpen } from "../hr-offboarding/exit-writes.js";

export interface HrProbationExtendPayload {
  endDate: string;
}

const FIELD = "probationEndDate";
const FIELD_LABEL = "Probation end date";
/** GlobalAttendanceSettings is a singleton (attendance-settings.service.ts). */
const SETTINGS_ID = "global";
const DEFAULT_MONTHS = 3;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const dayStart = (k: string) => new Date(`${k}T00:00:00.000Z`);

/** A real calendar day "YYYY-MM-DD" (UTC), or null. */
function realDay(value: string): { y: number; m: number; d: number } | null {
  const match = DAY_KEY.exec(value);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return { y, m, d };
}

/** "Ends 31 Dec 2026" for "2026-12-31" (UTC); "XXXX" for anything else. Never the ISO text. */
export function probationEndMask(value: string): string {
  const day = typeof value === "string" ? realDay(value) : null;
  return day ? `Ends ${day.d} ${MONTHS[day.m - 1]} ${day.y}` : "XXXX";
}

/** The stored payload: strict, a real day. The route's own body (with the reason) is the shared schema. */
const payloadSchema: z.ZodType<HrProbationExtendPayload> = z.strictObject({
  endDate: z.string().refine((v) => realDay(v) !== null, "Enter a real date.")
});

const probationOff = () =>
  new AppError(403, "Probation tracking is off for this workspace. A super admin can enable it in Workspace Settings → Attendance & Leave.", {
    code: "PROBATION_OFF"
  });

/**
 * D6: the extension's rules, read through `tx` under the engine's User lock. Returns the end in force
 * (YYYY-MM-DD). The settings row is read plainly, never locked (D13).
 */
async function currentEnd(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrProbationExtendPayload): Promise<string> {
  // One after the other: a transaction client runs one statement at a time.
  const person = await tx.user.findFirst({ where: { id: subjectUserId, ...COUNTED_PEOPLE }, select: { joinDate: true, probationEndDate: true, probationConfirmedAt: true } });
  const settings = await tx.globalAttendanceSettings.findUnique({ where: { id: SETTINGS_ID }, select: { probationEnabled: true, probationMonths: true } });
  if (!person) throw new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
  // A missing row is the defaults: probation off.
  if (!settings?.probationEnabled) throw probationOff();
  if (person.probationConfirmedAt) {
    throw new AppError(409, "Their employment is already confirmed; there is no probation to extend.", { code: "PROBATION_ALREADY_CONFIRMED" });
  }
  // D15: the server zone's today. Only the end date in force is used, so reminderDays does not matter.
  const today = todayKeyFor(new Date(), null, serverTimezone);
  const facts = {
    joinDate: person.joinDate ? toKey(person.joinDate) : null,
    probationEndDate: person.probationEndDate ? toKey(person.probationEndDate) : null,
    confirmedAt: null
  };
  const { endDate } = probationState(facts, Number(settings.probationMonths ?? DEFAULT_MONTHS), today, 0);
  if (!endDate) throw new AppError(422, "Set their join date first, so the probation has a start.", { code: "PROBATION_NO_JOIN_DATE" });
  // Plan 6 D7: someone with an open exit (SUBMITTED or ACCEPTED) is leaving; their probation is not extended.
  if (await hasOpenHrExit(subjectUserId, tx)) throw hrExitOpen();
  if (payload.endDate <= endDate) throw new AppError(422, "The new end date must be after the current one.", { code: "PROBATION_END_NOT_LATER" });
  if (payload.endDate > addDaysKey(today, HR_PROBATION_EXTEND_MAX_DAYS)) {
    throw new AppError(422, "A probation can be extended by at most a year at a time.", { code: "PROBATION_END_TOO_FAR" });
  }
  return endDate;
}

/** D6: the decision transaction, the subject's User row locked by the engine. */
async function apply(ctx: HrApplyContext<HrProbationExtendPayload>): Promise<void> {
  const { tx, requestId, subjectUserId, checkerId, payload } = ctx;
  // 1. Re-check the rules (the engine ran readBefore a moment ago, under the same locks).
  const from = await currentEnd(tx, subjectUserId, payload);
  // 2. The new end; the "probation ends soon" reminder re-arms for it.
  await tx.user.update({ where: { id: subjectUserId }, data: { probationEndDate: dayStart(payload.endDate), probationReminderFor: null } });
  // 3. Dates and the request id only: the reason is on the request (D4).
  await auditTx(tx, checkerId, "hr.probation_extended", "User", subjectUserId, { from, to: payload.endDate, requestId });
}

/** D11: the outcome notice, after the commit. `before` is the end the approval replaced. */
async function afterApproved(ctx: HrAfterApprovedContext<HrProbationExtendPayload>): Promise<void> {
  const person = await prisma.user.findUnique({ where: { id: ctx.subjectUserId }, select: { id: true, name: true, managerId: true } });
  if (!person || ctx.before === null) return;
  await noticeProbationExtended(person, { from: ctx.before, to: ctx.payload.endDate, reason: null });
}

/** kind PROBATION_EXTEND, module "core", sensitive false; field "probationEndDate", label "Probation end date"; D6 in full. */
export const PROBATION_EXTEND_HANDLER: HrChangeHandler<HrProbationExtendPayload> = {
  kind: "PROBATION_EXTEND",
  module: "core",
  sensitive: false,
  payloadSchema,
  field: () => FIELD,
  fieldLabel: () => FIELD_LABEL,
  // Both ids are the database's canonical ones (the engine's B1).
  mayMake: (actor, subjectUserId) => actor.permissions.includes(permissions.HR_MANAGE) && !sameUserId(actor.id, subjectUserId),
  readBefore: currentEnd,
  after: (payload) => payload.endDate,
  mask: (value) => probationEndMask(value),
  apply,
  // Lazy: never a top-level use of probation.service.ts's exports (the Task 1 import-cycle rule).
  assertAvailable: () => assertProbationOn(),
  afterApproved
};

registerHrChangeHandler(PROBATION_EXTEND_HANDLER);

/** D6: parse, assertProbationOn, then createHrChangeRequest. The engine's view and refusals pass through. */
export async function requestProbationExtension(actor: HrActor, subjectUserId: string, body: unknown): Promise<HrChangeRequestView> {
  // Strict, fixed messages; parsed first (a refusal here says nothing about the person).
  const { endDate, reason } = hrProbationExtensionRequestSchema.parse(body);
  await assertProbationOn();
  return createHrChangeRequest(actor, { kind: "PROBATION_EXTEND", subjectUserId, payload: { endDate }, reason });
}
