/**
 * WHAT: the checklist engine's read views (spec 3.3, 3.11 "My tasks"; plan 4a Task 3, D1, D4, D5, D9, D12,
 * D13, D15, S6): HR's runs list, one run with its tasks, one person's runs, the HR queue (tasks nobody
 * owns), and the signed-in person's own open tasks. Plus the one task view builder every module of the
 * engine uses (task actions in Task 4 return it).
 *
 * THE RULES:
 *   - Gates check permission KEYS, never role names. HR reads need hr:view (403 HR_CHECKLIST_FORBIDDEN);
 *     the person list also goes through visibleHrSubject (404 HR_PERSON_NOT_FOUND). My tasks needs only a
 *     signed-in active human. No module gate on a read (D12): HR reads work while a kind's module is off,
 *     but nothing then offers a write (`can` all false), and My tasks omits that kind (nobody is asked).
 *   - D1: a run of a kind that is not live is not there at all: absent from every list, 404 by id.
 *   - D4: the HR queue is computed at READ time: open tasks of open runs whose assignee is null or no
 *     longer an active human. Nothing is written when someone leaves.
 *   - D9/S6: a task that needs a document shows the type's NAME and a state word (missing, uploaded,
 *     verified), never a document id, a file name or a link. On-file documents only (not deleted, not
 *     purged, not REJECTED). A type that became MEDICAL after the template was saved is shown to nobody
 *     without hr:documents:sensitive (documentRequirement null), and its documents are not even read.
 *   - D13: "today" is the server zone's day; every task view carries dueState and overdueDays, every run
 *     view its progress. The web never reads the browser clock for due dates.
 *   - D15: My tasks gives the assignee their own open tasks only: the task, the kind and the subject's name
 *     and avatar. Never the run id, the run's other tasks, the template or the anchor date.
 *   - No N+1: every list is one bounded query, then ONE batched read each for the people, the document
 *     types, the document states and (for run summaries) the task progress.
 *   - THE SECOND SUBJECT (plan 4b D10): a run's subject is a user or a pre-joiner. A pre-joiner subject is
 *     named by ONE batched pre-joiner read (id, name, status: never the personal email or the phone, D2) as
 *     HrChecklistSubjectRef { id: the pre-joiner id, avatarUrl null, active while OFFERED or ACCEPTED,
 *     preJoiner true }; the web links it to the pre-joiner page. Its task's document state (D9) is read from
 *     the pre-joiner's on-file documents (HrDocument.preJoinerId). A WITHDRAWN (or JOINED) pre-joiner's run
 *     counts as an inactive subject: its tasks leave My tasks and the HR queue, as a deactivated joiner's do.
 *   - THE THIRD SUBJECT (plan 7 D12): a PAYROLL run's subject is a month (payrollMonth). It is named
 *     HrChecklistSubjectRef { id "", name "November 2026 payroll", avatarUrl null, active true, preJoiner false,
 *     month "2026-11" }. WHO SEES IT: hr:payroll holders (in every HR list, the queue and by id) and its task
 *     assignees (My tasks), never hr:view alone: to anyone else it is absent from every list and 404 by id. HR's
 *     power over it (skip, reopen, edit, cancel) is hr:payroll too, not hr:manage (hrChecklistRunPower). The HR
 *     reads take hr:view OR hr:payroll; each then sees only the kinds it may read (hrChecklistRunReadable).
 */
import type { Prisma } from "@prisma/client";
import {
  hrStrictObject,
  isHealthHrDocumentType,
  permissions,
  type HrChecklistAction,
  type HrChecklistDocumentState,
  type HrChecklistKind as SharedHrChecklistKind,
  type HrChecklistOwnerRole as SharedHrChecklistOwnerRole,
  type HrChecklistProgress,
  type HrChecklistRunStatus as SharedHrChecklistRunStatus,
  type HrChecklistRunSummary,
  type HrChecklistRunsPage,
  type HrChecklistRunView,
  type HrChecklistSubjectRef,
  type HrChecklistTaskStatus as SharedHrChecklistTaskStatus,
  type HrChecklistTaskView,
  type HrDocumentCategory as SharedHrDocumentCategory,
  type HrMyChecklistTasksView,
  type HrMyChecklistRun,
  type HrMyChecklistRunsView,
  type HrmsStatus,
  type HrPersonRef,
  type HrUnassignedChecklistPage
} from "@timesheet/shared";
import { z } from "zod";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { sameUserId } from "../hr-change/eligibility.js";
import type { HrActor } from "../hr-change/registry.js";
import { isHrAssetKeeper } from "../hr-assets/keepers.js";
import { visibleHrSubject } from "../hr-profile/profile.service.js";
import { getHrmsStatus } from "../hrms-settings.service.js";
import { isHrPreJoinerActive } from "../hr-pre-joiners/pre-joiner-rules.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { hrChecklistKindSpec, isHrChecklistMonthKind, liveHrChecklistKindSpecs, requireHrChecklistKind, type HrChecklistKindSpec } from "./checklist-kinds.js";
import {
  HR_CHECKLIST_ACTIVE_HUMAN_WHERE,
  hrChecklistDocumentState,
  hrChecklistDueState,
  hrChecklistProgress,
  isHrChecklistActiveHuman,
  isHrChecklistTaskOnOwnSubject,
  isOpenHrChecklistTask
} from "./checklist-rules.js";

/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;
const TAKE_DEFAULT = 25;
const TAKE_MAX = 50;
/** One person's runs, newest first. */
const PERSON_RUNS_MAX = 20;
/** The open runs the HR queue looks through (the digest's reconcile bound, D8). */
const OPEN_RUNS_MAX = 2000;
/** My tasks: at most this many items. */
const MY_TASKS_MAX = 200;

