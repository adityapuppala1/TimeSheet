/**
 * HRMS phase 7 (plan 7 D5): the PAYROLL_REOPEN maker-checker handler, the first WORKSPACE-scope handler. A locked month
 * is re-opened only when a second person approves (the engine's S2 rules, plus refuseChecker below).
 *
 * WHO: the maker holds hr:payroll (mayMake); only hr:payroll holders see these requests (viewPermission), so the
 * checkers are the roles granted hr:approve AND hr:payroll. Module "payroll" (the engine gates create and approve;
 * reject and cancel always work). sensitive: false (no subject, no fraud notice).
 *
 * THE PAYLOAD is { month, version, changedUserIds, changedTruncated, clearedCheckerIds? }: the locked version to re-open
 * and the people whose figures changed since that lock (payroll-changes.ts at create time, the FULL list: added,
 * removed, changed and bank-changed people). The field is the month, so there is one pending re-open per month (the
 * pending key PAYROLL_REOPEN:workspace:<month>, S7).
 *
 * refuseChecker (pure, no I/O): a checker whose own figures changed since the lock may not approve its re-open
 * (HR_PAYROLL_OWN_CHANGE). Up to HR_PAYROLL_CHANGES_MAX changed people the payload names them all. Past that the list
 * is cut (changedTruncated) and the payload carries the ALLOW list instead: `clearedCheckerIds`, the would-be checkers
 * (active humans holding hr:approve AND hr:payroll, the maker excluded) who are NOT in the full changed set, worked out
 * at create time. Anyone not on it is refused, so a checker who gained the role after the request was made fails
 * closed rather than slipping through; a big month can still be re-opened by a cleared checker.
 *
 * LOCKS (D15): the engine holds the maker's and the checker's User rows (ascending) and then the request row. readBefore
 * reads the lock row (the month must be LOCKED at `version`: 409 PAYROLL_MONTH_NOT_LOCKED or PAYROLL_LOCK_CHANGED);
 * apply takes PayrollMonthLock FOR UPDATE, after the engine's locks, then the conditional unlock on { month, LOCKED,
 * version }: UNLOCKED, version + 1, unlockedById = the checker, unlockReason the fixed "Re-opened through an approved HR
 * request." (the human reason stays on the request). A count of 0 is 409 PAYROLL_LOCK_CHANGED. The snapshot stays; the
 * next lock writes version + 1 beside it. A re-open approved twice applies once (the engine's claim). It can never race
 * a lock approval: re-open needs LOCKED, a lock needs UNLOCKED.
 *
 * afterApproved: the D17 notices (payroll-notices.ts): the maker and the payroll team, never the checker.
 *
 * GAP FIX B1 (2026-12-16): when refuseChecker turns away every hr:approve + hr:payroll holder (each one's own figures
 * changed), the engine no longer counts them against the S2 fallback: a super admin who is not the maker and is not
 * refused here (their own figures unchanged; on the allow list when truncated) approves through the fallback, stored
 * and audited viaFallback: true. With the fallback off, the request is refused up front (409 HR_NO_ELIGIBLE_CHECKER);
 * People > Payroll shows who can still approve a waiting re-open (approvers, hrChangeDeciderSummary).
 * The frozen list is no longer the last word: apply (inside the engine's transaction, after the claim and with
 * PayrollMonthLock held) recomputes the FULL changes list and refuses a checker whose own figures changed since the
 * lock, even after the request was made (403 HR_PAYROLL_OWN_CHANGE; the transaction rolls back, the request stays).
 */
import { z } from "zod";
import { HR_PAYROLL_CHANGES_MAX, HR_PAYROLL_MONTH_PATTERN, hrPayrollReopenRequestSchema, permissions, type HrChangeRequestView } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { createHrChangeRequest } from "../hr-change/hr-change.service.js";
import { registerHrChangeHandler, type HrActor, type HrChangeHandler, type HrCheckerRefusal } from "../hr-change/registry.js";
import { HR_WORKSPACE_SUBJECT_ID } from "../hr-change/workspace-subject.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { computePayrollChanges, monthNotLocked } from "./payroll-changes.js";
import { noticeLockOutcome } from "./payroll-notices.js";
import { ACTIVE_PERSON_WHERE } from "../people-visibility.service.js";

