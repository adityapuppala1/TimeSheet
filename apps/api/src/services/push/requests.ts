/**
 * The six kinds of request that a push may name and approve (approve.ts): what each one says, whether this person may decide it now, and whether
 * there is anything about it that wants a look in the app first.
 *
 * NO RULE IS MADE HERE. Who may decide comes from resolveDecisionRight and timesheet-approval-scope, whether the module is open from the guard of the
 * normal route, and the decision itself is the normal service. Asked when the push is made and again when the button is pressed.
 *
 * WHAT A PUSH SAYS: who, the kind, and dates or hours. Never the type of leave (it can be about health), a reason, a project or what was done.
 */
import { createHash } from "node:crypto";
import { permissions, type PushRequestKind } from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { approveOneTimesheet } from "../../controllers/timesheet.controller.js";
import type { RequestUser } from "../../middleware/auth.js";
import { loadApprovalSignals } from "../approval-signals.service.js";
import { decideOvertimeClaim } from "../attendance-overtime.service.js";
import { decideRegularization } from "../attendance-regularization.service.js";
import { getAttendanceSettings } from "../attendance-settings.service.js";
import { decideCompOff } from "../comp-off.service.js";
import { getTimesheetVerificationBadges, isFaceVerificationRequired } from "../face.service.js";
import { coverageForRequests } from "../leave-coverage.service.js";
import { assertLeaveOn, decideLeave, listTeamLeave, resolveDecisionRight, waitsOnActor, type ResolvedRight } from "../leave.service.js";
import { checkModuleAccess, hasModule } from "../module-access.service.js";
import { NOT_DEACTIVATED } from "../people-visibility.service.js";
import { loadRequestUser } from "../principal.service.js";
import { decisionRefusal, loadApprovalAuthority } from "../timesheet-approval-scope.service.js";
import { decideWfh } from "../work-from-home.service.js";

/** One that waits for this person. */
export interface WaitingRequest {
  /** "asks for leave: 12 Jan 2027, 1 day". The name comes before it. */
  asks: string;
  who: string;
  /** SHA-256 of what would be approved. Another one means that it was changed. */
  hash: string;
  /** Nothing about it wants a look first. What can't be found out counts as something. */
  clear: boolean;
  /** Approves it through the normal service, which asks everything again. */
  approve: () => Promise<unknown>;
}

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const keyOf = (date: Date): string => date.toISOString().slice(0, 10);
const span = (from: Date, to: Date): string => (keyOf(from) === keyOf(to) ? DAY.format(from) : `${DAY.format(from)} to ${DAY.format(to)}`);
const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
const clock = (at: Date, timeZone: string): string => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone }).format(at);

const hashOf = (facts: readonly unknown[]): string => createHash("sha256").update(JSON.stringify(facts)).digest("hex");
const PERSON = { select: { name: true, timezone: true } } as const;

/** The normal route. Its module must be open for this person, as for a request of theirs. */
const ROUTE: Record<PushRequestKind, { method: string; path: (id: string) => string }> = {
  LEAVE: { method: "POST", path: (id) => `/api/leave/inbox/${id}/decision` },
  COMP_OFF: { method: "POST", path: (id) => `/api/leave/comp-off/inbox/${id}/decision` },
  WFH: { method: "POST", path: (id) => `/api/attendance/wfh/inbox/${id}/decision` },
  OVERTIME: { method: "POST", path: (id) => `/api/attendance/overtime/claims/${id}/decision` },
  CORRECTION: { method: "POST", path: (id) => `/api/attendance/regularizations/${id}/decision` },
  TIMESHEET: { method: "PATCH", path: (id) => `/api/timesheets/${id}/approve` }
};

interface Asked {
  userId: string;
  approverId: string | null;
}
/** null: it does not wait for them. Neither somebody else's queue that a super admin may override, nor a request of their own. */
async function rightTo(actor: RequestUser, request: Asked, module: string): Promise<ResolvedRight | null> {
  const fallback = (await getAttendanceSettings()).leaveApprovalFallback ?? "ADMINS";
  const active = request.approverId !== null && (await prisma.user.count({ where: { id: request.approverId, ...NOT_DEACTIVATED } })) > 0;
  const right = await resolveDecisionRight(actor, request, active, fallback, module);
  return waitsOnActor(right) && !right.own ? right : null;
}

