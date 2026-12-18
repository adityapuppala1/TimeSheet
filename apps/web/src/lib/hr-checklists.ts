/**
 * Pure helpers for HR checklists (phase 4a). Due dates and overdue state are the SERVER's fields (D13): nothing
 * here reads the browser clock. A due date is a calendar day, so it is formatted in UTC.
 */
import {
  HR_CHECKLIST_KIND_LABELS,
  HR_CHECKLIST_NOTE_MAX,
  HR_CHECKLIST_NOTE_MIN,
  HR_CHECKLIST_OWNER_LABELS,
  hasHiddenFormatting,
  type HrChecklistDocumentState,
  type HrChecklistKind,
  type HrChecklistOwnerRole,
  type HrChecklistProgress,
  type HrChecklistRunStatus,
  type HrChecklistTaskStatus,
  type HrChecklistTaskView
} from "@timesheet/shared";
import { hrExpiryDay } from "./hr-documents";

export type DueTone = "neutral" | "warning" | "danger" | "success";

export const HR_CHECKLIST_NOTE_HELP = "Don't type personal details here.";
export const HR_CHECKLISTS_OFF_BANNER = "Onboarding is switched off, so checklists are read-only.";
export const HR_OFFBOARDING_CHECKLISTS_OFF_BANNER = "Offboarding is switched off, so exit checklists are read-only.";

export const HR_PAYROLL_CHECKLISTS_OFF_BANNER = "Payroll is switched off, so payroll checklists are read-only.";

type ChecklistModule = "onboarding" | "offboarding" | "payroll";

/** The HRMS module a checklist kind follows (plan 6 Task 1 review SF1; plan 7 D12: PAYROLL follows payroll). Null for an unknown kind. */
export function checklistKindModule(kind: string): ChecklistModule | null {
  if (kind === "ONBOARDING") return "onboarding";
  if (kind === "OFFBOARDING") return "offboarding";
  if (kind === "PAYROLL") return "payroll";
  return null;
}

/** Each checklist kind follows its own module switch. An unknown kind is never on. */
export function checklistKindOn(status: { enabled: { onboarding: boolean; offboarding: boolean; payroll?: boolean } } | undefined, kind: string): boolean {
  const mod = checklistKindModule(kind);
  return mod !== null && status?.enabled[mod] === true;
}

const OFF_BANNERS: Record<ChecklistModule, string> = {
  onboarding: HR_CHECKLISTS_OFF_BANNER,
  offboarding: HR_OFFBOARDING_CHECKLISTS_OFF_BANNER,
  payroll: HR_PAYROLL_CHECKLISTS_OFF_BANNER
};
export const checklistKindOffBanner = (kind: string): string => OFF_BANNERS[checklistKindModule(kind) ?? "onboarding"];
export const HR_CHECKLIST_STALE_MESSAGE = "This task was changed by someone else. We reloaded it. Check it, then try again.";

export function dueLabel(task: Pick<HrChecklistTaskView, "dueDate" | "dueState" | "overdueDays">): { text: string; tone: DueTone } {
  if (task.dueState === "done") return { text: "Done", tone: "success" };
  if (task.dueState === "overdue") return { text: task.overdueDays === 1 ? "Overdue by 1 day" : `Overdue by ${task.overdueDays} days`, tone: "danger" };
  if (task.dueState === "today") return { text: "Due today", tone: "warning" };
  return { text: `Due ${hrExpiryDay(task.dueDate)}`, tone: "neutral" };
}

const TASK_STATUS: Record<HrChecklistTaskStatus, string> = { TODO: "To do", DONE: "Done", SKIPPED: "Skipped", BLOCKED: "Blocked" };
export const taskStatusLabel = (status: HrChecklistTaskStatus): string => TASK_STATUS[status];

const DOC_STATE: Record<HrChecklistDocumentState, string> = { missing: "Not on file yet", uploaded: "Uploaded, waiting for HR", verified: "Checked" };
export const documentStateLabel = (state: HrChecklistDocumentState): string => DOC_STATE[state];

export function ownerLabel(task: Pick<HrChecklistTaskView, "ownerRole" | "assignee" | "assigneeInactive">): string {
  if (task.assignee) return task.assigneeInactive ? `${task.assignee.name} (no longer active)` : task.assignee.name;
  return `Unassigned (${HR_CHECKLIST_OWNER_LABELS[task.ownerRole]})`;
}

export function progressLabel(p: HrChecklistProgress): string {
  const base = `${p.done} of ${p.total} done`;
  return p.overdue > 0 ? `${base}, ${p.overdue} overdue` : base;
}

export const kindLabel = (kind: HrChecklistKind): string => `${HR_CHECKLIST_KIND_LABELS[kind]} checklist`;

const RUN_TITLES: Record<HrChecklistKind, string> = { ONBOARDING: "Joining checklist", OFFBOARDING: "Exit checklist", PAYROLL: "Payroll checklist" };
/** The heading of a run, by its kind (an exit run is never "Joining"). */
export const runTitle = (kind: HrChecklistKind): string => RUN_TITLES[kind];

