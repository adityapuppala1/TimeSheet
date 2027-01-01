/**
 * SUPER_ADMIN corrections of decisions already made, each with a required reason (5–500 chars):
 *
 *   - cancel approved leave       → reuses leave.service#cancelLeave (status CANCELLED, the ledger
 *                                   CREDIT_REVERSAL and the late-settlement re-run are its; no
 *                                   balance maths here). The days stop counting as leave, so the
 *                                   person may log time for them again.
 *   - revoke an approved correction → the request becomes CANCELLED (no longer counts against the
 *                                   monthly cap) and the punch it wrote is voided.
 *   - revoke a day's punch        → (and any approved correction behind it) the AttendanceRecord is voided: kept, never deleted, but every
 *                                   read treats it as "not punched", so punch-in (today) and a new
 *                                   correction (a past day) work again. The next accepted punch
 *                                   takes the row over (attendance-ingest.service.ts#settle).
 *
 * Each writes one audit row (actor, target person, entity, reason, before/after) and tells the
 * person in-app. ADMIN is NOT enough: only SUPER_ADMIN may undo another person's approval here.
 * A missing id and another tenant's id are the same 404 (each tenant is its own database).
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { isRealDay } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { assertAttendanceOn } from "./attendance-punch.service.js";
import { publicRegularization, USER_SELECT } from "./attendance-regularization.service.js";
import { isoDate } from "./attendance-settings.service.js";
import { audit } from "./audit.service.js";
import { cancelLeave, type PublicLeaveRequest } from "./leave.service.js";
import { dispatchNotification } from "./notify.service.js";
import { parseReason, REVOKE_REASON_MAX, REVOKE_REASON_MIN, revokeReasonBody } from "./revoke-reason.js";
import { assertMonthOpen } from "./payroll-month-guard.service.js";

export { REVOKE_REASON_MAX, REVOKE_REASON_MIN, revokeReasonBody };

export const revokeDayBody = revokeReasonBody.extend({ workDate: isoDate });

type Actor = { id: string; role: string };

/** 403 for anyone but a SUPER_ADMIN. */
export function assertSuperAdmin(actor: Actor): void {
  if (actor.role !== "SUPER_ADMIN") throw new AppError(403, "Only a super admin can cancel or revoke an approval.", { code: "SUPER_ADMIN_ONLY" });
}