/** As My approvals marks it: somebody else of the team is off on one of these days. For a delegate, in the team of the one they stand in for. */
async function teamIsThere(actor: RequestUser, right: ResolvedRight, r: { id: string; userId: string; startDate: Date; endDate: Date }): Promise<boolean> {
  const viewer = right.onBehalfOfId === null ? actor : await loadRequestUser(right.onBehalfOfId);
  if (!viewer || !hasModule(viewer, "leave.who_is_off")) return false;
  const { items } = await listTeamLeave(viewer, keyOf(r.startDate), keyOf(r.endDate));
  return items.every((other) => other.id === r.id || other.user?.id === r.userId);
}

async function leave(actor: RequestUser, id: string): Promise<WaitingRequest | null> {
  await assertLeaveOn();
  const r = await prisma.leaveRequest.findUnique({ where: { id }, include: { user: PERSON } });
  const right = r?.status === "PENDING" ? await rightTo(actor, r, "leave.approvals") : null;
  if (!r || !right) return null;
  const days = { id, userId: r.userId, startDate: keyOf(r.startDate), endDate: keyOf(r.endDate), startHalf: r.startHalf, endHalf: r.endHalf };
  const covered = async () => !(await coverageForRequests([days], null))?.get(id)?.message;
  return {
    who: r.user.name,
    asks: `asks for leave: ${span(r.startDate, r.endDate)}, ${count(Number(r.days), "day")}`,
    hash: hashOf([days, r.leaveTypeId, Number(r.days), r.reason, r.attachmentUrl, r.shortNotice]),
    clear: !r.shortNotice && (await teamIsThere(actor, right, r)) && (await covered()),
    approve: () => decideLeave({ actor, requestId: id, decision: "APPROVE" })
  };
}

async function workFromHome(actor: RequestUser, id: string): Promise<WaitingRequest | null> {
  const r = await prisma.workFromHomeRequest.findUnique({ where: { id }, include: { user: PERSON } });
  if (r?.status !== "PENDING" || !(await rightTo(actor, r, "leave.wfh"))) return null;
  return {
    who: r.user.name,
    asks: `asks to work from home: ${span(r.startDate, r.endDate)}, ${count(r.days, "day")}`,
    hash: hashOf([r.userId, r.dayKeys, r.days, r.reason, r.overQuota]),
    clear: !r.overQuota,
    approve: () => decideWfh({ actor, requestId: id, decision: "APPROVE" })
  };
}

async function compOff(actor: RequestUser, id: string): Promise<WaitingRequest | null> {
  const r = await prisma.compOffRequest.findUnique({ where: { id }, include: { user: PERSON } });
  if (r?.status !== "PENDING" || !(await rightTo(actor, r, "leave.comp_off"))) return null;
  return {
    who: r.user.name,
    asks: `asks for comp-off: ${count(Number(r.days), "day")} for work on ${DAY.format(r.workDate)}`,
    hash: hashOf([r.userId, keyOf(r.workDate), Number(r.days), Number(r.hoursLogged), r.reason]),
    clear: true,
    approve: () => decideCompOff({ actor, requestId: id, decision: "APPROVE" })
  };
}

async function overtime(actor: RequestUser, id: string): Promise<WaitingRequest | null> {
  const r = await prisma.overtimeClaim.findUnique({ where: { id }, include: { user: PERSON } });
  if (r?.status !== "PENDING" || !(await rightTo(actor, r, "attendance.overtime"))) return null;
  return {
    who: r.user.name,
    asks: `claims overtime: ${count(Number(r.hours), "hour")} in the week of ${DAY.format(r.weekStart)}`,
    hash: hashOf([r.userId, keyOf(r.weekStart), Number(r.hours), Number(r.workedHours), Number(r.expectedHours)]),
    clear: true,
    approve: () => decideOvertimeClaim({ actor, requestId: id, decision: "APPROVE" })
  };
}

