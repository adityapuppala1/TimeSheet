/**
 * WHAT: HR document types (spec 3.5; plan 3a D5, D8, D11): the list every signed-in person reads
 * (the upload dialog, the type editor) and the hr:config writes (create, edit, archive, restore),
 * plus the type lock the upload path takes (lockHrDocumentTypeForUpload, Task 5).
 *
 * THE RULES:
 *   - Gates check permission KEYS (S8), never role names: writes need hr:config (403
 *     HR_CONFIG_FORBIDDEN); the full active list needs hr:view (or hr:config); everyone else sees
 *     the active types they may upload to (employeeCanUpload). Archived ones need hr:config.
 *   - D11: writes need the documents module (assertHrmsModuleEnabled("documents"), core included);
 *     the list does not, so the types of documents on file stay readable after a downgrade.
 *   - D5: a MEDICAL type must be sensitive, and POLICY_ACK waits for 3b (both refused by the shared
 *     hrDocumentTypeInputSchema, a 422). Names are unique forever, archived ones included (409
 *     HR_DOCUMENT_TYPE_EXISTS; the unique index's P2002 is the same answer). Types are archived,
 *     never deleted. The seeded `code` never changes.
 *   - D5: protection is never lowered while documents of the type are on file. Lowering is
 *     restricted -> unrestricted (shared isRestrictedHrDocumentType) or MEDICAL -> another category;
 *     "on file" is any un-purged HrDocument of the type, deleted ones included (their bytes are still
 *     there). 409 HR_DOCUMENT_TYPE_IN_USE. Raising is always allowed.
 *   - D8: audit rows carry the type id and, on an edit, the changed field NAMES only: never a name,
 *     a category or a description, so /api/audit never says a medical type was touched. The one
 *     exception (3b D14): a retention change also carries retention { from, to }, a compliance
 *     decision in whole years with nothing personal in it.
 *
 * LOCK ORDER (the race with an upload, Task 5): a type edit runs in ONE READ COMMITTED transaction
 * (HR_TX_OPTIONS) that X-locks the HrDocumentType row FIRST (SELECT ... FOR UPDATE), then reads the
 * type and looks for documents, so the count sees every upload that committed while it waited. The
 * upload transaction share-locks the same row FIRST (lockHrDocumentTypeForUpload, LOCK IN SHARE
 * MODE) and inserts its document under that lock, so an upload either commits before the edit reads
 * (the edit then sees the document and refuses to lower) or waits for the edit and reads the type as
 * edited. After the type row, the edit takes only its audit insert's share lock on the actor's User
 * row (AuditLog_actorId_fkey) and the upload X-locks the subject's User row (with the uploader's, one
 * ascending statement; D14, document.service.ts LOCK ORDER). Neither takes a type row after a User
 * row, so the two cannot deadlock against each other or against the 1b/2 User-row locks (D10), which
 * never touch a type. Contention is 409 HR_REQUEST_BUSY (isHrLockContention), never a 500.
 */
