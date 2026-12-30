/**
 * WHAT: "Convert to employee" (spec 3.6, G5, C6; plan 4b Task 6, D8, D9, D13): a pre-joiner who joins becomes an EMPLOYEE account,
 * EXACTLY ONCE, in one transaction that also moves their documents and joining checklist to it and seeds their HR profile.
 *
 * D8, THE INPUTS: { workEmail, employeeCode?, employeeCodeReason?, joinDate, workPhone?, templateId? } (hrPreJoinerConvertSchema, strict). The account
 * copies name, designation, department, managerId, siteId and employmentType from the pre-joiner, with role EMPLOYEE only (the
 * service is called with allowedRoles ["EMPLOYEE"]: conversion grants no HR data rights, so it needs no users:manage), status
 * ACTIVE, phoneNumber = workPhone (the personal phone is never copied, D2) and joinDate. The refusals, each fixed text that never
 * quotes the email or the employee ID:
 *   - not hr:manage AND hr:view: 403 HR_PRE_JOINER_FORBIDDEN; onboarding off: 403 HRMS_MODULE_OFF; unknown: 404;
 *   - JOINED or WITHDRAWN: 409 HR_PRE_JOINER_CLOSED; OFFERED: 409 HR_PRE_JOINER_NOT_ACCEPTED;
 *   - joinDate more than 30 days from the server's today: 422 HR_PRE_JOINER_JOIN_DATE_RANGE;
 *   - the saved manager no longer an active human: 422 HR_PRE_JOINER_MANAGER_INVALID; the saved site gone: 422 HR_PRE_JOINER_SITE_INVALID;
 *   - a templateId while the pre-joiner already has a joining checklist (OPEN, or DONE: never two per person): 422
 *     HR_PRE_JOINER_HAS_CHECKLIST; a template that is not a live ONBOARDING one: 404, archived: 409 (the 4a refusals);
 *   - prepareUserCreate's refusals, by CODE, never by their text: USER_EMAIL_TAKEN / USER_EMAIL_DELETED -> 409
 *     HR_PRE_JOINER_EMAIL_TAKEN; USER_EMPLOYEE_CODE_TAKEN -> 409 HR_PRE_JOINER_CODE_TAKEN; USER_SEAT_LIMIT -> 402
 *     HR_PRE_JOINER_NO_SEAT; USER_SITE_INVALID -> 422 HR_PRE_JOINER_SITE_INVALID; a manager refusal -> 422
 *     HR_PRE_JOINER_MANAGER_INVALID; the employee ID's and the work phone's CSV rules are checked first (422
 *     HR_PRE_JOINER_CODE_INVALID / HR_PRE_JOINER_PHONE_INVALID), so their texts never reach the caller either.
 *
 * THE EMPLOYEE CODE (programme phase 1 D5). While a number series applies to the employment type, the body leaves employeeCode out
 * and the transaction takes the next code (hr-organisation/number-series.service.ts). Typing one is then an override: 403
 * HR_CODE_OVERRIDE_FORBIDDEN without hr:config, 422 HR_CODE_OVERRIDE_REASON without a reason; it is audited as
 * hr.employee_code_overridden. With no series on, the code is required (422 HR_PRE_JOINER_CODE_INVALID) and a reason is ignored.
 *
 * D9, THE STEPS:
 *   1. Before the transaction, no write: the gates, the parse, an early read with the D8 checks, the template check, and
 *      prepareUserCreate (the seat check reads the control plane HERE: it is never called while a row is locked).
 *   2. One READ COMMITTED transaction (HR_TX_OPTIONS), in the D13 lock order:
 *      a. the pre-joiner row FOR UPDATE (lockHrPreJoiner), re-read. Anything other than the ACCEPTED record the early read saw (the
 *         status, or a field the account copies) is 409 HR_PRE_JOINER_CHANGED: a double click's loser, or a convert that lost to a
 *         withdraw or an edit, reloads. Checked BEFORE the transition table, which would say "closed" for JOINED;
 *      b. the pre-joiner's joining checklist: the OPEN run; else the most recent DONE run (re-owned only); else (none, or only
 *         CANCELLED ones) a run started now (the body's template, else defaultHrJoiningTemplateId) with the pre-joiner as subject and
 *         anchorDate = joinDate (startHrChecklistRunTx: template S, then the actor's User row S); else none. Never two;
 *      c. gap fix D4: the manager's User row LOCK IN SHARE MODE (where the insert's foreign key takes it anyway), then re-read: no
 *         longer an active human is 422 HR_PRE_JOINER_MANAGER_INVALID and nothing is written. The early check ran before the
 *         transaction, so a deactivation committed in between used to slip through; holding the share lock, no deactivation can
 *         commit until this transaction does. Then an automatic code: the number series row FOR UPDATE. Then insertUserTx (strictIndex: an unnamed P2002 is contention, never guessed to be
 *         the employee ID): the User row (its foreign keys share-lock the manager, role and site rows), the held role and user.created;
 *      d. EmployeeProfile with the personal email, when the pre-joiner had one (D2: it moves to the profile);
 *      e. moveHrPreJoinerDocumentsTx: every document row of the pre-joiner, deleted and purged ones too, becomes the user's;
 *      f. moveHrChecklistRunToUserTx (it locks the run FOR UPDATE itself): the run becomes the user's, re-dated to joinDate, and
 *         its unassigned open EMPLOYEE tasks become theirs;
 *      g. the pre-joiner JOINED: joinedAt, userId, convertedById, plannedJoinDate = joinDate, and personalEmail and phone NULL (D2);
 *      h. auditTx hr.pre_joiner_converted { preJoinerId, userId, runId, checklistStarted, documents } (ids and counts only);
 *      i. the result view, built inside the transaction with { hrms, seats: null, today } (no control-plane read under the lock).
 *   3. Contention (1205/1213, P2028/P2034) is 409 HR_REQUEST_BUSY. A P2002 maps by its own index only: User_email_key ->
 *      HR_PRE_JOINER_EMAIL_TAKEN, User_employeeCode_key -> HR_PRE_JOINER_CODE_TAKEN, or HR_REQUEST_BUSY for an automatic code (insertUserTx answers these two as USER_* codes,
 *      mapped the same way), HrChecklistRun_openKey_key -> HR_CHECKLIST_RUN_EXISTS, anything else -> 409 HR_REQUEST_BUSY.
 *   4. After the commit, awaited but never failing the request: finishUserCreate (the seat sync, the workspace index, the
 *      user.invite set-password mail to the WORK address and its audit row). Then runInBackground(noticeHrChecklistAssigned) to the
 *      new assignees (the user for the EMPLOYEE tasks; everyone on a run started now).
 *
 * D13 LOCK ORDER: pre-joiner X -> the User rows of the actor and the manager S, in the order of their ids (lockActor, which also asks the actor again) -> template S (a start) -> the actor's User row S (a start) -> the manager's User row S -> the number
 * series row X (an automatic code; a settings save is the only other path that takes it) -> User insert (foreign-key S on the
 * manager, role and site rows) -> document rows X -> run X (the move) -> task rows X. The user insert comes before the run move;
 * that is safe only because no path holds a run X and then wants a User row FOR UPDATE: keep it that way. Conversion never locks
 * an HrDocumentType row and never takes an existing User row FOR UPDATE.
 *
 * A RARE CYCLE, ACCEPTED: a path that holds a template or a number series and then writes an audit row for the SAME actor (the foreign
 * key share-locks their row) can only wait here for a writer of that row in between. InnoDB detects the cycle and rolls one transaction
 * back with 1213; conversion answers it as 409 HR_REQUEST_BUSY
 * (transactionRefusal), the other paths as their own 409 HR_REQUEST_BUSY, nothing is written, and a retry is safe.
 *
 * PERSONAL DATA (D2): the personal email is read under the lock only to copy it to the profile; it and the phone never reach an
 * audit row, a log line, a notice or an error. Nothing here mails the pre-joiner's personal address: the one mail goes to the
 * work address, after the commit.
 */
