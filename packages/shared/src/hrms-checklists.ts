/**
 * HRMS phase 4a: the checklist engine contract (spec 3.3, 3.11; plan 4a D1-D4, D7, D9, D13-D15).
 *
 * The kinds, owner roles, statuses, limits, the zod schemas both the web (before sending) and the API
 * (again, after `validate()`, which discards its parse) validate with, and the views the /api/hr
 * checklist routes serve.
 *
 * - A TEMPLATE is a named, ordered list of tasks for one kind, versioned by copy (D3): a run copies its
 *   template's tasks at start and never reads the template again.
 * - A RUN is one person's checklist; its TASKS carry a resolved assignee and a due date relative to the
 *   run's anchor (the join date for ONBOARDING).
 * - The schema carries all three kinds; HR_CHECKLIST_LIVE_KINDS is what the engine serves now (D1).
 *
 * Every refusal message here is FIXED text that never quotes the input: task text, notes and reasons are
 * free text that may hold personal details (D14), and an echo would carry them into toasts and logs.
 *
 * Type-only imports from ./hrms.js; the strict-object helper from ./hrms-documents.js and the hidden
 * formatting rule from ./hrms-policies.js (sibling modules; index.ts re-exports all of them).
 */
import { z } from "zod";
import type { HrPersonRef } from "./hrms.js";
import { hrChecklistActions, type HrChecklistAction } from "./hrms-joining.js";
import { hrStrictObject } from "./hrms-documents.js";
import { HR_HIDDEN_CHARACTERS_MESSAGE, hasHiddenFormatting } from "./hrms-policies.js";
import { HR_PAYROLL_MONTH_PATTERN } from "./hrms-payroll.js";

export const hrChecklistKinds = ["ONBOARDING", "OFFBOARDING", "PAYROLL"] as const;
export type HrChecklistKind = (typeof hrChecklistKinds)[number];
/** D1: the kinds the engine serves now. Phases 6 and 7 widen it (and register their kind in the API's
 *  checklist-kinds.ts); the enum above never changes. Phase 6 adds OFFBOARDING (plan 6 D9), phase 7 PAYROLL (plan 7
 *  D12); the API serves a kind only once it is ALSO registered there. */
export const HR_CHECKLIST_LIVE_KINDS: readonly HrChecklistKind[] = ["ONBOARDING", "OFFBOARDING", "PAYROLL"];
export const HR_CHECKLIST_KIND_LABELS: Record<HrChecklistKind, string> = { ONBOARDING: "Joining", OFFBOARDING: "Exit", PAYROLL: "Monthly payroll" };

/** Who does the work (spec 3.3). Labels, not RoleName values and not permissions (D4). */
export const hrChecklistOwnerRoles = ["HR", "IT", "MANAGER", "EMPLOYEE", "FINANCE", "ADMIN"] as const;
export type HrChecklistOwnerRole = (typeof hrChecklistOwnerRoles)[number];
export const HR_CHECKLIST_OWNER_LABELS: Record<HrChecklistOwnerRole, string> = {
  HR: "HR",
  IT: "IT",
  MANAGER: "Their manager",
  EMPLOYEE: "The person",
  FINANCE: "Finance",
  ADMIN: "Admin"
};
/** D4: the owners a template may name a person for. The manager and the person are found at start. */
export const HR_CHECKLIST_NAMED_OWNER_ROLES: readonly HrChecklistOwnerRole[] = ["HR", "IT", "FINANCE", "ADMIN"];
/** Plan 7 D12: a PAYROLL run's subject is a month, not a person, so its tasks have no manager or employee to give work
 *  to. Its templates accept only these owners (else 422 HR_CHECKLIST_OWNER_INVALID). */
export const HR_CHECKLIST_MONTH_OWNER_ROLES: readonly HrChecklistOwnerRole[] = ["HR", "FINANCE", "ADMIN"];

export const hrChecklistRunStatuses = ["OPEN", "DONE", "CANCELLED"] as const;
export type HrChecklistRunStatus = (typeof hrChecklistRunStatuses)[number];
export const hrChecklistTaskStatuses = ["TODO", "DONE", "SKIPPED", "BLOCKED"] as const;
export type HrChecklistTaskStatus = (typeof hrChecklistTaskStatuses)[number];

