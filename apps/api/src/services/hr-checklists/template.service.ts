/**
 * WHAT: HR checklist templates (spec 3.3, 3.11 "Templates (`hr:config`)"; plan 4a Task 2, D1, D3, D4, D9,
 * D11, D12): the list and one template with its tasks, and the hr:config writes (create, edit, archive,
 * restore).
 *
 * THE RULES:
 *   - Gates check permission KEYS, never role names: hr:view or hr:config reads (HR, who holds hr:manage
 *     but not hr:config, must pick a template when starting a checklist); hr:config writes (403
 *     HR_CHECKLIST_TEMPLATE_FORBIDDEN). No maker-checker: the research table says "none (audited)".
 *   - D1: only live kinds exist here. A write or a list filter naming another kind is 422
 *     HR_CHECKLIST_KIND_UNAVAILABLE (requireHrChecklistKind); a stored row of another kind is 404 to a
 *     read or a write by id, and absent from the list.
 *   - D12: every write needs its kind's module (assertHrmsModuleEnabled(spec.module)); reads do not.
 *   - D3: versioned by copy. An edit replaces the name, the description and the whole ordered task list
 *     in one transaction and bumps `version` by one (the task rows are deleted and re-inserted; nothing
 *     outside the template references them). An edit that changes nothing writes nothing. A run copies
 *     the template at start, so no edit or archive ever touches a run. Archived and restored, never
 *     deleted; the seeded `code` never changes. (kind, name) is unique, archived ones included, judged
 *     by the database's case-insensitive collation: 409 HR_CHECKLIST_TEMPLATE_EXISTS (P2002 too).
 *   - D4: a named owner (HR, IT, FINANCE, ADMIN tasks only; the shared schema refuses the rest) must be an
 *     active human: 422 HR_CHECKLIST_OWNER_INVALID. The canonical id from the database is stored.
 *   - Plan 7 D12: a kind with an ownerRule (PAYROLL: a month has no employee or manager) accepts only its owner roles,
 *     on create and on edit, before anything is read or written: 422 HR_CHECKLIST_OWNER_INVALID with the kind's text.
 *   - D9: a required document type must exist and be neither MEDICAL (isHealthHrDocumentType) nor
 *     POLICY_ACK: 422 HR_CHECKLIST_DOCUMENT_TYPE. A health document's existence must never reach a
 *     manager or an IT assignee through a checklist (3a D7). A type that became MEDICAL after the
 *     template was saved is not named to a reader without hr:documents:sensitive.
 *   - Audit rows are hr.checklist_template_* on entity HrChecklistTemplate with ids only ({ templateId },
 *     plus the new version and the changed field NAMES of an edit): never a name, a title or a
 *     description (D14: free text may hold personal details).
 *
 * LOCK ORDER (D11: template -> run -> task -> User): an edit or an archive takes the HrChecklistTemplate
 * row FOR UPDATE FIRST in its READ COMMITTED transaction (HR_TX_OPTIONS), then reads it and validates
 * against it; the only User-row lock after that is auditTx's foreign-key share lock on the actor. A start
 * (Task 3) share-locks the same row first, so a start either copies the template before the edit or
 * waits and copies the edited one, never half of each. No path here takes a User row FOR UPDATE.
 * Contention is 409 HR_REQUEST_BUSY (isHrLockContention), never a 500.
 *
 * Every view a write returns is built inside its transaction, so nothing after the commit can fail the
 * request. Every refusal is fixed text that never quotes input.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  hrChecklistArchiveSchema,
  hrChecklistTemplateInputSchema,
  hrStrictObject,
  isHealthHrDocumentType,
  permissions,
  HR_CHECKLIST_ACTION_KIND,
  type HrChecklistAction,
  type HrChecklistKind as SharedHrChecklistKind,
  type HrChecklistOwnerRole as SharedHrChecklistOwnerRole,
  type HrChecklistTemplateDetailView,
  type HrChecklistTemplateInput,
  type HrChecklistTemplateTaskView,
  type HrChecklistTemplateView,
  type HrDocumentCategory as SharedHrDocumentCategory,
  type HrmsModule,
  type HrmsStatus,
  type HrPersonRef
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { assertHrmsModuleEnabled, getHrmsStatus } from "../hrms-settings.service.js";
import { hrChecklistKindSpec, isHrChecklistMonthKind, liveHrChecklistKindSpecs, requireHrChecklistKind, type HrChecklistKindSpec } from "./checklist-kinds.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE } from "./checklist-rules.js";

/** The audit entity of every hr.checklist_template_* row (entityId = the template id). */
export const HR_CHECKLIST_TEMPLATE_ENTITY = "HrChecklistTemplate";

