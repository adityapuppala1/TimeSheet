/**
 * WHAT: the daily overdue checklist digest (spec 3.3, 3.11; plan 4a D8, D10, D12, D13; Review Focus 4 and 5),
 * run per org by workers/hr-checklist-digest.worker.ts at 08:30 server time. It tells each assignee, and HR
 * for the tasks nobody owns, that some checklist tasks are overdue.
 *
 * "TODAY" IS THE SERVER ZONE'S DAY: todayKeyFor(now, null, serverTimezone), as the 3b expiry sweep and the
 * read views (hrChecklistToday) count it, so "overdue" means one thing in the digest, My tasks and the run page.
 *
 * THE RULES:
 *   - Per org it does NOTHING beyond the status read unless at least one live kind's module is enabled (D12:
 *     with a module off, nobody is asked; not even the reconcile runs).
 *   - RECONCILE FIRST (D8): reconcileHrChecklistRuns() repairs every OPEN run whose anchor or AUTO manager
 *     tasks drifted (a hook that failed, or a writer nobody wired), so a task that moved into the future is
 *     never reminded and a manager task goes to the current manager.
 *   - CANDIDATES: TODO/BLOCKED tasks of OPEN runs of an ENABLED live kind, due before today, not reminded in the
 *     last HR_CHECKLIST_REMIND_EVERY_DAYS days. The OPEN runs are read RUN_PAGE at a time by an id cursor (as the
 *     reconcile pages them), and each page's candidates are read (ordered dueDate, id) and claimed before the next
 *     page; the digest stops once SWEEP_TAKE candidates were read per org (the rest are reached on a later day). A
 *     run whose subject is not an active human is skipped whole unless its kind says remindWhenSubjectInactive
 *     (ONBOARDING: a deactivated joiner's tasks are nobody's work). A pre-joiner's run (plan 4b D10) counts
 *     while the pre-joiner is OFFERED or ACCEPTED (one batched read); a WITHDRAWN one's tasks are nobody's
 *     work. Runs are read first, so DONE and CANCELLED runs' leftover open tasks never use up the cap. A payroll
 *     month's run (plan 7 D12, PAYROLL) has no person subject and its kind says remindWhenSubjectInactive, so it always
 *     counts while payroll is on; its queue tasks go to the HR digest recipients like any other (no new mail, D12).
 *   - THE CLAIM (D10): each candidate that hrChecklistReminderDue says is due is claimed by ONE conditional
 *     updateMany: its id AND still TODO/BLOCKED AND still due before today AND (lastRemindedOn IS NULL OR
 *     <= today - 7), SET lastRemindedOn = today. Only a count-1 claim is notified, so two digests at once
 *     (two replicas, a manual run) remind each task once, and a task done or re-dated meanwhile is not
 *     reminded. The first reminder goes the day after the due date; it repeats weekly while the task stays
 *     open, never daily. Claimed BEFORE any notice: a lost notice is better than a repeated one (3b residual).
 *     A new due date, a new owner or a reopened task restarts the clock (lastRemindedOn null: task.service.ts and
 *     checklist-sync.ts), so the next reminder counts from that change.
 *   - AFTER THE CLAIMS the claimed tasks and their runs are re-read: a run no longer OPEN, or an assignee changed
 *     since the candidate read, is not notified (a changed assignee's claim is released for the next digest).
 *   - WHO IS TOLD:
 *       - each ACTIVE-HUMAN assignee with at least one claimed task: ONE notice, however many tasks or runs;
 *       - the HR queue: a claimed task with no assignee, an assignee who is no longer an active human (D4,
 *         read time), or a non-EMPLOYEE task that points at the run's own subject (isHrChecklistTaskOnOwnSubject,
 *         the rule My tasks and HR's Unassigned list use too: the subject never gets someone else's task reminder);
 *       - when the queue is not empty, ONE notice per HR digest recipient (services/hr-recipients.ts, the 3b
 *         rule: ONE role granting hr:view and hr:manage), except that a recipient is not told when the only
 *         queue tasks are on their own checklist (they could not act on it: HR_CHECKLIST_OWN_RUN).
 *   - FIXED copy (D10, D14): never a person, a task, a template, a date or a count; metadata {}. Category
 *     hr.checklist_overdue (BCC-exempt by prefix, the emailLeaveRequested toggle).
 *   - A failed claim or notice is logged by error code only and never stops the sweep.
 *   - Locks: each claim is one autocommit UPDATE of one HrChecklistTask row holding no other lock, so it can
 *     never wait in a cycle with the D11 paths (template -> run -> task -> User) nor be held across a notice.
 */