import type { Prisma } from "@prisma/client";
import {
  type HrChecklistAction,
  hrPreJoinerConvertSchema,
  permissions,
  type EmploymentTypeKey,
  type HrPreJoinerConvertInput,
  type HrPreJoinerConvertResult,
  type HrPreJoinerStatus as SharedHrPreJoinerStatus
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { isUniqueViolation, uniqueIndexNames } from "../../utils/unique-index.js";
import { auditTx } from "../audit.service.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { hrChecklistKindSpec } from "../hr-checklists/checklist-kinds.js";
import { noticeHrChecklistAssigned } from "../hr-checklists/checklist-notices.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE } from "../hr-checklists/checklist-rules.js";
import { moveHrChecklistRunToUserTx } from "../hr-checklists/pre-joiner-subject.js";
import { hrChecklistRunExists, hrChecklistTemplateArchived, startHrChecklistRunTx } from "../hr-checklists/run.service.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { hrChecklistTemplateNotFound } from "../hr-checklists/template.service.js";
import { moveHrPreJoinerDocumentsTx } from "../hr-documents/document.service.js";
import { tellPositionNotFilled } from "../hr-offers/notices.js";
import { catchUpHrChecklist, hrJoinerPageFacts } from "../hr-checklists/checklist-catch-up.js";
import { hrJoinerProfileTx, moveHrJoiningToUserTx, raiseHrJoiningDetails } from "../hr-joining/conversion.js";
import { fillHrOfferPositionTx } from "../hr-offers/position.js";
import { hrCodesAreAutomatic, takeHrEmployeeCodeTx } from "../hr-organisation/number-series.service.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { lockActor } from "../sign-in-people.js";
import { finishUserCreate, insertUserTx, prepareUserCreate, withEmployeeCode, type PreparedUserCreate } from "../user-create.service.js";
import { cleanProfileFields } from "../user-csv.service.js";
import {
  HR_PRE_JOINER_ENTITY,
  HR_PRE_JOINER_SELECT,
  hrPreJoinerBusy,
  hrPreJoinerChanged,
  hrPreJoinerClosed,
  hrPreJoinerForbidden,
  hrPreJoinerHasChecklist,
  hrPreJoinerManagerInvalid,
  hrPreJoinerNotFound,
  hrPreJoinerSiteInvalid,
  assertHrPreJoinerNotErased,
  lockHrPreJoiner,
  type HrPreJoinerRow
} from "./pre-joiner-lock.js";
import { hrPreJoinerConvertDateAllowed } from "./pre-joiner-rules.js";
import { hrPreJoinerViewOf } from "./pre-joiner-views.js";

/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;
/** The seeded joining template (4a migration). */
const STANDARD_JOINING_CODE = "STANDARD_JOINING";
const KIND = "ONBOARDING" as const;

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const dayDate = (key: string) => new Date(`${key}T00:00:00Z`);
const sameId = (a: string | null, b: string | null) => (a === null || b === null ? a === b : a.toLowerCase() === b.toLowerCase());

/* ------------------------------------------------------------------ *
 * Errors only conversion answers (fixed texts, stable codes; never an email, an employee ID, a name or a date). The shared ones
 * (forbidden, not found, closed, changed, manager, site, busy) live in the leaf pre-joiner-lock.ts.
 * ------------------------------------------------------------------ */

const notAccepted = () => new AppError(409, "Mark the offer as accepted first.", { code: "HR_PRE_JOINER_NOT_ACCEPTED" });
const emailTaken = () => new AppError(409, "This work email already belongs to an account.", { code: "HR_PRE_JOINER_EMAIL_TAKEN" });
const codeTaken = () => new AppError(409, "This employee ID is already used by someone else.", { code: "HR_PRE_JOINER_CODE_TAKEN" });
const codeInvalid = () => new AppError(422, "Enter an employee ID of 1 to 64 characters.", { code: "HR_PRE_JOINER_CODE_INVALID" });
const codeOverrideForbidden = () =>
  new AppError(403, "Employee IDs are given automatically. Only someone who manages HR settings can type one.", { code: "HR_CODE_OVERRIDE_FORBIDDEN" });
const codeOverrideReason = () => new AppError(422, "Type the employee ID and the reason for not using the automatic one.", { code: "HR_CODE_OVERRIDE_REASON" });
const phoneInvalid = () => new AppError(422, "Enter the work phone with its country code, for example +91 98765 43210.", { code: "HR_PRE_JOINER_PHONE_INVALID" });
const joinDateRange = () => new AppError(422, "Choose a join date within 30 days of today.", { code: "HR_PRE_JOINER_JOIN_DATE_RANGE" });
const hasChecklist = hrPreJoinerHasChecklist;
const noSeat = () => new AppError(402, "There's no free seat. Free one, or ask your platform administrator for more.", { code: "HR_PRE_JOINER_NO_SEAT" });

/* ------------------------------------------------------------------ *
 * Before the transaction (D9 step 1): no write
 * ------------------------------------------------------------------ */

/** The early read (no lock): the record the caller converts, never its personal email or phone. Unknown -> 404; JOINED or
 *  WITHDRAWN -> 409 HR_PRE_JOINER_CLOSED; OFFERED -> 409 HR_PRE_JOINER_NOT_ACCEPTED. */
async function acceptedPreJoiner(preJoinerId: string): Promise<HrPreJoinerRow> {
  if (!validId(preJoinerId)) throw hrPreJoinerNotFound();
  const row = await prisma.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: HR_PRE_JOINER_SELECT });
  if (!row) throw hrPreJoinerNotFound();
  // Plan 6 D20 first: an erased candidate is read-only (409 HR_PERSON_ERASED), checked again under the lock.
  assertHrPreJoinerNotErased(row);
  const status = row.status as SharedHrPreJoinerStatus;
  if (status === "JOINED" || status === "WITHDRAWN") throw hrPreJoinerClosed();
  if (status !== "ACCEPTED") throw notAccepted();
  return row;
}