/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;
/** A workspace has a handful of templates; the cap only bounds a pathological table. */
const LIST_MAX = 200;

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
const readsAllTemplates = (actor: HrActor) => holds(actor, permissions.HR_VIEW) || holds(actor, permissions.HR_CONFIG);
/** Plan 7 D12 (Task 4 review): an hr:payroll holder reads the month kinds' templates (PAYROLL), so they can pick one to start a
 *  month's checklist; with hr:view or hr:config every live kind's. */
const readsTemplates = (actor: HrActor) => readsAllTemplates(actor) || holds(actor, permissions.HR_PAYROLL);
const readsKind = (actor: HrActor, spec: HrChecklistKindSpec) => readsAllTemplates(actor) || (isHrChecklistMonthKind(spec) && holds(actor, permissions.HR_PAYROLL));
const ipOf = (actor: HrActor): AuditProvenance | undefined => (actor.ip ? { ipAddress: actor.ip } : undefined);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const lower = (id: string) => id.toLowerCase();

/* ------------------------------------------------------------------ *
 * Errors (fixed texts, stable codes; never a name, a title or an id)
 * ------------------------------------------------------------------ */

const writeForbidden = () => new AppError(403, "You can't change checklist templates.", { code: "HR_CHECKLIST_TEMPLATE_FORBIDDEN" });
const readForbidden = () => new AppError(403, "You can't view checklist templates.", { code: "HR_CHECKLIST_TEMPLATE_FORBIDDEN" });
/** 404 HR_CHECKLIST_TEMPLATE_NOT_FOUND "Checklist template not found." Exported for the run service (Task 3). */
export const hrChecklistTemplateNotFound = () => new AppError(404, "Checklist template not found.", { code: "HR_CHECKLIST_TEMPLATE_NOT_FOUND" });
const notFound = hrChecklistTemplateNotFound;
const nameTaken = () => new AppError(409, "A checklist template with this name already exists.", { code: "HR_CHECKLIST_TEMPLATE_EXISTS" });
const kindChanged = () => new AppError(422, "A template's kind can't change.", { code: "HR_CHECKLIST_TEMPLATE_KIND" });
const ownerInvalid = () => new AppError(422, "Choose an active person as the owner.", { code: "HR_CHECKLIST_OWNER_INVALID" });
/** Plan 7 D12: the kind's owner rule (PAYROLL: HR, FINANCE or ADMIN only). Fixed text from the kind; never quotes input. */
function assertOwnerRoles(spec: HrChecklistKindSpec, input: HrChecklistTemplateInput): void {
  const rule = spec.ownerRule;
  if (rule && input.tasks.some((t) => !rule.roles.includes(t.ownerRole))) {
    throw new AppError(422, rule.message, { code: "HR_CHECKLIST_OWNER_INVALID" });
  }
}
const documentTypeInvalid = () => new AppError(422, "Choose a document type from the list.", { code: "HR_CHECKLIST_DOCUMENT_TYPE" });
const busy = () => new AppError(409, "Someone else is changing this checklist template. Try again.", { code: "HR_REQUEST_BUSY" });

/* ------------------------------------------------------------------ *
 * Rows and views
 * ------------------------------------------------------------------ */

const TEMPLATE_SELECT = {
  id: true,
  code: true,
  kind: true,
  name: true,
  description: true,
  version: true,
  archivedAt: true,
  updatedAt: true
} as const satisfies Prisma.HrChecklistTemplateSelect;

type TemplateRow = Prisma.HrChecklistTemplateGetPayload<{ select: typeof TEMPLATE_SELECT }>;

const TASK_SELECT = {
  id: true,
  title: true,
  description: true,
  ownerRole: true,
  ownerUserId: true,
  offsetDays: true,
  required: true,
  requiresDocumentTypeId: true,
  action: true,
  sortOrder: true
} as const satisfies Prisma.HrChecklistTemplateTaskSelect;