export interface PayrollReopenPayload {
  month: string;
  version: number;
  changedUserIds: string[];
  changedTruncated: boolean;
  /** Only with changedTruncated: the would-be checkers known, at create time, to be outside the changed set. */
  clearedCheckerIds?: string[];
}

const payloadSchema: z.ZodType<PayrollReopenPayload> = z
  .object({
    month: z.string().regex(HR_PAYROLL_MONTH_PATTERN),
    version: z.number().int().min(1).max(1_000_000),
    changedUserIds: z.array(z.string().min(1).max(191)).max(HR_PAYROLL_CHANGES_MAX),
    changedTruncated: z.boolean(),
    clearedCheckerIds: z.array(z.string().min(1).max(191)).max(HR_PAYROLL_CHANGES_MAX).optional()
  })
  .strict();

const FIELD_LABEL = "Payroll month";
const BEFORE_PREFIX = "version:";
const AFTER_VALUE = "reopen";
export const PAYROLL_REOPEN_AFTER_MASK = "Open for corrections";

export const PAYROLL_OWN_CHANGE: HrCheckerRefusal = Object.freeze({
  code: "HR_PAYROLL_OWN_CHANGE",
  message: "Your own payroll figures changed in this month. Someone else must approve the re-open."
});

/** The before value ("version:<n>") as its mask "Locked (version <n>)"; the after value as "Open for corrections". */
export function payrollReopenMask(value: string): string {
  if (value.startsWith(BEFORE_PREFIX)) return `Locked (version ${value.slice(BEFORE_PREFIX.length)})`;
  return PAYROLL_REOPEN_AFTER_MASK;
}

/** D5: the checker's own figures changed since the lock: someone else approves. With the list cut short, only a checker
 *  on the create-time allow list (clearedCheckerIds) may approve; no list refuses everyone (fail closed). Pure. */
export function refusePayrollReopenChecker(checkerId: string, payload: PayrollReopenPayload): HrCheckerRefusal | null {
  if (payload.changedTruncated) return (payload.clearedCheckerIds ?? []).some((id) => sameUserId(id, checkerId)) ? null : PAYROLL_OWN_CHANGE;
  return payload.changedUserIds.some((id) => sameUserId(id, checkerId)) ? PAYROLL_OWN_CHANGE : null;
}

const lockChanged = () => new AppError(409, "The month changed while you were acting on it. Refresh and try again.", { code: "PAYROLL_LOCK_CHANGED" });

/** readBefore: the month must still be LOCKED (with its snapshot bound) at the version the request was made against. */
async function lockedVersion(tx: Prisma.TransactionClient, payload: PayrollReopenPayload): Promise<string> {
  const row = await tx.payrollMonthLock.findUnique({ where: { month: payload.month }, select: { status: true, version: true, snapshotId: true } });
  if (row?.status !== "LOCKED" || !row.snapshotId) throw monthNotLocked(payload.month);
  if (row.version !== payload.version) throw lockChanged();
  return `${BEFORE_PREFIX}${payload.version}`;
}

const REOPEN_UNLOCK_REASON = "Re-opened through an approved HR request.";

/**
 * Gap fix B1/D5 (2026-12-16): the approving checker's own figures, judged NOW against the FULL changes list (never the
 * list frozen in the payload, never truncated): someone whose own row (or bank details) changed after the request was
 * made is refused too, regular or fallback. Plain reads of the immutable snapshot and the live month (D15: no locks of
 * their own); the PayrollMonthLock row is already held FOR UPDATE, so the lock cannot move under it.
 */
async function assertCheckerUnchangedNow(payload: PayrollReopenPayload, checkerId: string): Promise<void> {
  const { locked, entries } = await computePayrollChanges(payload.month);
  if (locked.version !== payload.version) throw lockChanged();
  if (entries.some((e) => sameUserId(e.userId, checkerId))) throw new AppError(403, PAYROLL_OWN_CHANGE.message, { code: PAYROLL_OWN_CHANGE.code });
}

/** apply: PayrollMonthLock FOR UPDATE (after the engine's User and request locks), the checker's own figures judged now,
 *  then the conditional unlock. */
