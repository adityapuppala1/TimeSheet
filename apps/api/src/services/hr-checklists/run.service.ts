/**
 * WHAT: starting and cancelling checklist runs (spec 3.3; plan 4a Task 3, D3, D4, D5, D6, D7, D10, D11,
 * D12). A run is one person's checklist: a COPY of a template's tasks with their assignees resolved and
 * their due dates counted from the anchor (the join date for ONBOARDING).
 *
 * THE RULES:
 *   - Gates check permission KEYS, never role names: hr:manage with hr:view starts and cancels (403
 *     HR_CHECKLIST_FORBIDDEN), the kind's module must be on (D12, assertHrmsModuleEnabled), and nobody
 *     uses hr:manage on their OWN run (403 HR_CHECKLIST_OWN_RUN): a joiner who is also in HR must not run
 *     their own joining.
 *   - D6: the template must be of a live kind that HR may start (startableByHr) and not archived (409
 *     HR_CHECKLIST_TEMPLATE_ARCHIVED, checked again under the lock). The subject must be an active human
 *     with an anchor (422 HR_CHECKLIST_NO_ANCHOR), no more than the kind's window in the past (422
 *     HR_CHECKLIST_ANCHOR_PAST); a future join date is fine.
 *   - D6/S7: one OPEN run per (kind, subject) is the nullable unique openKey (hrChecklistOpenKey, its
 *     sha256 form past VARCHAR(191)). A second start's insert collides with it: 409
 *     HR_CHECKLIST_RUN_EXISTS. Cancelling (and completing, Task 4) sets it back to null.
 *   - D3: the run copies the template's name and version and every task, so no later template edit,
 *     archive or rename changes a started run.
 *   - D4: assignees are resolved once, at start, by resolveHrChecklistAssignee: EMPLOYEE is the subject;
 *     MANAGER is the subject's manager and every other owner the template's named person, each only when
 *     that is an active human and NOT the subject; else the task goes to the HR queue (assignee null).
 *     Every task starts assigneeSource AUTO.
 *   - Audit rows are hr.checklist_started / hr.checklist_cancelled on entity HrChecklistRun with ids only
 *     ({ runId, templateId, templateVersion } / { runId }): never a name, a title, a date or the cancel
 *     reason (D14: free text may hold personal details; the reason is stored on the run, for HR only).
 *
 * LOCK ORDER (D11: template -> run -> task -> User). A start, in its READ COMMITTED transaction (HR_TX_OPTIONS):
 *   1. the HrChecklistTemplate row LOCK IN SHARE MODE, FIRST, so it copies the template either before an edit
 *      (which takes it FOR UPDATE) or after it, never half of each;
 *   2. the subject's and the actor's User rows LOCK IN SHARE MODE in one statement, ascending by id (the order
 *      lockProfileSubject takes its FOR UPDATE rows in, so a PATCH of one naming the other as manager cannot
 *      deadlock against this start), then the subject's join date, manager and active state read under it: a user PATCH that changed them and has not committed holds that row FOR UPDATE, so the start
 *      waits for it and then sees the new values (the anchor, the window and the active checks are re-run
 *      on this read, and its manager is the one the MANAGER tasks get);
 *   3. plain reads of the named owners, the run and task inserts, and auditTx (its foreign key share-lock on
 *      the actor's User row is already held from step 2).
 * The subject's share lock comes before the new run row. That is safe: every 4a lock on a User row is a
 * share lock, and the one writer that takes a User row FOR UPDATE (the user PATCH) holds no checklist lock
 * (its subject sync runs after its commit, D8). A cancel takes the HrChecklistRun row FOR UPDATE first. No
 * path here takes a User row FOR UPDATE.
 *
 * THE SECOND SUBJECT (plan 4b D10, D13). A run belongs to a user (subjectUserId) OR a pre-joiner (preJoinerId),
 * never both (hrChecklistSubjectOf). HR starts a pre-joiner's joining checklist with POST /checklists
 * { templateId, preJoinerId } (spec 3.6: "a button on the pre-joiner"):
 *   - the pre-joiner must be OFFERED or ACCEPTED (409 HR_PRE_JOINER_CLOSED); the anchor is its plannedJoinDate,
 *     with the same window (422 HR_CHECKLIST_ANCHOR_PAST); there is no own-run rule (the subject is not a user);
 *   - the open key is "<kind>:prejoiner:<id>" (hrChecklistPreJoinerOpenKey): one open joining checklist per
 *     pre-joiner, never colliding with a user's;
 *   - assignees (4a D4 with no subject user): EMPLOYEE tasks go to the HR queue (null; HR does them on the
 *     joiner's behalf), MANAGER tasks to the pre-joiner's manager when that is an active human, named owners
 *     as in 4a.
 * D13 lock order: the pre-joiner row comes FIRST. The route takes it LOCK IN SHARE MODE (lockHrPreJoiner, from
 * the leaf hr-pre-joiners/pre-joiner-lock.ts) before startHrChecklistRunTx, which then takes the template row
 * LOCK IN SHARE MODE and the actor's User row LOCK IN SHARE MODE, and re-reads the pre-joiner under the lock.
 * Conversion (4b Task 6) holds the pre-joiner FOR UPDATE when it calls startHrChecklistRunTx. An edit,
 * accept, withdraw or convert takes the pre-joiner FOR UPDATE first, so a start never runs half before one. Contention (1205/1213, P2028/P2034) is 409 HR_REQUEST_BUSY
 * (isHrLockContention), never a 500; so is a unique collision on anything but the open key.
 *
 * THE THIRD SUBJECT (plan 7 D12). A PAYROLL run belongs to a payroll month (payrollMonth "YYYY-MM"). HR starts one with
 * POST /checklists { templateId, payrollMonth }, which needs hr:payroll (not hr:manage; 403 HR_CHECKLIST_FORBIDDEN) and a
 * PAYROLL template (any other kind, or a PAYROLL template for a person: 422 HR_CHECKLIST_KIND_UNAVAILABLE). The anchor is
 * the month's last day; the month is not in the future and its last day is at most 62 days ago (422
 * HR_CHECKLIST_START_WINDOW). There is no own-run rule and no subject lock: the start share-locks the template, then the
 * actor's User row (none for a system start), as a pre-joiner's does. The open key is "PAYROLL:month:<YYYY-MM>". A system
 * start (the daily payroll worker) stores startedById HR_CHECKLIST_SYSTEM_STARTER and audits with actorType SYSTEM. Cancel
 * on a month run needs hr:payroll too; to anyone else it is the not-found 404.
 *
 * PLAN 8 R4: an OFFBOARDING run never starts for an ERASED person (409 HR_PERSON_ERASED, services/hr-erased.ts): read under the
 * subject's share lock in startHrChecklistRunTx (HR's start and the exit acceptance's ensureExitChecklist alike), and on HR's plain
 * early read before the active check, so the answer says why.
 *
 * Every view a write returns is built inside its transaction, so nothing after the commit can fail the
 * request. After a start COMMITS, the in-app assigned notice goes through runInBackground (D10): never
 * awaited, and nothing it does fails or delays the request. Every refusal is fixed text that never quotes
 * input.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  hrChecklistCancelSchema,
  hrChecklistStartSchema,
  permissions,
  type HrChecklistKind as SharedHrChecklistKind,
  type HrChecklistOwnerRole as SharedHrChecklistOwnerRole,
  type HrChecklistRunView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { canonicalHrActorId, visibleHrSubject } from "../hr-profile/profile.service.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { hrPreJoinerClosed, hrPreJoinerHasChecklist, hrPreJoinerNotFound, lockHrPreJoiner } from "../hr-pre-joiners/pre-joiner-lock.js";
import { isHrPreJoinerActive } from "../hr-pre-joiners/pre-joiner-rules.js";
import { hrChecklistSubjectOpenKey, type HrChecklistSubject } from "./checklist-keys.js";
import { hrChecklistKindSpec, hrChecklistMonthAnchor, isHrChecklistMonthKind, type HrChecklistKindSpec } from "./checklist-kinds.js";
import { noticeHrChecklistAssigned } from "./checklist-notices.js";
import {
  HR_CHECKLIST_ACTIVE_HUMAN_WHERE,
  hrChecklistAnchorTooOld,
  hrChecklistDueDate,
  isHrChecklistActiveHuman,
  resolveHrChecklistAssignee
} from "./checklist-rules.js";
import { withHrChecklistModulesOn } from "./checklist-actions.js";
import { catchUpHrChecklist } from "./checklist-catch-up.js";
import { hrChecklistRunNotFound, hrChecklistRunPower, hrChecklistRunReadable, hrChecklistRunViewOf, hrChecklistToday } from "./run-views.js";
import { hrChecklistTemplateNotFound } from "./template.service.js";
import { assertEmployee } from "../people-visibility.service.js";

/** The audit entity of every hr.checklist_* run row (entityId = the run id). */
export const HR_CHECKLIST_RUN_ENTITY = "HrChecklistRun";
/** The audit entity of every hr.checklist_task_* row (entityId = the task id). Here, not in task.service, so the subject sync
 *  (which task.service calls after a reopen) does not import task.service back. */
