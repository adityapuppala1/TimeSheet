/**
 * WHAT: the checklist "subject sync" (spec 3.3; plan 4a Task 5, D4, D8, D10, D11, D12): when a person's
 * anchor (the join date for ONBOARDING) or their manager changes, every OPEN run of a live kind about
 * them is brought up to date:
 *   - RE-DATING: when the kind's currentAnchor is non-null and differs from the run's anchorDate, the run
 *     takes the new anchor and every TODO and BLOCKED task gets dueDate = anchor + offsetDays. DONE and
 *     SKIPPED tasks keep their dates (spec 3.3). A due date HR set by hand was stored as a new offset
 *     (task.service editHrChecklistTask), so it keeps its shift from the new anchor. A cleared anchor
 *     (null) keeps the stored one.
 *   - THE MANAGER FOLLOW: every TODO and BLOCKED task with ownerRole MANAGER and assigneeSource AUTO gets
 *     the D4 resolution against the current manager (an active human who is not the subject, else the HR
 *     queue, null). A task HR assigned by hand (MANUAL) stays where HR put it. The follow keeps the task
 *     AUTO, so it follows the next change too. A manager who is no longer an active human counts the same
 *     as a change: their AUTO tasks go to the HR queue (which read time already showed), and come back if
 *     the person returns. Deactivating a manager is not a hook: it does not sync their reports at once.
 *     Until the nightly reconcile moves those tasks, read time already counts them in the HR queue (D4).
 *   - A run with nothing to change writes nothing: no update, no audit row.
 *
 * AUDIT (system rows: actorType SYSTEM, actorLabel "hr-checklist-sync", no actor id; ids and counts only,
 * never a date, a name or a title, D14):
 *   - hr.checklist_redated { runId, tasks: <moved count> } on entity HrChecklistRun;
 *   - hr.checklist_task_reassigned { runId, taskId, reason: "manager_changed" } on entity HrChecklistTask,
 *     one per moved task.
 * After each run's commit, the new manager gets the in-app assigned notice (noticeHrChecklistAssigned,
 * through runInBackground; it sends nothing while the kind's module is off, D12). The sync itself is NOT
 * gated on the module: re-dating is data upkeep, so dates are right when the module comes back on (D8).
 *
 * THE POST-COMMIT RULE (D8, D11). The sync MUST run after the write that moved the anchor or the manager
 * has COMMITTED, and never inside a transaction that holds User row locks:
 *   - the user PATCH holds the subject's User row FOR UPDATE (lockProfileSubject) until it commits;
 *   - a task action holds the run row FOR UPDATE, then share-locks the actor's User row (auditTx's FK);
 *   - this sync takes the run row FOR UPDATE, then the subject's User row LOCK IN SHARE MODE.
 * Nesting the sync inside the PATCH would hold User -> run while a task action holds run -> User: a
 * deadlock. Run after the commit, every 4a path takes run -> User, and no 4a path takes a User row FOR
 * UPDATE. The callers: user.controller.ts (the PATCH, updateImportedUser, the CSV pass-2 manager link),
 * through syncHrChecklistSubjectSafely; the daily digest (Task 6) through reconcileHrChecklistRuns, which
 * repairs any write whose hook failed or that nobody wired; and, in phase 6, the LWD_CHANGE apply, which
 * must call syncHrChecklistSubject after ITS commit too, never inside it.
 *
 * LOCK ORDER per run, in its own READ COMMITTED transaction (hrChecklistTransaction, HR_TX_OPTIONS): the
 * HrChecklistRun row FOR UPDATE first (every writer of a task's status, assignee or due date holds it, so a
 * task done meanwhile is seen DONE and keeps its date), the run re-read under it (a run closed meanwhile is
 * left alone), then the subject's User row LOCK IN SHARE MODE and their anchor and manager read under it
 * (an uncommitted change to them is waited for, then seen), then plain reads of the new manager. Contention
 * is 409 HR_REQUEST_BUSY, which the safe form logs by code.
 *
 * Log lines carry ids and error codes only (errorCodeOf): an error message can quote a row.
 */