type TemplateTaskRow = Prisma.HrChecklistTemplateTaskGetPayload<{ select: typeof TASK_SELECT }>;

type Enabled = HrmsStatus["enabled"];

/** `can` (plan 4a Task 2): edit and archive = hr:config AND the kind's module on; start = hr:manage AND hr:view (the pair the start
 *  service needs) AND on AND not archived AND the kind starts from HR. */
function canOf(actor: HrActor, row: TemplateRow, spec: HrChecklistKindSpec, enabled: Enabled): HrChecklistTemplateView["can"] {
  const on = enabled[spec.module];
  const config = holds(actor, permissions.HR_CONFIG) && on;
  return { edit: config, archive: config, start: holds(actor, permissions.HR_MANAGE) && holds(actor, permissions.HR_VIEW) && on && row.archivedAt === null && spec.startableByHr };
}

function summaryView(actor: HrActor, row: TemplateRow, spec: HrChecklistKindSpec, enabled: Enabled, taskCount: number): HrChecklistTemplateView {
  return {
    id: row.id,
    kind: row.kind as SharedHrChecklistKind,
    name: row.name,
    description: row.description,
    version: row.version,
    archived: row.archivedAt !== null,
    seeded: row.code !== null,
    taskCount,
    updatedAt: row.updatedAt.toISOString(),
    can: canOf(actor, row, spec, enabled)
  };
}

/** The task views of one template, in order, with its owners and document types read in ONE query each (no N+1). Owners are
 *  named whatever their status (the editor must show who a deactivated owner was); a health type is named only to a reader
 *  holding hr:documents:sensitive (3a D7). */
async function taskViews(db: Prisma.TransactionClient, actor: HrActor, tasks: readonly TemplateTaskRow[]): Promise<HrChecklistTemplateTaskView[]> {
  const ownerIds = [...new Set(tasks.map((t) => t.ownerUserId).filter((id): id is string => id !== null))];
  const typeIds = [...new Set(tasks.map((t) => t.requiresDocumentTypeId).filter((id): id is string => id !== null))];
  const [owners, types] = await Promise.all([
    ownerIds.length === 0 ? Promise.resolve([]) : db.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true, avatarUrl: true } }),
    typeIds.length === 0 ? Promise.resolve([]) : db.hrDocumentType.findMany({ where: { id: { in: typeIds } }, select: { id: true, name: true, category: true } })
  ]);
  const ownerById = new Map<string, HrPersonRef>(owners.map((u) => [lower(u.id), { id: u.id, name: u.name, avatarUrl: u.avatarUrl }]));
  const seesHealth = holds(actor, permissions.HR_DOCUMENTS_SENSITIVE);
  const typeById = new Map(
    types
      .filter((t) => seesHealth || !isHealthHrDocumentType({ category: t.category as SharedHrDocumentCategory }))
      .map((t) => [lower(t.id), { id: t.id, name: t.name }])
  );
  return tasks.map((t) => ({
    id: t.id,
    title: t.title,
    description: t.description,
    ownerRole: t.ownerRole as SharedHrChecklistOwnerRole,
    owner: t.ownerUserId === null ? null : (ownerById.get(lower(t.ownerUserId)) ?? null),
    offsetDays: t.offsetDays,
    required: t.required,
    requiresDocumentType: t.requiresDocumentTypeId === null ? null : (typeById.get(lower(t.requiresDocumentTypeId)) ?? null),
    action: t.action as HrChecklistAction | null
  }));
}

/** One template's detail view, read through `db` (the write's own transaction, or the client). */
async function detailView(db: Prisma.TransactionClient, actor: HrActor, row: TemplateRow, spec: HrChecklistKindSpec, enabled: Enabled): Promise<HrChecklistTemplateDetailView> {
  const tasks = await db.hrChecklistTemplateTask.findMany({ where: { templateId: row.id }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: TASK_SELECT });
  return { ...summaryView(actor, row, spec, enabled, tasks.length), tasks: await taskViews(db, actor, tasks) };
}