async function correction(actor: RequestUser, id: string): Promise<WaitingRequest | null> {
  const r = await prisma.attendanceRegularizationRequest.findUnique({ where: { id }, include: { user: PERSON } });
  if (r?.status !== "PENDING" || !(await rightTo(actor, r, "attendance.team"))) return null;
  const zone = r.user.timezone ?? serverTimezone;
  const out = r.punchOutAt ? `out ${clock(r.punchOutAt, zone)}` : "no punch-out";
  return {
    who: r.user.name,
    asks: `asks to correct ${DAY.format(r.workDate)}: in ${clock(r.punchInAt, zone)}, ${out}`,
    hash: hashOf([r.userId, keyOf(r.workDate), r.punchInAt, r.punchOutAt, r.reason]),
    clear: true,
    approve: () => decideRegularization({ actor, requestId: id, decision: "APPROVE" })
  };
}

/** The marks of the approval queue, and the check of the author's face where the workspace asks for one. */
async function nothingMarked(entry: Parameters<typeof loadApprovalSignals>[0][number]): Promise<boolean> {
  const [signals, badges] = await Promise.all([loadApprovalSignals([entry]), getTimesheetVerificationBadges([{ id: entry.id, userId: entry.userId }])]);
  const badge = badges.get(entry.id);
  return signals.get(entry.id)?.length === 0 && badge !== undefined && (!badge.identityVerificationApplies || badge.identityVerified);
}

async function timesheet(actor: RequestUser, id: string): Promise<WaitingRequest | null> {
  const r = await prisma.timesheet.findFirst({ where: { id, deletedAt: null }, include: { user: PERSON, attachments: { select: { id: true }, orderBy: { id: "asc" } } } });
  if (r?.status !== "SUBMITTED" || r.userId === actor.id || decisionRefusal(await loadApprovalAuthority(actor.id), r.userId) !== null) return null;
  // submittedAt: approved and then reopened, it waits again, and the old button was not about that.
  const facts = [r.userId, r.projectId, r.moduleId, r.submoduleId, r.ticketId, r.activityType, r.taskDescription, r.notes, keyOf(r.workDate), r.startTime, r.endTime, Number(r.totalHours), r.billable, r.lastEditedAt, r.submittedAt];
  return {
    who: r.user.name,
    asks: `sent a timesheet: ${count(Number(r.totalHours), "hour")} on ${DAY.format(r.workDate)}`,
    hash: hashOf([...facts, r.attachments.map((a) => a.id)]),
    // Where approving asks for the approver's own face, a button can't.
    clear: !(await isFaceVerificationRequired(actor.id, "APPROVAL")) && (await nothingMarked(r)),
    approve: () => approveOneTimesheet(id, actor, { lastEditedAt: r.lastEditedAt })
  };
}

const LOOK: Record<PushRequestKind, (actor: RequestUser, id: string) => Promise<WaitingRequest | null>> = {
  LEAVE: leave,
  WFH: workFromHome,
  COMP_OFF: compOff,
  OVERTIME: overtime,
  CORRECTION: correction,
  TIMESHEET: timesheet
};

/** null: decided, gone, or not theirs to decide. Throws where the normal route would refuse them before it looks at the request. */
export async function waitingRequest(kind: PushRequestKind, id: string, userId: string): Promise<WaitingRequest | null> {
  const actor = await loadRequestUser(userId);
  if (!actor || actor.isAgent) return null;
  const { method, path } = ROUTE[kind];
  const access = await checkModuleAccess({ method, originalUrl: path(id) }, actor.role, actor.permissions, actor.accountType);
  if (kind === "TIMESHEET" && !access.permissions.includes(permissions.TIMESHEETS_APPROVE)) return null;
  return LOOK[kind]({ ...actor, permissions: access.permissions, deniedModules: access.deniedModules }, id);
}