import { Prisma, type HrDocumentType as HrDocumentTypeModel } from "@prisma/client";
import { z } from "zod";
import {
  hrDocumentTypeInputSchema,
  hrStrictObject,
  isRestrictedHrDocumentType,
  permissions,
  type HrDocumentCategory as SharedHrDocumentCategory,
  type HrDocumentTypeInput,
  type HrDocumentTypeView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";

/** The full HrDocumentType row (no omitted columns), as the upload path reads it under its lock. */
export type HrDocumentTypeRow = HrDocumentTypeModel;

export const HR_DOCUMENT_TYPE_ENTITY = "HrDocumentType";

/** Ids are VARCHAR(191): a longer "id" names no type, so it is never looked up. */
const ID_MAX = 191;
/** A created type goes after every existing one; the seeded ones are 10, 20, ... 110. */
const SORT_STEP = 10;
/** A workspace has tens of types; the cap only bounds a pathological table. */
const TYPE_LIST_MAX = 500;

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
const ipOf = (actor: HrActor): AuditProvenance | undefined => (actor.ip ? { ipAddress: actor.ip } : undefined);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;

const forbidden = () => new AppError(403, "You can't change HR document types.", { code: "HR_CONFIG_FORBIDDEN" });
const notFound = () => new AppError(404, "Document type not found.", { code: "HR_DOCUMENT_TYPE_NOT_FOUND" });
const nameTaken = () => new AppError(409, "A document type with this name already exists.", { code: "HR_DOCUMENT_TYPE_EXISTS" });
const inUse = () =>
  new AppError(409, "Documents of this type are already on file, so its protection can't be lowered. Create a new type instead.", {
    code: "HR_DOCUMENT_TYPE_IN_USE"
  });
/** 422 HR_DOCUMENT_TYPE_UNAVAILABLE: the upload path's answer for a missing, archived or otherwise unusable type (exported for document.service.ts). */
export const hrDocumentTypeUnavailable = () => new AppError(422, "This document type isn't available for uploads.", { code: "HR_DOCUMENT_TYPE_UNAVAILABLE" });
const unavailable = hrDocumentTypeUnavailable;
const policyAckLocked = () =>
  new AppError(422, "Policy acknowledgement types are managed with the policy library.", { code: "HR_DOCUMENT_TYPE_POLICY_ACK" });
const busy = () => new AppError(409, "Someone else is changing this document type. Try again.", { code: "HR_REQUEST_BUSY" });

/* ------------------------------------------------------------------ *
 * Views and plumbing
 * ------------------------------------------------------------------ */

export function hrDocumentTypeView(row: HrDocumentTypeRow): HrDocumentTypeView {
  const category = row.category as SharedHrDocumentCategory;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category,
    description: row.description,
    uploadNotice: row.uploadNotice,
    employeeCanUpload: row.employeeCanUpload,
    requiresVerification: row.requiresVerification,
    hasExpiry: row.hasExpiry,
    maskedCopyOnly: row.maskedCopyOnly,
    sensitive: row.sensitive,
    allowSeveral: row.allowSeveral,
    restricted: isRestrictedHrDocumentType({ sensitive: row.sensitive, category }),
    retentionYearsAfterExit: row.retentionYearsAfterExit,
    archived: row.archivedAt !== null
  };
}

/** A type write's transaction: READ COMMITTED (HR_TX_OPTIONS), contention is 409 HR_REQUEST_BUSY, and
 *  a unique-index loss (the name, P2002) is 409 HR_DOCUMENT_TYPE_EXISTS. Anything else passes through. */
async function typeTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(fn, HR_TX_OPTIONS);
  } catch (error) {
    if (isHrLockContention(error)) throw busy();
    if ((error as { code?: unknown } | null)?.code === "P2002") throw nameTaken();
    throw error;
  }
}

/** hr:config and the documents module (D11), in that order, before the body is read. */
async function assertMayConfigure(actor: HrActor): Promise<void> {
  if (!holds(actor, permissions.HR_CONFIG)) throw forbidden();
  await assertHrmsModuleEnabled("documents");
}

/** The actor's canonical id (1b B1), for updatedById and the audit row. An actor the database does not know is refused. */
async function canonicalActorId(actor: HrActor): Promise<string> {
  if (!validId(actor.id)) throw forbidden();
  const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!row) throw forbidden();
  return row.id;
}

/** Name clash, judged by the database's own collation (case- and trailing-space-insensitive), archived types included. */
async function assertNameFree(tx: Prisma.TransactionClient, name: string, exceptId?: string): Promise<void> {
  const clash = await tx.hrDocumentType.findFirst({
    where: exceptId === undefined ? { name } : { name, id: { not: exceptId } },
    select: { id: true }
  });
  if (clash) throw nameTaken();
}

/** The editable columns of a parsed input. `code` is never among them. */
function typeData(input: HrDocumentTypeInput) {
  return {
    name: input.name,
    category: input.category,
    description: input.description,
    uploadNotice: input.uploadNotice,
    employeeCanUpload: input.employeeCanUpload,
    requiresVerification: input.requiresVerification,
    hasExpiry: input.hasExpiry,
    maskedCopyOnly: input.maskedCopyOnly,
    sensitive: input.sensitive,
    // Off while someone has several: allowed, and nothing of theirs is removed (R1).
    allowSeveral: input.allowSeveral,
    retentionYearsAfterExit: input.retentionYearsAfterExit
  } satisfies Prisma.HrDocumentTypeUncheckedUpdateInput;
}

type TypeData = ReturnType<typeof typeData>;

/** The names of the columns whose value changes, sorted. */
function changedFields(current: HrDocumentTypeRow, data: TypeData): string[] {
  return (Object.keys(data) as Array<keyof TypeData>).filter((k) => current[k] !== data[k]).sort((a, b) => a.localeCompare(b));
}