export const HR_CHECKLIST_TASK_ENTITY = "HrChecklistTask";
/** Plan 7 D12: HrChecklistRun.startedById of a run the system started (the daily payroll worker). Never a User id (ids are
 *  UUIDs); the audit row of such a start has no actor and actorType SYSTEM. */
export const HR_CHECKLIST_SYSTEM_STARTER = "system";

/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
/** Starting and cancelling need hr:manage AND hr:view (HR acts on a run it can read). */
const managesChecklists = (actor: HrActor) => holds(actor, permissions.HR_MANAGE) && holds(actor, permissions.HR_VIEW);
const ipOf = (ip: string | undefined): AuditProvenance | undefined => (ip ? { ipAddress: ip } : undefined);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const lower = (id: string) => id.toLowerCase();
const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === "P2002";

/**
 * A P2002 on HrChecklistRun.openKey (the one-OPEN-run key), told apart from any other unique collision. Prisma names the
 * columns in meta.target; through the MariaDB driver adapter it names the index (HrChecklistRun_openKey_key) in
 * meta.driverAdapterError.cause.constraint instead. Codes and names only, never the message (it quotes the key's value).
 */
function isOpenKeyCollision(error: unknown): boolean {
  if (!isUniqueViolation(error)) return false;
  const meta = (error as { meta?: { target?: unknown; driverAdapterError?: { cause?: { constraint?: { index?: unknown; fields?: unknown } } } } }).meta;
  const constraint = meta?.driverAdapterError?.cause?.constraint;
  const names = [meta?.target, constraint?.index, constraint?.fields].flat().filter((v): v is string => typeof v === "string");
  return names.some((name) => name === "openKey" || name.includes("_openKey_"));
}

