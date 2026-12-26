/**
 * WHAT: the pre-joiner records (spec 3.6, G5, C6; plan 4b Task 3, D1-D5, D13, D15): create, edit, accept and
 * withdraw. The pre-joiner lock helper the checklist engine (Task 4), the documents (Task 5) and conversion
 * (Task 6) use, and the shared refusals, live in the leaf pre-joiner-lock.ts, so importing them never imports
 * this service (which imports the checklist hooks). A PRE-JOINER is a person offered a job who is NOT a user: no seat (countActiveSeats
 * never reads this table), no login, never in the People directory, the user pickers or Ask AI.
 *
 * THE RULES:
 *   - D1. name, plannedJoinDate (required), personal email, phone, designation, department, managerId,
 *     siteId, employmentType, with the User columns' limits (the shared strict schemas, fixed messages).
 *     plannedJoinDate is from 30 days before the SERVER's today to 365 after it (422
 *     HR_PRE_JOINER_PLANNED_DATE_RANGE). managerId names an active human (422 HR_PRE_JOINER_MANAGER_INVALID),
 *     siteId an AttendanceSite (422 HR_PRE_JOINER_SITE_INVALID); both are stored by their canonical id, and
 *     neither has a foreign key (1b D6), so conversion checks both again. A personal email that another
 *     OFFERED or ACCEPTED pre-joiner has (case-insensitive: the collation) is 409 HR_PRE_JOINER_DUPLICATE: a
 *     plain lookup, not a unique key (two creates at once can both pass; HR withdraws one).
 *   - D3, THE STATUS MACHINE: OFFERED -> ACCEPTED -> JOINED; OFFERED | ACCEPTED -> WITHDRAWN. Create starts at
 *     OFFERED; JOINED happens only through conversion. Edit is allowed while OFFERED or ACCEPTED. A repeat
 *     (accept an ACCEPTED one, withdraw a WITHDRAWN one with the same reason) is a success that returns the
 *     view and writes nothing (4a D7). Every other write on a JOINED or WITHDRAWN one is 409
 *     HR_PRE_JOINER_CLOSED. A status change that finds, under the lock, a status other than the one it read
 *     before (someone else changed it meanwhile) is 409 HR_PRE_JOINER_CHANGED "Reload and try again", so of an
 *     accept and a withdraw sent at once exactly one wins. The withdraw reason is a fixed enum, never free
 *     text (D2). Withdraw cancels the open joining checklist in the same transaction (D10,
 *     cancelHrPreJoinerRunsTx).
 *   - D4, WHO: permission KEYS, never role names. Every write needs hr:manage AND hr:view (403
 *     HR_PRE_JOINER_FORBIDDEN "You can't change joiners.") and the onboarding module on (403 HRMS_MODULE_OFF,
 *     assertHrmsModuleEnabled). Reads (pre-joiner-views.ts) need hr:view and no module. An unknown id is 404
 *     HR_PRE_JOINER_NOT_FOUND.
 *   - D5, SEATS: accept returns the view with the seat headroom. It is ADVISORY, never a reservation: only
 *     conversion's prepareUserCreate checks a seat. An edit or accept whose early read was OFFERED or
 *     ACCEPTED reads the headroom BEFORE its transaction; every other write passes seats: null. So the
 *     control plane is never called while the pre-joiner row is locked.
 *   - D2, A NON-USER'S PERSONAL DATA: the name, personal email, phone and planned join date never reach an
 *     audit row, a log line, a notice or an error. Audit rows carry ids, field NAMES and the reason's enum
 *     code only: hr.pre_joiner_created { preJoinerId }, hr.pre_joiner_updated { preJoinerId, fields },
 *     hr.pre_joiner_accepted { preJoinerId }, hr.pre_joiner_withdrawn { preJoinerId, reason }, all on entity
 *     HrPreJoiner (D15). Every refusal is fixed text that never quotes input. Nothing here sends mail: the
 *     product never emails a pre-joiner.
 *
 * Every write runs the same steps: the keys (403), a strict parse (validate() discards its parse), the
 * module gate, the actor's canonical id, then ONE READ COMMITTED transaction (HR_TX_OPTIONS): the
 * pre-joiner row FOR UPDATE FIRST (except create), re-read under it, the transition, the checks under the
 * lock, the write, auditTx, and the view built inside the transaction, so nothing after the commit can
 * fail the request. Then the post-commit hook (an edit of plannedJoinDate or managerId resyncs the
 * pre-joiner's checklist, D11, never inside the transaction).
 *
 * LOCK ORDER (D13): pre-joiner row -> template row -> run row -> task rows -> User rows -> document rows ->
 * profile row. Edit, accept, withdraw and convert take the pre-joiner FOR UPDATE first; a start for a
 * pre-joiner and the pre-joiner sync take it LOCK IN SHARE MODE first (lockHrPreJoiner). No path here takes
 * a User row FOR UPDATE: the manager check is a plain read, and auditTx's foreign key share-locks only the
 * actor's row. Contention (1205/1213, P2028/P2034) is 409 HR_REQUEST_BUSY (isHrLockContention), never a 500;
 * so is a unique collision (no write here owns a unique index: the userId key is conversion's).
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  hrPreJoinerCreateSchema,
  hrPreJoinerUpdateSchema,
  hrPreJoinerWithdrawSchema,
  permissions,
  type HrPreJoinerInput,
  type HrPreJoinerStatus as SharedHrPreJoinerStatus,
  type HrPreJoinerView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE } from "../hr-checklists/checklist-rules.js";
import { cancelHrPreJoinerRunsTx, syncHrPreJoinerChecklistSafely } from "../hr-checklists/pre-joiner-subject.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { closeHrJoiningTx, followHrPreJoinerEditTx } from "../hr-joining/conversion.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { seatHeadroom, type SeatHeadroom } from "../seats.service.js";
import {
  HR_PRE_JOINER_ENTITY,
  hrPreJoinerBusy,
  hrPreJoinerChanged,
  hrPreJoinerClosed,
  hrPreJoinerForbidden,
  hrPreJoinerManagerInvalid,
  hrPreJoinerNotFound,
  hrPreJoinerSiteInvalid,
  assertHrPreJoinerNotErased,
  lockHrPreJoiner,
  type HrPreJoinerRow
} from "./pre-joiner-lock.js";
import { hrPreJoinerPlannedDateAllowed, hrPreJoinerTransition, type HrPreJoinerAction } from "./pre-joiner-rules.js";
import { hrPreJoinerViewOf } from "./pre-joiner-views.js";

/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;
const OPEN_STATUSES = ["OFFERED", "ACCEPTED"] as const;

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
const ipOf = (ip: string | undefined): AuditProvenance | undefined => (ip ? { ipAddress: ip } : undefined);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === "P2002";
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const asDay = (key: string) => new Date(`${key}T00:00:00Z`);

/* ------------------------------------------------------------------ *
 * Errors only this service answers (fixed texts, stable codes; never a name, an email, a phone, a date or an id). The shared ones
 * (forbidden, closed, changed, manager, site, busy, not found) live in the leaf pre-joiner-lock.ts.
 * ------------------------------------------------------------------ */