/** D5: restricted -> unrestricted, or MEDICAL -> another category. */
function lowersProtection(current: HrDocumentTypeRow, next: TypeData): boolean {
  const was = { sensitive: current.sensitive, category: current.category as SharedHrDocumentCategory };
  const will = { sensitive: next.sensitive, category: next.category };
  return (isRestrictedHrDocumentType(was) && !isRestrictedHrDocumentType(will)) || (was.category === "MEDICAL" && will.category !== "MEDICAL");
}

/** X-locks the type row (FIRST in the transaction, see LOCK ORDER), then reads it; 404 when it does not exist. */
async function lockTypeForUpdate(tx: Prisma.TransactionClient, typeId: string): Promise<HrDocumentTypeRow> {
  if (!validId(typeId)) throw notFound();
  await tx.$queryRaw`SELECT id FROM \`HrDocumentType\` WHERE id = ${typeId} FOR UPDATE`;
  const row = await tx.hrDocumentType.findUnique({ where: { id: typeId } });
  if (!row) throw notFound();
  return row;
}

/* ------------------------------------------------------------------ *
 * The service
 * ------------------------------------------------------------------ */

// validate() discards its parse, so a query string arrives as text. hrStrictObject: an unknown key is
// refused with a fixed message that never echoes the key's name.
const listQuery = hrStrictObject({ includeArchived: z.enum(["true", "false"], "Choose whether to include archived types.").optional() });

/** Signed in. Without hr:view: active types with employeeCanUpload only. hr:view: all active. includeArchived: "true" needs hr:config (else ignored). Ordered by sortOrder, name.
 *  hr:config alone (a custom role without hr:view) also lists every active type: it is who manages them. */
export async function listHrDocumentTypes(actor: HrActor, query: unknown): Promise<HrDocumentTypeView[]> {
  const q = listQuery.parse(query ?? {});
  const config = holds(actor, permissions.HR_CONFIG);
  const seesAll = config || holds(actor, permissions.HR_VIEW);
  const where: Prisma.HrDocumentTypeWhereInput = {
    ...(q.includeArchived === "true" && config ? {} : { archivedAt: null }),
    ...(seesAll ? {} : { employeeCanUpload: true })
  };
  const rows = await prisma.hrDocumentType.findMany({ where, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], take: TYPE_LIST_MAX });
  return rows.map(hrDocumentTypeView);
}

/** hr:config (403 HR_CONFIG_FORBIDDEN "You can't change HR document types."); documents enabled; hrDocumentTypeInputSchema;
 *  a taken name is 409 HR_DOCUMENT_TYPE_EXISTS "A document type with this name already exists." (P2002 included). Audit hr.document_type_created { typeId }. */
