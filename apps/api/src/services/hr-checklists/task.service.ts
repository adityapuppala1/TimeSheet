/**
 * WHAT: the checklist task actions (spec 3.3; plan 4a Task 4, D5, D7, D9, D11, D12, D14): done, blocked,
 * unblocked/reopened, skipped, and HR's edit (a new owner and/or a new due date), plus the run's automatic
 * completion when its last open task closes and its reopening when a task of a finished run is reopened.
 *
 * THE RULES:
 *   - D5, permission KEYS only: the ASSIGNEE (an active human, matched with sameUserId on the canonical id)
 *     completes, blocks and unblocks their own task; an hr:manage holder (with hr:view: HR acts on what it can
 *     read, as start and cancel require) does that on any task, and alone
 *     skips, reopens a DONE or SKIPPED task, and edits. Anyone else gets the SAME 404
 *     HR_CHECKLIST_TASK_NOT_FOUND as an unknown id (no existence oracle). No hr:manage power on your OWN run
 *     (403 HR_CHECKLIST_OWN_RUN), but completing a task assigned to you there stays allowed.
 *   - D7 transitions: Done TODO|BLOCKED -> DONE; Block TODO -> BLOCKED (a note); Unblock BLOCKED -> TODO;
 *     Skip TODO|BLOCKED -> SKIPPED (a note); Reopen DONE|SKIPPED -> TODO. A REPEAT of an action that already
 *     happened (a double click, a retry) is a success: the current view, and nothing written, so no second
 *     audit row. Any other move from the current status is 409 HR_CHECKLIST_TASK_CHANGED.
 *   - D7 run state: a CANCELLED run takes nothing; a DONE run takes only a reopen (anything else, repeats
 *     aside, is 409 HR_CHECKLIST_RUN_CLOSED). When every task of the run is DONE or SKIPPED, the same
 *     transaction sets the run DONE, completedAt, openKey null and audits hr.checklist_completed, exactly
 *     once (the run row lock serialises the last two closings, and only an OPEN run completes). Reopening a
 *     task of a DONE run sets the run OPEN again with its openKey restored; a collision there means the
 *     person has a newer open run: 409 HR_CHECKLIST_RUN_EXISTS, and nothing is written.
 *   - D9: a task that needs a document can be done only once that document is verified (or not required),
 *     while documents is switched on (409 HR_CHECKLIST_DOCUMENT_MISSING). The gate reads what this actor's
 *     own task view says: a type that became MEDICAL after the template was saved is no requirement to
 *     anyone without hr:documents:sensitive, so the refusal can never reveal that a health document exists.
 *   - D12: every action needs the kind's module switched on (assertHrmsModuleEnabled).
 *   - D14: notes are free text (personal details possible): stored on the task, NEVER in an audit row, a log
 *     line or a notice. Every audit row carries ids (and the fixed reason "manual") only: never a title, a
 *     name, a date or a note. Every refusal is fixed text that never quotes input.
 *
 * LOCK ORDER (D11: template -> run -> task -> User). Each action's READ COMMITTED transaction takes the
 * HrChecklistRun row FOR UPDATE FIRST, then re-reads the run and the task under it (every writer of a task's
 * status, assignee or due date holds that lock: these actions, cancel and the subject sync). User rows are
 * only read plainly (the new assignee's state) and share-locked last by auditTx's foreign key. No User row is
 * ever taken FOR UPDATE. Contention is 409 HR_REQUEST_BUSY (hrChecklistTransaction), never a 500.
 *
 * The view each action returns is built inside its transaction. After an edit that gave the task a new
 * owner COMMITS, the in-app assigned notice goes to that person through runInBackground (D10).
 *
 * A PRE-JOINER'S RUN (plan 4b D10) takes the same actions with two differences that follow from having no
 * subject user: there is no own-run rule, and its EMPLOYEE tasks cannot be given to anyone (any assigneeId,
 * null included, is 422 HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK): they sit in the HR queue and HR completes or
 * skips them with hr:manage until conversion gives them to the new account. Its D9 document state is read
 * from the pre-joiner's documents. A closed task of a WITHDRAWN or JOINED pre-joiner's run is never reopened
 * (409 HR_PRE_JOINER_CLOSED, a plain read of the pre-joiner under the run lock). Reopening a task of its DONE run restores the pre-joiner open key, and the
 * post-commit resync is the pre-joiner sync (syncHrPreJoinerChecklistSafely). No action locks the pre-joiner
 * row: the D13 order (pre-joiner -> run) is never reversed.
 *
 * A MONTH'S RUN (plan 7 D12, a PAYROLL run): HR's power over it is hr:payroll, not hr:manage (hrChecklistRunPower), so an
 * hr:manage holder without hr:payroll gets the not-found 404 unless the task is theirs. Reopening a task of its DONE run
 * restores the month open key ("PAYROLL:month:<YYYY-MM>"); there is nothing to resync (its anchor is fixed).
 */
