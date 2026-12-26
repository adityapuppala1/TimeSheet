/**
 * HRMS phase 4a: the checklist engine's pure rules (spec 3.3; plan 4a D4, D7-D10, D13).
 *
 * No Prisma, no clock, no I/O: every function takes the facts it needs (dates as "YYYY-MM-DD" day keys,
 * "today" from the caller's todayKeyFor(now, null, serverTimezone)) and answers. The services (start,
 * task actions, subject sync, the digest, the views) all decide through these, so the rules have one
 * definition each and are tested without a database.
 *
 * Day arithmetic is whole UTC days on the calendar date: a day key never carries a time or a zone, so a
 * due date never shifts with the server's offset or a DST change.
 */
import {
  HR_CHECKLIST_REMIND_EVERY_DAYS,
  hrDaysUntil,
  type HrChecklistDocumentState,
  type HrChecklistDueState,
  type HrChecklistOwnerRole as SharedHrChecklistOwnerRole,
  type HrChecklistProgress,
  type HrChecklistTaskStatus as SharedHrChecklistTaskStatus
} from "@timesheet/shared";
import { sameUserId } from "../hr-change/eligibility.js";
import { ACTIVE_PERSON_WHERE } from "../people-visibility.service.js";

const DAY_MS = 86_400_000;
const EPOCH = "1970-01-01";

/** Fixed text: an offset is never quoted. */
const invalidOffset = () => new RangeError("Invalid checklist offset.");

/** Whole days since 1970-01-01 of a real calendar day, through the shared hrDaysUntil (its fixed RangeError on anything else).
 *  Only the forward add in hrChecklistDueDate needs it: every difference below is hrDaysUntil itself. */
const dayIndex = (day: string) => hrDaysUntil(day, EPOCH);
const dayKeyOf = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

/** A task that still asks someone to act (D7): TODO or BLOCKED. */
export const isOpenHrChecklistTask = (status: SharedHrChecklistTaskStatus) => status === "TODO" || status === "BLOCKED";
/** A task that is finished either way (D7): DONE or SKIPPED. */
const isClosedHrChecklistTask = (status: SharedHrChecklistTaskStatus) => status === "DONE" || status === "SKIPPED";

/** anchor + offsetDays, UTC day arithmetic; a fixed RangeError on an impossible day or a fractional offset. */
export function hrChecklistDueDate(anchor: string, offsetDays: number): string {
  if (!Number.isInteger(offsetDays)) throw invalidOffset();
  return dayKeyOf(dayIndex(anchor) + offsetDays);
}

/** The inverse, for a manual due date (D8): whole days from anchor to dueDate. */
export function hrChecklistOffsetFor(anchor: string, dueDate: string): number {
  return hrDaysUntil(dueDate, anchor);
}

/** DONE/SKIPPED -> done; dueDate < today -> overdue; == today -> today; else upcoming. overdueDays = max(0, today - dueDate). */
export function hrChecklistDueState(status: SharedHrChecklistTaskStatus, dueDate: string, today: string): { dueState: HrChecklistDueState; overdueDays: number } {
  if (isClosedHrChecklistTask(status)) return { dueState: "done", overdueDays: 0 };
  const late = -hrDaysUntil(dueDate, today);
  if (late > 0) return { dueState: "overdue", overdueDays: late };
  return { dueState: late === 0 ? "today" : "upcoming", overdueDays: 0 };
}

/** The Prisma where of an active human (D4): ACTIVE (not deactivated, not awaiting verification), not deleted, not an AI agent.
 *  A plain object so this module stays Prisma-free; spread it into a UserWhereInput. */
export const HR_CHECKLIST_ACTIVE_HUMAN_WHERE = ACTIVE_PERSON_WHERE;

/** The same rule over a row already read. */
export function isHrChecklistActiveHuman(user: { status: string; deletedAt: Date | null; isAgent: boolean }): boolean {
  return user.status === "ACTIVE" && user.deletedAt === null && !user.isAgent;
}

/**
 * D4. active(id) says whether an id is an active human.
 *   EMPLOYEE -> the subject;
 *   MANAGER  -> the subject's manager, when that is an active human and not the subject; else null (the HR queue);
 *   others   -> the template task's named owner, when that is an active human and not the subject; else null.
 * A non-EMPLOYEE task never goes to the subject: a joiner who is also in HR must not tick off HR's checks on their own joining.
 *
 * 4b D10: a pre-joiner run has NO subject user (`subject.id` null): its EMPLOYEE tasks resolve to null and sit in the HR queue (HR does
 * them on the joiner's behalf, spec 3.6), its MANAGER tasks go to the pre-joiner's manager, and named owners as above. No id is ever
 * compared with a null.
 */