/** A stored row of a live kind, with its spec; anything else (missing, or a kind that is not live, D1) is not found. */
function liveRow(row: TemplateRow | null): { row: TemplateRow; spec: HrChecklistKindSpec } {
  const spec = row ? hrChecklistKindSpec(row.kind) : null;
  if (!row || !spec) throw notFound();
  return { row, spec };
}

/* ------------------------------------------------------------------ *
 * Reads (hr:view or hr:config; no module gate: D12)
 * ------------------------------------------------------------------ */

const KIND_MESSAGE = "Choose a kind of checklist from the list.";
// validate() discards its parse, so a query string arrives as text. hrStrictObject: an unknown key is refused with a fixed
// message. The kind is any short text here: requireHrChecklistKind gives the one answer for a kind that is not live.
const listQuery = hrStrictObject({
  kind: z.string(KIND_MESSAGE).max(40, KIND_MESSAGE).optional(),
  includeArchived: z.enum(["true", "false"], "Choose whether to include archived templates.").optional()
});

/** hr:view or hr:config (plan 7: hr:payroll alone reads the PAYROLL templates only). query { kind?, includeArchived?: "true" } strict;
 *  live kinds only; ordered by kind, name. No module gate. The task counts come from ONE grouped count (no N+1). */
export async function listHrChecklistTemplates(actor: HrActor, query: unknown): Promise<HrChecklistTemplateView[]> {
  if (!readsTemplates(actor)) throw readForbidden();
  const q = listQuery.parse(query ?? {});
  const wanted = q.kind === undefined ? liveHrChecklistKindSpecs() : [requireHrChecklistKind(q.kind)];
  // A kind this caller does not read lists nothing, as if it had no templates.
  const kinds = wanted.filter((spec) => readsKind(actor, spec)).map((spec) => spec.kind);
  if (kinds.length === 0) return [];
  const where: Prisma.HrChecklistTemplateWhereInput = { kind: { in: kinds } };
  if (q.includeArchived !== "true") where.archivedAt = null;
  const [rows, status] = await Promise.all([
    prisma.hrChecklistTemplate.findMany({ where, orderBy: [{ kind: "asc" }, { name: "asc" }, { id: "asc" }], take: LIST_MAX, select: TEMPLATE_SELECT }),
    getHrmsStatus()
  ]);
  const ids = rows.map((r) => r.id);
  const grouped =
    ids.length === 0 ? [] : await prisma.hrChecklistTemplateTask.groupBy({ by: ["templateId"], where: { templateId: { in: ids } }, _count: { _all: true } });
  const counts = new Map(grouped.map((g) => [lower(g.templateId), g._count._all]));
  return rows.flatMap((row) => {
    const spec = hrChecklistKindSpec(row.kind);
    return spec ? [summaryView(actor, row, spec, status.enabled, counts.get(lower(row.id)) ?? 0)] : [];
  });
}

/** hr:view or hr:config. Unknown or not-live kind -> 404 HR_CHECKLIST_TEMPLATE_NOT_FOUND "Checklist template not found." */
export async function getHrChecklistTemplate(actor: HrActor, templateId: string): Promise<HrChecklistTemplateDetailView> {
  if (!readsTemplates(actor)) throw readForbidden();
  if (!validId(templateId)) throw notFound();
  const [found, status] = await Promise.all([prisma.hrChecklistTemplate.findUnique({ where: { id: templateId }, select: TEMPLATE_SELECT }), getHrmsStatus()]);
  const { row, spec } = liveRow(found);
  if (!readsKind(actor, spec)) throw notFound();
  return detailView(prisma, actor, row, spec, status.enabled);
}

/* ------------------------------------------------------------------ *
 * Writes (hr:config, the kind's module on, the template row FOR UPDATE first: D11)
 * ------------------------------------------------------------------ */

/** A write's transaction: READ COMMITTED, contention is 409 HR_REQUEST_BUSY, a lost (kind, name) race is 409 HR_CHECKLIST_TEMPLATE_EXISTS. */
async function templateTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(fn, HR_TX_OPTIONS);
  } catch (error) {
    if (isHrLockContention(error)) throw busy();
    if ((error as { code?: unknown } | null)?.code === "P2002") throw isKindNameCollision(error) ? nameTaken() : busy();
    throw error;
  }
}