import type { Prisma } from "@prisma/client";
import {
  hrChecklistDoneSchema,
  hrChecklistNoteSchema,
  hrChecklistTaskEditSchema,
  type HrChecklistKind as SharedHrChecklistKind,
  type HrChecklistRunStatus as SharedHrChecklistRunStatus,
  type HrChecklistTaskStatus as SharedHrChecklistTaskStatus,
  type HrChecklistTaskView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import type { HrActor } from "../hr-change/registry.js";
import { hrPreJoinerClosed } from "../hr-pre-joiners/pre-joiner-lock.js";
import { isHrPreJoinerActive } from "../hr-pre-joiners/pre-joiner-rules.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { hrChecklistSubjectOpenKey, type HrChecklistSubject } from "./checklist-keys.js";
import { hrChecklistKindSpec } from "./checklist-kinds.js";
import { noticeHrChecklistAssigned } from "./checklist-notices.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE, hrChecklistOffsetFor, hrChecklistRunComplete, isHrChecklistActiveHuman } from "./checklist-rules.js";
import { HR_CHECKLIST_RUN_ENTITY, HR_CHECKLIST_TASK_ENTITY, hrChecklistOwnRun, hrChecklistRunClosed, hrChecklistTransaction } from "./run.service.js";
import { syncHrChecklistSubjectSafely, syncHrPreJoinerChecklistSafely } from "./checklist-sync.js";
import { HR_CHECKLIST_TASK_SELECT, hrChecklistRunPower, hrChecklistTaskView, hrChecklistToday, loadHrChecklistLookups, type TaskRow } from "./run-views.js";

/** The audit entity of every hr.checklist_task_* row (entityId = the task id); defined in run.service.ts. */
export { HR_CHECKLIST_TASK_ENTITY };

/** What every action answers: the task as it is now, and its run's status (so the web knows the run closed or reopened). */
export interface HrChecklistTaskResult {
  task: HrChecklistTaskView;
  runStatus: SharedHrChecklistRunStatus;
}

/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;
/** A hand-set due date stays within a year of the anchor, both ends inclusive ("Choose a date within a year of the join date."). */
const MANUAL_OFFSET_MIN = -365;
const MANUAL_OFFSET_MAX = 365;

const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const ipOf = (ip: string | undefined): AuditProvenance | undefined => (ip ? { ipAddress: ip } : undefined);
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const sameOrNone = (a: string | null, b: string | null) => (a === null || b === null ? a === b : sameUserId(a, b));

/* ------------------------------------------------------------------ *
 * Errors (fixed texts, stable codes; never a name, a title, a date or an id)
 * ------------------------------------------------------------------ */

/** 404 HR_CHECKLIST_TASK_NOT_FOUND. Exported for the routes: a malformed :taskId gets this same answer (no existence oracle). */
export const hrChecklistTaskNotFound = () => new AppError(404, "Checklist task not found.", { code: "HR_CHECKLIST_TASK_NOT_FOUND" });
const taskNotFound = hrChecklistTaskNotFound;
const taskChanged = () => new AppError(409, "This task changed. Reload and try again.", { code: "HR_CHECKLIST_TASK_CHANGED" });
const documentMissing = () => new AppError(409, "This task needs the document on file and checked by HR first.", { code: "HR_CHECKLIST_DOCUMENT_MISSING" });
const assigneeInvalid = () => new AppError(422, "Choose an active person.", { code: "HR_CHECKLIST_ASSIGNEE_INVALID" });
const assigneeSubject = () => new AppError(422, "Only the person's own tasks can be given to them.", { code: "HR_CHECKLIST_ASSIGNEE_SUBJECT" });
const employeeTask = () => new AppError(422, "This task is for the new joiner and can't be given to someone else.", { code: "HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK" });
const dueOutOfRange = () => new AppError(422, "Choose a date within a year of the join date.", { code: "HR_CHECKLIST_DUE_DATE_RANGE" });

/* ------------------------------------------------------------------ *
 * Who may act (D5)
 * ------------------------------------------------------------------ */

/** "assignee": the assignee or an hr:manage holder; "hr": an hr:manage holder only. */
type Need = "assignee" | "hr";

interface Me {
  /** The canonical id (as the database spells it): the audit's actorId and doneById. */
  id: string;
  active: boolean;
}

interface Who {
  hrHolder: boolean;
  ownRun: boolean;
  assignee: boolean;
}

function whoOf(actor: HrActor, me: Me, assigneeId: string | null, run: { subjectUserId: string | null; payrollMonth: string | null; kind: string }): Who {
  const subjectUserId = run.subjectUserId;
  return {
    // HR power needs BOTH keys, as start and cancel do: HR acts on a checklist it can read. A month's run (plan 7 D12): hr:payroll.
    hrHolder: hrChecklistRunPower(actor, run),
    ownRun: subjectUserId !== null && sameUserId(me.id, subjectUserId),
    assignee: me.active && assigneeId !== null && sameUserId(me.id, assigneeId)
  };
}

/** D5: hr:manage on someone else's run, or the assignee where that is enough. An hr:manage holder refused only because the run is
 *  their own gets 403 HR_CHECKLIST_OWN_RUN (they know their own run exists); everyone else gets the not-found 404. */
function authorize(need: Need, who: Who): void {
  if (who.hrHolder && !who.ownRun) return;
  if (need === "assignee" && who.assignee) return;
  if (who.hrHolder) throw hrChecklistOwnRun();
  throw taskNotFound();
}

/** The actor as the database knows them now. An actor it does not know acts on nothing (the not-found 404). */
async function meOf(actor: HrActor): Promise<Me> {
  if (!validId(actor.id)) throw taskNotFound();
  const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true, status: true, deletedAt: true, isAgent: true } });
  if (!row) throw taskNotFound();
  return { id: row.id, active: isHrChecklistActiveHuman(row) };
}