/** The actor's canonical id (1b B1) for the rows and the audit. An actor the database does not know may not write. */
async function canonicalWriterId(actor: HrActor): Promise<string> {
  if (!validId(actor.id)) throw hrPreJoinerForbidden();
  const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!row) throw hrPreJoinerForbidden();
  return row.id;
}

/** D8: the manager and site saved on the pre-joiner, checked again (neither has a foreign key, 1b D6). Canonical ids back. */
async function checkedManagerAndSite(row: HrPreJoinerRow): Promise<{ managerId: string | null; siteId: string | null }> {
  let managerId: string | null = null;
  if (row.managerId !== null) {
    const manager = await prisma.user.findFirst({ where: { id: row.managerId, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
    if (!manager) throw hrPreJoinerManagerInvalid();
    managerId = manager.id;
  }
  let siteId: string | null = null;
  if (row.siteId !== null) {
    const site = await prisma.attendanceSite.findUnique({ where: { id: row.siteId }, select: { id: true } });
    if (!site) throw hrPreJoinerSiteInvalid();
    siteId = site.id;
  }
  return { managerId, siteId };
}

/** The pre-joiner's joining checklist that conversion moves: the OPEN run, else the most recent DONE one, else null. */
async function joiningRunOf(db: Prisma.TransactionClient, preJoinerId: string): Promise<string | null> {
  const runs = await db.hrChecklistRun.findMany({
    where: { preJoinerId, kind: KIND, status: { in: ["OPEN", "DONE"] } },
    select: { id: true, status: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }]
  });
  return (runs.find((r) => r.status === "OPEN") ?? runs[0])?.id ?? null;
}

/** D8: a body templateId must name a live, non-archived ONBOARDING template (404 / 409, the 4a refusals). A plain read: the start
 *  checks archived again under the template's share lock. */
async function assertStartableTemplate(templateId: string): Promise<void> {
  const template = await prisma.hrChecklistTemplate.findUnique({ where: { id: templateId }, select: { kind: true, archivedAt: true } });
  const spec = template ? hrChecklistKindSpec(template.kind) : null;
  if (!template || !spec || template.kind !== KIND || !spec.startableByHr) throw hrChecklistTemplateNotFound();
  if (template.archivedAt !== null) throw hrChecklistTemplateArchived();
}

/** The employee ID's and the work phone's CSV rules (cleanProfileFields), checked here so prepareUserCreate's texts, which can quote
 *  the value, never reach the caller. */
function assertProfileFields(input: HrPreJoinerConvertInput, automaticCode: boolean): void {
  if (!automaticCode && cleanProfileFields({ employeeCode: input.employeeCode }).errors.length > 0) throw codeInvalid();
  if (input.workPhone !== null && cleanProfileFields({ phoneNumber: input.workPhone }).errors.length > 0) throw phoneInvalid();
}

interface CodePlan {
  /** The account gets the next code of its number series, inside the transaction. */
  automatic: boolean;
  /** HR typed a code although codes are automatic: why. null when it is not an override. */
  overrideReason: string | null;
}

/** Programme phase 1 D5: automatic, typed because codes are not automatic, or typed over an automatic one (hr:config, with a reason). */
async function employeeCodePlan(actor: HrActor, row: HrPreJoinerRow, input: HrPreJoinerConvertInput): Promise<CodePlan> {
  if (!(await hrCodesAreAutomatic(prisma, row.employmentType))) {
    if (input.employeeCode === undefined) throw codeInvalid();
    return { automatic: false, overrideReason: null };
  }
  if (input.employeeCode === undefined && input.employeeCodeReason === undefined) return { automatic: true, overrideReason: null };
  if (!holds(actor, permissions.HR_CONFIG)) throw codeOverrideForbidden();
  if (input.employeeCode === undefined || input.employeeCodeReason === undefined) throw codeOverrideReason();
  return { automatic: false, overrideReason: input.employeeCodeReason };
}

/** prepareUserCreate's refusal as conversion's own fixed text (D8): mapped by CODE, never relayed when it could quote input. */
function conversionRefusal(error: unknown): unknown {
  if (!(error instanceof AppError)) return error;
  switch (error.code) {
    case "USER_EMAIL_TAKEN":
    case "USER_EMAIL_DELETED":
      return emailTaken();
    case "USER_EMPLOYEE_CODE_TAKEN":
      return codeTaken();
    case "USER_SEAT_LIMIT":
      return noSeat();
    case "USER_SITE_INVALID":
      return hrPreJoinerSiteInvalid();
    case "USER_JOIN_DATE_INVALID":
      return joinDateRange();
    case undefined:
      // The uncoded 422s are the manager rule (assertValidManager) and the CSV profile fields, which assertProfileFields already
      // passed; so an uncoded 422 here is the manager, deactivated after the early check.
      return error.statusCode === 422 ? hrPreJoinerManagerInvalid() : error;
    default:
      return error;
  }
}

/** The account (D8): the pre-joiner's own fields, the inputs, role EMPLOYEE only, credential "set-password-link" (D7, no password). */
async function preparedAccount(actor: HrActor, row: HrPreJoinerRow, input: HrPreJoinerConvertInput, ids: { managerId: string | null; siteId: string | null }) {
  try {
    return await prepareUserCreate(
      { id: actor.id, role: actor.role },
      {
        name: row.name,
        email: input.workEmail,
        role: "EMPLOYEE",
        managerId: ids.managerId,
        designation: row.designation,
        department: row.department,
        employeeCode: input.employeeCode,
        phoneNumber: input.workPhone,
        joinDate: input.joinDate,
        siteId: ids.siteId,
        employmentType: row.employmentType as EmploymentTypeKey | null
      },
      { allowedRoles: ["EMPLOYEE"], credential: "set-password-link" }
    );
  } catch (error) {
    throw conversionRefusal(error);
  }
}

/* ------------------------------------------------------------------ *
 * The transaction (D9 step 2)
 * ------------------------------------------------------------------ */

interface ConvertPlan {
  actor: HrActor;
  actorId: string;
  /** The canonical manager id the account will carry (checkedManagerAndSite), or null. */
  managerId: string | null;
  early: HrPreJoinerRow;
  input: HrPreJoinerConvertInput;
  prepared: PreparedUserCreate;
  employeeCode: CodePlan;
  hrms: Awaited<ReturnType<typeof assertHrmsModuleEnabled>>;
  today: string;
}

/** The fields the account copies, plus the status: under the lock they must be what the early read saw, or the caller converts a
 *  record it did not see (409 HR_PRE_JOINER_CHANGED). The status is checked FIRST, before any transition table. */
function assertUnchanged(current: HrPreJoinerRow, early: HrPreJoinerRow): void {
  if (current.status !== "ACCEPTED") throw hrPreJoinerChanged();
  const same =
    current.name === early.name &&
    current.designation === early.designation &&
    current.department === early.department &&
    current.employmentType === early.employmentType &&
    sameId(current.managerId, early.managerId) &&
    sameId(current.siteId, early.siteId);
  if (!same) throw hrPreJoinerChanged();
}

/** Step c, gap fix D4 (the 4b T6 NIT3 residual): the manager re-checked under a SHARE lock on their row, taken where the account's insert
 *  takes it through its foreign key (so the D13 order is unchanged). A plain read after the lock sees the latest commit (READ COMMITTED),
 *  and no deactivation can commit until this transaction ends. Never FOR UPDATE: conversion takes no existing User row exclusively. */
async function assertManagerStillActive(tx: Prisma.TransactionClient, managerId: string | null): Promise<void> {
  if (managerId === null) return;
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${managerId} LOCK IN SHARE MODE`;
  const manager = await tx.user.findFirst({ where: { id: managerId, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  if (!manager) throw hrPreJoinerManagerInvalid();
}

/** Step b: the run to move, starting one when there is none (D8). Holds the pre-joiner FOR UPDATE, so no start can race it. */
async function joiningRunTx(tx: Prisma.TransactionClient, plan: ConvertPlan): Promise<{ runId: string | null; started: boolean; assigneeIds: string[] }> {
  const existing = await joiningRunOf(tx, plan.early.id);
  if (existing !== null) {
    if (plan.input.templateId !== undefined) throw hasChecklist();
    return { runId: existing, started: false, assigneeIds: [] };
  }
  const templateId = plan.input.templateId ?? (await defaultHrJoiningTemplateId(tx));
  if (templateId === null) return { runId: null, started: false, assigneeIds: [] };
  const { runId, assigneeIds } = await startHrChecklistRunTx(tx, {
    templateId,
    kind: KIND,
    subject: { kind: "preJoiner", id: plan.early.id },
    anchorDate: plan.input.joinDate,
    actorId: plan.actorId,
    ip: plan.actor.ip
  });
  return { runId, started: true, assigneeIds };
}

/** Steps a-i. Returns the result (without the mail) and the ids the assigned notice goes to. */
async function convertTx(tx: Prisma.TransactionClient, plan: ConvertPlan) {
  const { early, input, actorId } = plan;
  const current = await lockHrPreJoiner(tx, early.id, "update");
  assertHrPreJoinerNotErased(current);
  assertUnchanged(current, early);
  // Before anything else takes one of these rows, and both in the order of their ids.
  await lockActor(tx, { id: actorId, role: plan.actor.role }, [], plan.managerId === null ? [] : [plan.managerId]);
  const personal = await tx.hrPreJoiner.findUnique({ where: { id: current.id }, select: { personalEmail: true } });

  const run = await joiningRunTx(tx, plan);
  await assertManagerStillActive(tx, plan.managerId);
  // The number series is locked last, just before the insert, so conversions wait on each other as briefly as possible.
  const prepared = plan.employeeCode.automatic
    ? withEmployeeCode(plan.prepared, await takeHrEmployeeCodeTx(tx, { employmentType: early.employmentType, department: early.department, joinDate: input.joinDate }))
    : plan.prepared;
  const user = await insertUserTx(tx, prepared, { id: actorId, role: plan.actor.role }, { strictIndex: true });
  // Programme phase 5 D11: with what they gave on the joining page that nobody has to approve.
  const given = await hrJoinerProfileTx(tx, current.id);
  if (personal?.personalEmail || Object.keys(given).length > 0) {
    await tx.employeeProfile.create({ data: { userId: user.id, personalEmail: personal?.personalEmail ?? null, ...given, updatedById: actorId }, select: { userId: true } });
  }
  const documents = await moveHrPreJoinerDocumentsTx(tx, current.id, user.id);
  const detailsDue = await moveHrJoiningToUserTx(tx, current.id, user.id);
  const moved = run.runId === null ? { assigneeIds: [] } : await moveHrChecklistRunToUserTx(tx, run.runId, current.id, user.id, input.joinDate, actorId);

  await tx.hrPreJoiner.update({
    where: { id: current.id },
    data: {
      status: "JOINED",
      joinedAt: new Date(),
      userId: user.id,
      convertedById: actorId,
      updatedById: actorId,
      plannedJoinDate: dayDate(input.joinDate),
      employeeCodeReason: plan.employeeCode.overrideReason,
      // D2: the personal email now lives on the profile; the personal phone is never kept.
      personalEmail: null,
      phone: null
    },
    select: { id: true }
  });
  // Hiring phase 4 D27: the position of the offer that brought them, if it is still free. Never a reason to refuse the conversion.
  const provenance = plan.actor.ip ? { ipAddress: plan.actor.ip } : undefined;
  const positionNotFilled = await fillHrOfferPositionTx(tx, current.id, user.id, actorId, provenance);
  await auditTx(
    tx,
    actorId,
    "hr.pre_joiner_converted",
    HR_PRE_JOINER_ENTITY,
    current.id,
    { preJoinerId: current.id, userId: user.id, runId: run.runId, checklistStarted: run.started, documents },
    plan.actor.ip ? { ipAddress: plan.actor.ip } : undefined
  );
  // Never the code or the reason: the reason is on the pre-joiner row.
  if (plan.employeeCode.overrideReason !== null) {
    await auditTx(tx, actorId, "hr.employee_code_overridden", HR_PRE_JOINER_ENTITY, current.id, { preJoinerId: current.id, userId: user.id }, plan.actor.ip ? { ipAddress: plan.actor.ip } : undefined);
  }
  const view = await hrPreJoinerViewOf(tx, plan.actor, current.id, { hrms: plan.hrms, seats: null, today: plan.today });
  return {
    user,
    result: { preJoiner: view, userId: user.id, checklistRunId: run.runId, checklistStarted: run.started, documentsMoved: documents },
    assigneeIds: [...run.assigneeIds, ...moved.assigneeIds],
    positionNotFilled,
    detailsDue
  };
}

const CODE_INDEX = ["User_employeeCode_key", "employeeCode"];

/** D9 step 3: what a failed transaction answers. HR did not type an automatic code, so one taken in the last moment is "busy": a
 *  retry gives the next one. */
function transactionRefusal(error: unknown, automaticCode: boolean): unknown {
  if (isHrLockContention(error)) return hrPreJoinerBusy();
  if (automaticCode && (error as { code?: unknown } | null)?.code === "USER_EMPLOYEE_CODE_TAKEN") return hrPreJoinerBusy();
  if (isUniqueViolation(error)) {
    const names = uniqueIndexNames(error);
    if (names.some((n) => n === "User_email_key" || n === "email")) return emailTaken();
    if (names.some((n) => CODE_INDEX.includes(n))) return automaticCode ? hrPreJoinerBusy() : codeTaken();
    if (names.some((n) => n === "HrChecklistRun_openKey_key" || n === "openKey")) return hrChecklistRunExists();
    return hrPreJoinerBusy();
  }
  // A 4a cancel of the chosen run can commit before this transaction locks it (the run lock comes after the user insert): the
  // record changed under HR, so answer the D8 code; the retry starts a fresh run (Task 6 review NIT 1).
  if ((error as { code?: unknown } | null)?.code === "HR_CHECKLIST_RUN_CLOSED") return hrPreJoinerChanged();
  return conversionRefusal(error);
}

/* ------------------------------------------------------------------ *
 * The entry points
 * ------------------------------------------------------------------ */

/** D8: the template auto-start uses when the body names none: STANDARD_JOINING if not archived, else the first non-archived ONBOARDING
 *  template by name, else null. A plain read; the start re-checks archived under the template's share lock. */
export async function defaultHrJoiningTemplateId(db: Prisma.TransactionClient): Promise<string | null> {
  const standard = await db.hrChecklistTemplate.findFirst({ where: { code: STANDARD_JOINING_CODE, kind: KIND, archivedAt: null }, select: { id: true } });
  if (standard) return standard.id;
  const next = await db.hrChecklistTemplate.findFirst({ where: { kind: KIND, archivedAt: null }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true } });
  return next?.id ?? null;
}

/** D8, D9 (see the header). Gates -> parse -> early read and D8 checks -> template check -> prepareUserCreate (codes mapped) -> the D9
 *  transaction -> after the commit: finishUserCreate, then runInBackground(noticeHrChecklistAssigned("ONBOARDING", assignees)). */
export async function convertHrPreJoiner(actor: HrActor, preJoinerId: string, body: unknown): Promise<HrPreJoinerConvertResult> {
  if (!(holds(actor, permissions.HR_MANAGE) && holds(actor, permissions.HR_VIEW))) throw hrPreJoinerForbidden();
  // validate() discards its parse: parse here (strict, fixed messages).
  const input = hrPreJoinerConvertSchema.parse(body);
  const hrms = await assertHrmsModuleEnabled("onboarding");
  const early = await acceptedPreJoiner(preJoinerId);
  const actorId = await canonicalWriterId(actor);
  const today = hrChecklistToday();
  if (!hrPreJoinerConvertDateAllowed(input.joinDate, today)) throw joinDateRange();
  const ids = await checkedManagerAndSite(early);
  if (input.templateId !== undefined) {
    if ((await joiningRunOf(prisma, early.id)) !== null) throw hasChecklist();
    await assertStartableTemplate(input.templateId);
  }
  const employeeCode = await employeeCodePlan(actor, early, input);
  assertProfileFields(input, employeeCode.automatic);
  const prepared = await preparedAccount({ ...actor, id: actorId }, early, input, ids);

  // Phase 5 D14: what the joining page shows as done, read before the conversion moves or removes it.
  const onPage = await hrJoinerPageFacts(early.id);

  let done: Awaited<ReturnType<typeof convertTx>>;
  try {
    done = await prisma.$transaction((tx) => convertTx(tx, { actor, actorId, managerId: ids.managerId, early, input, prepared, employeeCode, hrms, today }), HR_TX_OPTIONS);
  } catch (error) {
    throw transactionRefusal(error, employeeCode.automatic);
  }
  return afterCommit(prepared, done, actorId, onPage);
}

/** D9 step 4: the account exists from here on, so nothing may fail the request. */
async function afterCommit(prepared: PreparedUserCreate, done: Awaited<ReturnType<typeof convertTx>>, actorId: string, onPage: readonly HrChecklistAction[]): Promise<HrPreJoinerConvertResult> {
  let sent = false;
  try {
    sent = (await finishUserCreate(prepared, done.user, actorId)).welcomeEmail.sent;
  } catch (error) {
    // finishUserCreate never throws; this is the belt to its braces. The user id and a code only (D2).
    console.error(`[hr-pre-joiner-convert] finish for user ${done.user.id} failed: ${errorCodeOf(error)}`);
  }
  // Never throws. Awaited, so the checklist HR opens next is up to date.
  if (done.result.checklistRunId !== null) await catchUpHrChecklist({ userId: done.user.id }, onPage);
  if (done.assigneeIds.length > 0) runInBackground(noticeHrChecklistAssigned(KIND, done.assigneeIds), "hr-checklist-notice");
  // The sealed details need a second person: one request, raised again by the worker when it cannot be made now.
  if (done.detailsDue) runInBackground(raiseHrJoiningDetails(done.result.preJoiner.id), "hr-joining");
  if (done.positionNotFilled) runInBackground(tellPositionNotFilled(done.positionNotFilled), "hr-offers");
  return { ...done.result, inviteEmail: { sent } };
}
