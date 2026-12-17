/**
 * HRMS phase 7 (plan 7 D4, D15, D16, D17): the two-person lock. An hr:payroll holder sends a reviewed month for lock
 * approval; a DIFFERENT person with hr:approve approves it, and that approval locks it (plan 4b D14's control against a
 * ghost employee).
 *
 * WHY NOT AN ENGINE KIND: an HR change applies inside ONE transaction. A lock must claim the month first (so every guard
 * refuses new writes), let in-flight writes settle, compute the month, and only then store and bind the snapshot
 * (payroll-lock.service.ts: claim, settle, bind). That cannot run inside an engine apply, so the request lives on the
 * PayrollMonthLock row itself (the lockRequested* columns) and the approval runs the existing lockMonth with its
 * `request` option.
 *
 * THE FLOW:
 *   - send (hr:payroll, module on, lock on, the month over, state OPEN): compute the month, refuse pending items unless
 *     `force` (409 PAYROLL_PENDING_ITEMS, details unchanged). With the module on the lock is REQUIRED (D2): a stored
 *     payrollLockEnabled that is still off is turned on first (assertLockRequiredForHrms), so the month's write guards
 *     honour the lock; then take reviewHash = payrollRowsHash(report, register), and
 *     write the request with a conditional write: no row -> INSERT an UNLOCKED row at version 0 (P2002 -> 409); an
 *     UNLOCKED row with no request -> updateMany on { month, UNLOCKED, version, lockRequestedById: null } (0 -> 409).
 *   - send again (the requester): recompute, new hash, the stale mark cleared, the 14-day clock restarted.
 *   - cancel (the requester) and send back (a checker, with a reason): conditional writes on { month, UNLOCKED, version,
 *     requester, hash }; a loser is 409. Neither needs the module (closing never does, D2).
 *   - approve (judgeLockChecker: hr:approve, never the requester, the S2 fallback): the body's reviewHash must be the
 *     stored one (409 PAYROLL_LOCK_REQUEST_CHANGED), the request unexpired (409 PAYROLL_LOCK_REQUEST_EXPIRED) and not
 *     stale (409 PAYROLL_CHANGED_SINCE_REVIEW); then lockMonth claims only the row carrying this exact request, settles,
 *     and refuses (releasing the claim and marking the request stale) when the settled month hashes differently.
 *
 * RACES (D15), all conditional writes, never a row lock and never a 500: two sends -> one request, the other 409
 * PAYROLL_LOCK_REQUEST_EXISTS; two approvals -> one lock, the other 409 PAYROLL_MONTH_ALREADY_LOCKED; approve against
 * cancel or send back -> exactly one wins (the claim moves the row to LOCKED, which the cancel's where refuses; a cancel
 * first clears the request, which the claim's where refuses).
 *
 * GAP FIXES B1/B2 (2026-12-16), the approver of a RE-LOCK (a month locked before, re-opened): someone whose own figures
 * changed since the last lock (changedSinceLastLock: a row added, removed or changed against the newest snapshot, or an
 * approved bank change after it) may not approve: 403 HR_PAYROLL_LOCK_OWN_CHANGE, the same rule as the re-open (D5).
 * Those people are not counted against the S2 fallback either, so a free super admin can approve when every regular
 * approver changed (audited viaFallback on hr.payroll_month_locked). Judged before the claim on the month as it is, and
 * AGAIN inside the claim window on the settled month with fresh facts (LockRequestClaim.verifySettled), so a bank
 * approval or a fallback switch that lands meanwhile still refuses; the claim is put back and the request waits for
 * someone else. "Since the maker sent it" needs no own rule: any change to any row moves the review hash, which
 * refuses every checker (PAYROLL_CHANGED_SINCE_REVIEW). A FIRST lock has no baseline: the checker's own row is shown
 * highlighted (viewerRow) and comes from attendance and leave, which have their own approvals. Send back is not
 * narrowed: a checker whose own figures changed may still return the request.
 *
 * RESIDUAL (as the engine's lockAndJudge): the checker's eligibility is read fresh before the claim, not under a lock; a
 * role revoked in the instant between that read and the claim is not serialised with it. The grant change is audited.
 * The in-window re-check (B2) narrows that to the settle window, not to zero.
 *
 * PRIVACY (D4, D16): the note and the send-back reason are free text, shown in-app only; never audited, logged or
 * mailed. Audit rows carry the month, flags, counts and ids only.
 */