export function resolveHrChecklistAssignee(
  task: { ownerRole: SharedHrChecklistOwnerRole; ownerUserId: string | null },
  subject: { id: string | null; managerId: string | null },
  active: (id: string) => boolean
): string | null {
  if (task.ownerRole === "EMPLOYEE") return subject.id;
  const candidate = task.ownerRole === "MANAGER" ? subject.managerId : task.ownerUserId;
  if (candidate === null || (subject.id !== null && sameUserId(candidate, subject.id)) || !active(candidate)) return null;
  return candidate;
}

/** D4 at read time: a task that is not the person's own (ownerRole other than EMPLOYEE) but points at its run's own subject. Resolution
 *  and a manual assignment never do that, so such a row is stray data: it counts as the HR queue's, never the subject's (not on their
 *  My tasks, on HR's Unassigned list, and the digest tells HR, not the subject). */
export function isHrChecklistTaskOnOwnSubject(task: { ownerRole: string; assigneeId: string | null }, subjectUserId: string | null): boolean {
  return task.ownerRole !== "EMPLOYEE" && task.assigneeId !== null && subjectUserId !== null && sameUserId(task.assigneeId, subjectUserId);
}

/** D9: verified if any VERIFIED or NOT_REQUIRED; uploaded if any PENDING; else missing. The caller passes on-file rows only
 *  (not deleted, not purged, not REJECTED); a REJECTED row let through still counts for nothing. */
export function hrChecklistDocumentState(docs: readonly { status: string }[]): HrChecklistDocumentState {
  if (docs.some((d) => d.status === "VERIFIED" || d.status === "NOT_REQUIRED")) return "verified";
  if (docs.some((d) => d.status === "PENDING")) return "uploaded";
  return "missing";
}

/** D10: overdue (the day after the due date at the earliest) and never reminded, or last reminded HR_CHECKLIST_REMIND_EVERY_DAYS
 *  or more days ago: the first reminder the day after the due date, then weekly while the task stays open, never daily. */
export function hrChecklistReminderDue(dueDate: string, lastRemindedOn: string | null, today: string): boolean {
  if (hrDaysUntil(dueDate, today) >= 0) return false;
  return lastRemindedOn === null || -hrDaysUntil(lastRemindedOn, today) >= HR_CHECKLIST_REMIND_EVERY_DAYS;
}

/** D8: open tasks (TODO/BLOCKED) whose dueDate differs from anchor + offsetDays, with their new date. DONE and SKIPPED keep
 *  theirs (spec 3.3). A hand-set due date was stored as a new offset, so it keeps its shift from the new anchor. */
export function redatedHrChecklistTasks(
  tasks: readonly { id: string; status: SharedHrChecklistTaskStatus; offsetDays: number; dueDate: string }[],
  anchor: string
): { id: string; dueDate: string }[] {
  const moved: { id: string; dueDate: string }[] = [];
  for (const t of tasks) {
    if (!isOpenHrChecklistTask(t.status)) continue;
    const next = hrChecklistDueDate(anchor, t.offsetDays);
    if (next !== t.dueDate) moved.push({ id: t.id, dueDate: next });
  }
  return moved;
}

/** D6: the anchor is more than `pastDays` days before today (a start refused with HR_CHECKLIST_ANCHOR_PAST). null pastDays: never.
 *  Exactly `pastDays` days ago still starts; a future anchor always does. */
export function hrChecklistAnchorTooOld(anchor: string, today: string, pastDays: number | null): boolean {
  return pastDays !== null && -hrDaysUntil(anchor, today) > pastDays;
}

/** D7: a run is complete when it has tasks and every one is DONE or SKIPPED. */
export function hrChecklistRunComplete(statuses: readonly SharedHrChecklistTaskStatus[]): boolean {
  return statuses.length > 0 && statuses.every(isClosedHrChecklistTask);
}

/** D13: done = DONE or SKIPPED (so done === total exactly when the run is complete); overdue = open tasks due before today. */
export function hrChecklistProgress(tasks: readonly { status: SharedHrChecklistTaskStatus; dueDate: string }[], today: string): HrChecklistProgress {
  let done = 0;
  let overdue = 0;
  for (const t of tasks) {
    if (isClosedHrChecklistTask(t.status)) done += 1;
    else if (hrDaysUntil(t.dueDate, today) < 0) overdue += 1;
  }
  return { done, total: tasks.length, overdue };
}
