/**
 * WHAT: the PROFILE_SENSITIVE maker-checker handler (spec 3.4, C9, S1; plan 2 Task 3). It plugs the
 * seven sensitive HR profile fields into the 1b engine (services/hr-change/), which validates, seals,
 * locks, judges the checker and audits; this file only says what the current value is, how each
 * field is masked, what to flag for the checker, and how an approved change is written. Registered at
 * load; services/hr-change/handlers/index.ts imports it once.
 *
 * D3, ONE HANDLER, SEVEN FIELDS: legalName | dateOfBirth | pan | aadhaarLast4 | uan | esiNumber | bank. The bank
 * account, IFSC, bank name and account holder are ONE field, `bank`: one request, one approval, one
 * pending key. A request never clears a value in v1 (replace only: the payload schema has no null).
 *
 * WHO ASKS (D4): the subject (self-service) or a holder of hr:manage. The 1b checker rules apply
 * unchanged (never the maker, never the subject).
 *
 * THE AAD (D1): every ciphertext written here is bound to { tenant orgId, "EmployeeProfile", the
 * subject's canonical userId, "pan" | "uan" | "esi" | "bankAccount" } (profile-fields.ts#profileAad); the
 * orgId is always requireTenantContext()'s. readBefore (profile.service.ts#readSensitiveDisplay)
 * decrypts under the row's own userId, the same id.
 *
 * D8, WHERE THE BANK COOLING IS CHECKED: in readBefore, which the engine runs under the subject's
 * User row lock at BOTH create and approve, so a bank request is refused inside the window whoever
 * calls createHrChangeRequest (not only the request route, which checks first for a friendly answer);
 * and again in apply, under the same lock, because a work email can change between the request and
 * the approval. The user PATCH's email change takes that lock too (D12), so the checks see every
 * committed email change.
 *
 * D10, THE SHARED-ACCOUNT FLAG: a bank account whose blind index (any ring version,
 * hrBlindIndexCandidates) is already on ANOTHER person's profile (`flag`), or on another person's
 * PENDING bank request (`matchIndex`: the engine stores the active index as the request's matchIdx
 * and flags both requests), stores the code SHARED_BANK_ACCOUNT on the request. The engine recomputes
 * it at approve (409 HR_FLAG_CHANGED when a clash appeared since) and serves it to approvers only.
 * Never who, never the number. The request still goes ahead: a joint account is legitimate, and the
 * checker sees the flag.
 *
 * LOCKS: the engine already holds the subject's (and the maker's or checker's) User row around
 * readBefore, flag, matchIndex and apply (registry LOCKING CONTRACT), so D12 is satisfied without
 * another lock.
 */
import type { Prisma } from "@prisma/client";
import {
  HR_PROFILE_FIELD_LABELS,
  hrSensitiveChangeSchema,
  permissions,
  type HrChangeFlag,
  type HrProfileSensitiveField,
  type HrSensitiveChange
} from "@timesheet/shared";
import { requireTenantContext } from "../../config/tenant-context.js";
import { encryptHrField, getHrKeyRing, hrBlindIndex, hrBlindIndexCandidates } from "../../utils/hr-crypto.js";
import { registerHrChangeHandler, type HrApplyContext, type HrChangeHandler, type HrMatchIndex } from "../hr-change/registry.js";
import { assertBankCoolingOver } from "./email-swap.js";
import { BANK_INDEX_PURPOSE, digitsOnly, maskSensitive, profileAad, sensitiveDisplay } from "./profile-fields.js";
import { assertDateOfBirthNotInFuture, readSensitiveDisplay } from "./profile.service.js";

const isSensitiveField = (field: string): field is HrProfileSensitiveField => Object.hasOwn(HR_PROFILE_FIELD_LABELS, field);

/** The EmployeeProfile columns one approved change writes (never the date of birth: that is on User). Exported for JOINING_DETAILS. */
export function profileColumns(change: Exclude<HrSensitiveChange, { field: "dateOfBirth" }>, orgId: string, userId: string): Prisma.EmployeeProfileUncheckedUpdateInput {
  const ring = getHrKeyRing();
  switch (change.field) {
    case "legalName":
      return { legalName: change.value };
    case "aadhaarLast4":
      return { aadhaarLast4: change.value };
    case "pan":
      return { panEnc: encryptHrField(change.value, profileAad(orgId, userId, "pan"), ring), panLast4: change.value.slice(-4) };
    case "uan":
      return { uanEnc: encryptHrField(change.value, profileAad(orgId, userId, "uan"), ring), uanLast4: change.value.slice(-4) };
    case "esiNumber":
      return { esiEnc: encryptHrField(change.value, profileAad(orgId, userId, "esi"), ring), esiLast4: change.value.slice(-4) };
    case "bank": {
      const account = digitsOnly(change.value.accountNumber);
      return {
        bankAccountEnc: encryptHrField(account, profileAad(orgId, userId, "bankAccount"), ring),
        bankAccountLast4: account.slice(-4),
        // The ACTIVE version's index (hrBlindIndex); lookups try every version (flag below).
        bankAccountIdx: hrBlindIndex(BANK_INDEX_PURPOSE, account, orgId, ring),
        bankIfsc: change.value.ifsc,
        bankName: change.value.bankName,
        accountHolderName: change.value.accountHolderName
      };
    }
  }
}