import type { Prisma } from "@prisma/client";
import { HR_CHECKLIST_REMIND_EVERY_DAYS } from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { isHrPreJoinerActive } from "../hr-pre-joiners/pre-joiner-rules.js";
import { loadHrDigestRecipients } from "../hr-recipients.js";
import { getHrmsStatus } from "../hrms-settings.service.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification, type NotificationCategory } from "../notify.service.js";
import { hrChecklistKindSpec, liveHrChecklistKindSpecs, type HrChecklistKindSpec } from "./checklist-kinds.js";
import { HR_CHECKLIST_MY_TASKS_LINK } from "./checklist-notices.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE, hrChecklistReminderDue, isHrChecklistTaskOnOwnSubject } from "./checklist-rules.js";
import { reconcileHrChecklistRuns } from "./checklist-sync.js";

const CATEGORY = "hr.checklist_overdue" satisfies NotificationCategory;
/** The digest's candidates per org per run (D10). */
const SWEEP_TAKE = 5000;
/** The OPEN runs read per page (an id cursor), as the reconcile pages them. */
const RUN_PAGE = 500;
const DAY_MS = 86_400_000;
const OPEN_TASK_STATUSES = ["TODO", "BLOCKED"] as const;
const LOG = "[hr-checklist-digest]";

/** D10: fixed copy. The in-app link may carry a query or a hash; the email button (hrNotice) takes a plain /app path. */
const ASSIGNEE_NOTICE = {
  title: "You have overdue checklist tasks",
  body: "Open My work to see them.",
  link: HR_CHECKLIST_MY_TASKS_LINK,
  emailPath: "/app/my-work"
} as const;
const HR_NOTICE = {
  title: "Some checklist tasks are overdue and have no owner",
  body: "Open People > Checklists > Unassigned to give them an owner.",
  link: "/app/people/checklists?view=unassigned",
  emailPath: "/app/people/checklists"
} as const;

export interface HrChecklistDigestCounts {
  redated: number;
  claimed: number;
  assigneeNotices: number;
  hrNotices: number;
}

type Person = { id: string; name: string };

/** A @db.Date column as YYYY-MM-DD (Prisma returns it at UTC midnight). */
const dateKey = (d: Date) => d.toISOString().slice(0, 10);
/** A YYYY-MM-DD as the @db.Date value Prisma compares with. */
const atDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
const addDays = (day: string, n: number) => dateKey(new Date(atDay(day).getTime() + n * DAY_MS));
const lower = (id: string) => id.toLowerCase();

/** Still asks someone to act, overdue, and not reminded in the last week (D10): the candidate read and the claim both use it. */
function remindableWhere(today: string): Prisma.HrChecklistTaskWhereInput {
  return {
    AND: [
      { status: { in: [...OPEN_TASK_STATUSES] } },
      { dueDate: { lt: atDay(today) } },
      { OR: [{ lastRemindedOn: null }, { lastRemindedOn: { lte: atDay(addDays(today, -HR_CHECKLIST_REMIND_EVERY_DAYS)) } }] }
    ]
  };
}

type RemindableRun = { id: string; subjectUserId: string | null };