const OPEN_TASK_STATUSES = ["TODO", "BLOCKED"] as const;
/** On-file document statuses (D9): REJECTED counts for nothing, so it is never read. */
const ON_FILE_STATUSES = ["PENDING", "VERIFIED", "NOT_REQUIRED"] as const;
/** What opens the asset register. */
const ASSET_ACTIONS: readonly (string | null)[] = ["ASSETS", "ASSETS_BACK"] satisfies HrChecklistAction[];
const RUN_STATUS_OF = { open: "OPEN", done: "DONE", cancelled: "CANCELLED" } as const;

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const lower = (id: string) => id.toLowerCase();
/** A @db.Date column as its day key (Prisma returns it at UTC midnight). */
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** "Today" for the engine (D13): the server zone's day. */
export function hrChecklistToday(now: Date = new Date()): string {
  return todayKeyFor(now, null, serverTimezone);
}

/* ------------------------------------------------------------------ *
 * Errors (fixed texts, stable codes; never a name, a title or an id)
 * ------------------------------------------------------------------ */

const readForbidden = () => new AppError(403, "You can't view HR checklists.", { code: "HR_CHECKLIST_FORBIDDEN" });
/** 404 HR_CHECKLIST_RUN_NOT_FOUND "Checklist not found." Exported for the run and task services. */
export const hrChecklistRunNotFound = () => new AppError(404, "Checklist not found.", { code: "HR_CHECKLIST_RUN_NOT_FOUND" });
const cursorInvalid = () => new AppError(422, "This list has changed. Reload it.", { code: "HR_CURSOR_INVALID" });

/* ------------------------------------------------------------------ *
 * Rows
 * ------------------------------------------------------------------ */

/** What every task read selects. Exported for the task actions (Task 4). */
export const HR_CHECKLIST_TASK_SELECT = {
  id: true,
  runId: true,
  title: true,
  description: true,
  ownerRole: true,
  assigneeId: true,
  assigneeSource: true,
  offsetDays: true,
  dueDate: true,
  required: true,
  requiresDocumentTypeId: true,
  action: true,
  sortOrder: true,
  status: true,
  note: true,
  doneById: true,
  doneAt: true
} as const satisfies Prisma.HrChecklistTaskSelect;

export type TaskRow = Prisma.HrChecklistTaskGetPayload<{ select: typeof HR_CHECKLIST_TASK_SELECT }>;

/** What every run read selects. Exported for the task actions (Task 4). */
export const HR_CHECKLIST_RUN_SELECT = {
  id: true,
  templateVersion: true,
  templateName: true,
  kind: true,
  subjectUserId: true,
  preJoinerId: true,
  payrollMonth: true,
  anchorDate: true,
  status: true,
  cancelReason: true,
  completedAt: true,
  cancelledAt: true,
  createdAt: true
} as const satisfies Prisma.HrChecklistRunSelect;

export type RunRow = Prisma.HrChecklistRunGetPayload<{ select: typeof HR_CHECKLIST_RUN_SELECT }>;

const PERSON_SELECT = { id: true, name: true, avatarUrl: true, status: true, deletedAt: true, isAgent: true } as const satisfies Prisma.UserSelect;

interface Person {
  ref: HrPersonRef;
  active: boolean;
}

/** A run's subject columns (4b D10): a user's run has subjectUserId, a pre-joiner's preJoinerId (absent reads as null); plan 7 D12
 *  a payroll month's run payrollMonth. `kind` (optional) is the run's kind, which also marks a month run. */
export interface RunSubjectIds {
  subjectUserId: string | null;
  preJoinerId?: string | null;
  payrollMonth?: string | null;
  kind?: string;
}

/** Plan 7 D12: a run whose subject is a payroll month (its payrollMonth is set, or its kind's subject is a month). */
export function isHrChecklistMonthRun(run: { payrollMonth?: string | null; kind?: string }): boolean {
  if (run.payrollMonth !== undefined && run.payrollMonth !== null && run.payrollMonth !== "") return true;
  const spec = run.kind === undefined ? null : hrChecklistKindSpec(run.kind);
  return spec !== null && isHrChecklistMonthKind(spec);
}

/** Plan 7 D12: who reads runs of this kind as HR. A month kind: hr:payroll. Every other kind: hr:view. */
export function hrChecklistRunReadable(actor: HrActor, spec: Pick<HrChecklistKindSpec, "subjectKind">): boolean {
  return isHrChecklistMonthKind(spec) ? actor.permissions.includes(permissions.HR_PAYROLL) : actor.permissions.includes(permissions.HR_VIEW);
}

/** HR power over a run (skip, reopen, edit, cancel): hr:manage AND hr:view (HR acts on what it can read); for a month run
 *  (plan 7 D12) hr:payroll. Exported for the run and task services. */
export function hrChecklistRunPower(actor: HrActor, run: { payrollMonth?: string | null; kind?: string }): boolean {
  if (isHrChecklistMonthRun(run)) return actor.permissions.includes(permissions.HR_PAYROLL);
  return actor.permissions.includes(permissions.HR_MANAGE) && actor.permissions.includes(permissions.HR_VIEW);
}

/** Sees every person on a run's tasks: hr:view, or hr:payroll on a month run (D15 otherwise). */
const seesEveryone = (actor: HrActor, run: { payrollMonth?: string | null; kind?: string }): boolean =>
  isHrChecklistMonthRun(run) ? actor.permissions.includes(permissions.HR_PAYROLL) : actor.permissions.includes(permissions.HR_VIEW);

/** The lookups a task view reads from: built by ONE batched read each (loadHrChecklistLookups). */
export interface HrChecklistLookups {
  /** By lower-cased id. Deactivated and deleted people included: a view must still say who a task was for. */
  people: ReadonlyMap<string, Person>;
  /** By lower-cased type id; only the types this viewer may see named (D9). */
  types: ReadonlyMap<string, string>;
  /** By `<subject key>\u0000<lower type id>` (documentKey). */
  documents: ReadonlyMap<string, HrChecklistDocumentState>;
  /** 4b D10: pre-joiner subjects by lower-cased id (name and active state only). Absent: none was read. */
  preJoiners?: ReadonlyMap<string, Person>;
  /** Programme phase 5 D23: the viewer runs the asset register without an HR role. Read only when a task opens it. */
  assetKeeper?: boolean;
}