/* ------------------------------------------------------------------ *
 * Errors (fixed texts, stable codes; never a name, a title or an id). Exported for the task actions (Task 4),
 * so a code never answers with two different texts.
 * ------------------------------------------------------------------ */

export const hrChecklistForbidden = () => new AppError(403, "You can't change HR checklists.", { code: "HR_CHECKLIST_FORBIDDEN" });
export const hrChecklistOwnRun = () => new AppError(403, "Someone else in HR must change your own checklist.", { code: "HR_CHECKLIST_OWN_RUN" });
export const hrChecklistRunExists = () => new AppError(409, "This person already has an open joining checklist.", { code: "HR_CHECKLIST_RUN_EXISTS" });
export const hrChecklistRunClosed = () => new AppError(409, "This checklist is finished or cancelled.", { code: "HR_CHECKLIST_RUN_CLOSED" });
export const hrChecklistBusy = () => new AppError(409, "Someone else is changing this checklist. Try again.", { code: "HR_REQUEST_BUSY" });
/** Exported for conversion's early template check (4b D8), so the code keeps one text. */
export const hrChecklistTemplateArchived = () =>
  new AppError(409, "This template is archived. Restore it or choose another.", { code: "HR_CHECKLIST_TEMPLATE_ARCHIVED" });
const templateArchived = hrChecklistTemplateArchived;
const kindUnavailable = () => new AppError(422, "This kind of checklist isn't available yet.", { code: "HR_CHECKLIST_KIND_UNAVAILABLE" });
const noAnchor = () => new AppError(422, "Add this person's join date first.", { code: "HR_CHECKLIST_NO_ANCHOR" });
const anchorPast = () => new AppError(422, "A joining checklist can start up to 30 days after the join date.", { code: "HR_CHECKLIST_ANCHOR_PAST" });
const subjectInactive = () => new AppError(422, "Checklists can only start for an active person.", { code: "HR_CHECKLIST_SUBJECT_INACTIVE" });
const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
const startWindow = () => new AppError(422, "A payroll checklist can start for this month or a recent one.", { code: "HR_CHECKLIST_START_WINDOW" });

/**
 * A checklist write's transaction: READ COMMITTED (HR_TX_OPTIONS); contention is 409 HR_REQUEST_BUSY, a lost open-key race
 * 409 HR_CHECKLIST_RUN_EXISTS, any other unique collision 409 HR_REQUEST_BUSY (a concurrent write won; trying again is safe).
 * Any other error passes through unchanged. Exported for the task actions (Task 4).
 */
export async function hrChecklistTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(fn, HR_TX_OPTIONS);
  } catch (error) {
    if (isHrLockContention(error)) throw hrChecklistBusy();
    if (isOpenKeyCollision(error)) throw hrChecklistRunExists();
    if (isUniqueViolation(error)) throw hrChecklistBusy();
    throw error;
  }
}

/** The actor's canonical id (1b B1) for the rows and the audit. An actor the database does not know may not write. */
async function canonicalWriterId(actor: HrActor): Promise<string> {
  if (!validId(actor.id)) throw hrChecklistForbidden();
  const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!row) throw hrChecklistForbidden();
  return row.id;
}

/* ------------------------------------------------------------------ *
 * Start
 * ------------------------------------------------------------------ */