async function reopenMonth(tx: Prisma.TransactionClient, payload: PayrollReopenPayload, checkerId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM \`PayrollMonthLock\` WHERE month = ${payload.month} FOR UPDATE`;
  // The month as held now: still LOCKED (snapshot bound) at the requested version, or nothing to judge.
  const held = await tx.payrollMonthLock.findUnique({ where: { month: payload.month }, select: { status: true, version: true, snapshotId: true } });
  if (held?.status !== "LOCKED" || !held.snapshotId || held.version !== payload.version) throw lockChanged();
  await assertCheckerUnchangedNow(payload, checkerId);
  const { count } = await tx.payrollMonthLock.updateMany({
    where: { month: payload.month, status: "LOCKED", version: payload.version, snapshotId: { not: null } },
    data: { status: "UNLOCKED", version: payload.version + 1, unlockedById: checkerId, unlockedAt: new Date(), unlockReason: REOPEN_UNLOCK_REASON }
  });
  if (count !== 1) throw lockChanged();
}

export const PAYROLL_REOPEN_HANDLER: HrChangeHandler<PayrollReopenPayload> = {
  kind: "PAYROLL_REOPEN",
  module: "payroll",
  scope: "workspace",
  sensitive: false,
  viewPermission: permissions.HR_PAYROLL,
  payloadSchema,
  field: (payload) => payload.month,
  fieldLabel: () => FIELD_LABEL,
  mayMake: (actor) => actor.permissions.includes(permissions.HR_PAYROLL),
  readBefore: async (tx, _subject, payload) => lockedVersion(tx, payload),
  after: () => AFTER_VALUE,
  mask: (value) => payrollReopenMask(value),
  refuseChecker: refusePayrollReopenChecker,
  apply: async (ctx) => reopenMonth(ctx.tx, ctx.payload, ctx.checkerId),
  afterApproved: async (ctx) => noticeLockOutcome(ctx.payload.month, "reopened", ctx.checkerId, ctx.makerId)
};

registerHrChangeHandler(PAYROLL_REOPEN_HANDLER);

/** The would-be re-open checkers: active humans holding (any held role) a role granted hr:approve AND hr:payroll. */
async function reopenCheckerPool(): Promise<string[]> {
  const grants = (key: string): Prisma.RoleWhereInput => ({ permissions: { some: { permission: { key } } } });
  const role: Prisma.RoleWhereInput = { AND: [grants(permissions.HR_APPROVE), grants(permissions.HR_PAYROLL)] };
  const rows = await prisma.user.findMany({
    where: { ...ACTIVE_PERSON_WHERE, OR: [{ role }, { userRoles: { some: { role } } }] },
    select: { id: true },
    orderBy: { id: "asc" }
  });
  return rows.map((r) => r.id);
}

/**
 * POST /api/hr/payroll/:month/reopen-requests { version, reason } (hr:payroll): ask to re-open a locked month. The
 * changed people are worked out now, from the full changes list (D5, D6); the engine then gates the module, the maker,
 * the reason, the checker pool and the one pending request per month (409 HR_REQUEST_PENDING).
 */
export async function requestPayrollReopen(actor: HrActor, month: string, body: unknown, now: Date = new Date()): Promise<HrChangeRequestView> {
  const { version, reason } = hrPayrollReopenRequestSchema.parse(body ?? {});
  if (!HR_PAYROLL_MONTH_PATTERN.test(month)) throw monthNotLocked(month);
  // The engine gates again; refusing here first spares a whole month's computation.
  await assertHrmsModuleEnabled("payroll");
  if (!actor.permissions.includes(permissions.HR_PAYROLL)) throw new AppError(403, "You can't ask for this HR change.", { code: "HR_NOT_MAKER" });
  const { locked, entries } = await computePayrollChanges(month, now);
  if (locked.version !== version) throw lockChanged();
  const changed = entries.map((e) => e.userId);
  const truncated = changed.length > HR_PAYROLL_CHANGES_MAX;
  let clearedCheckerIds: string[] | undefined;
  if (truncated) {
    const all = new Set(changed.map((id) => id.toLowerCase()));
    clearedCheckerIds = (await reopenCheckerPool()).filter((id) => !all.has(id.toLowerCase()) && !sameUserId(id, actor.id)).slice(0, HR_PAYROLL_CHANGES_MAX);
  }
  const payload: PayrollReopenPayload = {
    month,
    version,
    changedUserIds: changed.slice(0, HR_PAYROLL_CHANGES_MAX),
    changedTruncated: truncated,
    ...(clearedCheckerIds ? { clearedCheckerIds } : {})
  };
  return createHrChangeRequest(actor, { kind: "PAYROLL_REOPEN", subjectUserId: HR_WORKSPACE_SUBJECT_ID, payload, reason });
}