export const HR_CHECKLIST_NAME_MIN = 3;
export const HR_CHECKLIST_NAME_MAX = 80;
export const HR_CHECKLIST_DESCRIPTION_MAX = 300;
export const HR_CHECKLIST_TASK_TITLE_MIN = 3;
export const HR_CHECKLIST_TASK_TITLE_MAX = 120;
export const HR_CHECKLIST_TASK_DESCRIPTION_MAX = 500;
export const HR_CHECKLIST_TASKS_MAX = 50;
export const HR_CHECKLIST_OFFSET_MIN = -90;
export const HR_CHECKLIST_OFFSET_MAX = 365;
export const HR_CHECKLIST_NOTE_MIN = 3;
export const HR_CHECKLIST_NOTE_MAX = 500;
/** D6: a joining checklist can start up to this many days after the join date. */
export const HR_CHECKLIST_START_PAST_DAYS = 30;
/** D10: an overdue task is reminded the day after its due date, then at most once per this many days. */
export const HR_CHECKLIST_REMIND_EVERY_DAYS = 7;

/** User.id is VARCHAR(191) and not always a UUID (1b USER_ID_MAX): a person id is any 1-191 characters. */
const PERSON_ID_MAX = 191;

export interface HrChecklistTemplateTaskInput {
  title: string;
  description: string | null;
  ownerRole: HrChecklistOwnerRole;
  /** Only for HR_CHECKLIST_NAMED_OWNER_ROLES; null leaves the task to the HR queue. */
  ownerUserId: string | null;
  offsetDays: number;
  required: boolean;
  /** Never a MEDICAL or POLICY_ACK type (D9; the API checks that). */
  requiresDocumentTypeId: string | null;
  /** Programme phase 5: the part of joining or leaving this task opens. Absent or null = none. */
  action?: HrChecklistAction | null;
}

export interface HrChecklistTemplateInput {
  kind: HrChecklistKind;
  name: string;
  description: string | null;
  /** Order = array order. */
  tasks: HrChecklistTemplateTaskInput[];
}

const NAME_MESSAGE = `Enter a name of ${HR_CHECKLIST_NAME_MIN} to ${HR_CHECKLIST_NAME_MAX} characters.`;
const DESCRIPTION_MESSAGE = `Enter a description of at most ${HR_CHECKLIST_DESCRIPTION_MAX} characters.`;
const TITLE_MESSAGE = `Enter a task title of ${HR_CHECKLIST_TASK_TITLE_MIN} to ${HR_CHECKLIST_TASK_TITLE_MAX} characters.`;
const TASK_DESCRIPTION_MESSAGE = `Enter a task description of at most ${HR_CHECKLIST_TASK_DESCRIPTION_MAX} characters.`;
const TASKS_MESSAGE = `Add between 1 and ${HR_CHECKLIST_TASKS_MAX} tasks.`;
const OFFSET_MESSAGE = `Enter a number of days between ${HR_CHECKLIST_OFFSET_MIN} and ${HR_CHECKLIST_OFFSET_MAX}.`;
const AUTOMATIC_OWNER_MESSAGE = "The manager and the person are found automatically.";
const PERSON_MESSAGE = "Choose a person from the list.";
const NOTE_MESSAGE = `Enter a note of ${HR_CHECKLIST_NOTE_MIN} to ${HR_CHECKLIST_NOTE_MAX} characters.`;
const REASON_MESSAGE = `Enter a reason of ${HR_CHECKLIST_NOTE_MIN} to ${HR_CHECKLIST_NOTE_MAX} characters.`;
const DATE_MESSAGE = "Enter a real date.";
const EDIT_MESSAGE = "Change the owner or the due date.";
const KIND_MESSAGE = "Choose a kind of checklist from the list.";
const OWNER_MESSAGE = "Choose an owner from the list.";
const REQUIRED_MESSAGE = "Choose whether the task is required.";
const DOCUMENT_TYPE_MESSAGE = "Choose a document type from the list.";
const TEMPLATE_MESSAGE = "Choose a checklist template from the list.";
const ARCHIVE_MESSAGE = "Choose whether the template is archived.";