/** Lower-cased id -> canonical id, for the ids among `ids` that are active humans now (one read). */
async function activeHumans(tx: Prisma.TransactionClient, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await tx.user.findMany({ where: { id: { in: wanted }, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  return new Map(rows.map((u) => [lower(u.id), u.id]));
}

/** HR's start checks (D6), run again on the subject as read under its share lock: active human, an anchor, inside the window. */
async function recheckedAnchor(
  tx: Prisma.TransactionClient,
  spec: HrChecklistKindSpec,
  subject: { id: string; status: string; deletedAt: Date | null; isAgent: boolean; accountType: string },
  today: string
): Promise<string> {
  if (!isHrChecklistActiveHuman(subject)) throw subjectInactive();
  assertEmployee(subject);
  const anchor = await spec.currentAnchor(tx, { subjectUserId: subject.id });
  return checkedAnchor(spec, anchor, today);
}

/** D6: an anchor, no more than the kind's window before today. */
function checkedAnchor(spec: HrChecklistKindSpec, anchor: string | null, today: string): string {
  if (anchor === null) throw noAnchor();
  if (hrChecklistAnchorTooOld(anchor, today, spec.startWindowPastDays)) throw anchorPast();
  return anchor;
}

/** What a start needs about its subject, read under the subject's lock. */
interface StartSubject {
  /** The subject as the run stores it (the canonical id the database gave). */
  subject: HrChecklistSubject;
  /** The id an EMPLOYEE task resolves to and no other task may go to: the subject user, or null for a pre-joiner (4b D10). */
  assigneeId: string | null;
  managerId: string | null;
  anchorDate: string;
}

type StartInput = {
  templateId: string;
  kind: SharedHrChecklistKind;
  anchorDate: string;
  /** The starter's canonical id, or HR_CHECKLIST_SYSTEM_STARTER with `system` (plan 7 D12). */
  actorId: string;
  ip?: string;
  recheck?: { today: string };
  /** Plan 7 D12: a system start (no actor row is locked; the audit row is actorType SYSTEM with this label). */
  system?: { label: string };
} & ({ subject: HrChecklistSubject; subjectUserId?: undefined } | { subjectUserId: string; subject?: undefined });

/** D11: the subject's and the actor's User rows LOCK IN SHARE MODE in one statement, ascending by id, then the subject read under it. */
async function lockedUserSubject(tx: Prisma.TransactionClient, spec: HrChecklistKindSpec, subjectUserId: string, input: StartInput): Promise<StartSubject> {
  // The subject and the actor together, ascending by id: auditTx's foreign key share-locks the actor's row later, and
  // the user PATCH (lockProfileSubject) takes its rows FOR UPDATE in ascending id order, so the same order here
  // closes the subject-then-actor cycle (a PATCH of the subject naming the actor as manager, or the reverse).
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id IN (${subjectUserId}, ${input.actorId}) ORDER BY id LOCK IN SHARE MODE`;
  const subject = await tx.user.findUnique({ where: { id: subjectUserId }, select: { id: true, managerId: true, status: true, deletedAt: true, isAgent: true, accountType: true } });
  if (!subject) throw personNotFound();
  // Plan 8 R4: under the share lock just taken (the erase's apply holds the row FOR UPDATE, so the two serialise).
  if (spec.kind === "OFFBOARDING") await assertHrUserNotErased(tx, subject.id);
  const anchorDate = input.recheck ? await recheckedAnchor(tx, spec, subject, input.recheck.today) : input.anchorDate;
  return { subject: { kind: "user", id: subject.id }, assigneeId: subject.id, managerId: subject.managerId ?? null, anchorDate };
}

/** 4b D13: the caller already holds the pre-joiner row (LOCK IN SHARE MODE for HR's start, FOR UPDATE for conversion). Then the
 *  actor's User row LOCK IN SHARE MODE (auditTx's foreign key), and the pre-joiner re-read: `recheck` runs the start's checks again
 *  (OFFERED or ACCEPTED, else 409 HR_PRE_JOINER_CLOSED; plannedJoinDate inside the window). Never the personal email or the phone. */
async function lockedPreJoinerSubject(tx: Prisma.TransactionClient, spec: HrChecklistKindSpec, preJoinerId: string, input: StartInput): Promise<StartSubject> {
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${input.actorId} LOCK IN SHARE MODE`;
  const preJoiner = await tx.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: { id: true, status: true, managerId: true } });
  if (!preJoiner) throw hrPreJoinerNotFound();
  let anchorDate = input.anchorDate;
  if (input.recheck) {
    if (!isHrPreJoinerActive(preJoiner.status)) throw hrPreJoinerClosed();
    anchorDate = checkedAnchor(spec, await spec.currentAnchor(tx, { subjectUserId: null, preJoinerId: preJoiner.id }), input.recheck.today);
  }
  return { subject: { kind: "preJoiner", id: preJoiner.id }, assigneeId: null, managerId: preJoiner.managerId ?? null, anchorDate };
}

/** Plan 7 D12: a month run's anchor (its last day) and window: not a future month (its first day after today), and the last
 *  day at most the kind's window before today. Else 422 HR_CHECKLIST_START_WINDOW. */
function checkedMonthAnchor(spec: HrChecklistKindSpec, month: string, today: string): string {
  const anchor = hrChecklistMonthAnchor(month);
  if (anchor === null || `${month}-01` > today || hrChecklistAnchorTooOld(anchor, today, spec.startWindowPastDays)) throw startWindow();
  return anchor;
}

/** Plan 7 D12: a month subject. No subject row to lock; the actor's User row LOCK IN SHARE MODE (auditTx's foreign key), none for a
 *  system start. `recheck` runs the window check again. */
async function lockedMonthSubject(tx: Prisma.TransactionClient, spec: HrChecklistKindSpec, month: string, input: StartInput): Promise<StartSubject> {
  if (!input.system) await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${input.actorId} LOCK IN SHARE MODE`;
  const anchorDate = input.recheck ? checkedMonthAnchor(spec, month, input.recheck.today) : input.anchorDate;
  return { subject: { kind: "month", id: month }, assigneeId: null, managerId: null, anchorDate };
}

/** The subject's lock and read, by its kind: a user, a pre-joiner (4b D10) or a month (plan 7 D12). */
function lockedSubject(tx: Prisma.TransactionClient, spec: HrChecklistKindSpec, wanted: HrChecklistSubject, input: StartInput): Promise<StartSubject> {
  switch (wanted.kind) {
    case "user":
      return lockedUserSubject(tx, spec, wanted.id, input);
    case "preJoiner":
      return lockedPreJoinerSubject(tx, spec, wanted.id, input);
    case "month":
      return lockedMonthSubject(tx, spec, wanted.id, input);
  }
}

/**
 * No permission checks: for 4b conversion and 6 exit acceptance (D6). Inside the caller's transaction:
 * template LOCK IN SHARE MODE (archived -> 409 HR_CHECKLIST_TEMPLATE_ARCHIVED "This template is archived. Restore it or choose another."),
 * read tasks, read the subject (a user's joinDate and managerId, or a pre-joiner's plannedJoinDate and managerId) and the owners' active
 * state, insert the run (openKey from hrChecklistOpenKey or hrChecklistPreJoinerOpenKey, which store "sha256:<hex>" when the plain key
 * would overflow VARCHAR(191); P2002 -> 409 HR_CHECKLIST_RUN_EXISTS), copy tasks (assigneeSource AUTO, dueDate = anchor + offsetDays),
 * auditTx hr.checklist_started { runId, templateId, templateVersion }. Returns the run id and the distinct assignee ids for the
 * after-commit notice.
 *
 * `subject` (4b D10) is a user or a pre-joiner; the 4a form `subjectUserId` is still accepted and means { kind: "user" }. A pre-joiner
 * subject REQUIRES the caller to hold the pre-joiner row lock already (D13): it comes before the template's.
 *
 * A template that is missing, of another kind than `input.kind`, or of a kind that is not live is 404 HR_CHECKLIST_TEMPLATE_NOT_FOUND;
 * an unknown user is 404 HR_PERSON_NOT_FOUND, an unknown pre-joiner 404 HR_PRE_JOINER_NOT_FOUND. A user subject's row is read LOCK IN
 * SHARE MODE right after the template's (D11), so an uncommitted change to it is waited for. `ip` (optional) is the audit row's.
 *
 * `recheck` (HR's start passes it): the anchor is the kind's currentAnchor read under that lock, NOT input.anchorDate, and the
 * start's own checks are run again on it: a user subject is an active human (422 HR_CHECKLIST_SUBJECT_INACTIVE), a pre-joiner is
 * OFFERED or ACCEPTED (409 HR_PRE_JOINER_CLOSED), and the anchor exists (422 HR_CHECKLIST_NO_ANCHOR) no more than the kind's window
 * before `today` (422 HR_CHECKLIST_ANCHOR_PAST). Without it (4b's conversion, 6's exit acceptance) the caller's anchorDate is used as given.
 */
export async function startHrChecklistRunTx(tx: Prisma.TransactionClient, input: StartInput): Promise<{ runId: string; assigneeIds: string[] }> {
  const wanted: HrChecklistSubject = input.subject ?? { kind: "user", id: input.subjectUserId };
  // D11: the template row FIRST (after a pre-joiner's, D13), shared: an edit (FOR UPDATE) waits for this start, or this start waits for the edit.
  await tx.$queryRaw`SELECT id FROM \`HrChecklistTemplate\` WHERE id = ${input.templateId} LOCK IN SHARE MODE`;
  const template = await tx.hrChecklistTemplate.findUnique({
    where: { id: input.templateId },
    select: { id: true, kind: true, name: true, version: true, archivedAt: true }
  });
  const spec = template ? hrChecklistKindSpec(template.kind) : null;
  if (!template || !spec || template.kind !== input.kind) throw hrChecklistTemplateNotFound();
  // Plan 7 D12: a month kind takes only a month subject, and a month only a month kind.
  if (isHrChecklistMonthKind(spec) !== (wanted.kind === "month")) throw kindUnavailable();
  if (template.archivedAt !== null) throw templateArchived();
  // D11: then the subject's row, shared, and everything about them read under it.
  const facts = await lockedSubject(tx, spec, wanted, input);
  const { anchorDate, managerId } = facts;
  const all = await tx.hrChecklistTemplateTask.findMany({ where: { templateId: template.id }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });
  // Programme phase 5 D14: a task whose module is off now is left out.
  const tasks = await withHrChecklistModulesOn(all);
  const active = await activeHumans(tx, [managerId, ...tasks.map((t) => t.ownerUserId)]);
  const isActive = (id: string) => active.has(lower(id));

  const runId = randomUUID();
  try {
    await tx.hrChecklistRun.create({
      data: {
        id: runId,
        templateId: template.id,
        templateVersion: template.version,
        templateName: template.name,
        kind: template.kind,
        subjectUserId: facts.subject.kind === "user" ? facts.subject.id : null,
        preJoinerId: facts.subject.kind === "preJoiner" ? facts.subject.id : null,
        payrollMonth: facts.subject.kind === "month" ? facts.subject.id : null,
        anchorDate: new Date(`${anchorDate}T00:00:00Z`),
        status: "OPEN",
        openKey: hrChecklistSubjectOpenKey(input.kind, facts.subject),
        startedById: input.actorId
      },
      select: { id: true }
    });
  } catch (error) {
    if (isOpenKeyCollision(error)) throw hrChecklistRunExists();
    throw error;
  }

  const rows = tasks.map((t, i) => {
    const resolved = resolveHrChecklistAssignee(
      { ownerRole: t.ownerRole as SharedHrChecklistOwnerRole, ownerUserId: t.ownerUserId },
      { id: facts.assigneeId, managerId },
      isActive
    );
    return {
      id: randomUUID(),
      runId,
      title: t.title,
      description: t.description,
      ownerRole: t.ownerRole,
      // The canonical spelling the database gave (the subject's own, or the active owner's).
      assigneeId: resolved === null ? null : (active.get(lower(resolved)) ?? facts.assigneeId),
      assigneeSource: "AUTO" as const,
      offsetDays: t.offsetDays,
      dueDate: new Date(`${hrChecklistDueDate(anchorDate, t.offsetDays)}T00:00:00Z`),
      required: t.required,
      requiresDocumentTypeId: t.requiresDocumentTypeId,
      action: t.action,
      sortOrder: i + 1
    };
  });
  if (rows.length > 0) await tx.hrChecklistTask.createMany({ data: rows });
  await auditTx(
    tx,
    input.system ? undefined : input.actorId,
    "hr.checklist_started",
    HR_CHECKLIST_RUN_ENTITY,
    runId,
    { runId, templateId: template.id, templateVersion: template.version },
    input.system ? { actorType: "SYSTEM", actorLabel: input.system.label } : ipOf(input.ip)
  );
  const assigneeIds = [...new Map(rows.flatMap((r) => (r.assigneeId === null ? [] : [[lower(r.assigneeId), r.assigneeId] as const]))).values()];
  return { runId, assigneeIds };
}

/** The template a start names, read plainly for the early answers (the archived check is repeated under its share lock):
 *  missing or not live -> 404, not startable by HR -> 422 HR_CHECKLIST_KIND_UNAVAILABLE, archived -> 409; then the kind's module on. */
async function startableTemplate(templateId: string): Promise<{ template: { id: string }; spec: HrChecklistKindSpec; moduleOn: boolean }> {
  const template = await prisma.hrChecklistTemplate.findUnique({ where: { id: templateId }, select: { id: true, kind: true, archivedAt: true } });
  const spec = template ? hrChecklistKindSpec(template.kind) : null;
  if (!template || !spec) throw hrChecklistTemplateNotFound();
  if (!spec.startableByHr) throw kindUnavailable();
  if (template.archivedAt !== null) throw templateArchived();
  const status = await assertHrmsModuleEnabled(spec.module);
  return { template, spec, moduleOn: status.enabled[spec.module] };
}

/** The start's transaction, its view built inside it, and the assigned notice after the commit (D10). `lockFirst` takes the
 *  pre-joiner's lock before the template's (4b D13); a user's start takes none. */
async function startAndView(
  actor: HrActor,
  spec: HrChecklistKindSpec,
  moduleOn: boolean,
  today: string,
  input: StartInput,
  lockFirst?: (tx: Prisma.TransactionClient) => Promise<unknown>
): Promise<HrChecklistRunView> {
  const started = await hrChecklistTransaction(async (tx) => {
    await lockFirst?.(tx);
    const { runId, assigneeIds } = await startHrChecklistRunTx(tx, input);
    return { runId, assigneeIds, view: await hrChecklistRunViewOf(tx, actor, runId, moduleOn, today) };
  });
  // Phase 5 D14: what was finished before this start. The view is read again only when something was ticked.
  const subject = input.subject ?? { kind: "user" as const, id: input.subjectUserId };
  const person = subject.kind === "user" ? { userId: subject.id } : { preJoinerId: subject.id };
  const ticked = subject.kind === "month" ? 0 : await catchUpHrChecklist(person);
  // D10: after the commit, never awaited; a lost notice never fails the start.
  runInBackground(noticeHrChecklistAssigned(spec.kind, started.assigneeIds), "hr-checklist-notice");
  return ticked === 0 ? started.view : hrChecklistRunViewOf(prisma, actor, started.runId, moduleOn, today).catch(() => started.view);
}

/** 4b D10: HR starts a pre-joiner's checklist, ONBOARDING only (any other kind: 422 HR_CHECKLIST_KIND_UNAVAILABLE). The pre-joiner exists (404 HR_PRE_JOINER_NOT_FOUND), is OFFERED or ACCEPTED (409
 *  HR_PRE_JOINER_CLOSED), and its plannedJoinDate is inside the window (422 HR_CHECKLIST_ANCHOR_PAST), on a plain read; then the
 *  transaction takes the pre-joiner LOCK IN SHARE MODE FIRST (D13) and startHrChecklistRunTx checks it all again under that lock.
 *  Under the same lock, a DONE joining run is 422 HR_PRE_JOINER_HAS_CHECKLIST (never two per person, D8: conversion re-owns it);
 *  an OPEN one is the open key's 409 HR_CHECKLIST_RUN_EXISTS. */
async function startForPreJoiner(actor: HrActor, templateId: string, preJoinerId: string): Promise<HrChecklistRunView> {
  const { template, spec, moduleOn } = await startableTemplate(templateId);
  // A pre-joiner has only a joining checklist (spec 3.6): any other kind is not available for one.
  if (spec.kind !== "ONBOARDING") throw kindUnavailable();
  // hr:view is part of managesChecklists; without it a pre-joiner is not there for this caller (D4).
  if (!holds(actor, permissions.HR_VIEW) || !validId(preJoinerId)) throw hrPreJoinerNotFound();
  const found = await prisma.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: { id: true, status: true } });
  if (!found) throw hrPreJoinerNotFound();
  if (!isHrPreJoinerActive(found.status)) throw hrPreJoinerClosed();
  const today = hrChecklistToday();
  const anchor = checkedAnchor(spec, await spec.currentAnchor(prisma, { subjectUserId: null, preJoinerId: found.id }), today);
  const actorId = await canonicalWriterId(actor);
  return startAndView(
    actor,
    spec,
    moduleOn,
    today,
    { templateId: template.id, kind: spec.kind, subject: { kind: "preJoiner", id: found.id }, anchorDate: anchor, actorId, ip: actor.ip, recheck: { today } },
    async (tx) => {
      await lockHrPreJoiner(tx, found.id, "share");
      // Never two per person (D8): a DONE joining run waits to move at conversion, so no second one starts. Read under the
      // pre-joiner's lock, the one conversion takes FOR UPDATE, so a start and a conversion never both see "no run".
      const done = await tx.hrChecklistRun.findFirst({ where: { preJoinerId: found.id, kind: "ONBOARDING", status: "DONE" }, select: { id: true } });
      if (done) throw hrPreJoinerHasChecklist();
    }
  );
}

