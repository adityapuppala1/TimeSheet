/**
 * The change kind JOINING_DETAILS (programme phase 5 D12): everything sealed that a joiner gave before the first day, in one request that a
 * second person approves after they joined. Maker and subject are the new employee, so any other holder of hr:approve decides, the
 * colleague who converted them included. It follows PROFILE_SENSITIVE: the same rules for the values, the same shared-account flag and
 * index, the same cooling of a bank change, the same columns.
 *
 * Approving writes only what is still empty in the profile, so nothing newer is overwritten, and deletes the joiner's sealed copy. The
 * engine holds the subject's User row. The inbox shows the names of the fields; the values come from its reveal.
 */
import type { Prisma } from "@prisma/client";
import { HR_JOINER_FIELD_LABELS, HR_JOINER_SEALED_FIELDS, hrSensitiveChangeSchema, type HrChangeFlag, type HrJoinerSealedField, type HrSensitiveChange } from "@timesheet/shared";
import { z } from "zod";
import { requireTenantContext } from "../../config/tenant-context.js";
import { getHrKeyRing, hrBlindIndex, hrBlindIndexCandidates } from "../../utils/hr-crypto.js";
import { tickHrChecklistActions } from "../hr-checklists/checklist-actions.js";
import { registerHrChangeHandler, type HrApplyContext, type HrChangeHandler, type HrMatchIndex } from "../hr-change/registry.js";
import { assertBankCoolingOver } from "../hr-profile/email-swap.js";
import { profileColumns } from "../hr-profile/profile-change.handler.js";
import { BANK_INDEX_PURPOSE, digitsOnly, sensitiveDisplay } from "../hr-profile/profile-fields.js";
import type { HrJoinerSealedData } from "./secrets.js";

type Tx = Prisma.TransactionClient;
/** At most 120 characters, the engine's limit for a mask. */
const MASK_MAX = 120;

/** Each value by the profile's own rule for its field. */
const payloadSchema = z
  .record(z.string(), z.unknown())
  .transform((given, ctx): HrJoinerSealedData => {
    const out: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(given)) {
      const checked = hrSensitiveChangeSchema.safeParse({ field, value });
      if (checked.success) out[field] = checked.data.value;
      else ctx.addIssue({ code: "custom", path: [field], message: "This detail is not valid." });
    }
    return out as HrJoinerSealedData;
  })
  .refine((given) => Object.keys(given).length > 0, "There is nothing to approve.");

const fieldsOf = (payload: HrJoinerSealedData): HrJoinerSealedField[] => HR_JOINER_SEALED_FIELDS.filter((f) => payload[f] !== undefined);
const changeOf = (payload: HrJoinerSealedData, field: HrJoinerSealedField) => ({ field, value: payload[field] }) as HrSensitiveChange;

/** "Label: value" a line; the mask keeps the labels only. */
const after = (payload: HrJoinerSealedData) => fieldsOf(payload).map((f) => `${HR_JOINER_FIELD_LABELS[f]}: ${sensitiveDisplay(changeOf(payload, f))}`).join("\n");
const LABELS = Object.values(HR_JOINER_FIELD_LABELS);
function mask(value: string): string {
  const shown = value.split("\n").flatMap((line) => LABELS.find((label) => line.startsWith(`${label}: `)) ?? []);
  const text = shown.join(", ");
  return text === "" || text.length > MASK_MAX ? `${shown.length} details` : text;
}

const accountOf = (payload: HrJoinerSealedData) => (payload.bank ? digitsOnly(payload.bank.accountNumber) : null);

async function readBefore(tx: Tx, subjectUserId: string, payload: HrJoinerSealedData): Promise<null> {
  if (payload.bank) await assertBankCoolingOver(tx, subjectUserId, new Date());
  return null;
}

async function flag(tx: Tx, subjectUserId: string, payload: HrJoinerSealedData): Promise<HrChangeFlag | null> {
  const account = accountOf(payload);
  if (account === null) return null;
  const candidates = hrBlindIndexCandidates(BANK_INDEX_PURPOSE, account, requireTenantContext().orgId, getHrKeyRing());
  const other = await tx.employeeProfile.findFirst({ where: { bankAccountIdx: { in: candidates }, NOT: { userId: subjectUserId } }, select: { userId: true } });
  return other ? "SHARED_BANK_ACCOUNT" : null;
}