export async function createHrDocumentType(actor: HrActor, body: unknown): Promise<HrDocumentTypeView> {
  await assertMayConfigure(actor);
  // validate() discards its parse (and the controller's strict parse is a first line): parse again here.
  const input = hrDocumentTypeInputSchema.parse(body);
  const actorId = await canonicalActorId(actor);
  const row = await typeTransaction(async (tx) => {
    await assertNameFree(tx, input.name);
    const last = await tx.hrDocumentType.findFirst({ orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
    const created = await tx.hrDocumentType.create({
      data: { ...typeData(input), code: null, sortOrder: (last?.sortOrder ?? 0) + SORT_STEP, updatedById: actorId }
    });
    await auditTx(tx, actorId, "hr.document_type_created", HR_DOCUMENT_TYPE_ENTITY, created.id, { typeId: created.id }, ipOf(actor));
    return created;
  });
  return hrDocumentTypeView(row);
}

/** Same gates. In one transaction: SELECT the type FOR UPDATE, then refuse lowering (restricted -> not, or MEDICAL -> other) while an
 *  un-purged HrDocument of the type exists: 409 HR_DOCUMENT_TYPE_IN_USE "Documents of this type are already on file, so its protection
 *  can't be lowered. Create a new type instead." Audit hr.document_type_updated { typeId, fields } (names only), plus retention { from, to }
 *  when the retention changed (3b D14). The code never changes.
 *  An unknown typeId is 404 HR_DOCUMENT_TYPE_NOT_FOUND. An edit that changes nothing writes nothing (no audit row). */
export async function updateHrDocumentType(actor: HrActor, typeId: string, body: unknown): Promise<HrDocumentTypeView> {
  await assertMayConfigure(actor);
  const input = hrDocumentTypeInputSchema.parse(body);
  const actorId = await canonicalActorId(actor);
  const row = await typeTransaction(async (tx) => {
    const current = await lockTypeForUpdate(tx, typeId);
    // 3b's policy library owns these; the 3a editor cannot even express the category (D5).
    if (current.category === "POLICY_ACK") throw policyAckLocked();
    const data = typeData(input);
    const fields = changedFields(current, data);
    if (fields.length === 0) return current;
    if (lowersProtection(current, data)) {
      // Read after the X lock at READ COMMITTED: every upload that committed while this waited is seen.
      const onFile = await tx.hrDocument.findFirst({ where: { typeId: current.id, purgedAt: null }, select: { id: true } });
      if (onFile) throw inUse();
    }
    if (fields.includes("name")) await assertNameFree(tx, data.name, current.id);
    const updated = await tx.hrDocumentType.update({ where: { id: current.id }, data: { ...data, updatedById: actorId } });
    // 3b D14: a retention period is a compliance decision with no PII in it, so a change to it carries its values.
    const metadata = fields.includes("retentionYearsAfterExit")
      ? { typeId: current.id, fields, retention: { from: current.retentionYearsAfterExit, to: data.retentionYearsAfterExit } }
      : { typeId: current.id, fields };
    await auditTx(tx, actorId, "hr.document_type_updated", HR_DOCUMENT_TYPE_ENTITY, current.id, metadata, ipOf(actor));
    return updated;
  });
  return hrDocumentTypeView(row);
}

const archiveBody = hrStrictObject({ archived: z.boolean("Choose whether the type is archived.") });

/** Same gates; body { archived: boolean } strict. Audit hr.document_type_archived / hr.document_type_restored { typeId }.
 *  Already in the asked state: nothing is written (no audit row). An unknown typeId is 404 HR_DOCUMENT_TYPE_NOT_FOUND.
 *  A POLICY_ACK type is 422 HR_DOCUMENT_TYPE_POLICY_ACK, as on edit (3b's policy library owns it). */
export async function setHrDocumentTypeArchived(actor: HrActor, typeId: string, body: unknown): Promise<HrDocumentTypeView> {
  await assertMayConfigure(actor);
  const { archived } = archiveBody.parse(body);
  const actorId = await canonicalActorId(actor);
  const row = await typeTransaction(async (tx) => {
    const current = await lockTypeForUpdate(tx, typeId);
    if (current.category === "POLICY_ACK") throw policyAckLocked();
    if ((current.archivedAt !== null) === archived) return current;
    const updated = await tx.hrDocumentType.update({
      where: { id: current.id },
      data: { archivedAt: archived ? new Date() : null, updatedById: actorId }
    });
    const action = archived ? "hr.document_type_archived" : "hr.document_type_restored";
    await auditTx(tx, actorId, action, HR_DOCUMENT_TYPE_ENTITY, current.id, { typeId: current.id }, ipOf(actor));
    return updated;
  });
  return hrDocumentTypeView(row);
}

/** For the upload path (Task 5): the type row, read FOR SHARE inside the caller's transaction; 422 HR_DOCUMENT_TYPE_UNAVAILABLE
 *  "This document type isn't available for uploads." when missing or archived.
 *  Call it FIRST in the upload transaction (see LOCK ORDER), before any other row lock and before the insert. The share lock is
 *  spelled LOCK IN SHARE MODE (MariaDB 10.4, the dev box's server, has no FOR SHARE; MySQL 8 accepts both). The row is read
 *  after the lock, so it is the type as it is now: the caller re-checks anything it judged on an earlier read (restricted,
 *  hasExpiry, maskedCopyOnly, employeeCanUpload), because an edit may have committed in between. */
export async function lockHrDocumentTypeForUpload(tx: Prisma.TransactionClient, typeId: string): Promise<HrDocumentTypeRow> {
  if (!validId(typeId)) throw unavailable();
  await tx.$queryRaw`SELECT id FROM \`HrDocumentType\` WHERE id = ${typeId} LOCK IN SHARE MODE`;
  const row = await tx.hrDocumentType.findUnique({ where: { id: typeId } });
  if (!row || row.archivedAt !== null) throw unavailable();
  return row;
}