import type { Prisma } from "@prisma/client";
import type { HrChecklistTaskStatus as SharedHrChecklistTaskStatus } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrChecklistKindSpec, liveHrChecklistKindSpecs } from "./checklist-kinds.js";
import { noticeHrChecklistAssigned } from "./checklist-notices.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE, redatedHrChecklistTasks, resolveHrChecklistAssignee } from "./checklist-rules.js";
import { HR_CHECKLIST_RUN_ENTITY, HR_CHECKLIST_TASK_ENTITY, hrChecklistTransaction } from "./run.service.js";

/** What a sync did: OPEN runs of a live kind looked at, task due dates moved, and manager tasks given a new owner. */
export interface HrChecklistSyncCounts {
  runs: number;
  redated: number;
  reassigned: number;
}

const SYNC_ACTOR: AuditProvenance = { actorType: "SYSTEM", actorLabel: "hr-checklist-sync" };
const LOG = "[hr-checklist-sync]";
/** D8: the reconcile reads EVERY OPEN run, this many at a time (an id cursor)... */
const RECONCILE_PAGE = 500;
/** ...and syncs no more than this many drifted runs per org a day; the rest are next day's (logged by count and org). */
const RECONCILE_SYNC_MAX = 2000;
/** The days a due date or an anchor may be: a @db.Date column's range as this app uses it (dates are from 1900 on). */
const DAY_MIN = "1900-01-01";
const DAY_MAX = "9999-12-31";
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;
const OPEN_TASK_STATUSES = ["TODO", "BLOCKED"] as const;

const ZERO: HrChecklistSyncCounts = Object.freeze({ runs: 0, redated: 0, reassigned: 0 });
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const dayDate = (key: string) => new Date(`${key}T00:00:00Z`);
const sameOrNone = (a: string | null, b: string | null) => (a === null || b === null ? a === b : sameUserId(a, b));
const liveKinds = () => liveHrChecklistKindSpecs().map((s) => s.kind);
const inDayRange = (key: string) => DAY_KEY.test(key) && key >= DAY_MIN && key <= DAY_MAX;

/** An anchor that would put a due date outside DAY_MIN..DAY_MAX: the run is skipped (its whole transaction rolls back), logged by
 *  run id and this code only, and never thrown to the caller. */
class AnchorOutOfRange extends Error {
  readonly code = "HR_CHECKLIST_ANCHOR_RANGE";
  constructor() {
    super("Checklist anchor out of range.");
    this.name = "AnchorOutOfRange";
  }
}

/** The D4 resolution of a MANAGER task, as the database spells the id: the manager when an active human and not the subject, else null. */
function managerAssignee(subjectId: string, managerId: string | null, activeManagerId: string | null): string | null {
  const resolved = resolveHrChecklistAssignee(
    { ownerRole: "MANAGER", ownerUserId: null },
    { id: subjectId, managerId },
    (id) => activeManagerId !== null && sameUserId(id, activeManagerId)
  );
  return resolved === null ? null : activeManagerId;
}

interface OpenTask {
  id: string;
  status: string;
  ownerRole: string;
  assigneeId: string | null;
  assigneeSource: string;
  offsetDays: number;
  dueDate: Date;
}

/* ------------------------------------------------------------------ *
 * One run, under its lock
 * ------------------------------------------------------------------ */