/* ------------------------------------------------------------------ *
 * The shared sequence: parse (by the caller), load, permission, module, then the run lock
 * ------------------------------------------------------------------ */

interface LockedRun {
  id: string;
  kind: string;
  status: SharedHrChecklistRunStatus;
  subjectUserId: string | null;
  /** 4b D10: set on a pre-joiner's run (subjectUserId null). */
  preJoinerId: string | null;
  /** Plan 7 D12: set on a payroll month's run (subjectUserId and preJoinerId null). */
  payrollMonth: string | null;
  anchorDate: Date;
}

/** The run's subject as the reopen and the resync need it: a user, a pre-joiner (4b D10), or none. Never throws (an action on a
 *  malformed row must still answer); a row with both is read as the user's, as the 4a paths read it. */
function subjectOfRun(run: { subjectUserId: string | null; preJoinerId: string | null; payrollMonth: string | null }): HrChecklistSubject | null {
  if (run.subjectUserId !== null) return { kind: "user", id: run.subjectUserId };
  if (run.preJoinerId !== null) return { kind: "preJoiner", id: run.preJoinerId };
  return run.payrollMonth === null ? null : { kind: "month", id: run.payrollMonth };
}

interface Locked {
  tx: Prisma.TransactionClient;
  actor: HrActor;
  me: Me;
  run: LockedRun;
  task: TaskRow;
  documentsOn: boolean;
  today: string;
}