function matchIndex(payload: HrJoinerSealedData): HrMatchIndex | null {
  const account = accountOf(payload);
  if (account === null) return null;
  const { orgId } = requireTenantContext();
  const ring = getHrKeyRing();
  return { index: hrBlindIndex(BANK_INDEX_PURPOSE, account, orgId, ring), candidates: hrBlindIndexCandidates(BANK_INDEX_PURPOSE, account, orgId, ring), flag: "SHARED_BANK_ACCOUNT" };
}

/** Which of them the profile holds already: entered since, by the person or by HR. */
async function filledFields(tx: Tx, userId: string): Promise<ReadonlySet<HrJoinerSealedField>> {
  const [profile, user] = await Promise.all([
    tx.employeeProfile.findUnique({ where: { userId }, select: { legalName: true, panLast4: true, aadhaarLast4: true, uanLast4: true, esiLast4: true, bankAccountLast4: true } }),
    tx.user.findUnique({ where: { id: userId }, select: { dateOfBirth: true } })
  ]);
  const has: Record<HrJoinerSealedField, unknown> = {
    legalName: profile?.legalName,
    dateOfBirth: user?.dateOfBirth,
    pan: profile?.panLast4,
    aadhaarLast4: profile?.aadhaarLast4,
    uan: profile?.uanLast4,
    esiNumber: profile?.esiLast4,
    bank: profile?.bankAccountLast4
  };
  return new Set(HR_JOINER_SEALED_FIELDS.filter((f) => Boolean(has[f])));
}

async function apply({ tx, payload, requestId, subjectUserId, checkerId }: HrApplyContext<HrJoinerSealedData>): Promise<void> {
  const filled = await filledFields(tx, subjectUserId);
  const open = fieldsOf(payload).filter((f) => !filled.has(f));
  if (open.includes("bank")) await assertBankCoolingOver(tx, subjectUserId, new Date());
  if (open.includes("dateOfBirth")) await tx.user.update({ where: { id: subjectUserId }, data: { dateOfBirth: new Date(`${payload.dateOfBirth}T00:00:00Z`) }, select: { id: true } });
  const { orgId } = requireTenantContext();
  const columns = open.flatMap((f) => (f === "dateOfBirth" ? [] : [profileColumns(changeOf(payload, f) as Exclude<HrSensitiveChange, { field: "dateOfBirth" }>, orgId, subjectUserId)]));
  if (columns.length > 0) {
    const data = Object.assign({}, ...columns, { updatedById: checkerId }) as Omit<Prisma.EmployeeProfileUncheckedCreateInput, "userId">;
    await tx.employeeProfile.upsert({ where: { userId: subjectUserId }, create: { userId: subjectUserId, ...data }, update: data, select: { userId: true } });
  }
  await tx.hrJoinerDetails.deleteMany({ where: { OR: [{ requestId }, { userId: subjectUserId }] } });
}

export const JOINING_DETAILS_HANDLER: HrChangeHandler<HrJoinerSealedData> = {
  kind: "JOINING_DETAILS",
  module: "core",
  sensitive: true,
  payloadSchema: payloadSchema as unknown as z.ZodType<HrJoinerSealedData>,
  subjectLink: "/app/profile/hr",
  // "bank" follows a bank change wherever that is asked for by its field (payroll).
  field: (payload) => (payload.bank ? "bank" : "details"),
  fieldLabel: () => "Details given before joining",
  // Raised by the system for the new employee, never by anybody else.
  mayMake: (actor, subjectUserId) => actor.id === subjectUserId,
  readBefore,
  after,
  mask,
  flag,
  matchIndex,
  apply,
  afterApproved: async ({ subjectUserId }) => {
    await tickHrChecklistActions({ userId: subjectUserId }, ["DETAILS"]);
  }
};

registerHrChangeHandler(JOINING_DETAILS_HANDLER);