/** The label for a run's anchor date: an exit run is anchored on the last working day. */
export const runDateLabel = (kind: HrChecklistKind, subject: { preJoiner: boolean }): string => {
  if (kind === "OFFBOARDING") return "Last working day";
  return subject.preJoiner ? "Planned join date" : "Join date";
};

/** A note of 3 to 500 characters with no hidden formatting. */
export const noteValid = (note: string): boolean => {
  const n = note.trim().length;
  return n >= HR_CHECKLIST_NOTE_MIN && n <= HR_CHECKLIST_NOTE_MAX && !hasHiddenFormatting(note);
};

const FALLBACK_MESSAGES: Record<string, string> = {
  HR_CHECKLIST_TEMPLATE_NOT_FOUND: "This checklist template is no longer available.",
  HR_CHECKLIST_RUN_NOT_FOUND: "This checklist is no longer available.",
  HR_CHECKLIST_TASK_NOT_FOUND: "This task is no longer available.",
  HR_CHECKLIST_TASK_CHANGED: HR_CHECKLIST_STALE_MESSAGE,
  HR_CHECKLIST_FORBIDDEN: "You can't do that with this checklist.",
  HR_CHECKLIST_OWN_RUN: "Someone else in HR must change your own checklist.",
  HR_CHECKLIST_RUN_EXISTS: "This person already has an open joining checklist.",
  // A pre-joiner's finished joining checklist: it moves to the account at conversion, so no second one starts (4b D8).
  HR_PRE_JOINER_HAS_CHECKLIST: "This joiner already has a joining checklist.",
  HR_CHECKLIST_KIND_UNAVAILABLE: "This kind of checklist isn't available yet.",
  HR_CHECKLIST_DOCUMENT_TYPE: "Choose a document type from the list.",
  HR_CHECKLIST_SUBJECT_INACTIVE: "Checklists can only start for an active person.",
  HR_CHECKLIST_DUE_DATE_RANGE: "Choose a date within a year of the join date.",
  HR_CHECKLIST_ASSIGNEE_INVALID: "Choose an active person.",
  HR_CHECKLIST_ASSIGNEE_SUBJECT: "Only the person's own tasks can be given to them.",
  HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK: "This task is for the new joiner and can't be given to someone else.",
  HR_CHECKLIST_INVALID: "Check the form and try again.",
  HR_CHECKLIST_RATE_LIMITED: "Too many checklist updates in a minute. Wait a moment, then try again.",
  HR_REQUEST_BUSY: "Someone else is changing this right now. Try again in a few seconds.",
  HRMS_MODULE_OFF: "Onboarding is switched off, so you can't do that right now."
};

/**
 * The server's own message for every HR_CHECKLIST_* code (they are fixed text that never echoes input, D14),
 * else a fixed fallback. A code the server sent without a message falls back to this file's wording.
 */
export function checklistServerMessage(error: unknown, fallback = "Something went wrong. Try again."): string {
  const r = (error as { response?: { status?: number; data?: { code?: unknown; message?: unknown } } } | null)?.response;
  const code = r?.data?.code;
  if (typeof code === "string" && (code.startsWith("HR_CHECKLIST_") || Object.hasOwn(FALLBACK_MESSAGES, code))) {
    const message = r?.data?.message;
    if (typeof message === "string" && message.trim() !== "" && code.startsWith("HR_CHECKLIST_") && code !== "HR_CHECKLIST_TASK_CHANGED") return message;
    return FALLBACK_MESSAGES[code] ?? fallback;
  }
  if (r?.status === 429) return FALLBACK_MESSAGES.HR_CHECKLIST_RATE_LIMITED;
  return fallback;
}

export const isTaskChangedError = (error: unknown): boolean =>
  (error as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code === "HR_CHECKLIST_TASK_CHANGED";

const RUN_STATUS: Record<HrChecklistRunStatus, string> = { OPEN: "In progress", DONE: "Done", CANCELLED: "Cancelled" };
export const runStatusLabel = (status: HrChecklistRunStatus): string => RUN_STATUS[status];

/** A task's offset as plain words: "3 days before", "On the day", "1 day after". Pure. */
export function offsetLabel(days: number): string {
  if (days === 0) return "On the day";
  const n = Math.abs(days);
  return `${n} ${n === 1 ? "day" : "days"} ${days < 0 ? "before" : "after"}`;
}

/** Owner roles used by a template's tasks with how many tasks each owns, most first (ties by role name). Pure. */
export function ownerMix(tasks: readonly { ownerRole: HrChecklistOwnerRole }[]): Array<{ role: HrChecklistOwnerRole; count: number }> {
  const counts = new Map<HrChecklistOwnerRole, number>();
  for (const t of tasks) counts.set(t.ownerRole, (counts.get(t.ownerRole) ?? 0) + 1);
  return [...counts.entries()].map(([role, count]) => ({ role, count })).sort((a, b) => b.count - a.count || a.role.localeCompare(b.role));
}