/** Plan 7 D12: an hr:payroll holder starts a PAYROLL template for a month (any other kind: 422 HR_CHECKLIST_KIND_UNAVAILABLE). The
 *  payroll module on; the month inside the window (422 HR_CHECKLIST_START_WINDOW) on a plain check, then again in the transaction. */
async function startForMonth(actor: HrActor, templateId: string, month: string): Promise<HrChecklistRunView> {
  if (!holds(actor, permissions.HR_PAYROLL)) throw hrChecklistForbidden();
  const { template, spec, moduleOn } = await startableTemplate(templateId);
  if (!isHrChecklistMonthKind(spec)) throw kindUnavailable();
  const today = hrChecklistToday();
  const anchor = checkedMonthAnchor(spec, month, today);
  const actorId = await canonicalWriterId(actor);
  return startAndView(actor, spec, moduleOn, today, {
    templateId: template.id,
    kind: spec.kind,
    subject: { kind: "month", id: month },
    anchorDate: anchor,
    actorId,
    ip: actor.ip,
    recheck: { today }
  });
}

/** hr:manage (403 HR_CHECKLIST_FORBIDDEN "You can't change HR checklists."); plan 7: hr:payroll for a month; hrChecklistStartSchema (exactly one of subjectUserId and
 *  preJoinerId, 4b D10); template kind live and startableByHr; module on.
 *  A user subject: via visibleHrSubject, an active human, not the actor (403 HR_CHECKLIST_OWN_RUN); anchor from the kind spec
 *  (null -> 422 HR_CHECKLIST_NO_ANCHOR; hrChecklistAnchorTooOld(anchor, today, startWindowPastDays) -> 422 HR_CHECKLIST_ANCHOR_PAST).
 *  A pre-joiner subject: startForPreJoiner above.
 *  hrSubjectTransaction-style READ COMMITTED tx around startHrChecklistRunTx; after commit runInBackground(noticeHrChecklistAssigned(ids)). */