export interface TaskViewContext extends HrChecklistLookups {
  actor: HrActor;
  /** YYYY-MM-DD, the server zone's day (D13). */
  today: string;
  /** The task's run as it is now. */
  run: { status: SharedHrChecklistRunStatus } & RunSubjectIds;
  /** The run's kind's module is enabled: no write is offered while it is off (D12). */
  moduleOn: boolean;
}

/** A pre-joiner's run (4b D10): no subject user and a pre-joiner id. Its pre-joiner id, else null (a user's run, or none). Reads never
 *  throw on a malformed row (a list must still answer); the write paths use hrChecklistSubjectOf, which does. */
const preJoinerOfRun = (run: RunSubjectIds): string | null => (run.subjectUserId === null && run.preJoinerId ? run.preJoinerId : null);
/** The key of a subject's documents: a user's by id, a pre-joiner's by "prejoiner:" + id (the two id spaces never mix). */
const subjectDocKey = (run: RunSubjectIds): string | null => {
  const preJoinerId = preJoinerOfRun(run);
  if (preJoinerId !== null) return `prejoiner:${lower(preJoinerId)}`;
  return run.subjectUserId === null ? null : lower(run.subjectUserId);
};
const documentKey = (subjectKey: string, typeId: string) => `${subjectKey}\u0000${lower(typeId)}`;

