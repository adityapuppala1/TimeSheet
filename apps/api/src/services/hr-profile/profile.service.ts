/**
 * WHAT: the HR profile (spec 3.4, 3.11 and C9; plan 2 Task 2): the read view, the low-risk save, the
 * one-value reveal, and the People directory. Sensitive changes (legal name, date of birth, PAN,
 * Aadhaar last 4, UAN, bank) never go through here as writes: they are PROFILE_SENSITIVE maker-checker
 * requests (Task 3), whose handler reuses readSensitiveDisplay and lockProfileSubject below.
 *
 * THE ONLY MODULE THAT NAMES THE OMITTED COLUMNS. config/prisma.ts#TENANT_CLIENT_OMIT hides every
 * EmployeeProfile ciphertext, the bank blind index, the plain-but-sensitive columns and
 * previousWorkEmail from every query that does not ask for them by name. This file asks, and so do
 * its two siblings: profile-change.handler.ts (the PROFILE_SENSITIVE writes and the bank-index
 * lookup) and email-swap.ts (previousWorkEmail). Nothing else should.
 *
 * THE RULES:
 *   - D1 storage: PAN, UAN and the bank account are encrypted (profile-fields.ts#profileAad, id =
 *     the subject's canonical userId); their *Last4 columns are what a view masks from, so a view
 *     never decrypts. dateOfBirth lives on User (C9).
 *   - D2 masks: every view masks all six sensitive fields for EVERY viewer, the owner included, so
 *     no sensitive value reaches the web's query cache. A full value comes only from
 *     revealHrProfileField: the owner for their own record, or a holder of hr:sensitive:view who may
 *     see the record. Each reveal is audited (hr.profile_revealed, the field name, never the value),
 *     and the audit row is written before the value is returned. The route adds the shared reveal
 *     allowance (Task 5).
 *   - D4 who: viewing is the owner or hr:view; anyone else, an unknown id, an AI agent or a deleted
 *     user is 404 HR_PERSON_NOT_FOUND (one answer, so the route cannot be used to probe ids).
 *     Low-risk fields save directly for the owner or hr:manage; noticePeriodDays is hr:manage only,
 *     and never on your own record (HR_SELF_SUBJECT's rule: someone else in HR sets it).
 *     Writes need People (HR) enabled (assertHrmsModuleEnabled("core")); reads and reveal do not
 *     (1b D9), so a record stays readable after a downgrade. hr.profile_updated carries the changed
 *     field NAMES only, never a value. A view's `can.*` flags follow its route family (HrProfileVia):
 *     the /people routes pass "hr", which drops the owner shortcut to match their hr:* gates.
 *   - D12 one lock rule: every EmployeeProfile write locks the subject's User row FOR UPDATE first
 *     (lockProfileSubject), then upserts. A low-risk save, an approval's apply and a work-email change
 *     therefore serialise, and two first writes can never race to create the row (no P2002, no 500).
 *     A save by someone else (HR) locks the subject and the actor together, ascending, in one
 *     statement (lockProfileSubject's actorId form), the engine's D10 order: the audit insert
 *     share-locks the actor's row through AuditLog_actorId_fkey, and taking that after the subject's
 *     lock could deadlock against an approval by the same person. Lost contention is 409
 *     HR_PROFILE_BUSY, never a 500.
 *   - Canonical ids (1b B1): the subject's id is always the one the database returned; owner checks
 *     compare it with sameUserId. AADs, locks, rows and audit entries use only canonical ids.
 *   - Writes run at READ COMMITTED (the engine's HR_TX_OPTIONS), so a read after a lock sees what the
 *     lock waited for.
 */
import { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  hrProfileSensitiveFields,
  hrProfileUpdateSchema,
  permissions,
  type HrAddress,
  type HrBloodGroup,
  type HrDirectoryPage,
  type HrEmergencyContact,
  type HrMaritalStatus,
  type HrProfileRevealed,
  type HrProfileSensitiveField,
  type HrProfileUpdate,
  type HrProfileView
} from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { decryptHrField, getHrKeyRing, type HrKeyRing } from "../../utils/hr-crypto.js";
import { normalizePhoneNumber } from "../../utils/phone.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { hrJoiningFieldsWaiting } from "../hr-joining/details-waiting.js";
import { assertHrmsModuleEnabled, getHrmsStatus } from "../hrms-settings.service.js";
import { EMPLOYEE_WHERE, NOT_DEACTIVATED } from "../people-visibility.service.js";
import { EMPLOYEE_PROFILE_ENTITY, bankDisplay, maskSensitive, profileAad } from "./profile-fields.js";