/** The reason, trimmed and checked here too: the validate() middleware does not hand its parse on. */
export function cleanReason(raw: unknown): string {
  const reason = parseReason(raw);
  if (reason === null) {
    throw new AppError(422, `Give a reason between ${REVOKE_REASON_MIN} and ${REVOKE_REASON_MAX} characters; the person sees it.`, { code: "REVOKE_REASON_REQUIRED" });
  }
  return reason;
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/* ------------------------------------------------------------------ *
 * Leave
 * ------------------------------------------------------------------ */

export async function adminCancelLeave(actor: Actor, requestId: string, rawReason: unknown, now: Date = new Date()): Promise<PublicLeaveRequest> {
  assertSuperAdmin(actor);
  const reason = cleanReason(rawReason);
  const request = await prisma.leaveRequest.findUnique({ where: { id: requestId }, select: { id: true, status: true } });
  if (!request) throw new AppError(404, "Leave request not found");
  if (request.status !== "APPROVED") {
    throw new AppError(409, `Only approved leave can be cancelled here; this request is ${request.status.toLowerCase()}.`, { code: "LEAVE_NOT_APPROVED" });
  }
  // Balance, settlement, audit ("leave.cancelled" with the comment), webhook and notification are all cancelLeave's.
  return cancelLeave({ actor, requestId, comment: reason, now });
}

/* ------------------------------------------------------------------ *
 * Attendance
 * ------------------------------------------------------------------ */

interface VoidTarget {
  id: string;
  userId: string;
  workDate: Date;
  punchInAt: Date;
  punchOutAt: Date | null;
  source: string;
}

async function voidRecord(tx: Prisma.TransactionClient, record: VoidTarget, actor: Actor, reason: string, now: Date): Promise<boolean> {
  const claimed = await tx.attendanceRecord.updateMany({
    where: { id: record.id, voidedAt: null },
    data: { voidedAt: now, voidedById: actor.id, voidReason: reason }
  });
  if (claimed.count !== 1) return false;
  // The punch's events stop being "the answer": the delivery log shows why.
  await tx.attendanceEvent.updateMany({
    where: { recordId: record.id, status: "ACCEPTED" },
    data: { status: "SUPERSEDED", reason: `Revoked by a super admin: ${reason}`.slice(0, 500) }
  });
  return true;
}

const punchSnapshot = (r: VoidTarget) => ({
  punchInAt: r.punchInAt.toISOString(),
  punchOutAt: r.punchOutAt?.toISOString() ?? null,
  source: r.source
});

async function tellPerson(userId: string, title: string, reason: string, metadata: Record<string, string>): Promise<void> {
  // In-app only (no `email` payload): the person sees the reason in the app.
  await dispatchNotification({ userId, category: "leave.decided", title, body: reason, link: "/app/attendance", metadata });
}

/** Revoke a day's punch (Attendance > Team > person). */
export async function revokeAttendanceDay(actor: Actor, userId: string, workDate: string, rawReason: unknown, now: Date = new Date()) {
  assertSuperAdmin(actor);
  await assertAttendanceOn();
  const reason = cleanReason(rawReason);
  if (!isRealDay(workDate)) throw new AppError(422, "workDate must be YYYY-MM-DD.");
  // A locked payroll month is frozen (payroll-month-guard.service.ts).
  await assertMonthOpen(userId, workDate);
  const record = await prisma.attendanceRecord.findUnique({
    where: { userId_workDate: { userId, workDate: new Date(`${workDate}T00:00:00Z`) } },
    select: { id: true, userId: true, workDate: true, punchInAt: true, punchOutAt: true, source: true, voidedAt: true }
  });
  if (!record) throw new AppError(404, "No attendance for that person on that day.");
  if (record.voidedAt) throw new AppError(409, "That day's attendance is already revoked.", { code: "ATTENDANCE_ALREADY_REVOKED" });

  const outcome = await prisma.$transaction(async (tx) => {
    if (!(await voidRecord(tx, record, actor, reason, now))) return null;
    // An approved correction that wrote this day goes with it, so it stops counting against the cap.
    const corrections = await tx.attendanceRegularizationRequest.updateMany({
      where: { userId, workDate: record.workDate, status: "APPROVED" },
      data: { status: "CANCELLED", cancelledAt: now, cancelledById: actor.id, cancelReason: reason }
    });
    return { correctionsCancelled: corrections.count };
  });
  if (!outcome) throw new AppError(409, "That day's attendance is already revoked.", { code: "ATTENDANCE_ALREADY_REVOKED" });

  await audit(actor.id, "attendance.revoked", "AttendanceRecord", record.id, {
    targetUserId: userId,
    workDate,
    reason,
    before: { status: "PUNCHED", ...punchSnapshot(record) },
    after: { status: "REVOKED", correctionsCancelled: outcome.correctionsCancelled }
  });
  await tellPerson(userId, `Your attendance for ${workDate} was revoked by a super admin`, reason, { attendanceRecordId: record.id });
  return { id: record.id, userId, workDate, voidedAt: now.toISOString(), voidedById: actor.id, voidReason: reason, correctionsCancelled: outcome.correctionsCancelled };
}

/** How far back the "Approved corrections" list reaches (a revoke is for recent mistakes). */
export const APPROVED_CORRECTIONS_DAYS = 90;

/**
 * SUPER_ADMIN only: approved corrections of the last APPROVED_CORRECTIONS_DAYS days, newest day first,
 * so one can be revoked (Attendance → Approvals → Approved corrections). The reason is included: a
 * super admin may decide any correction, so it is theirs to read, exactly as in the inbox.
 */
export async function listApprovedRegularizations(actor: Actor, now: Date = new Date()) {
  assertSuperAdmin(actor);
  await assertAttendanceOn();
  const since = new Date(`${dayKey(new Date(now.getTime() - APPROVED_CORRECTIONS_DAYS * 86_400_000))}T00:00:00Z`);
  const where = { status: "APPROVED" as const, workDate: { gte: since } };
  const [rows, total] = await Promise.all([
    prisma.attendanceRegularizationRequest.findMany({
      where,
      orderBy: [{ workDate: "desc" }, { id: "desc" }],
      take: 200,
      include: { user: USER_SELECT }
    }),
    prisma.attendanceRegularizationRequest.count({ where })
  ]);
  return { total, items: rows.map((r) => publicRegularization(r, { withReason: true })) };
}

/** Revoke an APPROVED attendance correction: the request is CANCELLED and the punch it wrote is voided. */
export async function revokeRegularization(actor: Actor, requestId: string, rawReason: unknown, now: Date = new Date()) {
  assertSuperAdmin(actor);
  await assertAttendanceOn();
  const reason = cleanReason(rawReason);
  const request = await prisma.attendanceRegularizationRequest.findUnique({ where: { id: requestId } });
  if (!request) throw new AppError(404, "Correction request not found");
  if (request.status !== "APPROVED") {
    throw new AppError(409, `Only an approved correction can be revoked; this one is ${request.status.toLowerCase()}.`, { code: "REGULARIZATION_NOT_APPROVED" });
  }
  await assertMonthOpen(request.userId, dayKey(request.workDate));

  const record = await prisma.$transaction(async (tx) => {
    const claimed = await tx.attendanceRegularizationRequest.updateMany({
      where: { id: request.id, status: "APPROVED" },
      data: { status: "CANCELLED", cancelledAt: now, cancelledById: actor.id, cancelReason: reason }
    });
    if (claimed.count !== 1) throw new AppError(409, "This correction changed while you were revoking it. Refresh and try again.");
    const day = await tx.attendanceRecord.findUnique({
      where: { userId_workDate: { userId: request.userId, workDate: request.workDate } },
      select: { id: true, userId: true, workDate: true, punchInAt: true, punchOutAt: true, source: true, voidedAt: true }
    });
    if (day && !day.voidedAt) await voidRecord(tx, day, actor, reason, now);
    return day;
  });

  const workDate = dayKey(request.workDate);
  await audit(actor.id, "attendance.regularization_revoked", "AttendanceRegularizationRequest", request.id, {
    targetUserId: request.userId,
    workDate,
    reason,
    before: { status: "APPROVED", ...(record ? punchSnapshot(record) : {}) },
    after: { status: "CANCELLED", recordVoided: Boolean(record && !record.voidedAt) }
  });
  await tellPerson(request.userId, `Your approved attendance correction for ${workDate} was revoked by a super admin`, reason, { regularizationRequestId: request.id });
  return { id: request.id, userId: request.userId, workDate, status: "CANCELLED" as const, cancelledAt: now.toISOString(), cancelledById: actor.id, cancelReason: reason };
}