async function loadPeople(db: Prisma.TransactionClient, ids: Iterable<string | null>): Promise<Map<string, Person>> {
  const wanted = [...new Set([...ids].filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db.user.findMany({ where: { id: { in: wanted } }, select: PERSON_SELECT });
  return new Map(rows.map((u) => [lower(u.id), { ref: { id: u.id, name: u.name, avatarUrl: u.avatarUrl }, active: isHrChecklistActiveHuman(u) }]));
}

/** 4b D10: the pre-joiner subjects of `runs`, ONE read (id, name and status only: never the personal email or the phone, D2). */
async function loadPreJoiners(db: Prisma.TransactionClient, runs: Iterable<RunSubjectIds>): Promise<Map<string, Person>> {
  const wanted = [...new Set([...runs].map(preJoinerOfRun).filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db.hrPreJoiner.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, status: true } });
  return new Map(rows.map((p) => [lower(p.id), { ref: { id: p.id, name: p.name, avatarUrl: null }, active: isHrPreJoinerActive(p.status) }]));
}

/** D9: the on-file documents of the needed (owner, type) pairs, by documentKey. `owner` is "userId" or (4b) "preJoinerId". */
async function onFileDocuments(
  db: Prisma.TransactionClient,
  owner: "userId" | "preJoinerId",
  ownerIds: readonly string[],
  typeIds: readonly string[],
  keyOf: (ownerId: string) => string
): Promise<Map<string, { status: string }[]>> {
  const byKey = new Map<string, { status: string }[]>();
  if (ownerIds.length === 0) return byKey;
  const rows = await db.hrDocument.findMany({
    where: { [owner]: { in: [...ownerIds] }, typeId: { in: [...typeIds] }, deletedAt: null, purgedAt: null, isCurrent: { not: false }, status: { in: [...ON_FILE_STATUSES] } },
    select: { userId: true, preJoinerId: true, typeId: true, status: true }
  });
  for (const r of rows) {
    const ownerId = r[owner];
    if (ownerId === null) continue;
    const key = documentKey(keyOf(ownerId), r.typeId);
    byKey.set(key, [...(byKey.get(key) ?? []), { status: r.status }]);
  }
  return byKey;
}

/**
 * The lookups for `items` (each task with its run's subject), plus `extraPeople` (subjects of runs listed without tasks):
 * one read of the people, one of the document types, one of the on-file documents (D9). A health type is named only to a
 * viewer holding hr:documents:sensitive, and its documents are read for nobody else. Exported for the task actions (Task 4).
 * 4b D10: an item of a pre-joiner's run (preJoinerId) reads that pre-joiner (one read, with `extraPreJoiners`) and its documents.
 */
export async function loadHrChecklistLookups(
  db: Prisma.TransactionClient,
  actor: HrActor,
  items: readonly ({ task: TaskRow } & RunSubjectIds)[],
  extraPeople: readonly (string | null)[] = [],
  extraPreJoiners: readonly (string | null)[] = []
): Promise<HrChecklistLookups> {
  const typeIds = [...new Set(items.map((i) => i.task.requiresDocumentTypeId).filter((id): id is string => id !== null))];
  const personIds = [...items.flatMap((i) => [i.task.assigneeId, i.task.doneById, i.subjectUserId]), ...extraPeople];
  const preJoinerRuns = [...items, ...extraPreJoiners.map((preJoinerId) => ({ subjectUserId: null, preJoinerId }))];
  const asksKeeper = !holds(actor, permissions.HR_VIEW) && items.some((i) => ASSET_ACTIONS.includes(i.task.action));
  const [assetKeeper, people, preJoiners, typeRows] = await Promise.all([
    asksKeeper ? isHrAssetKeeper(actor, db) : false,
    loadPeople(db, personIds),
    loadPreJoiners(db, preJoinerRuns),
    typeIds.length === 0 ? Promise.resolve([]) : db.hrDocumentType.findMany({ where: { id: { in: typeIds } }, select: { id: true, name: true, category: true } })
  ]);
  const seesHealth = holds(actor, permissions.HR_DOCUMENTS_SENSITIVE);
  const visible = typeRows.filter((t) => seesHealth || !isHealthHrDocumentType({ category: t.category as SharedHrDocumentCategory }));
  const types = new Map(visible.map((t) => [lower(t.id), t.name]));
  const needs = items.filter((i) => subjectDocKey(i) !== null && i.task.requiresDocumentTypeId !== null && types.has(lower(i.task.requiresDocumentTypeId)));
  const needTypes = [...new Set(needs.map((i) => i.task.requiresDocumentTypeId as string))];
  const userIds = [...new Set(needs.flatMap((i) => (preJoinerOfRun(i) === null && i.subjectUserId !== null ? [i.subjectUserId] : [])))];
  const preJoinerIds = [...new Set(needs.flatMap((i) => { const id = preJoinerOfRun(i); return id === null ? [] : [id]; }))];
  const [userDocs, preJoinerDocs] = await Promise.all([
    onFileDocuments(db, "userId", userIds, needTypes, lower),
    onFileDocuments(db, "preJoinerId", preJoinerIds, needTypes, (id) => `prejoiner:${lower(id)}`)
  ]);
  const documents = new Map<string, HrChecklistDocumentState>();
  for (const [key, docs] of [...userDocs, ...preJoinerDocs]) documents.set(key, hrChecklistDocumentState(docs));
  return { people, types, documents, preJoiners, assetKeeper };
}

/* ------------------------------------------------------------------ *
 * Views
 * ------------------------------------------------------------------ */

/** HR power over a checklist: hrChecklistRunPower (hr:manage AND hr:view; hr:payroll for a month run). */
const holdsHrPower = (actor: HrActor, run: { payrollMonth?: string | null; kind?: string }) => hrChecklistRunPower(actor, run);

/**
 * D15: a viewer without hr:view (an assignee on My work, or answered by their own task action) learns no other person through a
 * task: the assignee and doneBy are shown only when they are the viewer themselves. HR (hr:view) sees them all.
 */
const shownTo = (id: string | null, ctx: TaskViewContext): id is string => id !== null && (seesEveryone(ctx.actor, ctx.run) || sameUserId(ctx.actor.id, id));
const personFor = (id: string | null, ctx: TaskViewContext): Person | undefined => (shownTo(id, ctx) ? ctx.people.get(lower(id)) : undefined);

const NO_POWERS: HrChecklistTaskView["can"] = Object.freeze({ complete: false, block: false, unblock: false, skip: false, reopen: false, edit: false });

/**
 * D5/D7 for this actor. The assignee (an active human, matched with sameUserId) completes, blocks and unblocks their own task;
 * an hr:manage holder does all of that and skips, reopens and edits, except on a run whose subject they are ("no hr:manage power
 * on your own run": completing a task assigned to you stays allowed). Only an OPEN run takes actions, except reopen, which a DONE
 * run also takes (it reopens the run). Nothing while the kind's module is off (D12).
 */
function taskPowers(row: TaskRow, ctx: TaskViewContext): HrChecklistTaskView["can"] {
  if (!ctx.moduleOn) return NO_POWERS;
  const status = row.status as SharedHrChecklistTaskStatus;
  const open = ctx.run.status === "OPEN";
  const pending = isOpenHrChecklistTask(status);
  const assignee = row.assigneeId !== null && sameUserId(ctx.actor.id, row.assigneeId) && (ctx.people.get(lower(row.assigneeId))?.active ?? false);
  const ownRun = ctx.run.subjectUserId !== null && sameUserId(ctx.actor.id, ctx.run.subjectUserId);
  const hr = holdsHrPower(ctx.actor, ctx.run) && !ownRun;
  const acts = open && (assignee || hr);
  // 4b: a closed task of a WITHDRAWN or JOINED pre-joiner's run is never reopened (409 HR_PRE_JOINER_CLOSED; task.service).
  const preJoinerId = preJoinerOfRun(ctx.run);
  const subjectOpen = preJoinerId === null || (ctx.preJoiners?.get(lower(preJoinerId))?.active ?? false);
  return {
    complete: acts && pending,
    block: acts && status === "TODO",
    unblock: acts && status === "BLOCKED",
    skip: open && hr && pending,
    reopen: hr && ctx.run.status !== "CANCELLED" && !pending && subjectOpen,
    edit: open && hr && pending
  };
}

/** D9: the type's name and the state word, or null (no requirement, or a type this viewer may not see named). */
function documentRequirement(row: TaskRow, ctx: TaskViewContext): HrChecklistTaskView["documentRequirement"] {
  if (row.requiresDocumentTypeId === null) return null;
  const typeName = ctx.types.get(lower(row.requiresDocumentTypeId));
  if (typeName === undefined) return null;
  const subjectKey = subjectDocKey(ctx.run);
  const state = subjectKey === null ? "missing" : (ctx.documents.get(documentKey(subjectKey, row.requiresDocumentTypeId)) ?? "missing");
  return { typeName, state };
}

/** Programme phase 5 D14: what the task opens. The register refuses whoever is neither HR nor a keeper, so they are not sent there; the
 *  person themselves goes to their own equipment. */
function actionFor(row: TaskRow, ctx: TaskViewContext): HrChecklistAction | null {
  if (!ASSET_ACTIONS.includes(row.action)) return row.action as HrChecklistAction | null;
  const own = ctx.run.subjectUserId !== null && sameUserId(ctx.actor.id, ctx.run.subjectUserId);
  return own || ctx.assetKeeper === true || holds(ctx.actor, permissions.HR_VIEW) ? (row.action as HrChecklistAction) : null;
}

/** The one task view builder (D9, D13): dueState, documentRequirement words, `can` from D5/D7 for this actor. Exported for Task 4. */
export function hrChecklistTaskView(row: TaskRow, ctx: TaskViewContext): HrChecklistTaskView {
  const status = row.status as SharedHrChecklistTaskStatus;
  const dueDate = dayKey(row.dueDate);
  const assignee = personFor(row.assigneeId, ctx);
  const doneBy = personFor(row.doneById, ctx);
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    ownerRole: row.ownerRole as SharedHrChecklistOwnerRole,
    assignee: assignee?.ref ?? null,
    // Only for a viewer shown the assignee (D15): nobody else learns that a task's owner left.
    assigneeInactive: shownTo(row.assigneeId, ctx) && !(assignee?.active ?? false),
    dueDate,
    ...hrChecklistDueState(status, dueDate, ctx.today),
    status,
    required: row.required,
    note: row.note,
    doneAt: row.doneAt?.toISOString() ?? null,
    doneBy: doneBy?.ref ?? null,
    documentRequirement: documentRequirement(row, ctx),
    action: actionFor(row, ctx),
    can: taskPowers(row, ctx)
  };
}

/** The people and pre-joiners a subject is named from. */
type Subjects = Pick<HrChecklistLookups, "people" | "preJoiners">;