/** User.id is VARCHAR(191): a longer "id" names nobody, so it is never looked up. */
const USER_ID_MAX = 191;
const DIRECTORY_TAKE_DEFAULT = 25;
const DIRECTORY_TAKE_MAX = 50;
const SEARCH_MIN = 2;
const SEARCH_MAX = 100;

/** A person with an HR record: a human (not an AI agent) whose account is not deleted. Deactivated
 *  people stay readable: HR needs an ex-employee's record. */
const HR_PERSON = { isAgent: false, deletedAt: null } as const;

/** The fields whose value is stored encrypted: a reveal of one needs the key ring. */
const ENCRYPTED_FIELDS: ReadonlySet<HrProfileSensitiveField> = new Set<HrProfileSensitiveField>(["pan", "uan", "esiNumber", "bank"]);

const notFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
const ipOf = (actor: HrActor): AuditProvenance | undefined => (actor.ip ? { ipAddress: actor.ip } : undefined);
const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);

/* ------------------------------------------------------------------ *
 * People and locks
 * ------------------------------------------------------------------ */

const SUBJECT_SELECT = {
  id: true,
  name: true,
  email: true,
  accountType: true,
  employeeCode: true,
  designation: true,
  department: true,
  joinDate: true,
  phoneNumber: true,
  // Omitted by the tenant client (C9): asked for by name.
  dateOfBirth: true
} as const satisfies Prisma.UserSelect;

/** A visible HR subject as the database has them (canonical id, B1). Exported for the HR documents service (plan 3a Task 4). */
export type HrSubjectRow = Prisma.UserGetPayload<{ select: typeof SUBJECT_SELECT }>;

/** The subject as the database has them (canonical id, B1), or null for an unknown id, an AI agent or a deleted user. */
async function findSubject(subjectUserId: unknown): Promise<HrSubjectRow | null> {
  if (typeof subjectUserId !== "string" || subjectUserId === "" || subjectUserId.length > USER_ID_MAX) return null;
  return prisma.user.findFirst({ where: { id: subjectUserId, ...HR_PERSON }, select: SUBJECT_SELECT });
}

/** The owner, or a holder of hr:view. Everyone else (an unknown id, an AI agent, a deleted user) is
 *  told the person does not exist: 404 HR_PERSON_NOT_FOUND. Exported for the HR documents service (plan 3a Task 4). */
export async function visibleHrSubject(actor: HrActor, subjectUserId: unknown): Promise<{ subject: HrSubjectRow; owner: boolean }> {
  const subject = await findSubject(subjectUserId);
  if (!subject) throw notFound();
  const owner = sameUserId(actor.id, subject.id);
  if (!owner && !holds(actor, permissions.HR_VIEW)) throw notFound();
  return { subject, owner };
}

/** The actor's canonical id (B1), for locks and audit rows. The owner's is the subject's. An actor
 *  the database does not know is 404 HR_PERSON_NOT_FOUND. Exported for the HR documents service (plan 3a Task 4). */
export async function canonicalHrActorId(actor: HrActor, subject: HrSubjectRow, owner: boolean): Promise<string> {
  if (owner) return subject.id;
  if (typeof actor.id !== "string" || actor.id === "" || actor.id.length > USER_ID_MAX) throw notFound();
  const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!row) throw notFound();
  return row.id;
}

// The names this module has always used.
const visibleSubject = visibleHrSubject;
const canonicalActorId = canonicalHrActorId;