export async function startHrChecklistRun(actor: HrActor, body: unknown): Promise<HrChecklistRunView> {
  if (!managesChecklists(actor) && !holds(actor, permissions.HR_PAYROLL)) throw hrChecklistForbidden();
  // validate() discards its parse: parse here (strict, fixed messages).
  const input = hrChecklistStartSchema.parse(body);
  if (input.payrollMonth !== undefined) return startForMonth(actor, input.templateId, input.payrollMonth);
  if (!managesChecklists(actor)) throw hrChecklistForbidden();
  if (input.preJoinerId !== undefined) return startForPreJoiner(actor, input.templateId, input.preJoinerId);
  const { template, spec, moduleOn } = await startableTemplate(input.templateId);
  // Plan 7 D12: a month kind's template never starts for a person.
  if (isHrChecklistMonthKind(spec)) throw kindUnavailable();

  const { subject, owner } = await visibleHrSubject(actor, input.subjectUserId);
  if (owner) throw hrChecklistOwnRun();
  // Plain reads for the early answers; startHrChecklistRunTx runs the same checks again under the subject's share lock (recheck).
  const subjectRow = await prisma.user.findUnique({ where: { id: subject.id }, select: { status: true, deletedAt: true, isAgent: true, accountType: true } });
  // Plan 8 R4: an erased person first, so a former employee's refusal says why (checked again under the lock).
  if (subjectRow && spec.kind === "OFFBOARDING") await assertHrUserNotErased(prisma, subject.id);
  if (!subjectRow || !isHrChecklistActiveHuman(subjectRow)) throw subjectInactive();
  assertEmployee(subjectRow);
  const actorId = await canonicalHrActorId(actor, subject, owner);

  const today = hrChecklistToday();
  const anchor = checkedAnchor(spec, await spec.currentAnchor(prisma, { subjectUserId: subject.id }), today);
  return startAndView(actor, spec, moduleOn, today, {
    templateId: template.id,
    kind: spec.kind,
    subjectUserId: subject.id,
    anchorDate: anchor,
    actorId,
    ip: actor.ip,
    recheck: { today }
  });
}