/** A subject as the views name them. A run whose subject row is gone still lists (a fixed name, never an id in text).
 *  A user subject has `preJoiner` false; a pre-joiner subject (4b D10) the pre-joiner id, its name, no avatar and `preJoiner` true. */
function subjectOf(subjects: Subjects, run: RunSubjectIds): HrChecklistSubjectRef {
  // Plan 7 D12: a month, never a person (no id, no avatar, never inactive).
  if (run.payrollMonth) return { id: "", name: `${payrollMonthLabel(run.payrollMonth)} payroll`, avatarUrl: null, active: true, preJoiner: false, month: run.payrollMonth };
  const preJoinerId = preJoinerOfRun(run);
  if (preJoinerId !== null) {
    const preJoiner = subjects.preJoiners?.get(lower(preJoinerId));
    if (!preJoiner) return { id: preJoinerId, name: "Unknown person", avatarUrl: null, active: false, preJoiner: true };
    return { ...preJoiner.ref, avatarUrl: null, active: preJoiner.active, preJoiner: true };
  }
  const person = run.subjectUserId === null ? undefined : subjects.people.get(lower(run.subjectUserId));
  if (!person) return { id: run.subjectUserId ?? "", name: "Unknown person", avatarUrl: null, active: false, preJoiner: false };
  return { ...person.ref, active: person.active, preJoiner: false };
}

function runSummary(row: RunRow, subjects: Subjects, progress: HrChecklistProgress): HrChecklistRunSummary {
  return {
    id: row.id,
    kind: row.kind as SharedHrChecklistKind,
    subject: subjectOf(subjects, row),
    templateName: row.templateName,
    templateVersion: row.templateVersion,
    anchorDate: dayKey(row.anchorDate),
    status: row.status as SharedHrChecklistRunStatus,
    progress,
    startedAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null
  };
}

const progressOf = (tasks: readonly { status: string; dueDate: Date }[], today: string) =>
  hrChecklistProgress(tasks.map((t) => ({ status: t.status as SharedHrChecklistTaskStatus, dueDate: dayKey(t.dueDate) })), today);

/** Run summaries with their progress: ONE read of the people and ONE of the tasks, however many runs. */
async function runSummaries(db: Prisma.TransactionClient, rows: readonly RunRow[], today: string): Promise<HrChecklistRunSummary[]> {
  if (rows.length === 0) return [];
  const [people, preJoiners, tasks] = await Promise.all([
    loadPeople(db, rows.map((r) => r.subjectUserId)),
    loadPreJoiners(db, rows),
    db.hrChecklistTask.findMany({ where: { runId: { in: rows.map((r) => r.id) } }, select: { runId: true, status: true, dueDate: true } })
  ]);
  const byRun = new Map<string, { status: string; dueDate: Date }[]>();
  for (const t of tasks) byRun.set(lower(t.runId), [...(byRun.get(lower(t.runId)) ?? []), t]);
  return rows.map((row) => runSummary(row, { people, preJoiners }, progressOf(byRun.get(lower(row.id)) ?? [], today)));
}

/** A live kind's module is on in `enabled`. */
const moduleOnFor = (spec: HrChecklistKindSpec, enabled: HrmsStatus["enabled"]) => enabled[spec.module];

/**
 * One run's full view, read through `db` (a write's own transaction, or the client). Exported for the run and task services,
 * which build the view a write returns inside its transaction. `moduleOn`: the run's kind's module is enabled. 404
 * HR_CHECKLIST_RUN_NOT_FOUND for an unknown id or a kind that is not live.
 */
export async function hrChecklistRunViewOf(db: Prisma.TransactionClient, actor: HrActor, runId: string, moduleOn: boolean, today: string): Promise<HrChecklistRunView> {
  const row = await db.hrChecklistRun.findUnique({ where: { id: runId }, select: HR_CHECKLIST_RUN_SELECT });
  if (!row || !hrChecklistKindSpec(row.kind)) throw hrChecklistRunNotFound();
  const tasks = await db.hrChecklistTask.findMany({ where: { runId: row.id }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: HR_CHECKLIST_TASK_SELECT });
  const lookups = await loadHrChecklistLookups(
    db,
    actor,
    tasks.map((task) => ({ task, subjectUserId: row.subjectUserId, preJoinerId: row.preJoinerId })),
    [row.subjectUserId],
    [preJoinerOfRun(row)]
  );
  const status = row.status as SharedHrChecklistRunStatus;
  const ctx: TaskViewContext = {
    ...lookups,
    actor,
    today,
    run: { status, subjectUserId: row.subjectUserId, preJoinerId: row.preJoinerId, payrollMonth: row.payrollMonth, kind: row.kind },
    moduleOn
  };
  const ownRun = row.subjectUserId !== null && sameUserId(actor.id, row.subjectUserId);
  return {
    ...runSummary(row, lookups, progressOf(tasks, today)),
    tasks: tasks.map((t) => hrChecklistTaskView(t, ctx)),
    cancelReason: row.cancelReason,
    can: { cancel: moduleOn && status === "OPEN" && holdsHrPower(actor, row) && !ownRun }
  };
}

/* ------------------------------------------------------------------ *
 * Queries (strict; validate() discards its parse, so a query string arrives as text)
 * ------------------------------------------------------------------ */

const TAKE_MESSAGE = `Enter a page size of 1 to ${TAKE_MAX}.`;
const CURSOR_MESSAGE = "This list has changed. Reload it.";
const KIND_MESSAGE = "Choose a kind of checklist from the list.";
const take = z
  .union([z.number(TAKE_MESSAGE), z.string(TAKE_MESSAGE).regex(/^\d{1,3}$/, TAKE_MESSAGE).transform(Number)], TAKE_MESSAGE)
  .pipe(z.number(TAKE_MESSAGE).int(TAKE_MESSAGE).min(1, TAKE_MESSAGE).max(TAKE_MAX, TAKE_MESSAGE))
  .optional();
const cursor = z.string(CURSOR_MESSAGE).min(1, CURSOR_MESSAGE).max(ID_MAX, CURSOR_MESSAGE).optional();