/**
 * The D12 rule for every EmployeeProfile write (canonical ids only). Which form to use:
 *   - lockProfileSubject(tx, subjectId): SELECT ... WHERE id = ? FOR UPDATE, the subject alone. For a
 *     write whose transaction inserts no audit row as someone else (an approval's apply, where the
 *     engine already holds subject + checker; the owner's own save).
 *   - lockProfileSubject(tx, subjectId, actorId): the subject's and the actor's rows in ONE
 *     ascending-id statement (the engine's D10 order). Required whenever the same transaction audits
 *     as a person other than the subject (HR's save, an admin's work-email change): the audit insert
 *     share-locks the actor's row through AuditLog_actorId_fkey, and taking that after the subject's
 *     lock could deadlock against an approval by the same person. An actorId equal to the subject's
 *     is the single-row form.
 *   - More ids (`...otherIds`): any other User row the transaction's writes reach through a foreign
 *     key, such as the user PATCH's new manager (User_managerId_fkey share-locks it on the update).
 *     They join the same ascending statement for the same reason. Duplicates are dropped.
 * Call it FIRST in the transaction, in place of (never after) another lock on the subject's row.
 */
export async function lockProfileSubject(tx: Prisma.TransactionClient, subjectId: string, actorId?: string, ...otherIds: string[]): Promise<void> {
  const ids = [...new Set([subjectId, ...(actorId === undefined ? [] : [actorId]), ...otherIds])].sort((a, b) => a.localeCompare(b));
  if (ids.length === 1) {
    await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${subjectId} FOR UPDATE`;
    return;
  }
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
}

const profileBusy = () => new AppError(409, "Someone else is changing this profile. Try again.", { code: "HR_PROFILE_BUSY" });

/**
 * A transaction that writes a person's User or EmployeeProfile row under lockProfileSubject: READ
 * COMMITTED (HR_TX_OPTIONS), so every read after the lock sees what committed before it was granted,
 * whatever was read earlier in the transaction; and a loss to lock contention (isHrLockContention:
 * P2028/P2034, MySQL 1213/1205) is the caller's `busy` 409 (nothing was written; trying again is
 * safe), never a 500. Any other error passes through unchanged. The profile writes and the user
 * PATCH (USER_BUSY) both run through it. `timeout`, in ms: only for a write of very many rows.
 */
export async function hrSubjectTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, busy: () => Error, timeout?: number): Promise<T> {
  try {
    return await prisma.$transaction(fn, timeout === undefined ? HR_TX_OPTIONS : { ...HR_TX_OPTIONS, timeout });
  } catch (error) {
    if (isHrLockContention(error)) throw busy();
    throw error;
  }
}

/** A profile write's transaction (hrSubjectTransaction): contention is 409 HR_PROFILE_BUSY. */
function profileTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return hrSubjectTransaction(fn, profileBusy);
}

/* ------------------------------------------------------------------ *
 * Values
 * ------------------------------------------------------------------ */

/** A @db.Date column as YYYY-MM-DD (Prisma returns it at UTC midnight). */
const dateKey = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The date of birth a request asks for must not be in the future, judged against the server's own
 * day (the shared schema cannot know "today"). 422 HR_DOB_FUTURE, a fixed message without the date.
 */
export function assertDateOfBirthNotInFuture(value: string, now: Date = new Date()): void {
  if (value > todayKeyFor(now, null, serverTimezone)) {
    throw new AppError(422, "A date of birth can't be in the future.", { code: "HR_DOB_FUTURE" });
  }
}

/**
 * The current display text of one sensitive field (profile-fields.ts: the same text a request's
 * before and after use), decrypting when needed; null when unset. Reads through `db`, so the Task 3
 * handler reads inside the engine's transaction, after its lock. The AAD id is the row's own userId
 * (canonical), never the caller's string. `ring` is fetched only when a ciphertext is decrypted.
 */
export async function readSensitiveDisplay(
  db: Prisma.TransactionClient,
  subjectUserId: string,
  field: HrProfileSensitiveField,
  ring?: HrKeyRing
): Promise<string | null> {
  const orgId = requireTenantContext().orgId;
  const where = { userId: subjectUserId };
  switch (field) {
    case "dateOfBirth": {
      const user = await db.user.findUnique({ where: { id: subjectUserId }, select: { dateOfBirth: true } });
      return user?.dateOfBirth ? dateKey(user.dateOfBirth) : null;
    }
    case "legalName": {
      const row = await db.employeeProfile.findUnique({ where, select: { legalName: true } });
      return row?.legalName ?? null;
    }
    case "aadhaarLast4": {
      const row = await db.employeeProfile.findUnique({ where, select: { aadhaarLast4: true } });
      return row?.aadhaarLast4 ?? null;
    }
    case "pan": {
      const row = await db.employeeProfile.findUnique({ where, select: { userId: true, panEnc: true } });
      return row?.panEnc ? decryptHrField(row.panEnc, profileAad(orgId, row.userId, "pan"), ring ?? getHrKeyRing()) : null;
    }
    case "uan": {
      const row = await db.employeeProfile.findUnique({ where, select: { userId: true, uanEnc: true } });
      return row?.uanEnc ? decryptHrField(row.uanEnc, profileAad(orgId, row.userId, "uan"), ring ?? getHrKeyRing()) : null;
    }
    case "esiNumber": {
      const row = await db.employeeProfile.findUnique({ where, select: { userId: true, esiEnc: true } });
      return row?.esiEnc ? decryptHrField(row.esiEnc, profileAad(orgId, row.userId, "esi"), ring ?? getHrKeyRing()) : null;
    }
    case "bank": {
      const row = await db.employeeProfile.findUnique({
        where,
        select: { userId: true, bankAccountEnc: true, bankIfsc: true, bankName: true, accountHolderName: true }
      });
      if (!row?.bankAccountEnc) return null;
      const accountNumber = decryptHrField(row.bankAccountEnc, profileAad(orgId, row.userId, "bankAccount"), ring ?? getHrKeyRing());
      // A bank change writes all four together (D3), so the clear parts are present with the account.
      return bankDisplay({ accountNumber, ifsc: row.bankIfsc ?? "", bankName: row.bankName ?? "", accountHolderName: row.accountHolderName ?? "" });
    }
  }
}

/* ------------------------------------------------------------------ *
 * The view
 * ------------------------------------------------------------------ */

/** What a view reads: the low-risk columns and the masks' sources. Never a ciphertext or the bank's clear parts. */
const VIEW_PROFILE_SELECT = {
  personalEmail: true,
  currentAddress: true,
  permanentAddress: true,
  emergencyContacts: true,
  bloodGroup: true,
  maritalStatus: true,
  nationality: true,
  noticePeriodDays: true,
  legalName: true,
  aadhaarLast4: true,
  panLast4: true,
  uanLast4: true,
  esiLast4: true,
  bankAccountLast4: true,
  parentName: true,
  skillCategory: true,
  updatedAt: true
} as const satisfies Prisma.EmployeeProfileSelect;

const isJsonObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const asAddress = (v: Prisma.JsonValue | null): HrAddress | null => (isJsonObject(v) ? (v as unknown as HrAddress) : null);
const asContacts = (v: Prisma.JsonValue | null): HrEmergencyContact[] => (Array.isArray(v) ? (v as unknown as HrEmergencyContact[]) : []);
const last4Mask = (last4: string | null) => (last4 ? `XXXX${last4}` : null);

/**
 * Which route family a view is served through, so its `can.*` flags match what that family's routes
 * allow. "self" (/profile/me) gives the owner their owner rights. "hr" (/people/:userId) gates every
 * action on an hr:* key (hr:manage to save or request, hr:sensitive:view to reveal), so there the
 * owner shortcut does not apply: HR opening their own row gets only what their keys allow.
 */
export type HrProfileVia = "self" | "hr";

/** Owner (canonical id) or hr:view; anyone else, and an unknown or agent user, gets 404 HR_PERSON_NOT_FOUND "Person not found". */
export async function getHrProfileView(viewer: HrActor, subjectUserId: string, via: HrProfileVia = "self"): Promise<HrProfileView> {
  const { subject, owner } = await visibleSubject(viewer, subjectUserId);
  const now = new Date();
  const [waiting, profile, pendingRows, status] = await Promise.all([
    hrJoiningFieldsWaiting(subject.id),
    prisma.employeeProfile.findUnique({ where: { userId: subject.id }, select: VIEW_PROFILE_SELECT }),
    prisma.hrChangeRequest.findMany({
      where: { subjectUserId: subject.id, kind: "PROFILE_SENSITIVE", status: "PENDING", expiresAt: { gt: now } },
      select: { field: true }
    }),
    getHrmsStatus()
  ]);
  const pending = new Set([...pendingRows.map((r) => r.field), ...waiting]);
  const masked: Record<HrProfileSensitiveField, string | null> = {
    legalName: profile?.legalName ? maskSensitive("legalName", profile.legalName) : null,
    dateOfBirth: subject.dateOfBirth ? maskSensitive("dateOfBirth", dateKey(subject.dateOfBirth)) : null,
    pan: last4Mask(profile?.panLast4 ?? null),
    aadhaarLast4: profile?.aadhaarLast4 ? maskSensitive("aadhaarLast4", profile.aadhaarLast4) : null,
    uan: last4Mask(profile?.uanLast4 ?? null),
    esiNumber: last4Mask(profile?.esiLast4 ?? null),
    bank: last4Mask(profile?.bankAccountLast4 ?? null)
  };
  const sensitive = Object.fromEntries(
    hrProfileSensitiveFields.map((field) => [field, { masked: masked[field], pending: pending.has(field) }])
  ) as HrProfileView["sensitive"];

  const coreOn = status.enabled.core;
  const manage = holds(viewer, permissions.HR_MANAGE);
  // The owner's rights come only through /profile/me; the /people routes check hr:* keys alone.
  const ownerRights = owner && via === "self";
  const mayWrite = (ownerRights || manage) && coreOn;
  return {
    userId: subject.id,
    name: subject.name,
    workEmail: subject.email,
    accountType: subject.accountType,
    employeeCode: subject.employeeCode,
    designation: subject.designation,
    department: subject.department,
    joinDate: subject.joinDate ? dateKey(subject.joinDate) : null,
    phoneNumber: subject.phoneNumber,
    personalEmail: profile?.personalEmail ?? null,
    currentAddress: asAddress(profile?.currentAddress ?? null),
    permanentAddress: asAddress(profile?.permanentAddress ?? null),
    emergencyContacts: asContacts(profile?.emergencyContacts ?? null),
    bloodGroup: (profile?.bloodGroup ?? null) as HrBloodGroup | null,
    maritalStatus: (profile?.maritalStatus ?? null) as HrMaritalStatus | null,
    nationality: profile?.nationality ?? null,
    noticePeriodDays: profile?.noticePeriodDays ?? null,
    parentName: profile?.parentName ?? null,
    skillCategory: (profile?.skillCategory ?? null) as HrProfileView["skillCategory"],
    sensitive,
    can: {
      edit: mayWrite,
      // Never your own (HR_SELF_SUBJECT's rule): an HR holder's notice period is set by someone else.
      editNoticePeriod: manage && !owner && coreOn,
      requestChange: mayWrite,
      reveal: ownerRights || holds(viewer, permissions.HR_SENSITIVE_VIEW)
    },
    moduleEnabled: coreOn,
    updatedAt: profile?.updatedAt ? profile.updatedAt.toISOString() : null
  };
}

/* ------------------------------------------------------------------ *
 * The low-risk save
 * ------------------------------------------------------------------ */

type ProfileData = Omit<Prisma.EmployeeProfileUncheckedCreateInput, "userId">;

/** A nullable Json column: null is SQL NULL (Prisma.DbNull), never the JSON literal null. */
const json = (v: object | null) => (v === null ? Prisma.DbNull : (v as Prisma.InputJsonValue));

/** Emergency phones to E.164 (utils/phone.ts, the server's authority). 422 HR_PHONE_INVALID with its fixed message. */
function normalisedContacts(contacts: HrEmergencyContact[]): HrEmergencyContact[] {
  return contacts.map((contact, index) => {
    const check = normalizePhoneNumber(contact.phone);
    if (!check.ok) {
      throw new AppError(422, check.message, { code: "HR_PHONE_INVALID", details: { field: `emergencyContacts.${index}.phone` } });
    }
    return { ...contact, phone: check.e164 };
  });
}

/** The columns a parsed update writes, keyed by the fields actually sent. */
function profileData(input: HrProfileUpdate): ProfileData {
  const data: ProfileData = {};
  if (input.personalEmail !== undefined) data.personalEmail = input.personalEmail;
  if (input.currentAddress !== undefined) data.currentAddress = json(input.currentAddress);
  if (input.permanentAddress !== undefined) data.permanentAddress = json(input.permanentAddress);
  if (input.emergencyContacts !== undefined) {
    const contacts = normalisedContacts(input.emergencyContacts);
    // An empty list clears the column.
    data.emergencyContacts = json(contacts.length > 0 ? contacts : null);
  }
  if (input.bloodGroup !== undefined) data.bloodGroup = input.bloodGroup;
  if (input.maritalStatus !== undefined) data.maritalStatus = input.maritalStatus;
  if (input.nationality !== undefined) data.nationality = input.nationality;
  if (input.noticePeriodDays !== undefined) data.noticePeriodDays = input.noticePeriodDays;
  if (input.parentName !== undefined) data.parentName = input.parentName;
  if (input.skillCategory !== undefined) data.skillCategory = input.skillCategory;
  return data;
}

/** Low-risk fields only. Owner or hr:manage (403 HR_PROFILE_FORBIDDEN "You can't change this HR record."); noticePeriodDays hr:manage only
 *  and never on your own record, even with hr:manage (403 HR_NOTICE_PERIOD_HR_ONLY); core enabled. Lock the subject's (and HR's)
 *  User row, upsert, audit hr.profile_updated { subjectUserId, fields } (names only). Contention is 409 HR_PROFILE_BUSY. */
export async function updateHrProfile(actor: HrActor, subjectUserId: string, body: unknown, via: HrProfileVia = "self"): Promise<HrProfileView> {
  const { subject, owner } = await visibleSubject(actor, subjectUserId);
  const manage = holds(actor, permissions.HR_MANAGE);
  if (!owner && !manage) throw new AppError(403, "You can't change this HR record.", { code: "HR_PROFILE_FORBIDDEN" });
  await assertHrmsModuleEnabled("core");

  // validate() discards its parse (and the controller's strict parse is a first line): parse again here.
  const input = hrProfileUpdateSchema.parse(body);
  if (input.noticePeriodDays !== undefined && (!manage || owner)) {
    // Self-dealing (as HR_SELF_SUBJECT): an HR holder's own notice period is set by someone else.
    const message = manage ? "Someone else in HR must set your notice period." : "Only HR can set a notice period.";
    throw new AppError(403, message, { code: "HR_NOTICE_PERIOD_HR_ONLY" });
  }
  // The same rule: a wage category is HR's to set, and never on one's own record.
  if (input.skillCategory !== undefined && (!manage || owner)) {
    const message = manage ? "Someone else in HR must set your skill category." : "Only HR can set a skill category.";
    throw new AppError(403, message, { code: "HR_SKILL_CATEGORY_HR_ONLY" });
  }
  const data = profileData(input);
  const fields = Object.keys(data).sort((a, b) => a.localeCompare(b));
  if (fields.length > 0) {
    const actorId = await canonicalActorId(actor, subject, owner);
    await profileTransaction(async (tx) => {
      // The audit row below is written as the actor: lock subject + actor, ascending (one row for the owner).
      await lockProfileSubject(tx, subject.id, actorId);
      await tx.employeeProfile.upsert({
        where: { userId: subject.id },
        create: { userId: subject.id, ...data, updatedById: actorId },
        update: { ...data, updatedById: actorId },
        select: { userId: true }
      });
      await auditTx(tx, actorId, "hr.profile_updated", EMPLOYEE_PROFILE_ENTITY, subject.id, { subjectUserId: subject.id, fields }, ipOf(actor));
    });
  }
  return getHrProfileView(actor, subject.id, via);
}

/* ------------------------------------------------------------------ *
 * Reveal
 * ------------------------------------------------------------------ */

const revealBody = z.strictObject({ field: z.enum(hrProfileSensitiveFields, "Choose a field to show.") });

/** Owner, or hr:sensitive:view and allowed to view (403 HR_REVEAL_FORBIDDEN "You can't view HR values."). Audit hr.profile_revealed { subjectUserId, field } BEFORE returning. */
export async function revealHrProfileField(actor: HrActor, subjectUserId: string, body: unknown): Promise<HrProfileRevealed> {
  const { field } = revealBody.parse(body);
  const { subject, owner } = await visibleSubject(actor, subjectUserId);
  if (!owner && !holds(actor, permissions.HR_SENSITIVE_VIEW)) {
    throw new AppError(403, "You can't view HR values.", { code: "HR_REVEAL_FORBIDDEN" });
  }
  // Fails closed (1b D2) for an encrypted field, before anything is read; a plain one needs no ring.
  const ring = ENCRYPTED_FIELDS.has(field) ? getHrKeyRing() : undefined;
  const actorId = await canonicalActorId(actor, subject, owner);
  const value = await readSensitiveDisplay(prisma, subject.id, field, ring);
  // A reveal that cannot be recorded does not happen: the audit row is written before the value leaves.
  await auditTx(prisma, actorId, "hr.profile_revealed", EMPLOYEE_PROFILE_ENTITY, subject.id, { subjectUserId: subject.id, field }, ipOf(actor));
  return { field, value };
}

/* ------------------------------------------------------------------ *
 * The People directory (D11)
 * ------------------------------------------------------------------ */

const directoryFlag = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).optional();

const directoryQuery = z.strictObject({
  search: z.string().max(SEARCH_MAX, `Search must be at most ${SEARCH_MAX} characters.`).optional(),
  cursor: z.string().min(1).max(USER_ID_MAX).optional(),
  // validate() discards its parse, so a query string arrives as text: digits only, then a number.
  take: z
    .union([z.number(), z.string().regex(/^\d{1,3}$/).transform(Number)])
    .pipe(z.number().int().min(1).max(DIRECTORY_TAKE_MAX))
    .optional(),
  includeInactive: directoryFlag,
  /** "Show external and system accounts". */
  includeNonEmployees: directoryFlag
});

const DIRECTORY_SELECT = {
  id: true,
  name: true,
  avatarUrl: true,
  email: true,
  employeeCode: true,
  designation: true,
  department: true,
  status: true,
  accountType: true
} as const satisfies Prisma.UserSelect;

/** hr:view directory: active employees (all with includeInactive; external and system accounts too with includeNonEmployees), search over name, email and employee code (2+ chars), ordered by name then id, keyset cursor = last id, take 1..50 (default 25). */
export async function listHrDirectory(actor: HrActor, query: unknown): Promise<HrDirectoryPage> {
  if (!holds(actor, permissions.HR_VIEW)) {
    throw new AppError(403, "You can't view the People directory.", { code: "HR_DIRECTORY_FORBIDDEN" });
  }
  const q = directoryQuery.parse(query ?? {});
  const take = q.take ?? DIRECTORY_TAKE_DEFAULT;
  // "Active" is the app's one answer to "who is still shown" (people-visibility.service.ts): not
  // deactivated, so a person still awaiting verification is listed too.
  const conditions: Prisma.UserWhereInput[] = [
    q.includeInactive ? HR_PERSON : { ...NOT_DEACTIVATED, isAgent: false },
    // Employees, unless asked for the others too. An AI identity is never here.
    ...(q.includeNonEmployees ? [] : [EMPLOYEE_WHERE])
  ];
  // Shorter than 2 characters is no search at all (a type-ahead's first keystroke), not an error.
  const search = q.search?.trim() ?? "";
  if (search.length >= SEARCH_MIN) {
    conditions.push({ OR: [{ name: { contains: search } }, { email: { contains: search } }, { employeeCode: { contains: search } }] });
  }
  if (q.cursor) {
    const c = await prisma.user.findFirst({ where: { id: q.cursor, ...HR_PERSON }, select: { id: true, name: true } });
    if (!c) throw new AppError(422, "This list has changed. Reload it.", { code: "HR_CURSOR_INVALID" });
    conditions.push({ OR: [{ name: { gt: c.name } }, { name: c.name, id: { gt: c.id } }] });
  }
  const rows = await prisma.user.findMany({
    where: { AND: conditions },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: take + 1,
    select: DIRECTORY_SELECT
  });
  const page = rows.slice(0, take);
  return {
    items: page.map((r) => ({
      id: r.id,
      name: r.name,
      avatarUrl: r.avatarUrl,
      workEmail: r.email,
      employeeCode: r.employeeCode,
      designation: r.designation,
      department: r.department,
      status: r.status,
      accountType: r.accountType
    })),
    nextCursor: rows.length > take ? page[page.length - 1].id : null
  };
}