const noHidden = (text: string) => !hasHiddenFormatting(text);

/** Trimmed, min..max, no hidden formatting. */
const requiredText = (min: number, max: number, message: string) =>
  z.string(message).trim().min(min, message).max(max, message).refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE);

/** Trimmed; blank (after trimming) is null, never "". */
const optionalText = (max: number, message: string) =>
  z
    .string(message)
    .trim()
    .max(max, message)
    .refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE)
    .transform((s) => (s === "" ? null : s))
    .nullable();

/** A person id: 1-191 characters, as given (the API resolves it to the canonical id). */
const personId = z.string(PERSON_MESSAGE).min(1, PERSON_MESSAGE).max(PERSON_ID_MAX, PERSON_MESSAGE);

const isRealDay = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** YYYY-MM-DD, a real calendar day. One check, so a refused date carries exactly one (fixed) message. */
const calendarDay = z
  .string(DATE_MESSAGE)
  .refine((s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && isRealDay(s) && s >= "1900-01-01" && s <= "2100-12-31", DATE_MESSAGE);

const templateTaskSchema = hrStrictObject({
  title: requiredText(HR_CHECKLIST_TASK_TITLE_MIN, HR_CHECKLIST_TASK_TITLE_MAX, TITLE_MESSAGE),
  description: optionalText(HR_CHECKLIST_TASK_DESCRIPTION_MAX, TASK_DESCRIPTION_MESSAGE),
  ownerRole: z.enum(hrChecklistOwnerRoles, OWNER_MESSAGE),
  ownerUserId: personId.nullable(),
  offsetDays: z.number(OFFSET_MESSAGE).int(OFFSET_MESSAGE).min(HR_CHECKLIST_OFFSET_MIN, OFFSET_MESSAGE).max(HR_CHECKLIST_OFFSET_MAX, OFFSET_MESSAGE),
  required: z.boolean(REQUIRED_MESSAGE),
  requiresDocumentTypeId: z.uuid(DOCUMENT_TYPE_MESSAGE).nullable(),
  action: z.enum(hrChecklistActions, "Choose what the task opens from the list.").nullable().optional()
}).superRefine((task, ctx) => {
  // D4: the manager and the person are resolved at start; only the named owners may name someone.
  if (task.ownerUserId !== null && !HR_CHECKLIST_NAMED_OWNER_ROLES.includes(task.ownerRole)) {
    ctx.addIssue({ code: "custom", path: ["ownerUserId"], message: AUTOMATIC_OWNER_MESSAGE });
  }
});

/** A template create or edit (D3): the name, description and the whole ordered task list. Strict, every
 *  key required. The kind is any of the three: the live gate is the API's (422 HR_CHECKLIST_KIND_UNAVAILABLE). */
export const hrChecklistTemplateInputSchema: z.ZodType<HrChecklistTemplateInput> = hrStrictObject({
  kind: z.enum(hrChecklistKinds, KIND_MESSAGE),
  name: requiredText(HR_CHECKLIST_NAME_MIN, HR_CHECKLIST_NAME_MAX, NAME_MESSAGE),
  description: optionalText(HR_CHECKLIST_DESCRIPTION_MAX, DESCRIPTION_MESSAGE),
  tasks: z.array(templateTaskSchema, TASKS_MESSAGE).min(1, TASKS_MESSAGE).max(HR_CHECKLIST_TASKS_MAX, TASKS_MESSAGE)
});

export const hrChecklistArchiveSchema: z.ZodType<{ archived: boolean }> = hrStrictObject({
  archived: z.boolean(ARCHIVE_MESSAGE)
});

/** 4a D6 / 4b D10 / plan 7 D12: a start names exactly one subject, a user, a pre-joiner or a payroll month. */
export type HrChecklistStartInput =
  | { templateId: string; subjectUserId: string; preJoinerId?: undefined; payrollMonth?: undefined }
  | { templateId: string; preJoinerId: string; subjectUserId?: undefined; payrollMonth?: undefined }
  | { templateId: string; payrollMonth: string; subjectUserId?: undefined; preJoinerId?: undefined };

/** Plan 7 D12: a payroll month as "YYYY-MM". */
const MONTH_MESSAGE = "Choose a month from the list.";
const payrollMonth = z.string(MONTH_MESSAGE).regex(HR_PAYROLL_MONTH_PATTERN, MONTH_MESSAGE);

/** D6: HR starts a checklist from a template for a person: a user (`subjectUserId`) or, from 4b, a pre-joiner
 *  (`preJoinerId`, plan 4b D10); from phase 7 a PAYROLL template for a month (`payrollMonth`, plan 7 D12). Exactly one of
 *  the three; neither or more than one is PERSON_MESSAGE. */
export const hrChecklistStartSchema: z.ZodType<HrChecklistStartInput> = hrStrictObject({
  templateId: z.uuid(TEMPLATE_MESSAGE),
  subjectUserId: personId.optional(),
  preJoinerId: personId.optional(),
  payrollMonth: payrollMonth.optional()
})
  .superRefine((value, ctx) => {
    const named = [value.subjectUserId, value.preJoinerId, value.payrollMonth].filter((v) => v !== undefined).length;
    if (named !== 1) ctx.addIssue({ code: "custom", message: PERSON_MESSAGE });
  })
  .transform(({ templateId, subjectUserId, preJoinerId, payrollMonth: month }): HrChecklistStartInput => {
    if (month !== undefined) return { templateId, payrollMonth: month };
    return subjectUserId === undefined ? { templateId, preJoinerId: preJoinerId ?? "" } : { templateId, subjectUserId };
  });

/** D7: cancelling a run needs a reason (free text, D14: never audited or mailed). */
export const hrChecklistCancelSchema: z.ZodType<{ reason: string }> = hrStrictObject({
  reason: requiredText(HR_CHECKLIST_NOTE_MIN, HR_CHECKLIST_NOTE_MAX, REASON_MESSAGE)
});

/** D7: Done takes an optional note; blank (after trimming) is absent. */
export const hrChecklistDoneSchema: z.ZodType<{ note?: string }> = hrStrictObject({
  note: z
    .string(NOTE_MESSAGE)
    .trim()
    .refine(noHidden, HR_HIDDEN_CHARACTERS_MESSAGE)
    .refine((s) => s === "" || (s.length >= HR_CHECKLIST_NOTE_MIN && s.length <= HR_CHECKLIST_NOTE_MAX), NOTE_MESSAGE)
    .transform((s) => (s === "" ? undefined : s))
    .optional()
});

/** D7: block and skip need a note. */
export const hrChecklistNoteSchema: z.ZodType<{ note: string }> = hrStrictObject({
  note: requiredText(HR_CHECKLIST_NOTE_MIN, HR_CHECKLIST_NOTE_MAX, NOTE_MESSAGE)
});

/** HR changes a task's owner (null = back to the HR queue) and/or its due date (YYYY-MM-DD). At least one. */
export const hrChecklistTaskEditSchema: z.ZodType<{ assigneeId?: string | null; dueDate?: string }> = hrStrictObject({
  assigneeId: personId.nullable().optional(),
  dueDate: calendarDay.optional()
}).superRefine((value, ctx) => {
  if (value.assigneeId === undefined && value.dueDate === undefined) ctx.addIssue({ code: "custom", message: EDIT_MESSAGE });
});

// ---------------------------------------------------------------------------------------------
// Views. Server-computed due state (D13), document state in words only (D9, S6): never a document
// id, a file name or a link.
// ---------------------------------------------------------------------------------------------

export type HrChecklistDueState = "done" | "overdue" | "today" | "upcoming";
export type HrChecklistDocumentState = "missing" | "uploaded" | "verified";

export interface HrChecklistTemplateTaskView {
  id: string;
  title: string;
  description: string | null;
  ownerRole: HrChecklistOwnerRole;
  owner: HrPersonRef | null;
  offsetDays: number;
  required: boolean;
  requiresDocumentType: { id: string; name: string } | null;
  action: HrChecklistAction | null;
}

export interface HrChecklistTemplateView {
  id: string;
  kind: HrChecklistKind;
  name: string;
  description: string | null;
  version: number;
  archived: boolean;
  /** The migration's seeded template (it has a code). */
  seeded: boolean;
  taskCount: number;
  updatedAt: string;
  can: { edit: boolean; archive: boolean; start: boolean };
}

export interface HrChecklistTemplateDetailView extends HrChecklistTemplateView {
  tasks: HrChecklistTemplateTaskView[];
}

export interface HrChecklistTaskView {
  id: string;
  title: string;
  description: string | null;
  ownerRole: HrChecklistOwnerRole;
  assignee: HrPersonRef | null;
  /** The assignee is no longer an active human (computed at read time, D4): the task is in the HR queue. */
  assigneeInactive: boolean;
  /** YYYY-MM-DD. */
  dueDate: string;
  dueState: HrChecklistDueState;
  overdueDays: number;
  status: HrChecklistTaskStatus;
  required: boolean;
  note: string | null;
  doneAt: string | null;
  doneBy: HrPersonRef | null;
  documentRequirement: { typeName: string; state: HrChecklistDocumentState } | null;
  action: HrChecklistAction | null;
  can: { complete: boolean; block: boolean; unblock: boolean; skip: boolean; reopen: boolean; edit: boolean };
}

export interface HrChecklistProgress {
  done: number;
  total: number;
  overdue: number;
}

/**
 * A run's subject as the views name it (plan 4b D10): a user, or a pre-joiner (`preJoiner` true). For a
 * pre-joiner the id is the pre-joiner id and `avatarUrl` is null; the web links it to
 * /app/people/onboarding/<id>, never to /app/people/<id>. `active`: an active human user, or a pre-joiner
 * who is OFFERED or ACCEPTED.
 */
export type HrChecklistSubjectRef = HrPersonRef & {
  active: boolean;
  preJoiner: boolean;
  /** Plan 7 D12: set only on a PAYROLL run, whose subject is a month ("YYYY-MM"), not a person. Then the id is "", the
   *  name reads "November 2026 payroll", `active` is true and `preJoiner` false; the web links it to the month page. */
  month?: string;
};

export interface HrChecklistRunSummary {
  id: string;
  kind: HrChecklistKind;
  subject: HrChecklistSubjectRef;
  templateName: string;
  templateVersion: number;
  /** YYYY-MM-DD. */
  anchorDate: string;
  status: HrChecklistRunStatus;
  progress: HrChecklistProgress;
  startedAt: string;
  completedAt: string | null;
  cancelledAt: string | null;
}

export interface HrChecklistRunView extends HrChecklistRunSummary {
  tasks: HrChecklistTaskView[];
  cancelReason: string | null;
  can: { cancel: boolean };
}

export interface HrChecklistRunsPage {
  items: HrChecklistRunSummary[];
  nextCursor: string | null;
}

export interface HrUnassignedChecklistTask {
  runId: string;
  kind: HrChecklistKind;
  subject: HrChecklistSubjectRef;
  task: HrChecklistTaskView;
}

export interface HrUnassignedChecklistPage {
  items: HrUnassignedChecklistTask[];
  nextCursor: string | null;
}

/** D15: what an assignee gets. No run id, no other tasks, no anchor. */
export interface HrMyChecklistTask {
  kind: HrChecklistKind;
  subject: HrPersonRef;
  task: HrChecklistTaskView;
}

/** Open tasks of enabled kinds, overdue first, then by due date. */
export interface HrMyChecklistTasksView {
  items: HrMyChecklistTask[];
}

/** HRMS round 3: one of the caller's OWN joining or exit checklists, as My profile shows it. Counts only: no run id, no task
 *  titles, owners, notes or anyone else's data. */
export interface HrMyChecklistRun {
  templateName: string;
  kind: "ONBOARDING" | "OFFBOARDING";
  status: HrChecklistRunStatus;
  done: number;
  total: number;
  startedAt: string;
}

export interface HrMyChecklistRunsView {
  items: HrMyChecklistRun[];
}