/* ------------------------------------------------------------------ *
 * Cancel
 * ------------------------------------------------------------------ */

/** hr:manage; hrChecklistCancelSchema; module on; not your own run (403 HR_CHECKLIST_OWN_RUN). tx: run FOR UPDATE; not OPEN -> 409 HR_CHECKLIST_RUN_CLOSED;
 *  CANCELLED, cancelledAt, cancelledById, cancelReason, openKey null; auditTx hr.checklist_cancelled { runId } (never the reason). */
export async function cancelHrChecklistRun(actor: HrActor, runId: string, body: unknown): Promise<HrChecklistRunView> {
  if (!managesChecklists(actor) && !holds(actor, permissions.HR_PAYROLL)) throw hrChecklistForbidden();
  const { reason } = hrChecklistCancelSchema.parse(body);
  if (!validId(runId)) throw hrChecklistRunNotFound();
  const found = await prisma.hrChecklistRun.findUnique({ where: { id: runId }, select: { id: true, kind: true, subjectUserId: true, payrollMonth: true } });
  const spec = found ? hrChecklistKindSpec(found.kind) : null;
  if (!found || !spec) throw hrChecklistRunNotFound();
  // Plan 7 D12: a run this caller does not read (a month run without hr:payroll) is not there; one it reads but has no power over is 403.
  if (!hrChecklistRunReadable(actor, spec)) throw hrChecklistRunNotFound();
  if (!hrChecklistRunPower(actor, found)) throw hrChecklistForbidden();
  const status = await assertHrmsModuleEnabled(spec.module);
  if (found.subjectUserId !== null && sameUserId(actor.id, found.subjectUserId)) throw hrChecklistOwnRun();
  const actorId = await canonicalWriterId(actor);
  const today = hrChecklistToday();
  return hrChecklistTransaction(async (tx) => {
    // D11: the run row FIRST.
    await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${found.id} FOR UPDATE`;
    const current = await tx.hrChecklistRun.findUnique({ where: { id: found.id }, select: { status: true } });
    if (!current) throw hrChecklistRunNotFound();
    if (current.status !== "OPEN") throw hrChecklistRunClosed();
    await tx.hrChecklistRun.update({
      where: { id: found.id },
      data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: actorId, cancelReason: reason, openKey: null },
      select: { id: true }
    });
    await auditTx(tx, actorId, "hr.checklist_cancelled", HR_CHECKLIST_RUN_ENTITY, found.id, { runId: found.id }, ipOf(actor.ip));
    return hrChecklistRunViewOf(tx, actor, found.id, status.enabled[spec.module], today);
  });
}