/**
 * A P2002 on the (kind, name) unique index, told apart from any other unique collision (the code key, a primary
 * key). Prisma names the columns in meta.target; through the MariaDB driver adapter it names the index
 * (HrChecklistTemplate_kind_name_key) in meta.driverAdapterError.cause.constraint. Codes and names only, never the message.
 */
function isKindNameCollision(error: unknown): boolean {
  const meta = (error as { meta?: { target?: unknown; driverAdapterError?: { cause?: { constraint?: { index?: unknown; fields?: unknown } } } } }).meta;
  const constraint = meta?.driverAdapterError?.cause?.constraint;
  if (constraint?.index === "HrChecklistTemplate_kind_name_key") return true;
  const fields = [meta?.target, constraint?.fields].flat().filter((v): v is string => typeof v === "string");
  return fields.includes("kind") && fields.includes("name");
}

/** hr:config, before anything is read. */
function assertMayConfigure(actor: HrActor): void {
  if (!holds(actor, permissions.HR_CONFIG)) throw writeForbidden();
}

/** The kind's module (D12), returning the status for the views' `can`. */
const moduleGate = (module: HrmsModule) => assertHrmsModuleEnabled(module);

/** The actor's canonical id (1b B1), for createdById/updatedById and the audit row. An actor the database does not know may not write. */
async function canonicalActorId(actor: HrActor): Promise<string> {
  if (!validId(actor.id)) throw writeForbidden();
  const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!row) throw writeForbidden();
  return row.id;
}

/** The template row FOR UPDATE, FIRST in its transaction (D11), then a fresh read of it (READ COMMITTED). */
async function lockTemplate(tx: Prisma.TransactionClient, templateId: string): Promise<TemplateRow | null> {
  await tx.$queryRaw`SELECT id FROM \`HrChecklistTemplate\` WHERE id = ${templateId} FOR UPDATE`;
  return tx.hrChecklistTemplate.findUnique({ where: { id: templateId }, select: TEMPLATE_SELECT });
}

/** The task rows an input becomes, in array order (sortOrder 1..n), with canonical owner and type ids. */
type TaskData = Omit<TemplateTaskRow, "id">;

/**
 * Validation shared by create and update, inside the transaction:
 *  - every ownerUserId is an active human (422 HR_CHECKLIST_OWNER_INVALID "Choose an active person as the owner.");
 *  - every requiresDocumentTypeId exists, is neither MEDICAL nor POLICY_ACK, and is not archived (422 HR_CHECKLIST_DOCUMENT_TYPE
 *    "Choose a document type from the list."). An archived type the stored template already requires (`kept`, lower-cased ids)
 *    stays allowed, so a type archived after the template was saved never blocks an edit of something else.
 * One read of each table. Returns the rows to store, with the ids as the database spells them.
 */
async function checkedTaskData(tx: Prisma.TransactionClient, input: HrChecklistTemplateInput, kept: ReadonlySet<string> = new Set()): Promise<TaskData[]> {
  const ownerIds = [...new Set(input.tasks.map((t) => t.ownerUserId).filter((id): id is string => id !== null))];
  const typeIds = [...new Set(input.tasks.map((t) => t.requiresDocumentTypeId).filter((id): id is string => id !== null))];
  const [owners, types] = await Promise.all([
    ownerIds.length === 0 ? Promise.resolve([]) : tx.user.findMany({ where: { id: { in: ownerIds }, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } }),
    typeIds.length === 0 ? Promise.resolve([]) : tx.hrDocumentType.findMany({ where: { id: { in: typeIds } }, select: { id: true, category: true, archivedAt: true } })
  ]);
  const ownerById = new Map(owners.map((u) => [lower(u.id), u.id]));
  const usableTypes = types.filter(
    (t) =>
      t.category !== "POLICY_ACK" &&
      !isHealthHrDocumentType({ category: t.category as SharedHrDocumentCategory }) &&
      (t.archivedAt === null || kept.has(lower(t.id)))
  );
  const typeById = new Map(usableTypes.map((t) => [lower(t.id), t.id]));
  return input.tasks.map((t, i) => {
    const ownerUserId = t.ownerUserId === null ? null : ownerById.get(lower(t.ownerUserId));
    if (ownerUserId === undefined) throw ownerInvalid();
    const requiresDocumentTypeId = t.requiresDocumentTypeId === null ? null : typeById.get(lower(t.requiresDocumentTypeId));
    if (requiresDocumentTypeId === undefined) throw documentTypeInvalid();
    return {
      title: t.title,
      description: t.description,
      ownerRole: t.ownerRole,
      ownerUserId,
      offsetDays: t.offsetDays,
      required: t.required,
      requiresDocumentTypeId,
      action: t.action ?? null,
      sortOrder: i + 1
    };
  });
}