const plannedDateRange = () => new AppError(422, "Choose a join date from 30 days ago to a year ahead.", { code: "HR_PRE_JOINER_PLANNED_DATE_RANGE" });
const duplicate = () => new AppError(409, "Someone with this personal email is already in Onboarding.", { code: "HR_PRE_JOINER_DUPLICATE" });

/* ------------------------------------------------------------------ *
 * Shared steps
 * ------------------------------------------------------------------ */

/** D4: every write needs hr:manage AND hr:view (HR acts on what it can read). */
function assertManagesPreJoiners(actor: HrActor): void {
  if (!(holds(actor, permissions.HR_MANAGE) && holds(actor, permissions.HR_VIEW))) throw hrPreJoinerForbidden();
}

/** The actor's canonical id (1b B1) for the rows and the audit. An actor the database does not know may not write. */
async function canonicalWriterId(actor: HrActor): Promise<string> {
  if (!validId(actor.id)) throw hrPreJoinerForbidden();
  const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!row) throw hrPreJoinerForbidden();
  return row.id;
}

/** A pre-joiner write's transaction: READ COMMITTED; contention, or any unique collision, is 409 HR_REQUEST_BUSY. */
async function preJoinerTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(fn, HR_TX_OPTIONS);
  } catch (error) {
    if (isHrLockContention(error) || isUniqueViolation(error)) throw hrPreJoinerBusy();
    throw error;
  }
}