const runsQuery = hrStrictObject({
  status: z.enum(["open", "done", "cancelled"], "Choose which checklists to list.").optional(),
  // Any short text: requireHrChecklistKind gives the one answer for a kind that is not live.
  kind: z.string(KIND_MESSAGE).max(40, KIND_MESSAGE).optional(),
  cursor,
  take
});

const pageQuery = hrStrictObject({ cursor, take });

/** HR reads take hr:view, or (plan 7 D12) hr:payroll for the month runs; readableKinds says which kinds each one sees. */
function assertReadsChecklists(actor: HrActor): void {
  if (!holds(actor, permissions.HR_VIEW) && !holds(actor, permissions.HR_PAYROLL)) throw readForbidden();
}

/** The live kinds this actor reads as HR (plan 7 D12: a month kind needs hr:payroll, every other kind hr:view). */
const readableKinds = (actor: HrActor) => liveHrChecklistKindSpecs().filter((s) => hrChecklistRunReadable(actor, s)).map((s) => s.kind);

/**
 * Plan 6 D5 (final review SF2): an hr:view holder never reads their OWN exit checklist (its HR task notes and cancel reason
 * are HR's), as they never read their own exit: the run is absent from every HR list and queue, and 404 by id, like an
 * unknown one. Their own ONBOARDING run is unchanged. Canonical ids compared as the database does (sameUserId).
 */
const OWN_HIDDEN_KIND = "OFFBOARDING";
const isOwnHiddenRun = (actor: HrActor, run: { kind: string; subjectUserId: string | null }): boolean =>
  run.kind === OWN_HIDDEN_KIND && run.subjectUserId !== null && sameUserId(actor.id, run.subjectUserId);
/** The same rule as a where clause (the DB compares ids case-insensitively, as sameUserId does). A pre-joiner's run (no subjectUserId) always stays. */
const notOwnHiddenRunWhere = (actor: HrActor): Prisma.HrChecklistRunWhereInput => ({
  OR: [{ kind: { not: OWN_HIDDEN_KIND } }, { subjectUserId: null }, { subjectUserId: { not: actor.id } }]
});

/* ------------------------------------------------------------------ *
 * HR reads (hr:view; no module gate: D12)
 * ------------------------------------------------------------------ */

/** hr:view. query { status?: "open"|"done"|"cancelled" (default open), kind?, cursor?, take? 1-50 (25) } strict. Ordered startedAt desc, id.
 *  A cursor naming no run in the list -> 422 HR_CURSOR_INVALID. No module gate. */
export async function listHrChecklistRuns(actor: HrActor, query: unknown): Promise<HrChecklistRunsPage> {
  assertReadsChecklists(actor);
  const q = runsQuery.parse(query ?? {});
  const readable = readableKinds(actor);
  // A live kind this caller does not read (plan 7 D12: PAYROLL without hr:payroll) lists nothing, as if it had no runs.
  const kinds = q.kind === undefined ? readable : [requireHrChecklistKind(q.kind).kind].filter((k) => readable.includes(k));
  if (kinds.length === 0) {
    if (q.cursor !== undefined) throw cursorInvalid();
    return { items: [], nextCursor: null };
  }
  const limit = q.take ?? TAKE_DEFAULT;
  const where: Prisma.HrChecklistRunWhereInput = { status: RUN_STATUS_OF[q.status ?? "open"], kind: { in: kinds }, ...notOwnHiddenRunWhere(actor) };
  const filters: Prisma.HrChecklistRunWhereInput[] = [where];
  if (q.cursor !== undefined) {
    const at = await prisma.hrChecklistRun.findFirst({ where: { AND: [where, { id: q.cursor }] }, select: { id: true, createdAt: true } });
    if (!at) throw cursorInvalid();
    filters.push({ OR: [{ createdAt: { lt: at.createdAt } }, { createdAt: at.createdAt, id: { lt: at.id } }] });
  }
  const rows = await prisma.hrChecklistRun.findMany({
    where: { AND: filters },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: HR_CHECKLIST_RUN_SELECT
  });
  const page = rows.slice(0, limit);
  const items = await runSummaries(prisma, page, hrChecklistToday());
  return { items, nextCursor: rows.length > limit ? page[page.length - 1].id : null };
}

/** hr:view. Unknown id or not-live kind -> 404 HR_CHECKLIST_RUN_NOT_FOUND "Checklist not found." Tasks in sortOrder, each with `can` for this actor. */
export async function getHrChecklistRun(actor: HrActor, runId: string): Promise<HrChecklistRunView> {
  assertReadsChecklists(actor);
  if (!validId(runId)) throw hrChecklistRunNotFound();
  const [row, status] = await Promise.all([prisma.hrChecklistRun.findUnique({ where: { id: runId }, select: { id: true, kind: true, subjectUserId: true } }), getHrmsStatus()]);
  const spec = row ? hrChecklistKindSpec(row.kind) : null;
  if (!row || !spec || isOwnHiddenRun(actor, row) || !hrChecklistRunReadable(actor, spec)) throw hrChecklistRunNotFound();
  return hrChecklistRunViewOf(prisma, actor, row.id, moduleOnFor(spec, status.enabled), hrChecklistToday());
}