/** (kind, name) taken, archived templates included, by the database's own (case-insensitive) collation. */
async function assertNameFree(tx: Prisma.TransactionClient, kind: SharedHrChecklistKind, name: string, exceptId?: string): Promise<void> {
  const clash = await tx.hrChecklistTemplate.findFirst({
    where: exceptId === undefined ? { kind, name } : { kind, name, id: { not: exceptId } },
    select: { id: true }
  });
  if (clash) throw nameTaken();
}

/** A task's stored content at a position, for the edit's "did the list change" comparison. */
const taskKey = (t: TaskData, position: number) =>
  JSON.stringify([t.title, t.description, t.ownerRole, t.ownerUserId, t.offsetDays, t.required, t.requiresDocumentTypeId, t.action, position]);

/** The changed field NAMES of an edit (name, description, tasks), never their values. */
function changedFields(current: TemplateRow, stored: readonly TemplateTaskRow[], input: HrChecklistTemplateInput, next: readonly TaskData[]): string[] {
  const fields: string[] = [];
  if (current.name !== input.name) fields.push("name");
  if (current.description !== input.description) fields.push("description");
  const was = stored.map((t, i) => taskKey(t, i + 1));
  if (was.length !== next.length || next.some((t, i) => taskKey(t, i + 1) !== was[i])) fields.push("tasks");
  return fields;
}

/** The whole template, strictly. */
function parseTemplate(body: unknown): HrChecklistTemplateInput {
  const input = hrChecklistTemplateInputSchema.parse(body);
  // Programme phase 5 D14: an action belongs to one kind of checklist.
  if (input.tasks.some((t) => t.action && HR_CHECKLIST_ACTION_KIND[t.action] !== input.kind)) {
    throw new AppError(422, "This kind of checklist cannot open that part of the app.", { code: "HR_CHECKLIST_ACTION_KIND" });
  }
  return input;
}

/** hrChecklistTemplateInputSchema; owners and document types checked (above); (kind, name) taken -> 409 HR_CHECKLIST_TEMPLATE_EXISTS
 *  "A checklist template with this name already exists." (P2002 too). Audit hr.checklist_template_created { templateId }. */
export async function createHrChecklistTemplate(actor: HrActor, body: unknown): Promise<HrChecklistTemplateDetailView> {
  assertMayConfigure(actor);
  // validate() discards its parse: parse here (strict, fixed messages).
  const input = parseTemplate(body);
  const spec = requireHrChecklistKind(input.kind);
  assertOwnerRoles(spec, input);
  const status = await moduleGate(spec.module);
  const actorId = await canonicalActorId(actor);
  const id = randomUUID();
  return templateTransaction(async (tx) => {
    const tasks = await checkedTaskData(tx, input);
    await assertNameFree(tx, spec.kind, input.name);
    await tx.hrChecklistTemplate.create({
      data: { id, code: null, kind: spec.kind, name: input.name, description: input.description, version: 1, createdById: actorId, updatedById: actorId },
      select: { id: true }
    });
    await tx.hrChecklistTemplateTask.createMany({ data: tasks.map((t) => ({ ...t, id: randomUUID(), templateId: id })) });
    await auditTx(tx, actorId, "hr.checklist_template_created", HR_CHECKLIST_TEMPLATE_ENTITY, id, { templateId: id }, ipOf(actor));
    const { row } = liveRow(await tx.hrChecklistTemplate.findUnique({ where: { id }, select: TEMPLATE_SELECT }));
    return detailView(tx, actor, row, spec, status.enabled);
  });
}

/** Same schema; the kind cannot change (422 HR_CHECKLIST_TEMPLATE_KIND "A template's kind can't change."). Replaces the task rows,
 *  version + 1. Audit hr.checklist_template_updated { templateId, version, fields } (field names only: name, description, tasks).
 *  An edit that changes nothing writes nothing (no version, no audit row). */