/** D8 re-dating: the new anchor on the run, the open tasks moved, one audit row with the count. Returns the moved count. */
async function redateRun(tx: Prisma.TransactionClient, run: { id: string; anchorDate: Date }, anchor: string | null, tasks: readonly OpenTask[]): Promise<number> {
  if (anchor === null || anchor === dayKey(run.anchorDate)) return 0;
  if (!inDayRange(anchor)) throw new AnchorOutOfRange();
  const moved = redatedHrChecklistTasks(
    tasks.map((t) => ({ id: t.id, status: t.status as SharedHrChecklistTaskStatus, offsetDays: t.offsetDays, dueDate: dayKey(t.dueDate) })),
    anchor
  );
  if (moved.some((m) => !inDayRange(m.dueDate))) throw new AnchorOutOfRange();
  await tx.hrChecklistRun.update({ where: { id: run.id }, data: { anchorDate: dayDate(anchor) }, select: { id: true } });
  await forEachInOrder(moved, async (m) => {
    // A new due date restarts the digest's weekly clock (D10).
    await tx.hrChecklistTask.update({ where: { id: m.id }, data: { dueDate: dayDate(m.dueDate), lastRemindedOn: null }, select: { id: true } });
  });
  await auditTx(tx, undefined, "hr.checklist_redated", HR_CHECKLIST_RUN_ENTITY, run.id, { runId: run.id, tasks: moved.length }, SYNC_ACTOR);
  return moved.length;
}

