/**
 * WHAT: the route-side front of a PROFILE_SENSITIVE request (plan 2 Task 5; D3, D4, D8): the subject
 * asking about their own record (POST /api/hr/profile/me/requests) or HR asking about someone else's
 * (POST /api/hr/people/:userId/profile/requests). It gives the friendly refusals first, then hands
 * the change to the maker-checker engine (createHrChangeRequest), whose PROFILE_SENSITIVE handler
 * re-checks what matters under the subject's row lock (the bank cooling in readBefore and apply; the
 * date of birth in apply). Nothing here is the authority; everything here is the clear message.
 *
 * Order of refusals: 422 (the body, strict, fixed messages that never quote an input: a 12-digit
 * Aadhaar gets HR_AADHAAR_FULL_MESSAGE), 403 HRMS_* (writes need core on, 1b D9), 404
 * HR_PERSON_NOT_FOUND (not the owner and no hr:view, or no such person: one answer), 403 HR_NOT_MAKER
 * (hr:view without hr:manage), 409 HR_BANK_COOLING, 422 HR_DOB_FUTURE, 422 HR_SAME_VALUE (owner only), then the
 * engine's own (HR_NO_CHECKER, HR_KEYS_MISSING, HR_REQUEST_PENDING, ...).
 *
 * HR_SAME_VALUE IS ONLY EVER TOLD TO THE OWNER. To anyone else it is an equality oracle over a masked
 * field: a date of birth's mask shows MM-DD, so "is it 1990-05-14?" finds the year in about a hundred
 * tries, and an Aadhaar last 4 (masked XXXX34) in about a hundred too. That holds even for a holder of
 * hr:sensitive:view: a reveal is rate-limited and audited, a guess here would be neither (with a
 * request already pending, a wrong guess would get 409 HR_REQUEST_PENDING and the right one 422).
 * For every non-owner the stored value is not read here at all: the request goes ahead like any other
 * (masked before and after, audited, the subject notified), the engine has no value-dependent refusal,
 * and the checker decides.
 *
 * The answer is the subject-shaped view (HrSubjectChangeView): masked values, never the reason and
 * never the checker's flag (that is for hr:approve holders, in the approvals inbox only).
 */
import { z } from "zod";
import {
  hrProfileSensitiveFields,
  hrSensitiveChangeSchema,
  permissions,
  type HrChangeRequestView,
  type HrSensitiveChange,
  type HrSubjectChangeView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { createHrChangeRequest } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { assertBankCoolingOver } from "./email-swap.js";
import { sensitiveDisplay } from "./profile-fields.js";
import { assertDateOfBirthNotInFuture, readSensitiveDisplay } from "./profile.service.js";

/** User.id is VARCHAR(191): a longer "id" names nobody. */
const USER_ID_MAX = 191;
/** The engine's own bounds (hr-change.service.ts REASON_MIN/REASON_MAX), as a fixed message. */
const REASON_MIN = 3;
const REASON_MAX = 500;
const REASON_MESSAGE = `Give a reason of ${REASON_MIN} to ${REASON_MAX} characters.`;

const requestBody = z.strictObject({
  field: z.enum(hrProfileSensitiveFields, "Choose a field to change."),
  // Judged below by the field's own schema (hrSensitiveChangeSchema), with its fixed messages.
  value: z.unknown(),
  reason: z.string(REASON_MESSAGE).trim().min(REASON_MIN, REASON_MESSAGE).max(REASON_MAX, REASON_MESSAGE)
});

export interface HrProfileRequestBody {
  field: HrSensitiveChange["field"];
  value: HrSensitiveChange["value"];
  reason: string;
}

/**
 * The request body, strictly: { field, value, reason } and nothing else, the value normalised by the
 * field's own rule. Throws a ZodError (422) whose issue messages are fixed and never quote an input.
 * The controller parses with it (validate() discards its parse) and the service parses again.
 */
export function parseHrProfileRequest(body: unknown): HrProfileRequestBody {
  const { field, value, reason } = requestBody.parse(body);
  const change = hrSensitiveChangeSchema.parse({ field, value });
  return { field: change.field, value: change.value, reason };
}

const notFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });

/** The subject as the database has them (canonical id, 1b B1), and whether the actor is them. */
async function requestSubject(actor: HrActor, subjectUserId: unknown): Promise<{ id: string; owner: boolean }> {
  if (typeof subjectUserId !== "string" || subjectUserId === "" || subjectUserId.length > USER_ID_MAX) throw notFound();
  const subject = await prisma.user.findFirst({ where: { id: subjectUserId, isAgent: false, deletedAt: null }, select: { id: true } });
  if (!subject) throw notFound();
  const owner = sameUserId(actor.id, subject.id);
  if (!owner && !actor.permissions.includes(permissions.HR_VIEW)) throw notFound();
  if (!owner && !actor.permissions.includes(permissions.HR_MANAGE)) {
    throw new AppError(403, "You can't ask for this HR change.", { code: "HR_NOT_MAKER" });
  }
  return { id: subject.id, owner };
}

/** The engine's view, as the maker (who is the caller) sees it on a profile page. */
function toSubjectView(view: HrChangeRequestView): HrSubjectChangeView {
  return {
    id: view.id,
    status: view.status,
    field: view.field,
    fieldLabel: view.fieldLabel,
    beforeMasked: view.beforeMasked,
    afterMasked: view.afterMasked,
    makerName: view.maker.name,
    madeByMe: true,
    decisionNote: view.decisionNote,
    createdAt: view.createdAt,
    decidedAt: view.decidedAt,
    expiresAt: view.expiresAt,
    canCancel: view.canCancel
  };
}

/** Parse { field, value, reason } strictly; core enabled; the subject (owner, or hr:manage); bank:
 *  assertBankCoolingOver; date of birth: not in the future; 422 HR_SAME_VALUE "That is already the
 *  current value." when the caller is the owner and sensitiveDisplay equals the current display;
 *  then createHrChangeRequest({ kind: "PROFILE_SENSITIVE", ... }), mapped to the subject view. */
export async function requestHrProfileChange(actor: HrActor, subjectUserId: string, body: unknown): Promise<HrSubjectChangeView> {
  // validate() discards its parse (and the controller's parse is a first line): parse again here.
  const { field, value, reason } = parseHrProfileRequest(body);
  const change = { field, value } as HrSensitiveChange;
  await assertHrmsModuleEnabled("core");
  const subject = await requestSubject(actor, subjectUserId);

  // D8: the friendly answer; the handler's readBefore and apply are the authority, under the lock.
  if (change.field === "bank") await assertBankCoolingOver(prisma, subject.id, new Date());
  if (change.field === "dateOfBirth") assertDateOfBirthNotInFuture(change.value);

  // The owner only (see the header: no equality oracle, not even for hr:sensitive:view).
  if (subject.owner) {
    const current = await readSensitiveDisplay(prisma, subject.id, change.field);
    if (current !== null && current === sensitiveDisplay(change)) {
      throw new AppError(422, "That is already the current value.", { code: "HR_SAME_VALUE" });
    }
  }

  const view = await createHrChangeRequest(actor, { kind: "PROFILE_SENSITIVE", subjectUserId: subject.id, payload: change, reason });
  return toSubjectView(view);
}