export async function updateHrChecklistTemplate(actor: HrActor, templateId: string, body: unknown): Promise<HrChecklistTemplateDetailView> {
  assertMayConfigure(actor);
  const input = parseTemplate(body);
  const spec = requireHrChecklistKind(input.kind);
  // The same order as archive: 404 (a plain read; checked again under the lock), then the module, then the actor.
  if (!validId(templateId)) throw notFound();
  if (liveRow(await prisma.hrChecklistTemplate.findUnique({ where: { id: templateId }, select: TEMPLATE_SELECT })).row.kind !== spec.kind) throw kindChanged();
  assertOwnerRoles(spec, input);
  const status = await moduleGate(spec.module);
  const actorId = await canonicalActorId(actor);
  return templateTransaction(async (tx) => {
    // D11: the template row FIRST, before any other read in this transaction.
    const { row: current } = liveRow(await lockTemplate(tx, templateId));
    if (current.kind !== spec.kind) throw kindChanged();
    const stored = await tx.hrChecklistTemplateTask.findMany({ where: { templateId: current.id }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: TASK_SELECT });
    const kept = new Set(stored.map((t) => t.requiresDocumentTypeId).filter((id): id is string => id !== null).map(lower));
    const tasks = await checkedTaskData(tx, input, kept);
    const fields = changedFields(current, stored, input, tasks);
    if (fields.length === 0) return detailView(tx, actor, current, spec, status.enabled);
    if (fields.includes("name")) await assertNameFree(tx, spec.kind, input.name, current.id);
    if (fields.includes("tasks")) {
      await tx.hrChecklistTemplateTask.deleteMany({ where: { templateId: current.id } });
      await tx.hrChecklistTemplateTask.createMany({ data: tasks.map((t) => ({ ...t, id: randomUUID(), templateId: current.id })) });
    }
    await tx.hrChecklistTemplate.update({
      where: { id: current.id },
      data: { name: input.name, description: input.description, version: { increment: 1 }, updatedById: actorId },
      select: { id: true }
    });
    const { row } = liveRow(await tx.hrChecklistTemplate.findUnique({ where: { id: current.id }, select: TEMPLATE_SELECT }));
    await auditTx(tx, actorId, "hr.checklist_template_updated", HR_CHECKLIST_TEMPLATE_ENTITY, current.id, { templateId: current.id, version: row.version, fields }, ipOf(actor));
    return detailView(tx, actor, row, spec, status.enabled);
  });
}

/** hrChecklistArchiveSchema. Audit hr.checklist_template_archived / hr.checklist_template_restored { templateId }. Open runs are untouched.
 *  Asking for the state it is already in changes and audits nothing. */
export async function setHrChecklistTemplateArchived(actor: HrActor, templateId: string, body: unknown): Promise<HrChecklistTemplateView> {
  assertMayConfigure(actor);
  const { archived } = hrChecklistArchiveSchema.parse(body);
  // The same order as edit: 404 (a plain read; checked again under the lock), then the module, then the actor. The body names no
  // kind: the stored row's picks the module to gate on.
  if (!validId(templateId)) throw notFound();
  const { spec } = liveRow(await prisma.hrChecklistTemplate.findUnique({ where: { id: templateId }, select: TEMPLATE_SELECT }));
  const status = await moduleGate(spec.module);
  const actorId = await canonicalActorId(actor);
  return templateTransaction(async (tx) => {
    const { row: current } = liveRow(await lockTemplate(tx, templateId));
    let row = current;
    if ((current.archivedAt !== null) !== archived) {
      row = await tx.hrChecklistTemplate.update({
        where: { id: current.id },
        data: { archivedAt: archived ? new Date() : null, updatedById: actorId },
        select: TEMPLATE_SELECT
      });
      const action = archived ? "hr.checklist_template_archived" : "hr.checklist_template_restored";
      await auditTx(tx, actorId, action, HR_CHECKLIST_TEMPLATE_ENTITY, current.id, { templateId: current.id }, ipOf(actor));
    }
    const taskCount = await tx.hrChecklistTemplateTask.count({ where: { templateId: current.id } });
    return summaryView(actor, row, spec, status.enabled, taskCount);
  });
}