/** D8 manager follow: open AUTO manager tasks to the current manager's D4 resolution. Returns the moved count and who to tell. */
async function followManager(
  tx: Prisma.TransactionClient,
  runId: string,
  subject: { id: string; managerId: string | null },
  tasks: readonly OpenTask[]
): Promise<{ moved: number; notify: string | null }> {
  const following = tasks.filter((t) => t.ownerRole === "MANAGER" && t.assigneeSource === "AUTO");
  if (following.length === 0) return { moved: 0, notify: null };
  // A plain read: no User row but the subject's is locked, and that one only shared (D11).
  const manager =
    subject.managerId === null ? null : await tx.user.findFirst({ where: { id: subject.managerId, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  const target = managerAssignee(subject.id, subject.managerId, manager?.id ?? null);
  const moving = following.filter((t) => !sameOrNone(target, t.assigneeId));
  await forEachInOrder(moving, async (t) => {
    // A new owner restarts the digest's weekly clock (D10): the new manager (or HR's queue) is told at the next digest.
    await tx.hrChecklistTask.update({ where: { id: t.id }, data: { assigneeId: target, lastRemindedOn: null }, select: { id: true } });
    await auditTx(tx, undefined, "hr.checklist_task_reassigned", HR_CHECKLIST_TASK_ENTITY, t.id, { runId, taskId: t.id, reason: "manager_changed" }, SYNC_ACTOR);
  });
  return { moved: moving.length, notify: moving.length > 0 ? target : null };
}

/**
 * One run in its own READ COMMITTED transaction: the run FOR UPDATE, re-read (not OPEN, gone, or not live: nothing), the subject
 * LOCK IN SHARE MODE with their anchor and manager read under it, the open tasks, then the re-date and the follow. After the
 * commit, the new manager's notice through runInBackground.
 */
async function syncRun(runId: string): Promise<{ redated: number; reassigned: number }> {
  const out = await hrChecklistTransaction(async (tx) => {
    // D11: the run row FIRST.
    await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${runId} FOR UPDATE`;
    const run = await tx.hrChecklistRun.findUnique({ where: { id: runId }, select: { id: true, kind: true, status: true, subjectUserId: true, anchorDate: true } });
    const spec = run ? hrChecklistKindSpec(run.kind) : null;
    if (!run || !spec || run.status !== "OPEN" || run.subjectUserId === null) return null;
    // Then the subject, shared: an uncommitted change to them is waited for, then read.
    await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${run.subjectUserId} LOCK IN SHARE MODE`;
    const subject = await tx.user.findUnique({ where: { id: run.subjectUserId }, select: { id: true, managerId: true } });
    if (!subject) return null;
    const anchor = await spec.currentAnchor(tx, { subjectUserId: subject.id });
    const tasks: OpenTask[] = await tx.hrChecklistTask.findMany({
      where: { runId: run.id, status: { in: [...OPEN_TASK_STATUSES] } },
      select: { id: true, status: true, ownerRole: true, assigneeId: true, assigneeSource: true, offsetDays: true, dueDate: true },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
    });
    const redated = await redateRun(tx, run, anchor, tasks);
    const follow = await followManager(tx, run.id, { id: subject.id, managerId: subject.managerId ?? null }, tasks);
    return { kind: spec.kind, redated, reassigned: follow.moved, notify: follow.notify };
  }).catch((error: unknown) => {
    // An impossible anchor skips this run only: logged by its id and the code, never thrown.
    if (!(error instanceof AnchorOutOfRange)) throw error;
    console.error(`${LOG} ${runId}: ${error.code}`);
    return null;
  });
  if (!out) return { redated: 0, reassigned: 0 };
  // D10: after the commit, never awaited; it sends nothing while the kind's module is off (D12).
  if (out.notify !== null) runInBackground(noticeHrChecklistAssigned(out.kind, [out.notify]), "hr-checklist-notice");
  return { redated: out.redated, reassigned: out.reassigned };
}

/* ------------------------------------------------------------------ *
 * The entry points
 * ------------------------------------------------------------------ */

/** D8. Every OPEN run of a live kind whose subject is userId, each in its own READ COMMITTED tx: run FOR UPDATE, then the subject's
 *  joinDate and managerId read LOCK IN SHARE MODE, then the re-date and the AUTO manager-task follow. System audit rows
 *  (actorType SYSTEM, actorLabel "hr-checklist-sync", as hr-change's EXPIRY_ACTOR): hr.checklist_redated { runId, tasks },
 *  hr.checklist_task_reassigned { runId, taskId, reason: "manager_changed" }. A run with nothing to change writes nothing.
 *  After each commit: noticeHrChecklistAssigned(kind, newAssignees). Returns counts. NOT gated on the module (D8).
 *  Throws on the first run that fails (contention is 409 HR_REQUEST_BUSY); the runs before it stay synced. */
export async function syncHrChecklistSubject(userId: string): Promise<HrChecklistSyncCounts> {
  if (!validId(userId)) return { ...ZERO };
  const runs = await prisma.hrChecklistRun.findMany({
    where: { subjectUserId: userId, status: "OPEN", kind: { in: liveKinds() } },
    select: { id: true },
    orderBy: { id: "asc" }
  });
  const counts = { runs: runs.length, redated: 0, reassigned: 0 };
  await forEachInOrder(runs, async (r) => {
    const done = await syncRun(r.id);
    counts.redated += done.redated;
    counts.reassigned += done.reassigned;
  });
  return counts;
}

/** The hook form: awaits syncHrChecklistSubject, never throws, logs `[hr-checklist-sync] <userId>: <errorCode>` on failure.
 *  Callers MUST call it after their own transaction committed (D8, D11). */
export async function syncHrChecklistSubjectSafely(userId: string): Promise<void> {
  try {
    await syncHrChecklistSubject(userId);
  } catch (error) {
    console.error(`${LOG} ${userId}: ${errorCodeOf(error)}`);
  }
}

/** The ids of the runs whose anchor or AUTO manager tasks differ from what the records say now (batched reads, no locks). */
async function driftedRunIds(runs: readonly { id: string; kind: string; subjectUserId: string | null; anchorDate: Date }[]): Promise<string[]> {
  const anchors = new Map<string, string | null>();
  await forEachInOrder(liveHrChecklistKindSpecs(), async (spec) => {
    const ofKind = runs.filter((r) => r.kind === spec.kind);
    if (ofKind.length === 0) return;
    for (const [id, anchor] of await spec.currentAnchors(prisma, ofKind)) anchors.set(id, anchor);
  });
  const subjectIds = [...new Set(runs.flatMap((r) => (r.subjectUserId === null ? [] : [r.subjectUserId])))];
  const subjects = await prisma.user.findMany({ where: { id: { in: subjectIds } }, select: { id: true, managerId: true } });
  const managerOf = new Map(subjects.map((s) => [s.id.toLowerCase(), s.managerId ?? null]));
  const managerIds = [...new Set(subjects.flatMap((s) => (s.managerId ? [s.managerId] : [])))];
  const activeManagers = managerIds.length === 0 ? [] : await prisma.user.findMany({ where: { id: { in: managerIds }, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  const activeById = new Map(activeManagers.map((m) => [m.id.toLowerCase(), m.id]));
  const managerTasks = await prisma.hrChecklistTask.findMany({
    where: { runId: { in: runs.map((r) => r.id) }, status: { in: [...OPEN_TASK_STATUSES] }, ownerRole: "MANAGER", assigneeSource: "AUTO" },
    select: { runId: true, assigneeId: true }
  });
  const assigneesByRun = new Map<string, (string | null)[]>();
  for (const t of managerTasks) assigneesByRun.set(t.runId, [...(assigneesByRun.get(t.runId) ?? []), t.assigneeId]);
  const managerDrift = new Set<string>();
  for (const run of runs) {
    const assignees = assigneesByRun.get(run.id);
    if (run.subjectUserId === null || assignees === undefined) continue;
    const managerId = managerOf.get(run.subjectUserId.toLowerCase()) ?? null;
    const target = managerAssignee(run.subjectUserId, managerId, managerId === null ? null : (activeById.get(managerId.toLowerCase()) ?? null));
    if (assignees.some((assigneeId) => !sameOrNone(target, assigneeId))) managerDrift.add(run.id);
  }
  return runs
    .filter((r) => {
      const anchor = anchors.get(r.id) ?? null;
      return (anchor !== null && anchor !== dayKey(r.anchorDate)) || managerDrift.has(r.id);
    })
    .map((r) => r.id);
}

/** One page of OPEN runs of a live kind after the id cursor (null: from the start), in id order. */
function openRunsAfter(cursor: string | null) {
  return prisma.hrChecklistRun.findMany({
    where: { status: "OPEN", kind: { in: liveKinds() }, subjectUserId: { not: null }, ...(cursor === null ? {} : { id: { gt: cursor } }) },
    select: { id: true, kind: true, subjectUserId: true, anchorDate: true },
    orderBy: { id: "asc" },
    take: RECONCILE_PAGE
  });
}

/** The digest's reconcile (Task 6): EVERY OPEN run of a live kind, read RECONCILE_PAGE at a time by an id cursor, each page with
 *  one batched read of its subjects' joinDate/managerId; only drifted runs get the per-run transaction above, at most
 *  RECONCILE_SYNC_MAX a day (the rest wait for the next run; the count left is logged with the org, nothing else). One failing
 *  run is logged by id and code and never stops the others. Returns counts (runs = the OPEN runs looked at). */
export async function reconcileHrChecklistRuns(): Promise<HrChecklistSyncCounts> {
  const counts = { runs: 0, redated: 0, reassigned: 0 };
  let synced = 0;
  let deferred = 0;
  const syncDrifted = async (runId: string) => {
    if (synced >= RECONCILE_SYNC_MAX) {
      deferred += 1;
      return;
    }
    synced += 1;
    try {
      const done = await syncRun(runId);
      counts.redated += done.redated;
      counts.reassigned += done.reassigned;
    } catch (error) {
      console.error(`${LOG} reconcile ${runId}: ${errorCodeOf(error)}`);
    }
  };
  const fromPage = async (cursor: string | null): Promise<void> => {
    const page = await openRunsAfter(cursor);
    if (page.length === 0) return;
    counts.runs += page.length;
    await forEachInOrder(await driftedRunIds(page), syncDrifted);
    if (page.length === RECONCILE_PAGE) await fromPage(page.at(-1)!.id);
  };
  await fromPage(null);
  if (deferred > 0) console.warn(`${LOG} reconcile cap reached: ${deferred} left for tomorrow, org ${requireTenantContext().orgSlug}`);
  return counts;
}