/** The lower-cased ids of the pre-joiners among `ids` who are OFFERED or ACCEPTED (4b D10): one read, none when `ids` is empty. */
async function activePreJoinerIds(ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.hrPreJoiner.findMany({ where: { id: { in: [...ids] } }, select: { id: true, status: true } });
  return new Set(rows.filter((p) => isHrPreJoinerActive(p.status)).map((p) => lower(p.id)));
}

/** One page of the OPEN runs of the enabled kinds after the id cursor (null: from the start), RUN_PAGE at a time in id order, and
 *  of those the runs whose tasks may be reminded: the subject is an active human (or, 4b, an OFFERED or ACCEPTED pre-joiner), or the
 *  kind says remindWhenSubjectInactive. */
async function remindableRunsAfter(specs: readonly HrChecklistKindSpec[], cursor: string | null): Promise<{ lastId: string | null; full: boolean; runs: RemindableRun[] }> {
  const rows = await prisma.hrChecklistRun.findMany({
    where: { status: "OPEN", kind: { in: specs.map((s) => s.kind) }, ...(cursor === null ? {} : { id: { gt: cursor } }) },
    select: { id: true, kind: true, subjectUserId: true, preJoinerId: true },
    orderBy: { id: "asc" },
    take: RUN_PAGE
  });
  const remindsAnyway = (kind: string) => hrChecklistKindSpec(kind)?.remindWhenSubjectInactive ?? false;
  const subjectIds = [...new Set(rows.flatMap((r) => (r.subjectUserId !== null && !remindsAnyway(r.kind) ? [r.subjectUserId] : [])))];
  const active =
    subjectIds.length === 0 ? [] : await prisma.user.findMany({ where: { id: { in: subjectIds }, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  const activeIds = new Set(active.map((u) => lower(u.id)));
  const preJoinerOf = (r: { subjectUserId: string | null; preJoinerId: string | null }) => (r.subjectUserId === null ? r.preJoinerId : null);
  const activePreJoiners = await activePreJoinerIds([
    ...new Set(rows.flatMap((r) => { const id = preJoinerOf(r); return id !== null && !remindsAnyway(r.kind) ? [id] : []; }))
  ]);
  const subjectActive = (r: { subjectUserId: string | null; preJoinerId: string | null }) => {
    const preJoinerId = preJoinerOf(r);
    if (preJoinerId !== null) return activePreJoiners.has(lower(preJoinerId));
    return r.subjectUserId !== null && activeIds.has(lower(r.subjectUserId));
  };
  return {
    lastId: rows.at(-1)?.id ?? null,
    full: rows.length === RUN_PAGE,
    runs: rows
      .filter((r) => remindsAnyway(r.kind) || subjectActive(r))
      .map((r) => ({ id: r.id, subjectUserId: r.subjectUserId }))
  };
}

/** D10: claims today's reminder for one task, at most once across every digest. A failure is logged by code: false. */
async function claimReminder(taskId: string, today: string): Promise<boolean> {
  try {
    const { count } = await prisma.hrChecklistTask.updateMany({
      where: { AND: [{ id: taskId }, remindableWhere(today)] },
      data: { lastRemindedOn: atDay(today) }
    });
    return count === 1;
  } catch (error) {
    console.error(`${LOG} claiming a reminder failed: ${errorCodeOf(error)}`);
    return false;
  }
}

/** One fixed-copy notice (D10), in-app and email. Never throws: a failure is logged by error code only. */
async function sendNotice(recipient: Person, copy: typeof ASSIGNEE_NOTICE | typeof HR_NOTICE): Promise<boolean> {
  try {
    await dispatchNotification({
      userId: recipient.id,
      category: CATEGORY,
      title: copy.title,
      body: copy.body,
      link: copy.link,
      // Nothing: this metadata is kept in EmailLog, where an id or a count would say what a person was told about.
      metadata: {},
      email: {
        templateKey: CATEGORY,
        vars: { name: recipient.name, subject: copy.title, message: copy.body },
        fallback: { subject: copy.title, html: templates.hrNotice({ name: recipient.name, subject: copy.title, message: copy.body, path: copy.emailPath }) }
      }
    });
    return true;
  } catch (error) {
    console.error(`${LOG} an overdue notice failed: ${errorCodeOf(error)}`);
    return false;
  }
}

/** Sends `copy` to each of `people` in order; returns how many were sent. */
async function sendAll(people: readonly Person[], copy: typeof ASSIGNEE_NOTICE | typeof HR_NOTICE): Promise<number> {
  let sent = 0;
  await forEachInOrder(people, async (person) => {
    if (await sendNotice(person, copy)) sent += 1;
  });
  return sent;
}

type ClaimedTask = { id: string; runId: string; ownerRole: string; assigneeId: string | null; subjectUserId: string | null };

/** Steps 2-3 (D10), page by page: the remindable OPEN runs RUN_PAGE at a time by an id cursor; each page's candidates (ordered dueDate,
 *  id); each due one claimed. Stops once SWEEP_TAKE candidates were read (the rest are reached on a later day). */
async function claimPages(specs: readonly HrChecklistKindSpec[], today: string): Promise<ClaimedTask[]> {
  const claimed: ClaimedTask[] = [];
  let read = 0;
  const fromPage = async (cursor: string | null): Promise<void> => {
    const page = await remindableRunsAfter(specs, cursor);
    if (page.runs.length > 0) {
      const subjectOf = new Map(page.runs.map((r) => [lower(r.id), r.subjectUserId]));
      const rows = await prisma.hrChecklistTask.findMany({
        where: { AND: [{ runId: { in: page.runs.map((r) => r.id) } }, remindableWhere(today)] },
        orderBy: [{ dueDate: "asc" }, { id: "asc" }],
        take: SWEEP_TAKE - read,
        select: { id: true, runId: true, ownerRole: true, assigneeId: true, dueDate: true, lastRemindedOn: true }
      });
      read += rows.length;
      await forEachInOrder(rows, async (row) => {
        // On purpose, the where clause above again, as the pure rule: a candidate the rule says is not due is never claimed.
        if (!hrChecklistReminderDue(dateKey(row.dueDate), row.lastRemindedOn ? dateKey(row.lastRemindedOn) : null, today)) return;
        if (await claimReminder(row.id, today)) {
          claimed.push({ id: row.id, runId: row.runId, ownerRole: row.ownerRole, assigneeId: row.assigneeId, subjectUserId: subjectOf.get(lower(row.runId)) ?? null });
        }
      });
    }
    if (page.full && page.lastId !== null && read < SWEEP_TAKE) await fromPage(page.lastId);
  };
  await fromPage(null);
  return claimed;
}

/** After the claims: the claimed tasks re-read with their runs. A task whose run is no longer OPEN, or whose assignee changed since the
 *  candidate read, is not notified. A changed assignee's claim is released (lastRemindedOn back to null where it is still today's), so
 *  the new owner is told at the next digest rather than a week later. */
async function stillAsTold(claimed: readonly ClaimedTask[], today: string): Promise<ClaimedTask[]> {
  if (claimed.length === 0) return [];
  const [tasks, runs] = await Promise.all([
    prisma.hrChecklistTask.findMany({ where: { id: { in: claimed.map((t) => t.id) } }, select: { id: true, assigneeId: true } }),
    prisma.hrChecklistRun.findMany({ where: { id: { in: [...new Set(claimed.map((t) => t.runId))] } }, select: { id: true, status: true } })
  ]);
  const assigneeNow = new Map(tasks.map((t) => [lower(t.id), t.assigneeId]));
  const open = new Set(runs.filter((r) => r.status === "OPEN").map((r) => lower(r.id)));
  const moved: string[] = [];
  const kept = claimed.filter((t) => {
    if (!open.has(lower(t.runId)) || !assigneeNow.has(lower(t.id))) return false;
    const now = assigneeNow.get(lower(t.id)) ?? null;
    if ((now === null || t.assigneeId === null) ? now === t.assigneeId : sameUserId(now, t.assigneeId)) return true;
    moved.push(t.id);
    return false;
  });
  if (moved.length > 0) {
    try {
      await prisma.hrChecklistTask.updateMany({ where: { id: { in: moved }, lastRemindedOn: atDay(today) }, data: { lastRemindedOn: null } });
    } catch (error) {
      console.error(`${LOG} releasing a reminder failed: ${errorCodeOf(error)}`);
    }
  }
  return kept;
}

/** One org's run (D10). Zero work beyond the status read when no live kind's module is enabled. Steps:
 *  1. reconcileHrChecklistRuns();
 *  2. candidates: TODO/BLOCKED tasks of OPEN runs of ENABLED live kinds with dueDate < today, the runs paged 500 at a time by id, each page's
 *     tasks ordered dueDate, id, at most 5000 read in all; drop runs whose subject is not an active human unless the kind's
 *     remindWhenSubjectInactive;
 *  3. per candidate with hrChecklistReminderDue: updateMany WHERE id AND (lastRemindedOn IS NULL OR lastRemindedOn <= today - 7)
 *     SET lastRemindedOn = today; only a count-1 claim counts;
 *  4. the claimed tasks re-read (stillAsTold): not notified when the run closed or the assignee changed meanwhile;
 *  5. one assignee notice per active-human assignee with >= 1 claimed task; one HR notice per loadHrDigestRecipients() recipient when
 *     >= 1 claimed task has no active-human assignee (or points at its own subject), unless all of those are on their own run. */
export async function runHrChecklistDigest(now: Date = new Date()): Promise<HrChecklistDigestCounts> {
  const none: HrChecklistDigestCounts = { redated: 0, claimed: 0, assigneeNotices: 0, hrNotices: 0 };
  const status = await getHrmsStatus();
  const specs = liveHrChecklistKindSpecs().filter((spec) => status.enabled[spec.module]);
  if (specs.length === 0) return none;

  const { redated } = await reconcileHrChecklistRuns();
  const today = todayKeyFor(now, null, serverTimezone);
  const claimed = await claimPages(specs, today);
  const told = await stillAsTold(claimed, today);
  if (told.length === 0) return { ...none, redated, claimed: claimed.length };

  // Who owns each claimed task now: an active human, else the HR queue (D4, at read time).
  const assigneeIds = [...new Set(told.flatMap((t) => (t.assigneeId === null ? [] : [t.assigneeId])))];
  const owners =
    assigneeIds.length === 0
      ? new Map<string, Person>()
      : new Map(
          (await prisma.user.findMany({ where: { id: { in: assigneeIds }, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true, name: true } })).map((u) => [
            lower(u.id),
            u
          ])
        );
  const assignees = new Map<string, Person>();
  /** The subject of each queue task's run (null when the run names none). */
  const queueSubjects: (string | null)[] = [];
  for (const task of told) {
    const owner = task.assigneeId === null ? undefined : owners.get(lower(task.assigneeId));
    // D4: a task that is not the person's own but points at them is the queue's (the subject never gets someone else's reminder).
    if (owner !== undefined && !isHrChecklistTaskOnOwnSubject(task, task.subjectUserId)) assignees.set(lower(owner.id), owner);
    else queueSubjects.push(task.subjectUserId);
  }

  const assigneeNotices = await sendAll([...assignees.values()], ASSIGNEE_NOTICE);
  let hrNotices = 0;
  if (queueSubjects.length > 0) {
    // A recipient is told only when some queue task is on someone else's checklist (never their own alone).
    const recipients = (await loadHrDigestRecipients()).filter((r) => queueSubjects.some((s) => s === null || !sameUserId(s, r.id)));
    hrNotices = await sendAll(recipients, HR_NOTICE);
  }
  return { redated, claimed: claimed.length, assigneeNotices, hrNotices };
}