import {
  hrPayrollLockApprovalSchema,
  hrPayrollLockRequestSchema,
  hrPayrollSendBackSchema,
  hrStrictObject,
  permissions,
  type HrPayrollMonthView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { audit } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import type { HrActor } from "../hr-change/registry.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { computePayrollMonth, monthRange } from "../payroll-export.service.js";
import {
  assertLockRequiredForHrms,
  CLEARED_LOCK_REQUEST,
  CLEARED_SENT_BACK,
  isStaleClaim,
  lockMonth,
  monthIsOver,
  pendingRefusal
} from "../payroll-lock.service.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { HR_PAYROLL_FORBIDDEN_MESSAGE } from "./payroll-access.js";
import { payrollRowsHash } from "./payroll-diff.js";
import { changedSinceLastLock } from "./payroll-changes.js";
import {
  getPayrollMonthView,
  judgeLockChecker,
  loadLockCheckerFacts,
  lockApproverVerdict,
  lockOwnChangesNow,
  lockRequestExpired,
  personStatusOf
} from "./payroll-month-views.js";
import { noticeLockOutcome, noticeLockRequested } from "./payroll-notices.js";
import { payrollComputeOptions } from "./payroll-options.js";

const noBody = hrStrictObject({});

const requestExists = () => new AppError(409, "This month is already waiting for lock approval.", { code: "PAYROLL_LOCK_REQUEST_EXISTS" });
const requestChanged = () => new AppError(409, "The request changed. Refresh and check it again.", { code: "PAYROLL_LOCK_REQUEST_CHANGED" });
const alreadyLocked = (month: string) => new AppError(409, `${payrollMonthLabel(month)} is already locked.`, { code: "PAYROLL_MONTH_ALREADY_LOCKED" });
const notRequester = () => new AppError(403, "Only the person who sent it can do this.", { code: "HR_PAYROLL_NOT_REQUESTER" });
const forbidden = () => new AppError(403, HR_PAYROLL_FORBIDDEN_MESSAGE, { code: "HR_PAYROLL_FORBIDDEN" });
const notActive = () => new AppError(403, "You can't run payroll.", { code: "HR_PAYROLL_FORBIDDEN" });

/** The module-on flow's computation options (D8, D9): the module is on whenever a request is sent or approved. */
const HRMS_FLAGS = { ...payrollComputeOptions({ hrms: true }) };

function assertPayrollKey(actor: HrActor): void {
  if (!actor.permissions.includes(permissions.HR_PAYROLL)) throw forbidden();
}

/** The caller's canonical id and name, as an active human (B1); a stored id is always the database's. */
async function canonical(actor: HrActor): Promise<{ id: string; name: string }> {
  const me = await prisma.user.findFirst({ where: { id: actor.id, status: "ACTIVE", deletedAt: null, isAgent: false }, select: { id: true, name: true } });
  if (!me) throw notActive();
  return me;
}

/** The month figured the way an approval will figure it, its review hash, and the D16 counts. */
async function reviewOf(month: string, force: boolean, now: Date) {
  const { report, register } = await computePayrollMonth(month, { now, ...HRMS_FLAGS });
  if (!force && report.pending.total > 0) throw pendingRefusal(month, report.pending);
  let newPeople = 0;
  let leavers = 0;
  for (const r of report.rows) {
    const s = personStatusOf(r, month);
    if (s === "NEW") newPeople += 1;
    else if (s === "LEAVER") leavers += 1;
  }
  return { reviewHash: payrollRowsHash(report, register), rows: report.rows.length, newPeople, leavers };
}

/**
 * POST /api/hr/payroll/:month/lock-request { force, note }: send a reviewed month for lock approval.
 * 409 PAYROLL_PENDING_ITEMS / PAYROLL_LOCK_REQUEST_EXISTS / PAYROLL_MONTH_ALREADY_LOCKED; 422 PAYROLL_MONTH_NOT_OVER.
 */
export async function requestPayrollLock(actor: HrActor, month: string, body: unknown, now: Date = new Date()): Promise<HrPayrollMonthView> {
  const input = hrPayrollLockRequestSchema.parse(body ?? {});
  monthRange(month);
  assertPayrollKey(actor);
  await assertHrmsModuleEnabled("payroll");
  if (!monthIsOver(month, now)) {
    throw new AppError(422, `${payrollMonthLabel(month)} is not over in every timezone yet, so it cannot be sent for lock approval.`, { code: "PAYROLL_MONTH_NOT_OVER" });
  }
  const me = await canonical(actor);
  // D2: the module is on, so the lock is required: the stored flag is turned on if it is not.
  await assertLockRequiredForHrms(me.id);
  const existing = await prisma.payrollMonthLock.findUnique({ where: { month } });
  if (existing?.status === "LOCKED") throw alreadyLocked(month);
  if (existing?.lockRequestedById) throw requestExists();

  const review = await reviewOf(month, input.force, now);
  const request = {
    lockRequestedById: me.id,
    lockRequestedAt: now,
    lockReviewHash: review.reviewHash,
    lockForce: input.force,
    lockNote: input.note,
    lockReviewStaleAt: null
  };
  if (existing) {
    const { count } = await prisma.payrollMonthLock.updateMany({
      where: { month, status: "UNLOCKED", version: existing.version, lockRequestedById: null },
      data: { ...request, ...CLEARED_SENT_BACK }
    });
    if (count !== 1) {
      const again = await prisma.payrollMonthLock.findUnique({ where: { month }, select: { status: true } });
      throw again?.status === "LOCKED" ? alreadyLocked(month) : requestExists();
    }
  } else {
    try {
      // Version 0: never locked. Explicitly UNLOCKED (the column defaults to LOCKED).
      await prisma.payrollMonthLock.create({ data: { month, status: "UNLOCKED", version: 0, ...request } });
    } catch (error) {
      if ((error as { code?: string } | null)?.code === "P2002") throw requestExists();
      throw error;
    }
  }
  await audit(me.id, "hr.payroll_lock_requested", "PayrollMonthLock", month, {
    month,
    force: input.force,
    rows: review.rows,
    newPeople: review.newPeople,
    leavers: review.leavers
  });
  runInBackground(noticeLockRequested(month, me.id), "hr-payroll-lock-requested-notice");
  return getPayrollMonthView(actor, month, now);
}

/** The month's waiting request, or 409 (none, or the month is locked). */
async function waitingRequest(month: string) {
  monthRange(month);
  const row = await prisma.payrollMonthLock.findUnique({ where: { month } });
  if (row?.status === "LOCKED") throw alreadyLocked(month);
  if (!row?.lockRequestedById || !row.lockReviewHash) throw requestChanged();
  return row as typeof row & { lockRequestedById: string; lockReviewHash: string };
}

/** The where of every write to a waiting request: exactly the request that was read. */
const sameRequest = (month: string, row: { version: number; lockRequestedById: string; lockReviewHash: string }) => ({
  month,
  status: "UNLOCKED" as const,
  version: row.version,
  lockRequestedById: row.lockRequestedById,
  lockReviewHash: row.lockReviewHash
});

/** POST /api/hr/payroll/:month/lock-request/resend: the requester recomputes the hash and clears the stale mark. */
export async function resendPayrollLockRequest(actor: HrActor, month: string, body: unknown, now: Date = new Date()): Promise<HrPayrollMonthView> {
  noBody.parse(body ?? {});
  assertPayrollKey(actor);
  await assertHrmsModuleEnabled("payroll");
  const me = await canonical(actor);
  await assertLockRequiredForHrms(me.id);
  const row = await waitingRequest(month);
  if (!sameUserId(me.id, row.lockRequestedById)) throw notRequester();
  const review = await reviewOf(month, row.lockForce, now);
  const { count } = await prisma.payrollMonthLock.updateMany({
    where: sameRequest(month, row),
    data: { lockReviewHash: review.reviewHash, lockReviewStaleAt: null, lockRequestedAt: now }
  });
  if (count !== 1) throw requestChanged();
  await audit(me.id, "hr.payroll_lock_requested", "PayrollMonthLock", month, {
    month,
    force: row.lockForce,
    rows: review.rows,
    newPeople: review.newPeople,
    leavers: review.leavers,
    resent: true
  });
  runInBackground(noticeLockRequested(month, me.id), "hr-payroll-lock-requested-notice");
  return getPayrollMonthView(actor, month, now);
}

/** DELETE /api/hr/payroll/:month/lock-request: the requester withdraws it. Works with the module off (closing). */
export async function cancelPayrollLockRequest(actor: HrActor, month: string, now: Date = new Date()): Promise<HrPayrollMonthView> {
  assertPayrollKey(actor);
  const me = await canonical(actor);
  const row = await waitingRequest(month);
  if (!sameUserId(me.id, row.lockRequestedById)) throw notRequester();
  const { count } = await prisma.payrollMonthLock.updateMany({ where: sameRequest(month, row), data: { ...CLEARED_LOCK_REQUEST } });
  if (count !== 1) {
    const again = await prisma.payrollMonthLock.findUnique({ where: { month }, select: { status: true } });
    throw again?.status === "LOCKED" ? alreadyLocked(month) : requestChanged();
  }
  await audit(me.id, "hr.payroll_lock_cancelled", "PayrollMonthLock", month, { month });
  return getPayrollMonthView(actor, month, now);
}

/** A checker's judgement on the waiting request (403 with the refusal's code). */
async function assertChecker(actor: HrActor, requesterId: string) {
  const facts = await loadLockCheckerFacts(actor);
  const refusal = judgeLockChecker(facts, requesterId);
  if (refusal) throw new AppError(403, refusal.message, { code: refusal.code });
  return facts.me as { id: string; name: string };
}

/**
 * Gap fixes B1/B2: the approver's judgement, with `ownChanged` (who changed since the month's last lock; null for a
 * first lock): 403 with the refusal's code, else the caller (canonical) and whether it is through the S2 fallback.
 */
async function judgeApprover(actor: HrActor, requesterId: string, ownChanged: ReadonlySet<string> | null) {
  const facts = await loadLockCheckerFacts(actor);
  const verdict = lockApproverVerdict(facts, requesterId, ownChanged);
  if (verdict.refusal) throw new AppError(403, verdict.refusal.message, { code: verdict.refusal.code });
  return { me: facts.me as { id: string; name: string }, viaFallback: verdict.viaFallback };
}

/** POST /api/hr/payroll/:month/lock-sent-back { reason }: a checker returns the request. Works with the module off. */
export async function sendBackPayrollLock(actor: HrActor, month: string, body: unknown, now: Date = new Date()): Promise<HrPayrollMonthView> {
  const { reason } = hrPayrollSendBackSchema.parse(body ?? {});
  const row = await waitingRequest(month);
  const me = await assertChecker(actor, row.lockRequestedById);
  const { count } = await prisma.payrollMonthLock.updateMany({
    where: sameRequest(month, row),
    data: { ...CLEARED_LOCK_REQUEST, lockSentBackAt: now, lockSentBackById: me.id, lockSentBackReason: reason }
  });
  if (count !== 1) {
    const again = await prisma.payrollMonthLock.findUnique({ where: { month }, select: { status: true } });
    throw again?.status === "LOCKED" ? alreadyLocked(month) : requestChanged();
  }
  // The reason stays on the row for the requester in-app; never in the audit row or a notice (D4).
  await audit(me.id, "hr.payroll_lock_sent_back", "PayrollMonthLock", month, { month });
  runInBackground(noticeLockOutcome(month, "sent_back", me.id, row.lockRequestedById), "hr-payroll-sent-back-notice");
  return getPayrollMonthView(actor, month, now, { decidedByCaller: true });
}

/**
 * POST /api/hr/payroll/:month/lock-approval { reviewHash }: a checker approves, and the month locks (lockMonth with the
 * request). 403 HR_PAYROLL_SELF_APPROVE / HR_PAYROLL_NOT_CHECKER / HR_PAYROLL_LOCK_OWN_CHANGE (or the S2 fallback codes); 409
 * PAYROLL_LOCK_REQUEST_CHANGED / PAYROLL_LOCK_REQUEST_EXPIRED / PAYROLL_CHANGED_SINCE_REVIEW / PAYROLL_MONTH_ALREADY_LOCKED.
 */
export async function approvePayrollLock(actor: HrActor, month: string, body: unknown, now: Date = new Date()): Promise<HrPayrollMonthView> {
  const input = hrPayrollLockApprovalSchema.parse(body ?? {});
  monthRange(month);
  await assertHrmsModuleEnabled("payroll");
  const row = await prisma.payrollMonthLock.findUnique({ where: { month } });
  // A crashed claim of this request (LOCKED, no snapshot, stale) may be taken over; any other LOCKED row is locked.
  if (row?.status === "LOCKED" && !(isStaleClaim(row, now) && row.lockRequestedById)) throw alreadyLocked(month);
  if (!row?.lockRequestedById || !row.lockReviewHash) throw requestChanged();
  const requestedById = row.lockRequestedById;
  // B2: a re-lock's approver must not be someone whose own figures changed since the last lock (judged here on the month
  // as it is now, and again below on the settled month inside the claim window); B1: those people do not count against
  // the S2 fallback.
  const { me } = await judgeApprover(actor, requestedById, await lockOwnChangesNow(month, now));
  if (lockRequestExpired(row, now)) {
    throw new AppError(409, "This request expired. Ask for it to be sent again.", { code: "PAYROLL_LOCK_REQUEST_EXPIRED" });
  }
  if (input.reviewHash !== row.lockReviewHash) throw requestChanged();
  if (row.lockReviewStaleAt) {
    throw new AppError(409, "The figures changed after this was sent for approval. Ask for it to be sent again.", { code: "PAYROLL_CHANGED_SINCE_REVIEW" });
  }
  await lockMonth(
    { id: me.id, role: actor.role, name: me.name },
    month,
    {
      force: row.lockForce,
      request: {
        requestedById,
        reviewHash: row.lockReviewHash,
        pendingCountsOnly: !actor.permissions.includes(permissions.HR_PAYROLL),
        // The authoritative check: the settled month (the hash matched, so these are the figures the checker approves) and
        // the checker's facts as of now. A refusal puts the claim back; the request waits for someone else.
        verifySettled: async ({ report }) => {
          const judged = await judgeApprover(actor, requestedById, await changedSinceLastLock(month, report));
          if (!sameUserId(judged.me.id, me.id)) throw new AppError(403, "You can't approve payroll locks.", { code: "HR_PAYROLL_NOT_CHECKER" });
          return { viaFallback: judged.viaFallback };
        }
      },
      ...HRMS_FLAGS
    },
    now
  );
  return getPayrollMonthView(actor, month, now, { decidedByCaller: true });
}