/** hr:view + visibleHrSubject (404 HR_PERSON_NOT_FOUND). That person's runs, newest first, at most 20. */
export async function listPersonHrChecklists(actor: HrActor, subjectUserId: string): Promise<HrChecklistRunSummary[]> {
  if (!holds(actor, permissions.HR_VIEW)) throw readForbidden();
  const { subject } = await visibleHrSubject(actor, subjectUserId);
  const rows = await prisma.hrChecklistRun.findMany({
    where: { subjectUserId: subject.id, kind: { in: readableKinds(actor) }, ...notOwnHiddenRunWhere(actor) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PERSON_RUNS_MAX,
    select: HR_CHECKLIST_RUN_SELECT
  });
  return runSummaries(prisma, rows, hrChecklistToday());
}

/** The open runs of live kinds, by lower-cased id (bounded: OPEN_RUNS_MAX). A pre-joiner's run counts only while the pre-joiner is
 *  OFFERED or ACCEPTED, unless its kind says remindWhenSubjectInactive (4b D10: a withdrawn joiner's tasks are nobody's work). */
async function openLiveRuns(kinds: readonly SharedHrChecklistKind[]): Promise<Map<string, RunRow>> {
  if (kinds.length === 0) return new Map();
  const rows = await prisma.hrChecklistRun.findMany({
    where: { status: "OPEN", kind: { in: [...kinds] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: OPEN_RUNS_MAX,
    select: HR_CHECKLIST_RUN_SELECT
  });
  const preJoiners = await loadPreJoiners(prisma, rows);
  const counts = (r: RunRow) => {
    const preJoinerId = preJoinerOfRun(r);
    if (preJoinerId === null || hrChecklistKindSpec(r.kind)?.remindWhenSubjectInactive) return true;
    return preJoiners.get(lower(preJoinerId))?.active ?? false;
  };
  return new Map(rows.filter(counts).map((r) => [lower(r.id), r]));
}

/** The assignees of the open tasks of `runIds` who are no longer active humans (D4: computed at read time). */
async function inactiveAssignees(runIds: readonly string[]): Promise<string[]> {
  const grouped = await prisma.hrChecklistTask.groupBy({
    by: ["assigneeId"],
    where: { runId: { in: [...runIds] }, status: { in: [...OPEN_TASK_STATUSES] }, assigneeId: { not: null } }
  });
  const ids = grouped.map((g) => g.assigneeId).filter((id): id is string => id !== null);
  if (ids.length === 0) return [];
  const active = await prisma.user.findMany({ where: { id: { in: ids }, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  const activeIds = new Set(active.map((u) => lower(u.id)));
  return ids.filter((id) => !activeIds.has(lower(id)));
}

/** D4: the open tasks of `runs` that are not the person's own but point at their run's own subject (isHrChecklistTaskOnOwnSubject):
 *  stray rows the HR queue owns. One read of the candidates, then the shared predicate. */
async function strayOnSubject(runs: ReadonlyMap<string, RunRow>): Promise<string[]> {
  const subjectIds = [...new Set([...runs.values()].flatMap((r) => (r.subjectUserId === null ? [] : [r.subjectUserId])))];
  if (subjectIds.length === 0) return [];
  const rows = await prisma.hrChecklistTask.findMany({
    where: { runId: { in: [...runs.values()].map((r) => r.id) }, status: { in: [...OPEN_TASK_STATUSES] }, ownerRole: { not: "EMPLOYEE" }, assigneeId: { in: subjectIds } },
    select: { id: true, runId: true, ownerRole: true, assigneeId: true }
  });
  return rows.filter((t) => isHrChecklistTaskOnOwnSubject(t, runs.get(lower(t.runId))?.subjectUserId ?? null)).map((t) => t.id);
}

/** hr:view. TODO/BLOCKED tasks of OPEN runs whose assignee is null or not an active human, or that point at their own subject (D4),
 *  overdue first, then dueDate, id;
 *  cursor = the last task id served (a cursor naming no task in the list -> 422 HR_CURSOR_INVALID). */
export async function listUnassignedHrChecklistTasks(actor: HrActor, query: unknown): Promise<HrUnassignedChecklistPage> {
  assertReadsChecklists(actor);
  const q = pageQuery.parse(query ?? {});
  const limit = q.take ?? TAKE_DEFAULT;
  const [allRuns, status] = await Promise.all([openLiveRuns(readableKinds(actor)), getHrmsStatus()]);
  // D5 (SF2): the caller's own exit checklist is not in their queue either.
  const runs = new Map([...allRuns].filter(([, run]) => !isOwnHiddenRun(actor, run)));
  if (runs.size === 0) {
    if (q.cursor !== undefined) throw cursorInvalid();
    return { items: [], nextCursor: null };
  }
  const runIds = [...runs.values()].map((r) => r.id);
  const [inactive, stray] = await Promise.all([inactiveAssignees(runIds), strayOnSubject(runs)]);
  const queue: Prisma.HrChecklistTaskWhereInput = {
    runId: { in: runIds },
    status: { in: [...OPEN_TASK_STATUSES] },
    OR: [{ assigneeId: null }, ...(inactive.length > 0 ? [{ assigneeId: { in: inactive } }] : []), ...(stray.length > 0 ? [{ id: { in: stray } }] : [])]
  };
  const filters: Prisma.HrChecklistTaskWhereInput[] = [queue];
  if (q.cursor !== undefined) {
    const at = await prisma.hrChecklistTask.findFirst({ where: { AND: [queue, { id: q.cursor }] }, select: { id: true, dueDate: true } });
    if (!at) throw cursorInvalid();
    // Due date ascending puts the overdue tasks first (they are the earliest), then the rest by date.
    filters.push({ OR: [{ dueDate: { gt: at.dueDate } }, { dueDate: at.dueDate, id: { gt: at.id } }] });
  }
  const rows = await prisma.hrChecklistTask.findMany({ where: { AND: filters }, orderBy: [{ dueDate: "asc" }, { id: "asc" }], take: limit + 1, select: HR_CHECKLIST_TASK_SELECT });
  const page = rows.slice(0, limit);
  const runOf = (task: TaskRow) => runs.get(lower(task.runId)) as RunRow;
  const lookups = await loadHrChecklistLookups(
    prisma,
    actor,
    page.map((task) => ({ task, subjectUserId: runOf(task).subjectUserId, preJoinerId: runOf(task).preJoinerId, payrollMonth: runOf(task).payrollMonth }))
  );
  const today = hrChecklistToday();
  const items = page.map((task) => {
    const run = runOf(task);
    const spec = hrChecklistKindSpec(run.kind) as HrChecklistKindSpec;
    const ctx: TaskViewContext = {
      ...lookups,
      actor,
      today,
      run: { status: run.status as SharedHrChecklistRunStatus, subjectUserId: run.subjectUserId, preJoinerId: run.preJoinerId, payrollMonth: run.payrollMonth, kind: run.kind },
      moduleOn: moduleOnFor(spec, status.enabled)
    };
    return { runId: run.id, kind: spec.kind, subject: subjectOf(lookups, run), task: hrChecklistTaskView(task, ctx) };
  });
  return { items, nextCursor: rows.length > limit ? page[page.length - 1].id : null };
}

/* ------------------------------------------------------------------ *
 * My tasks (any signed-in active human; D12, D15)
 * ------------------------------------------------------------------ */

/** Signed in (any active human). The actor's TODO/BLOCKED tasks of OPEN runs of ENABLED kinds (D12), skipping runs whose subject is inactive
 *  unless the kind says remindWhenSubjectInactive; at most 200; overdue first, then dueDate. D15: no run id, no other tasks, no anchor. */
export async function listMyHrChecklistTasks(actor: HrActor): Promise<HrMyChecklistTasksView> {
  if (!validId(actor.id)) return { items: [] };
  const status = await getHrmsStatus();
  const enabled = liveHrChecklistKindSpecs().filter((spec) => moduleOnFor(spec, status.enabled));
  if (enabled.length === 0) return { items: [] };
  const me = await prisma.user.findFirst({ where: { id: actor.id, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  if (!me) return { items: [] };
  // The runs first: the person's distinct runs with an open task, kept only when OPEN, of an enabled kind, and (unless the kind
  // says otherwise) about an active human. Only then their tasks, so closed runs never crowd the bounded task read.
  const grouped = await prisma.hrChecklistTask.groupBy({ by: ["runId"], where: { assigneeId: me.id, status: { in: [...OPEN_TASK_STATUSES] } } });
  if (grouped.length === 0) return { items: [] };
  const runRows = await prisma.hrChecklistRun.findMany({
    where: { id: { in: grouped.map((g) => g.runId) }, status: "OPEN", kind: { in: enabled.map((s) => s.kind) } },
    select: HR_CHECKLIST_RUN_SELECT
  });
  const [people, preJoiners] = await Promise.all([loadPeople(prisma, runRows.map((r) => r.subjectUserId)), loadPreJoiners(prisma, runRows)]);
  const runs = new Map(
    runRows
      .filter((r) => (hrChecklistKindSpec(r.kind) as HrChecklistKindSpec).remindWhenSubjectInactive || subjectOf({ people, preJoiners }, r).active)
      .map((r) => [lower(r.id), r])
  );
  if (runs.size === 0) return { items: [] };
  const read = await prisma.hrChecklistTask.findMany({
    where: { runId: { in: [...runs.values()].map((r) => r.id) }, assigneeId: me.id, status: { in: [...OPEN_TASK_STATUSES] } },
    orderBy: [{ dueDate: "asc" }, { id: "asc" }],
    take: MY_TASKS_MAX,
    select: HR_CHECKLIST_TASK_SELECT
  });
  const runOf = (task: TaskRow) => runs.get(lower(task.runId)) as RunRow;
  // D4: a task that is not your own but points at you on your own checklist is HR's queue, never your work.
  const tasks = read.filter((task) => !isHrChecklistTaskOnOwnSubject(task, runOf(task).subjectUserId));
  const lookups = await loadHrChecklistLookups(
    prisma,
    actor,
    tasks.map((task) => ({ task, subjectUserId: runOf(task).subjectUserId, preJoinerId: runOf(task).preJoinerId }))
  );
  const today = hrChecklistToday();
  const items = tasks.map((task) => {
    const run = runOf(task);
    const subject = subjectOf(lookups, run);
    const ctx: TaskViewContext = {
      ...lookups,
      actor,
      today,
      run: { status: "OPEN", subjectUserId: run.subjectUserId, preJoinerId: run.preJoinerId, payrollMonth: run.payrollMonth, kind: run.kind },
      moduleOn: true
    };
    return { kind: run.kind as SharedHrChecklistKind, subject: { id: subject.id, name: subject.name, avatarUrl: subject.avatarUrl }, task: hrChecklistTaskView(task, ctx) };
  });
  return { items };
}

/* ------------------------------------------------------------------ *
 * My checklists (HRMS round 3: My profile's Checklists card)
 * ------------------------------------------------------------------ */

/** The kinds a person sees about themselves: joining and exit, never payroll. */
const MY_RUN_KINDS = ["ONBOARDING", "OFFBOARDING"] as const;

/** Signed in (any active human). The caller's OWN joining/exit runs of ENABLED kinds, newest first, at most PERSON_RUNS_MAX.
 *  Counts only (template name, kind, status, done/total, startedAt): no run id, no task, owner, note or other person. The
 *  subject is actor.id, never a parameter. */
export async function listMyHrChecklistRuns(actor: HrActor): Promise<HrMyChecklistRunsView> {
  if (!validId(actor.id)) return { items: [] };
  const status = await getHrmsStatus();
  const kinds = liveHrChecklistKindSpecs()
    .filter((spec) => (MY_RUN_KINDS as readonly string[]).includes(spec.kind) && moduleOnFor(spec, status.enabled))
    .map((spec) => spec.kind);
  if (kinds.length === 0) return { items: [] };
  const me = await prisma.user.findFirst({ where: { id: actor.id, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  if (!me) return { items: [] };
  const rows = await prisma.hrChecklistRun.findMany({
    where: { subjectUserId: me.id, kind: { in: kinds } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PERSON_RUNS_MAX,
    select: { id: true, kind: true, templateName: true, status: true, createdAt: true }
  });
  if (rows.length === 0) return { items: [] };
  const tasks = await prisma.hrChecklistTask.findMany({ where: { runId: { in: rows.map((r) => r.id) } }, select: { runId: true, status: true, dueDate: true } });
  const byRun = new Map<string, { status: string; dueDate: Date }[]>();
  for (const t of tasks) byRun.set(lower(t.runId), [...(byRun.get(lower(t.runId)) ?? []), t]);
  const today = hrChecklistToday();
  return {
    items: rows.map((r) => {
      const p = progressOf(byRun.get(lower(r.id)) ?? [], today);
      return {
        templateName: r.templateName,
        kind: r.kind as HrMyChecklistRun["kind"],
        status: r.status as SharedHrChecklistRunStatus,
        done: p.done,
        total: p.total,
        startedAt: r.createdAt.toISOString()
      };
    })
  };
}