async function apply(ctx: HrApplyContext<HrSensitiveChange>): Promise<void> {
  const { tx, payload, subjectUserId, checkerId } = ctx;
  if (payload.field === "dateOfBirth") {
    // C9: the date of birth stays on User. Judged against the server's day at the moment it applies.
    assertDateOfBirthNotInFuture(payload.value);
    await tx.user.update({ where: { id: subjectUserId }, data: { dateOfBirth: new Date(`${payload.value}T00:00:00Z`) }, select: { id: true } });
    return;
  }
  // D8: again at apply, under the subject's row lock (see the header).
  if (payload.field === "bank") await assertBankCoolingOver(tx, subjectUserId, new Date());
  const data = { ...profileColumns(payload, requireTenantContext().orgId, subjectUserId), updatedById: checkerId };
  await tx.employeeProfile.upsert({
    where: { userId: subjectUserId },
    create: { userId: subjectUserId, ...(data as Omit<Prisma.EmployeeProfileUncheckedCreateInput, "userId">) },
    update: data,
    select: { userId: true }
  });
}

/** D10: the requested account's blind index, so the engine can match it against other people's
 *  PENDING bank requests. The active version is stored; every version is looked up. */
function matchIndex(payload: HrSensitiveChange): HrMatchIndex | null {
  if (payload.field !== "bank") return null;
  const account = digitsOnly(payload.value.accountNumber);
  const { orgId } = requireTenantContext();
  const ring = getHrKeyRing();
  return {
    index: hrBlindIndex(BANK_INDEX_PURPOSE, account, orgId, ring),
    candidates: hrBlindIndexCandidates(BANK_INDEX_PURPOSE, account, orgId, ring),
    flag: "SHARED_BANK_ACCOUNT"
  };
}

/** D8: a bank change is refused while the work email cooling runs, at create and at approve. */
async function readBefore(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrSensitiveChange): Promise<string | null> {
  if (payload.field === "bank") await assertBankCoolingOver(tx, subjectUserId, new Date());
  return readSensitiveDisplay(tx, subjectUserId, payload.field);
}

/** D10: another person's profile already holds this bank account (any ring version). Never who. */
async function flag(tx: Prisma.TransactionClient, subjectUserId: string, payload: HrSensitiveChange): Promise<HrChangeFlag | null> {
  if (payload.field !== "bank") return null;
  const account = digitsOnly(payload.value.accountNumber);
  const candidates = hrBlindIndexCandidates(BANK_INDEX_PURPOSE, account, requireTenantContext().orgId, getHrKeyRing());
  // `NOT userId = subject` compares under the column's case-insensitive collation: sameUserId semantics.
  const other = await tx.employeeProfile.findFirst({
    where: { bankAccountIdx: { in: candidates }, NOT: { userId: subjectUserId } },
    select: { userId: true }
  });
  return other ? "SHARED_BANK_ACCOUNT" : null;
}

export const PROFILE_CHANGE_HANDLER: HrChangeHandler<HrSensitiveChange> = {
  kind: "PROFILE_SENSITIVE",
  module: "core",
  sensitive: true,
  payloadSchema: hrSensitiveChangeSchema,
  subjectLink: "/app/profile/hr",
  field: (payload) => payload.field,
  fieldLabel: (field) => (isSensitiveField(field) ? HR_PROFILE_FIELD_LABELS[field] : field),
  // Both ids are the database's canonical ones (the engine's B1), so === is a safe self-check.
  mayMake: (actor, subjectUserId) => actor.id === subjectUserId || actor.permissions.includes(permissions.HR_MANAGE),
  readBefore,
  after: sensitiveDisplay,
  // An unknown field gets the strictest mask (nothing shown); the engine only ever passes the payload's.
  mask: (value, field) => (isSensitiveField(field) ? maskSensitive(field, value) : "XXXX"),
  flag,
  matchIndex,
  apply
};

registerHrChangeHandler(PROFILE_CHANGE_HANDLER);