/** The early read (no lock): the canonical id and the status the caller acts on. Unknown -> 404. */
async function foundPreJoiner(preJoinerId: string): Promise<{ id: string; status: SharedHrPreJoinerStatus }> {
  if (!validId(preJoinerId)) throw hrPreJoinerNotFound();
  const row = await prisma.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: { id: true, status: true } });
  if (!row) throw hrPreJoinerNotFound();
  return { id: row.id, status: row.status as SharedHrPreJoinerStatus };
}

/**
 * D3 under the lock: the transition from the status read NOW, with `expected` the status the caller read before its transaction.
 * "closed" and "changed" refuse; an "ok" whose status moved meanwhile is "changed" too (the caller acted on a record that is no
 * longer what it saw). Returns "ok" or "repeat".
 */
function transitionUnderLock(current: SharedHrPreJoinerStatus, expected: SharedHrPreJoinerStatus, action: HrPreJoinerAction): "ok" | "repeat" {
  const step = hrPreJoinerTransition(current, action);
  if (step === "closed") throw hrPreJoinerClosed();
  if (step === "changed" || (step === "ok" && current !== expected)) throw hrPreJoinerChanged();
  return step;
}

/** D1: the manager's canonical id when it names an active human (a plain read: no User row is locked, D13); null for none. */
async function checkedManagerId(db: Prisma.TransactionClient, managerId: string | null): Promise<string | null> {
  if (managerId === null) return null;
  const row = await db.user.findFirst({ where: { id: managerId, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  if (!row) throw hrPreJoinerManagerInvalid();
  return row.id;
}

/** D1: the site's canonical id when it names an AttendanceSite; null for none. */
async function checkedSiteId(db: Prisma.TransactionClient, siteId: string | null): Promise<string | null> {
  if (siteId === null) return null;
  const row = await db.attendanceSite.findUnique({ where: { id: siteId }, select: { id: true } });
  if (!row) throw hrPreJoinerSiteInvalid();
  return row.id;
}

/** D1: another OFFERED or ACCEPTED pre-joiner with this personal email (the collation compares it case-insensitively). */
async function assertNoDuplicate(db: Prisma.TransactionClient, personalEmail: string | null, exceptId: string | null): Promise<void> {
  if (personalEmail === null) return;
  const clash = await db.hrPreJoiner.findFirst({
    where: { personalEmail, status: { in: [...OPEN_STATUSES] }, ...(exceptId === null ? {} : { id: { not: exceptId } }) },
    select: { id: true }
  });
  if (clash) throw duplicate();
}

/**
 * D5: the plan's seats, read BEFORE the transaction (seatHeadroom calls the control plane, which is never called while a row is
 * locked), for a write whose result can be ACCEPTED: an edit or an accept whose early read was OFFERED or ACCEPTED (a pre-joiner
 * accepted between that read and the lock is covered too). Otherwise null, which the view takes as "show no seats, read nothing":
 * a write whose early read was JOINED or WITHDRAWN ends CLOSED, so its result is never ACCEPTED.
 */
async function seatsBefore(early: SharedHrPreJoinerStatus): Promise<SeatHeadroom | null> {
  return early === "OFFERED" || early === "ACCEPTED" ? seatHeadroom() : null;
}

/* ------------------------------------------------------------------ *
 * Create
 * ------------------------------------------------------------------ */

/** D1 checks (date window on the server's today, manager active human, site exists, duplicate personal email among OFFERED/ACCEPTED).
 *  Audit hr.pre_joiner_created { preJoinerId }. */
export async function createHrPreJoiner(actor: HrActor, body: unknown): Promise<HrPreJoinerView> {
  assertManagesPreJoiners(actor);
  // validate() discards its parse: parse here (strict, fixed messages).
  const input = hrPreJoinerCreateSchema.parse(body);
  const hrms = await assertHrmsModuleEnabled("onboarding");
  const actorId = await canonicalWriterId(actor);
  const today = hrChecklistToday();
  if (!hrPreJoinerPlannedDateAllowed(input.plannedJoinDate, today)) throw plannedDateRange();
  return preJoinerTransaction(async (tx) => {
    const managerId = await checkedManagerId(tx, input.managerId);
    const siteId = await checkedSiteId(tx, input.siteId);
    await assertNoDuplicate(tx, input.personalEmail, null);
    const id = randomUUID();
    await tx.hrPreJoiner.create({
      data: {
        id,
        name: input.name,
        personalEmail: input.personalEmail,
        phone: input.phone,
        plannedJoinDate: asDay(input.plannedJoinDate),
        designation: input.designation,
        department: input.department,
        managerId,
        siteId,
        employmentType: input.employmentType,
        status: "OFFERED",
        createdById: actorId
      },
      select: { id: true }
    });
    await auditTx(tx, actorId, "hr.pre_joiner_created", HR_PRE_JOINER_ENTITY, id, { preJoinerId: id }, ipOf(actor.ip));
    return hrPreJoinerViewOf(tx, actor, id, { hrms, seats: null, today });
  });
}

/* ------------------------------------------------------------------ *
 * Edit
 * ------------------------------------------------------------------ */

type StoredFields = HrPreJoinerRow & { personalEmail: string | null; phone: string | null };
type EditableField = keyof HrPreJoinerInput;

/** The stored value of a field in the form the edit body sends it (a day key for the date). */
function storedValue(row: StoredFields, field: EditableField): string | null {
  if (field === "plannedJoinDate") return dayKey(row.plannedJoinDate);
  return row[field] as string | null;
}

/** Ids compare case-insensitively (the collation; the canonical id is stored); every other text exactly. */
function sameValue(field: EditableField, a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return field === "managerId" || field === "siteId" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** The fields the body sent with a value other than the stored one, in the schema's key order. */
function changedFields(input: Partial<HrPreJoinerInput>, row: StoredFields): EditableField[] {
  return (Object.keys(input) as EditableField[]).filter((field) => input[field] !== undefined && !sameValue(field, input[field] ?? null, storedValue(row, field)));
}

/** The update for the changed fields, each re-checked (D1) under the lock: the date window, the manager, the site, the duplicate. */
async function checkedChanges(
  tx: Prisma.TransactionClient,
  input: Partial<HrPreJoinerInput>,
  fields: readonly EditableField[],
  preJoinerId: string,
  today: string
): Promise<Prisma.HrPreJoinerUpdateInput> {
  const data: Prisma.HrPreJoinerUpdateInput = {};
  for (const field of fields) {
    const value = input[field] ?? null;
    if (field === "plannedJoinDate") {
      if (value === null || !hrPreJoinerPlannedDateAllowed(value, today)) throw plannedDateRange();
      data.plannedJoinDate = asDay(value);
    } else if (field === "managerId") data.managerId = await checkedManagerId(tx, value);
    else if (field === "siteId") data.siteId = await checkedSiteId(tx, value);
    else {
      if (field === "personalEmail") await assertNoDuplicate(tx, value, preJoinerId);
      Object.assign(data, { [field]: value });
    }
  }
  return data;
}

/** OFFERED/ACCEPTED only. Re-checks what changed. Audit hr.pre_joiner_updated { preJoinerId, fields } (names only). A body equal to the
 *  stored values writes and audits nothing. After commit, when plannedJoinDate or managerId changed: await syncHrPreJoinerChecklistSafely(id). */
export async function updateHrPreJoiner(actor: HrActor, preJoinerId: string, body: unknown): Promise<HrPreJoinerView> {
  assertManagesPreJoiners(actor);
  const input = hrPreJoinerUpdateSchema.parse(body);
  const hrms = await assertHrmsModuleEnabled("onboarding");
  const found = await foundPreJoiner(preJoinerId);
  const actorId = await canonicalWriterId(actor);
  const today = hrChecklistToday();
  const seats = await seatsBefore(found.status);
  const result = await preJoinerTransaction(async (tx) => {
    const current = await lockHrPreJoiner(tx, found.id, "update");
    assertHrPreJoinerNotErased(current);
    const status = current.status as SharedHrPreJoinerStatus;
    // An edit does not depend on the status, only on the record being open.
    transitionUnderLock(status, status, "edit");
    const personal = await tx.hrPreJoiner.findUnique({ where: { id: current.id }, select: { personalEmail: true, phone: true } });
    const fields = changedFields(input, { ...current, personalEmail: personal?.personalEmail ?? null, phone: personal?.phone ?? null });
    if (fields.length > 0) {
      const data = await checkedChanges(tx, input, fields, current.id, today);
      await tx.hrPreJoiner.update({ where: { id: current.id }, data: { ...data, updatedById: actorId }, select: { id: true } });
      await followHrPreJoinerEditTx(tx, current.id, fields);
      await auditTx(tx, actorId, "hr.pre_joiner_updated", HR_PRE_JOINER_ENTITY, current.id, { preJoinerId: current.id, fields }, ipOf(actor.ip));
    }
    const view = await hrPreJoinerViewOf(tx, actor, current.id, { hrms, seats, today });
    return { view, resync: fields.includes("plannedJoinDate") || fields.includes("managerId") };
  });
  // D11: after the commit, never inside it; the safe form never throws.
  if (result.resync) await syncHrPreJoinerChecklistSafely(found.id);
  return result.view;
}

/* ------------------------------------------------------------------ *
 * Accept and withdraw
 * ------------------------------------------------------------------ */

/** OFFERED -> ACCEPTED (acceptedAt). Audit hr.pre_joiner_accepted { preJoinerId }. The view carries seats (D5). */
export async function acceptHrPreJoiner(actor: HrActor, preJoinerId: string): Promise<HrPreJoinerView> {
  assertManagesPreJoiners(actor);
  const hrms = await assertHrmsModuleEnabled("onboarding");
  const found = await foundPreJoiner(preJoinerId);
  const actorId = await canonicalWriterId(actor);
  const today = hrChecklistToday();
  // D5: advisory, read before the lock (the control plane is never called while the row is held).
  const seats = await seatsBefore(found.status);
  return preJoinerTransaction(async (tx) => {
    const current = await lockHrPreJoiner(tx, found.id, "update");
    assertHrPreJoinerNotErased(current);
    const step = transitionUnderLock(current.status as SharedHrPreJoinerStatus, found.status, "accept");
    if (step === "ok") {
      await tx.hrPreJoiner.update({ where: { id: current.id }, data: { status: "ACCEPTED", acceptedAt: new Date(), updatedById: actorId }, select: { id: true } });
      await auditTx(tx, actorId, "hr.pre_joiner_accepted", HR_PRE_JOINER_ENTITY, current.id, { preJoinerId: current.id }, ipOf(actor.ip));
    }
    return hrPreJoinerViewOf(tx, actor, current.id, { hrms, seats, today });
  });
}

/** OFFERED/ACCEPTED -> WITHDRAWN (withdrawnAt, withdrawReason); cancelHrPreJoinerRunsTx in the same transaction (D10).
 *  Audit hr.pre_joiner_withdrawn { preJoinerId, reason }. A WITHDRAWN one withdrawn again with the same reason is a repeat; with
 *  another reason it is 409 HR_PRE_JOINER_CLOSED (WITHDRAWN is terminal). */
export async function withdrawHrPreJoiner(actor: HrActor, preJoinerId: string, body: unknown): Promise<HrPreJoinerView> {
  assertManagesPreJoiners(actor);
  const { reason } = hrPreJoinerWithdrawSchema.parse(body);
  const hrms = await assertHrmsModuleEnabled("onboarding");
  const found = await foundPreJoiner(preJoinerId);
  const actorId = await canonicalWriterId(actor);
  const today = hrChecklistToday();
  return preJoinerTransaction(async (tx) => {
    const current = await lockHrPreJoiner(tx, found.id, "update");
    assertHrPreJoinerNotErased(current);
    const step = transitionUnderLock(current.status as SharedHrPreJoinerStatus, found.status, "withdraw");
    if (step === "repeat") {
      if (current.withdrawReason !== reason) throw hrPreJoinerClosed();
      return hrPreJoinerViewOf(tx, actor, current.id, { hrms, seats: null, today });
    }
    await tx.hrPreJoiner.update({
      where: { id: current.id },
      data: { status: "WITHDRAWN", withdrawnAt: new Date(), withdrawReason: reason, updatedById: actorId },
      select: { id: true }
    });
    // D10/D13: the pre-joiner row is held; the cancel locks each open run FOR UPDATE after it.
    await cancelHrPreJoinerRunsTx(tx, current.id, actorId, actor.ip);
    // Programme phase 5 D13: their link, sealed details, reserved equipment and draft letters go with it.
    await closeHrJoiningTx(tx, current.id, actorId);
    await auditTx(tx, actorId, "hr.pre_joiner_withdrawn", HR_PRE_JOINER_ENTITY, current.id, { preJoinerId: current.id, reason }, ipOf(actor.ip));
    return hrPreJoinerViewOf(tx, actor, current.id, { hrms, seats: null, today });
  });
}