interface StepResult {
  runStatus: SharedHrChecklistRunStatus;
  /** A new owner to tell after the commit (D10). */
  notify?: string | null;
  /** A DONE run was reopened: the subject sync skipped it while it was finished, so it runs after the commit (D8). */
  reopened?: boolean;
}

type Step = (locked: Locked) => Promise<StepResult>;

/**
 * Every action: load the task and its run (unknown, or a kind that is not live -> 404); D5 on what was read; the kind's module on;
 * then a READ COMMITTED transaction: the run row FOR UPDATE first (D11), the run and the task re-read under it, D5 again on what is
 * there now, a CANCELLED run refused, then `step`, and the fresh view built inside the transaction.
 */
async function withRunLock(actor: HrActor, taskId: string, need: (status: SharedHrChecklistTaskStatus) => Need, step: Step): Promise<HrChecklistTaskResult> {
  if (!validId(taskId)) throw taskNotFound();
  const found = await prisma.hrChecklistTask.findUnique({ where: { id: taskId }, select: { id: true, runId: true, assigneeId: true, status: true } });
  const owner = found ? await prisma.hrChecklistRun.findUnique({ where: { id: found.runId }, select: { id: true, kind: true, subjectUserId: true, payrollMonth: true } }) : null;
  const spec = owner ? hrChecklistKindSpec(owner.kind) : null;
  if (!found || !owner || !spec) throw taskNotFound();
  const me = await meOf(actor);
  const needBefore = need(found.status as SharedHrChecklistTaskStatus);
  authorize(needBefore, whoOf(actor, me, found.assigneeId, owner));
  const status = await assertHrmsModuleEnabled(spec.module);
  const today = hrChecklistToday();

  const out = await hrChecklistTransaction(async (tx) => {
    // D11: the run row FIRST.
    await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${owner.id} FOR UPDATE`;
    const run = await tx.hrChecklistRun.findUnique({
      where: { id: owner.id },
      select: { id: true, kind: true, status: true, subjectUserId: true, preJoinerId: true, payrollMonth: true, anchorDate: true }
    });
    const task = await tx.hrChecklistTask.findUnique({ where: { id: found.id }, select: HR_CHECKLIST_TASK_SELECT });
    if (!run || !task || task.runId !== run.id) throw taskNotFound();
    const who = whoOf(actor, me, task.assigneeId, run);
    const needNow = need(task.status as SharedHrChecklistTaskStatus);
    // The task moved under us from a state its assignee may act on to one only HR may (a reopen after someone closed it):
    // they know the task, so the honest answer is that it changed, not that it is not there.
    if (needBefore === "assignee" && needNow === "hr" && who.assignee && !(who.hrHolder && !who.ownRun)) throw taskChanged();
    authorize(needNow, who);
    if (run.status === "CANCELLED") throw hrChecklistRunClosed();
    const locked: Locked = { tx, actor, me, run: { ...run, status: run.status as SharedHrChecklistRunStatus }, task, documentsOn: status.enabled.documents, today };
    const result = await step(locked);
    const fresh = await tx.hrChecklistTask.findUnique({ where: { id: task.id }, select: HR_CHECKLIST_TASK_SELECT });
    if (!fresh) throw taskNotFound();
    const lookups = await loadHrChecklistLookups(tx, actor, [{ task: fresh, subjectUserId: run.subjectUserId, preJoinerId: run.preJoinerId }]);
    const view = hrChecklistTaskView(fresh, {
      ...lookups,
      actor,
      today,
      run: { status: result.runStatus, subjectUserId: run.subjectUserId, preJoinerId: run.preJoinerId, payrollMonth: run.payrollMonth, kind: run.kind },
      moduleOn: true
    });
    return { view, runStatus: result.runStatus, notify: result.notify ?? null, resync: result.reopened === true ? subjectOfRun(run) : null };
  });
  // D10: after the commit, never awaited; a lost notice never fails the action.
  if (out.notify !== null) runInBackground(noticeHrChecklistAssigned(spec.kind, [out.notify]), "hr-checklist-notice");
  // D8: a reopened run missed every sync while it was DONE (the sync touches OPEN runs only): bring its dates and manager tasks up
  // to date now. After the commit (D11: the sync takes this run's lock itself), and it never throws.
  if (out.resync?.kind === "user") await syncHrChecklistSubjectSafely(out.resync.id);
  // 4b D11: a pre-joiner's reopened run takes the pre-joiner sync (the pre-joiner lock first, then the run's).
  if (out.resync?.kind === "preJoiner") await syncHrPreJoinerChecklistSafely(out.resync.id);
  return { task: out.view, runStatus: out.runStatus };
}

/* ------------------------------------------------------------------ *
 * Run completion and reopening (D7)
 * ------------------------------------------------------------------ */

/** The run is complete once every task is DONE or SKIPPED: DONE, completedAt, openKey null, audited once. Only an OPEN run gets here. */
async function completeRunIfDone(l: Locked): Promise<SharedHrChecklistRunStatus> {
  const tasks = await l.tx.hrChecklistTask.findMany({ where: { runId: l.run.id }, select: { status: true } });
  if (!hrChecklistRunComplete(tasks.map((t) => t.status as SharedHrChecklistTaskStatus))) return "OPEN";
  await l.tx.hrChecklistRun.update({ where: { id: l.run.id }, data: { status: "DONE", completedAt: new Date(), openKey: null }, select: { id: true } });
  await auditTx(l.tx, l.me.id, "hr.checklist_completed", HR_CHECKLIST_RUN_ENTITY, l.run.id, { runId: l.run.id }, ipOf(l.actor.ip));
  return "DONE";
}

/** 4b: a closed task of a pre-joiner's run is reopened only while the pre-joiner is OFFERED or ACCEPTED: a WITHDRAWN or JOINED one's run
 *  would be OPEN again and stuck (hidden from every list, its EMPLOYEE tasks nobody's). A PLAIN read, no lock: the run is already held, and
 *  D13 never locks a pre-joiner after a run. 409 HR_PRE_JOINER_CLOSED. */
async function assertPreJoinerOpen(l: Locked): Promise<void> {
  const preJoinerId = subjectOfRun(l.run)?.kind === "preJoiner" ? l.run.preJoinerId : null;
  if (preJoinerId === null) return;
  const preJoiner = await l.tx.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: { status: true } });
  if (!preJoiner || !isHrPreJoinerActive(preJoiner.status)) throw hrPreJoinerClosed();
}

/** A task of a DONE run reopened: the run is OPEN again with its open key (a user's, or 4b a pre-joiner's form). A P2002 on that key
 *  (a newer open run for the same person) leaves hrChecklistTransaction as 409 HR_CHECKLIST_RUN_EXISTS, and the whole action rolls back. */
async function reopenRun(l: Locked): Promise<void> {
  const subject = subjectOfRun(l.run);
  const openKey = subject === null ? null : hrChecklistSubjectOpenKey(l.run.kind as SharedHrChecklistKind, subject);
  await l.tx.hrChecklistRun.update({ where: { id: l.run.id }, data: { status: "OPEN", completedAt: null, openKey }, select: { id: true } });
  await auditTx(l.tx, l.me.id, "hr.checklist_reopened", HR_CHECKLIST_RUN_ENTITY, l.run.id, { runId: l.run.id }, ipOf(l.actor.ip));
}

/* ------------------------------------------------------------------ *
 * Status transitions (D7)
 * ------------------------------------------------------------------ */

interface Transition {
  to: SharedHrChecklistTaskStatus;
  from: readonly SharedHrChecklistTaskStatus[];
  audit: string;
  data: (l: Locked) => Prisma.HrChecklistTaskUncheckedUpdateInput;
  /** A check before the write (the D9 document gate). */
  gate?: (l: Locked) => Promise<void>;
}

const CLOSED: readonly SharedHrChecklistTaskStatus[] = ["DONE", "SKIPPED"];

function transition(t: Transition): Step {
  return async (l) => {
    const status = l.task.status as SharedHrChecklistTaskStatus;
    // A repeat of what already happened: a success, nothing written, no second audit row.
    if (status === t.to) return { runStatus: l.run.status };
    const reopensRun = l.run.status === "DONE" && t.to === "TODO" && CLOSED.includes(status);
    if (l.run.status !== "OPEN" && !reopensRun) throw hrChecklistRunClosed();
    if (!t.from.includes(status)) throw taskChanged();
    if (t.to === "TODO" && CLOSED.includes(status)) await assertPreJoinerOpen(l);
    await t.gate?.(l);
    await l.tx.hrChecklistTask.update({ where: { id: l.task.id }, data: t.data(l), select: { id: true } });
    await auditTx(l.tx, l.me.id, t.audit, HR_CHECKLIST_TASK_ENTITY, l.task.id, { runId: l.run.id, taskId: l.task.id }, ipOf(l.actor.ip));
    if (reopensRun) {
      await reopenRun(l);
      return { runStatus: "OPEN", reopened: true };
    }
    return { runStatus: CLOSED.includes(t.to) ? await completeRunIfDone(l) : l.run.status };
  };
}

/** D9: while documents is on, a task that needs a document is done only once it is verified, as THIS actor's task view says it. */
async function requireDocumentVerified(l: Locked): Promise<void> {
  if (!l.documentsOn || l.task.requiresDocumentTypeId === null) return;
  const lookups = await loadHrChecklistLookups(l.tx, l.actor, [{ task: l.task, subjectUserId: l.run.subjectUserId, preJoinerId: l.run.preJoinerId }]);
  const view = hrChecklistTaskView(l.task, {
    ...lookups,
    actor: l.actor,
    today: l.today,
    run: { status: l.run.status, subjectUserId: l.run.subjectUserId, preJoinerId: l.run.preJoinerId, payrollMonth: l.run.payrollMonth, kind: l.run.kind },
    moduleOn: true
  });
  if (view.documentRequirement !== null && view.documentRequirement.state !== "verified") throw documentMissing();
}

const assigneeOrHr = (): Need => "assignee";
const hrOnly = (): Need => "hr";
/** Unblocking (or repeating a reopen) is the assignee's too; reopening a DONE or SKIPPED task is HR's alone. */
const reopenNeed = (status: SharedHrChecklistTaskStatus): Need => (CLOSED.includes(status) ? "hr" : "assignee");

/* ------------------------------------------------------------------ *
 * The actions
 * ------------------------------------------------------------------ */

/** Assignee or hr:manage. hrChecklistDoneSchema. D9 gate while documents is on. Audit hr.checklist_task_done { runId, taskId }. */
export async function completeHrChecklistTask(actor: HrActor, taskId: string, body: unknown): Promise<HrChecklistTaskResult> {
  // validate() discards its parse: parse here (strict, fixed messages).
  const { note } = hrChecklistDoneSchema.parse(body ?? {});
  return withRunLock(
    actor,
    taskId,
    assigneeOrHr,
    transition({
      to: "DONE",
      from: ["TODO", "BLOCKED"],
      audit: "hr.checklist_task_done",
      gate: requireDocumentVerified,
      // A note only when one is given: Done never wipes the blocking note.
      data: (l) => ({ status: "DONE", doneById: l.me.id, doneAt: new Date(), ...(note === undefined ? {} : { note }) })
    })
  );
}

/** Assignee or hr:manage. hrChecklistNoteSchema. Audit hr.checklist_task_blocked { runId, taskId }. */
export async function blockHrChecklistTask(actor: HrActor, taskId: string, body: unknown): Promise<HrChecklistTaskResult> {
  const { note } = hrChecklistNoteSchema.parse(body);
  return withRunLock(actor, taskId, assigneeOrHr, transition({ to: "BLOCKED", from: ["TODO"], audit: "hr.checklist_task_blocked", data: () => ({ status: "BLOCKED", note }) }));
}

/** BLOCKED -> TODO: the assignee or hr:manage. DONE/SKIPPED -> TODO: hr:manage only (the assignee gets the 404). Reopening a DONE run:
 *  status OPEN, completedAt null, openKey set again (P2002 -> 409 HR_CHECKLIST_RUN_EXISTS). Audit hr.checklist_task_reopened { runId, taskId }
 *  (and hr.checklist_reopened { runId } when the run reopened). The note is kept. */
export async function reopenHrChecklistTask(actor: HrActor, taskId: string): Promise<HrChecklistTaskResult> {
  return withRunLock(
    actor,
    taskId,
    reopenNeed,
    transition({
      to: "TODO",
      from: ["BLOCKED", "DONE", "SKIPPED"],
      audit: "hr.checklist_task_reopened",
      // A closed task reopened is new work again: the digest's weekly clock restarts (D10). An unblock keeps it: the task never closed.
      data: (l) => ({ status: "TODO", doneById: null, doneAt: null, ...(l.task.status === "BLOCKED" ? {} : { lastRemindedOn: null }) })
    })
  );
}

/** hr:manage, not your own run. hrChecklistNoteSchema. Audit hr.checklist_task_skipped { runId, taskId }. */
export async function skipHrChecklistTask(actor: HrActor, taskId: string, body: unknown): Promise<HrChecklistTaskResult> {
  const { note } = hrChecklistNoteSchema.parse(body);
  return withRunLock(actor, taskId, hrOnly, transition({ to: "SKIPPED", from: ["TODO", "BLOCKED"], audit: "hr.checklist_task_skipped", data: () => ({ status: "SKIPPED", note }) }));
}

/* ------------------------------------------------------------------ *
 * HR's edit: a new owner and/or a new due date
 * ------------------------------------------------------------------ */

/** The new owner as the database spells it: an active human (422 HR_CHECKLIST_ASSIGNEE_INVALID), never the subject for a task that is
 *  not the person's own (422 HR_CHECKLIST_ASSIGNEE_SUBJECT, D4). A plain read: no User row is locked (D11). */
async function newAssignee(l: Locked, id: string): Promise<string> {
  if (l.task.ownerRole === "EMPLOYEE" && !(l.run.subjectUserId !== null && sameUserId(id, l.run.subjectUserId))) throw employeeTask();
  if (l.task.ownerRole !== "EMPLOYEE" && l.run.subjectUserId !== null && sameUserId(id, l.run.subjectUserId)) throw assigneeSubject();
  const user = await l.tx.user.findFirst({ where: { id, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  if (!user) throw assigneeInvalid();
  return user.id;
}

/** The offset a hand-set due date is stored as (D8: it keeps its shift from the next anchor), checked against the allowed range. */
function manualOffset(l: Locked, dueDate: string): number {
  const offset = hrChecklistOffsetFor(dayKey(l.run.anchorDate), dueDate);
  if (offset < MANUAL_OFFSET_MIN || offset > MANUAL_OFFSET_MAX) throw dueOutOfRange();
  return offset;
}

function editStep(input: { assigneeId?: string | null; dueDate?: string }): Step {
  return async (l) => {
    if (l.run.status !== "OPEN") throw hrChecklistRunClosed();
    if (CLOSED.includes(l.task.status as SharedHrChecklistTaskStatus)) throw taskChanged();
    // Every check before any write.
    const offset = input.dueDate === undefined ? undefined : manualOffset(l, input.dueDate);
    // D4: an EMPLOYEE task stays with the subject; not even the HR queue takes it.
    if (input.assigneeId === null && l.task.ownerRole === "EMPLOYEE") throw employeeTask();
    const assignee = input.assigneeId === undefined || input.assigneeId === null ? input.assigneeId : await newAssignee(l, input.assigneeId);
    const data: Prisma.HrChecklistTaskUncheckedUpdateInput = {};
    const reassigned = assignee !== undefined && !sameOrNone(assignee, l.task.assigneeId);
    if (reassigned) Object.assign(data, { assigneeId: assignee, assigneeSource: "MANUAL" });
    const redated = input.dueDate !== undefined && (input.dueDate !== dayKey(l.task.dueDate) || offset !== l.task.offsetDays);
    if (redated) Object.assign(data, { dueDate: new Date(`${input.dueDate}T00:00:00Z`), offsetDays: offset });
    // Nothing changes: a repeat, a success with nothing written.
    if (!reassigned && !redated) return { runStatus: l.run.status };
    // A new owner or a new due date restarts the digest's weekly clock (D10): the next reminder counts from now, not from the old one.
    data.lastRemindedOn = null;
    await l.tx.hrChecklistTask.update({ where: { id: l.task.id }, data, select: { id: true } });
    const ids = { runId: l.run.id, taskId: l.task.id };
    if (reassigned) await auditTx(l.tx, l.me.id, "hr.checklist_task_reassigned", HR_CHECKLIST_TASK_ENTITY, l.task.id, { ...ids, reason: "manual" }, ipOf(l.actor.ip));
    if (redated) await auditTx(l.tx, l.me.id, "hr.checklist_task_redated", HR_CHECKLIST_TASK_ENTITY, l.task.id, ids, ipOf(l.actor.ip));
    return { runStatus: l.run.status, notify: reassigned ? (assignee ?? null) : null };
  };
}

/** hr:manage, not your own run, an OPEN run, a TODO/BLOCKED task. hrChecklistTaskEditSchema.
 *  assigneeId: an active human (422 HR_CHECKLIST_ASSIGNEE_INVALID "Choose an active person."), never the subject for a non-EMPLOYEE task
 *  (422 HR_CHECKLIST_ASSIGNEE_SUBJECT "Only the person's own tasks can be given to them."); null = back to the queue; assigneeSource MANUAL.
 *  An EMPLOYEE task stays with the subject: any other assigneeId (null included) is 422 HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK (D4).
 *  dueDate: offsetDays = hrChecklistOffsetFor(run.anchorDate, dueDate), checked -365..365 inclusive (422 HR_CHECKLIST_DUE_DATE_RANGE "Choose a date
 *  within a year of the join date."); dueDate set. Audit hr.checklist_task_reassigned { runId, taskId, reason: "manual" } and/or
 *  hr.checklist_task_redated { runId, taskId } (no dates, no names). An edit that changes nothing writes nothing. After commit:
 *  noticeHrChecklistAssigned(kind, [newAssignee]) when it changed. */
export async function editHrChecklistTask(actor: HrActor, taskId: string, body: unknown): Promise<HrChecklistTaskResult> {
  const input = hrChecklistTaskEditSchema.parse(body);
  return withRunLock(actor, taskId, hrOnly, editStep(input));
}
