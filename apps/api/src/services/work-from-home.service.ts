/**
 * 7.6 — work from home: a quarterly allowance of WFH days for office-mode people, asked for and
 * decided like a regularisation (attendance-regularization.service.ts is the template).
 *
 * THE GATE: attendance on (toggle AND plan), the hrPoliciesEnabled plan capability AND
 * GlobalAttendanceSettings.wfhEnabled. Off (the default), every route refuses and nothing runs.
 *
 * RULES (never taken from the client; pure parts in wfh-calc.ts):
 *   - only people whose work mode is in wfhWorkModes may ask (no mode recorded = OFFICE);
 *   - the span lies in ONE calendar quarter, at most 30 days back and 120 days ahead;
 *   - its working days (weekends and the person's holidays skipped) must be at least one, must not
 *     already be WFH days (pending or approved), and must not be FULL days of pending/approved leave;
 *   - approved + pending + this request must fit the quarter's quota (wfhOverQuotaRule: BLOCK refuses,
 *     ALLOW_FLAGGED records it as over quota for the approver to see). All checked under a row lock on
 *     the person, so two requests sent at once cannot both slip under the quota.
 *
 * WHO DECIDES: the leave rule (leave.service.ts#resolveDecisionRight). wfhRequiresApproval = false
 * approves at once. A SUPER_ADMIN or ADMIN may cancel an approved WFH (with a reason); the requester
 * may cancel a pending one, or an approved one that has not started.
 *
 * IMPORT (data-transfer.service.ts): recordImportedWfh writes an APPROVED day with source IMPORT and
 * dedupeKey `IMPORT:<user>:<date>`, so the same file twice records nothing new. Over-quota history
 * is recorded (flagged), never refused: it already happened.
 *
 * PRIVACY: the reason is shown to the requester and to people who may decide; the team calendar only
 * shows that a day is WFH.
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { getAttendanceSettings, isoDate } from "./attendance-settings.service.js";
import { todayKeyFor } from "./attendance-day-status.js";
import { assertAttendanceOn, isAttendanceOn } from "./attendance-punch.service.js";
import { rosterWorksInRange } from "./attendance-shift.service.js";
import { assertTeamScope, loadHolidays, peopleWhere } from "./attendance-team.service.js";
import { audit } from "./audit.service.js";
import { dispatchNotification } from "./notify.service.js";
import { decisionEmail, requestedEmail } from "./attendance-request-mail.js";
import { templates } from "./mail-templates.js";
import { NOT_DEACTIVATED, COUNTED_PEOPLE, assertEmployee, isEmployee } from "./people-visibility.service.js";
import { addDaysKey, dayPortions } from "./leave-calc.js";
import { delegatesOf } from "./approval-delegation.service.js";
import { approverForNew, approverPoolRoles, queueOwnerWhere, queueRight, resolveDecisionRight, waitsOnActor, type Fallback } from "./leave.service.js";
import { holderWhere } from "./hr-recipients.js";
import { recordOwnDecision } from "./admin-notices.js";
import { getPlanningSettings } from "./planning.service.js";
import { isPlanningCapabilityAllowed } from "./plan-limits.service.js";
import {
  dayKeysOf,
  quarterBounds,
  quarterOf,
  quartersIn,
  quotaVerdict,
  remainingDays,
  sharedDays,
  wfhEligible,
  wfhModes,
  wfhWorkingDays,
  type WorkModeValue
} from "./wfh-calc.js";

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const dayStart = (k: string) => new Date(`${k}T00:00:00.000Z`);
const OUT_OF_SCOPE = "You can only decide work-from-home requests that are waiting on you.";
/** How far back a WFH day may be asked for: a forgotten entry, not last quarter's. */
export const WFH_MAX_BACK_DAYS = 30;
/** How far ahead. */
export const WFH_MAX_AHEAD_DAYS = 120;

export const wfhRequestBody = z
  .object({
    startDate: isoDate,
    endDate: isoDate,
    reason: z.string().trim().max(2000).optional()
  })
  .strict();

export const wfhDecisionBody = z
  .object({ decision: z.enum(["APPROVE", "REJECT"]), note: z.string().trim().max(2000).optional() })
  .strict()
  .refine((b) => b.decision === "APPROVE" || Boolean(b.note), { message: "Add a note explaining the rejection." });

export const wfhAdminCancelBody = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

/* ------------------------------------------------------------------ *
 * Gate
 * ------------------------------------------------------------------ */

async function hrPoliciesAllowed(): Promise<boolean> {
  return isPlanningCapabilityAllowed(requireTenantContext().orgId, "hrPoliciesEnabled");
}

export async function isWfhOn(): Promise<boolean> {
  if (!(await isAttendanceOn())) return false;
  if (!(await getAttendanceSettings()).wfhEnabled) return false;
  return hrPoliciesAllowed();
}

export async function assertWfhOn(): Promise<void> {
  await assertAttendanceOn();
  if (!(await hrPoliciesAllowed())) {
    throw new AppError(403, "Work from home is part of HR policies, which are not included in this plan.");
  }
  if (!(await getAttendanceSettings()).wfhEnabled) {
    throw new AppError(403, "Work from home is off for this workspace. A super admin can enable it in Workspace Settings → Attendance & Leave.");
  }
}

/* ------------------------------------------------------------------ *
 * Shapes
 * ------------------------------------------------------------------ */

type Row = Prisma.WorkFromHomeRequestGetPayload<object> & {
  user?: { id: string; name: string; email: string; avatarUrl?: string | null } | null;
};

export const USER_SELECT = { select: { id: true, name: true, email: true, avatarUrl: true } } as const;

/** `withReason: false` for any viewer who is neither the requester nor someone who may decide. */
export function publicWfh(r: Row, opts: { withReason: boolean }) {
  return {
    id: r.id,
    user: r.user ? { id: r.user.id, name: r.user.name, email: r.user.email, avatarUrl: r.user.avatarUrl ?? null } : undefined,
    startDate: toKey(r.startDate),
    endDate: toKey(r.endDate),
    days: r.days,
    dayKeys: dayKeysOf(r.dayKeys),
    quarter: r.quarter,
    reason: opts.withReason ? r.reason : null,
    status: r.status,
    overQuota: r.overQuota,
    source: r.source,
    approverId: r.approverId,
    decidedById: r.decidedById,
    onBehalfOfId: r.onBehalfOfId,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    decisionNote: opts.withReason ? r.decisionNote : null,
    cancelledAt: r.cancelledAt?.toISOString() ?? null,
    cancelledById: r.cancelledById ?? null,
    cancelReason: opts.withReason ? (r.cancelReason ?? null) : null,
    createdAt: r.createdAt.toISOString()
  };
}

export type PublicWfh = ReturnType<typeof publicWfh>;

/* ------------------------------------------------------------------ *
 * Facts
 * ------------------------------------------------------------------ */

async function lockPerson(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${userId} FOR UPDATE`;
}

/** Approved and pending WFH days in one quarter, plus every day already taken by WFH. */
async function quarterFacts(db: Prisma.TransactionClient | typeof prisma, userId: string, quarter: string) {
  const rows = await db.workFromHomeRequest.findMany({
    where: { userId, quarter, status: { in: ["PENDING", "APPROVED"] } },
    select: { days: true, status: true, dayKeys: true }
  });
  let approved = 0;
  let pending = 0;
  const taken = new Set<string>();
  for (const r of rows) {
    if (r.status === "APPROVED") approved += r.days;
    else pending += r.days;
    for (const d of dayKeysOf(r.dayKeys)) taken.add(d);
  }
  return { approved, pending, taken };
}

/** FULL days of pending or approved leave in a range (a half day of leave still allows WFH). */
async function fullLeaveDays(db: Prisma.TransactionClient | typeof prisma, userId: string, from: string, to: string): Promise<Set<string>> {
  const rows = await db.leaveRequest.findMany({
    where: { userId, status: { in: ["PENDING", "APPROVED"] }, startDate: { lte: dayStart(to) }, endDate: { gte: dayStart(from) } },
    select: { startDate: true, endDate: true, startHalf: true, endHalf: true }
  });
  const out = new Set<string>();
  for (const r of rows) {
    for (const [d, half] of dayPortions({ startDate: toKey(r.startDate), endDate: toKey(r.endDate), startHalf: r.startHalf, endHalf: r.endHalf })) {
      if (half === "FULL" && d >= from && d <= to) out.add(d);
    }
  }
  return out;
}

async function personFacts(userId: string) {
  const person = await prisma.user.findFirst({
    where: { id: userId, ...NOT_DEACTIVATED },
    select: { id: true, name: true, timezone: true, managerId: true, holidayCalendarId: true, workMode: true, accountType: true }
  });
  if (!person) throw new AppError(404, "User not found");
  return person;
}

async function workingDaysFor(person: { id: string; holidayCalendarId: string | null }, from: string, to: string): Promise<string[]> {
  const [planning, holidayOf, rosterWorks] = await Promise.all([getPlanningSettings(), loadHolidays([person.holidayCalendarId], from, to), rosterWorksInRange([person.id], from, to)]);
  return wfhWorkingDays(from, to, { workingDays: planning.workingDays, worksOn: (d) => rosterWorks(person.id, d), isHoliday: (d) => Boolean(holidayOf(person.holidayCalendarId, d, person.id)) });
}

/* ------------------------------------------------------------------ *
 * Me
 * ------------------------------------------------------------------ */

/** The person's WFH summary for the quarter containing `asOf` (default today), and their requests this year. */
export async function getMyWfh(userId: string, now: Date = new Date()) {
  await assertWfhOn();
  const settings = await getAttendanceSettings();
  const person = await personFacts(userId);
  const today = todayKeyFor(now, person.timezone, serverTimezone);
  const quarter = quarterOf(today);
  const modes = wfhModes(settings.wfhWorkModes);
  const eligible = isEmployee(person) && wfhEligible(person.workMode as WorkModeValue | null, modes);
  const quota = Number(settings.wfhDaysPerQuarter ?? 6);
  const facts = await quarterFacts(prisma, userId, quarter);
  const rows = await prisma.workFromHomeRequest.findMany({
    where: { userId, startDate: { gte: dayStart(`${today.slice(0, 4)}-01-01`) } },
    orderBy: { startDate: "desc" },
    take: 200
  });
  return {
    eligible,
    workMode: person.workMode ?? null,
    eligibleModes: modes,
    quarter,
    quarterFrom: quarterBounds(quarter).from,
    quarterTo: quarterBounds(quarter).to,
    quota,
    approved: facts.approved,
    pending: facts.pending,
    remaining: remainingDays({ quota, approved: facts.approved, pending: facts.pending }),
    requiresApproval: settings.wfhRequiresApproval !== false,
    overQuotaRule: settings.wfhOverQuotaRule ?? "BLOCK",
    requests: rows.map((r) => publicWfh(r, { withReason: true }))
  };
}

async function approverRecipients(request: { userId: string; approverId: string | null }, fallback: Fallback) {
  if (request.approverId) {
    const manager = await prisma.user.findFirst({ where: { id: request.approverId, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true } });
    if (manager) return [manager, ...(await delegatesOf(manager.id)).filter((d) => d.id !== request.userId && d.id !== manager.id)];
  }
  const roles = approverPoolRoles(fallback);
  return prisma.user.findMany({
    where: { ...holderWhere(roles), id: { not: request.userId } },
    select: { id: true, name: true },
    take: 25
  });
}

function rangeSummary(startDate: string, endDate: string, days: number): string {
  const span = startDate === endDate ? startDate : `${startDate} to ${endDate}`;
  return `${span} · ${days} working day(s)`;
}

export interface WfhInput {
  userId: string;
  startDate: string;
  endDate: string;
  reason?: string | null;
  now?: Date;
}

/** Why the span cannot be asked for, or null. Pure apart from `today`. */
export function wfhSpanProblem(startDate: string, endDate: string, today: string): string | null {
  if (endDate < startDate) return "The end date is before the start date.";
  if (startDate < addDaysKey(today, -WFH_MAX_BACK_DAYS)) return `Work from home can be recorded at most ${WFH_MAX_BACK_DAYS} days back.`;
  if (endDate > addDaysKey(today, WFH_MAX_AHEAD_DAYS)) return `Work from home can be asked for at most ${WFH_MAX_AHEAD_DAYS} days ahead.`;
  if (quartersIn(startDate, endDate).length > 1) return "A request cannot cross into the next quarter. Split it at the quarter end.";
  return null;
}

export async function requestWfh(input: WfhInput) {
  await assertWfhOn();
  const now = input.now ?? new Date();
  const settings = await getAttendanceSettings();
  const person = await personFacts(input.userId);
  assertEmployee(person);
  if (!wfhEligible(person.workMode as WorkModeValue | null, wfhModes(settings.wfhWorkModes))) {
    throw new AppError(422, "Work from home is for office-based people. Your work mode does not include a work-from-home allowance.", { code: "WFH_NOT_ELIGIBLE" });
  }
  const today = todayKeyFor(now, person.timezone, serverTimezone);
  const spanProblem = wfhSpanProblem(input.startDate, input.endDate, today);
  if (spanProblem) throw new AppError(422, spanProblem, { code: "WFH_OUT_OF_RANGE" });
  const dayKeys = await workingDaysFor(person, input.startDate, input.endDate);
  if (dayKeys.length === 0) throw new AppError(422, "Those dates are all weekends or holidays: there is no working day to work from home.", { code: "WFH_NO_WORKING_DAYS" });
  const quarter = quarterOf(input.startDate);
  const quota = Number(settings.wfhDaysPerQuarter ?? 6);
  const autoApprove = settings.wfhRequiresApproval === false;
  const manager = person.managerId ? await prisma.user.findFirst({ where: { id: person.managerId, ...NOT_DEACTIVATED }, select: { id: true } }) : null;

  const approverId = await approverForNew(person.id, manager?.id, "leave.wfh", settings.leaveApprovalFallback ?? "ADMINS");
  const created = await prisma.$transaction(async (tx) => {
    await lockPerson(tx, person.id);
    const facts = await quarterFacts(tx, person.id, quarter);
    const already = sharedDays(dayKeys, facts.taken);
    if (already.length) throw new AppError(409, `You already asked to work from home on ${already.join(", ")}.`, { code: "WFH_OVERLAP" });
    const onLeave = sharedDays(dayKeys, await fullLeaveDays(tx, person.id, input.startDate, input.endDate));
    if (onLeave.length) throw new AppError(409, `You are on leave on ${onLeave.join(", ")}. Cancel the leave first, or leave those days out.`, { code: "WFH_ON_LEAVE" });
    const verdict = quotaVerdict({ quota, approved: facts.approved, pending: facts.pending }, dayKeys.length, settings.wfhOverQuotaRule ?? "BLOCK", quarter);
    if (!verdict.ok) throw new AppError(422, verdict.message, { code: "WFH_QUOTA_EXCEEDED", details: { quota, approved: facts.approved, pending: facts.pending } });
    return tx.workFromHomeRequest.create({
      data: {
        userId: person.id,
        startDate: dayStart(input.startDate),
        endDate: dayStart(input.endDate),
        days: dayKeys.length,
        dayKeys,
        quarter,
        reason: input.reason?.trim() || null,
        status: autoApprove ? "APPROVED" : "PENDING",
        overQuota: verdict.overQuota,
        approverId,
        decidedAt: autoApprove ? now : null,
        decisionNote: autoApprove ? "Approved automatically: this workspace does not ask for approval." : null
      },
      include: { user: USER_SELECT }
    });
  });

  await audit(person.id, "attendance.wfh_requested", "WorkFromHomeRequest", created.id, {
    startDate: input.startDate,
    endDate: input.endDate,
    days: created.days,
    overQuota: created.overQuota,
    autoApproved: autoApprove
  });
  if (!autoApprove) {
    const fallback: Fallback = settings.leaveApprovalFallback ?? "ADMINS";
    const summary = rangeSummary(input.startDate, input.endDate, created.days) + (created.overQuota ? " · over the quarter's allowance" : "");
    for (const r of await approverRecipients(created, fallback)) {
      await dispatchNotification({
        userId: r.id,
        category: "leave.requested",
        title: `${person.name} asked to work from home`,
        body: summary,
        link: "/app/attendance/team?view=approvals",
        email: requestedEmail({ approverName: r.name, employeeName: person.name, kind: "work-from-home request", summary }),
        metadata: { wfhRequestId: created.id }
      });
    }
  }
  return publicWfh(created, { withReason: true });
}

export async function cancelMyWfh(userId: string, id: string, now: Date = new Date()) {
  await assertWfhOn();
  const row = await prisma.workFromHomeRequest.findFirst({ where: { id, userId } });
  if (!row) throw new AppError(404, "Work-from-home request not found");
  const person = await personFacts(userId);
  const today = todayKeyFor(now, person.timezone, serverTimezone);
  const cancellable = row.status === "PENDING" || (row.status === "APPROVED" && toKey(row.startDate) > today);
  if (!cancellable) throw new AppError(409, "Only a pending request, or an approved one that has not started, can be cancelled.", { code: "WFH_NOT_CANCELLABLE" });
  const claimed = await prisma.workFromHomeRequest.updateMany({ where: { id, userId, status: row.status }, data: { status: "CANCELLED", cancelledAt: now, cancelledById: userId } });
  if (claimed.count !== 1) throw new AppError(409, "This request changed while you were cancelling it. Refresh and try again.");
  await audit(userId, "attendance.wfh_cancelled", "WorkFromHomeRequest", id, { was: row.status });
  return publicWfh({ ...row, status: "CANCELLED", cancelledAt: now, cancelledById: userId }, { withReason: true });
}

/* ------------------------------------------------------------------ *
 * Approver
 * ------------------------------------------------------------------ */

async function isActiveApprover(id: string | null): Promise<boolean> {
  if (!id) return false;
  return Boolean(await prisma.user.findFirst({ where: { id, ...NOT_DEACTIVATED }, select: { id: true } }));
}

export async function listWfhInbox(actor: { id: string; role: string }, now: Date = new Date()) {
  await assertWfhOn();
  const settings = await getAttendanceSettings();
  const fallback: Fallback = settings.leaveApprovalFallback ?? "ADMINS";
  const rows = await prisma.workFromHomeRequest.findMany({
    where: { status: "PENDING", ...queueOwnerWhere(actor) },
    orderBy: { startDate: "asc" },
    // Organisation-wide pending rows, filtered below by decision right: generous, so a manager's own
    // reports are not crowded out by other teams' requests.
    take: 2000,
    include: { user: USER_SELECT }
  });
  const approverIds = [...new Set(rows.map((r) => r.approverId).filter((x): x is string => Boolean(x)))];
  const active = approverIds.length ? await prisma.user.findMany({ where: { id: { in: approverIds }, ...NOT_DEACTIVATED }, select: { id: true } }) : [];
  const activeIds = new Set(active.map((u) => u.id));
  const quota = Number(settings.wfhDaysPerQuarter ?? 6);
  const out = [];
  for (const r of rows) {
    const right = await resolveDecisionRight(actor, r, Boolean(r.approverId && activeIds.has(r.approverId)), fallback, "leave.wfh", now);
    if (!waitsOnActor(right)) continue;
    const facts = await quarterFacts(prisma, r.userId, r.quarter);
    out.push({ ...publicWfh(r, { withReason: true }), ...queueRight(right), quarterUsed: facts.approved, quota });
  }
  return { total: out.length, items: out };
}

export async function decideWfh(input: { actor: { id: string; role: string; name?: string | null }; requestId: string; decision: "APPROVE" | "REJECT"; note?: string | null; now?: Date }) {
  await assertWfhOn();
  const now = input.now ?? new Date();
  const settings = await getAttendanceSettings();
  const fallback: Fallback = settings.leaveApprovalFallback ?? "ADMINS";
  const request = await prisma.workFromHomeRequest.findUnique({ where: { id: input.requestId } });
  // Same 403 for "no such request" and "not yours": the id is not a probe.
  if (!request) throw new AppError(403, OUT_OF_SCOPE);
  const right = await resolveDecisionRight(input.actor, request, await isActiveApprover(request.approverId), fallback, "leave.wfh", now);
  if (!right) throw new AppError(403, OUT_OF_SCOPE);
  if (request.status !== "PENDING") throw new AppError(409, `This request is already ${request.status.toLowerCase()}.`, { code: "WFH_ALREADY_DECIDED" });
  const approve = input.decision === "APPROVE";
  const claimed = await prisma.workFromHomeRequest.updateMany({
    where: { id: request.id, status: "PENDING" },
    data: {
      status: approve ? "APPROVED" : "REJECTED",
      decidedById: input.actor.id,
      onBehalfOfId: right.onBehalfOfId,
      decidedAt: now,
      decisionNote: input.note?.trim() || null,
      overriddenBySuperAdmin: right.right === "OVERRIDE"
    }
  });
  if (claimed.count !== 1) throw new AppError(409, "This request has just been decided by someone else.", { code: "WFH_ALREADY_DECIDED" });

  await audit(input.actor.id, approve ? "attendance.wfh_approved" : "attendance.wfh_rejected", "WorkFromHomeRequest", request.id, {
    startDate: toKey(request.startDate),
    endDate: toKey(request.endDate),
    overriddenBySuperAdmin: right.right === "OVERRIDE",
    ...(right.onBehalfOfId ? { onBehalfOf: right.onBehalfOfId } : {})
  });
  if (right.own) {
    await recordOwnDecision(input.actor, { action: "attendance.wfh_self_decided", entity: "WorkFromHomeRequest", entityId: request.id, decision: approve ? "APPROVED" : "REJECTED", what: "work-from-home request" });
  }
  const summary = rangeSummary(toKey(request.startDate), toKey(request.endDate), request.days);
  await dispatchNotification({
    userId: request.userId,
    category: "leave.decided",
    title: `Your work-from-home request was ${approve ? "approved" : "rejected"}`,
    body: approve ? summary : (input.note?.trim() ?? ""),
    link: "/app/attendance/leave/wfh",
    email: await decisionEmail(request.userId, input.actor, { kind: "work-from-home request", approve, summary, note: input.note ?? null }),
    metadata: { wfhRequestId: request.id }
  });
  const decided = await prisma.workFromHomeRequest.findUniqueOrThrow({ where: { id: request.id }, include: { user: USER_SELECT } });
  return publicWfh(decided, { withReason: true });
}

/** An admin withdraws a WFH that should not stand (recorded in error, policy breach). Reason required. */
export async function adminCancelWfh(actor: { id: string; role: string }, id: string, reason: string, now: Date = new Date()) {
  await assertWfhOn();
  if (actor.role !== "SUPER_ADMIN" && actor.role !== "ADMIN") throw new AppError(403, "Only an administrator can cancel someone else's work from home.");
  const row = await prisma.workFromHomeRequest.findUnique({ where: { id } });
  if (!row) throw new AppError(404, "Work-from-home request not found");
  if (row.status !== "PENDING" && row.status !== "APPROVED") throw new AppError(409, `This request is already ${row.status.toLowerCase()}.`);
  const claimed = await prisma.workFromHomeRequest.updateMany({
    where: { id, status: row.status },
    data: { status: "CANCELLED", cancelledAt: now, cancelledById: actor.id, cancelReason: reason.trim() }
  });
  if (claimed.count !== 1) throw new AppError(409, "This request changed while you were cancelling it. Refresh and try again.");
  await audit(actor.id, "attendance.wfh_admin_cancelled", "WorkFromHomeRequest", id, { was: row.status, userId: row.userId });
  const person = await prisma.user.findUnique({ where: { id: row.userId }, select: { name: true } });
  const subject = "Your work-from-home day(s) were cancelled";
  const message = `An administrator cancelled your work from home on ${rangeSummary(toKey(row.startDate), toKey(row.endDate), row.days)}. Reason: ${reason.trim()}`;
  const name = person?.name ?? "there";
  await dispatchNotification({
    userId: row.userId,
    category: "leave.decided",
    title: "Your work-from-home day(s) were cancelled by an administrator",
    body: `${rangeSummary(toKey(row.startDate), toKey(row.endDate), row.days)} · ${reason.trim()}`,
    link: "/app/attendance/leave/wfh",
    metadata: { wfhRequestId: id },
    // The person's own days and the admin's reason: theirs to read (not the request's own reason).
    email: { templateKey: "hr.wfh_cancelled", vars: { name, subject, message }, fallback: { subject, html: templates.hrNotice({ name, subject, message }) } }
  });
  return { id, status: "CANCELLED" as const };
}

/* ------------------------------------------------------------------ *
 * Team view: which days people work from home (status only, no reason)
 * ------------------------------------------------------------------ */

export async function listTeamWfh(actor: { id: string; role: string }, from: string, to: string) {
  if (!(await isWfhOn())) return { enabled: false, items: [] as Array<{ userId: string; date: string; status: string }> };
  const scope = assertTeamScope(actor.role);
  const people = await prisma.user.findMany({ where: peopleWhere(scope, actor.id), select: { id: true } });
  const ids = people.map((p) => p.id);
  const rows = ids.length
    ? await prisma.workFromHomeRequest.findMany({
        where: { userId: { in: ids }, status: { in: ["PENDING", "APPROVED"] }, startDate: { lte: dayStart(to) }, endDate: { gte: dayStart(from) } },
        select: { userId: true, status: true, dayKeys: true },
        take: 5000
      })
    : [];
  const items: Array<{ userId: string; date: string; status: string }> = [];
  for (const r of rows) for (const d of dayKeysOf(r.dayKeys)) if (d >= from && d <= to) items.push({ userId: r.userId, date: d, status: r.status });
  return { enabled: true, items };
}

/**
 * Admin: the individual open requests (PENDING or APPROVED) in one quarter, optionally for one person,
 * so an administrator can cancel one (adminCancelWfh). Admins may decide any request, so the reason is
 * included, exactly as in the inbox. Capped: a quarter of one workspace, not a history export.
 */
export async function listWfhRequests(actor: { id: string; role: string }, quarter: string, userId?: string) {
  await assertWfhOn();
  if (actor.role !== "SUPER_ADMIN" && actor.role !== "ADMIN") throw new AppError(403, "Only administrators can list work-from-home requests.");
  const rows = await prisma.workFromHomeRequest.findMany({
    where: { quarter, status: { in: ["PENDING", "APPROVED"] }, ...(userId ? { userId } : {}), user: COUNTED_PEOPLE },
    include: { user: USER_SELECT },
    orderBy: [{ startDate: "asc" }, { createdAt: "asc" }],
    take: 2000
  });
  return { quarter, items: rows.map((r) => publicWfh(r, { withReason: true })) };
}

/** Admin report: every in-scope person's WFH use for one quarter (Organisation → Work from home). */
export async function wfhQuarterReport(quarter: string) {
  await assertWfhOn();
  const settings = await getAttendanceSettings();
  const modes = wfhModes(settings.wfhWorkModes);
  const quota = Number(settings.wfhDaysPerQuarter ?? 6);
  const [people, rows] = await Promise.all([
    prisma.user.findMany({ where: COUNTED_PEOPLE, select: { id: true, name: true, email: true, employeeCode: true, workMode: true, department: true }, orderBy: { name: "asc" } }),
    prisma.workFromHomeRequest.findMany({ where: { quarter, status: { in: ["PENDING", "APPROVED"] } }, select: { userId: true, status: true, days: true, overQuota: true } })
  ]);
  const byUser = new Map<string, { approved: number; pending: number; flagged: number }>();
  for (const r of rows) {
    const f = byUser.get(r.userId) ?? { approved: 0, pending: 0, flagged: 0 };
    if (r.status === "APPROVED") f.approved += r.days;
    else f.pending += r.days;
    if (r.overQuota) f.flagged++;
    byUser.set(r.userId, f);
  }
  return {
    quarter,
    quota,
    eligibleModes: modes,
    people: people.map((p) => {
      const f = byUser.get(p.id) ?? { approved: 0, pending: 0, flagged: 0 };
      const eligible = wfhEligible(p.workMode as WorkModeValue | null, modes);
      return {
        userId: p.id,
        name: p.name,
        email: p.email,
        employeeCode: p.employeeCode,
        department: p.department,
        workMode: p.workMode,
        eligible,
        approved: f.approved,
        pending: f.pending,
        remaining: eligible ? quota - f.approved - f.pending : null,
        overQuota: eligible && f.approved + f.pending > quota
      };
    })
  };
}

/* ------------------------------------------------------------------ *
 * Import (data-transfer.service.ts)
 * ------------------------------------------------------------------ */

export type ImportedWfhOutcome = "CREATED" | "DUPLICATE" | "NOT_WORKING_DAY";

/**
 * Record one historical WFH day as APPROVED. Idempotent on `IMPORT:<user>:<date>`; an existing WEB
 * request covering the day also counts as a duplicate. Over quota is flagged, never refused.
 */
export async function recordImportedWfh(input: { userId: string; date: string; note?: string | null; actorId: string; dryRun: boolean }): Promise<{ outcome: ImportedWfhOutcome; overQuota: boolean }> {
  const person = await personFacts(input.userId);
  assertEmployee(person);
  const days = await workingDaysFor(person, input.date, input.date);
  if (days.length === 0) return { outcome: "NOT_WORKING_DAY", overQuota: false };
  const settings = await getAttendanceSettings();
  const quota = Number(settings.wfhDaysPerQuarter ?? 6);
  const quarter = quarterOf(input.date);
  const dedupeKey = `IMPORT:${person.id}:${input.date}`;
  const run = async (tx: Prisma.TransactionClient) => {
    await lockPerson(tx, person.id);
    const facts = await quarterFacts(tx, person.id, quarter);
    if (facts.taken.has(input.date)) return { outcome: "DUPLICATE" as const, overQuota: false };
    const overQuota = facts.approved + facts.pending + 1 > quota;
    if (input.dryRun) return { outcome: "CREATED" as const, overQuota };
    await tx.workFromHomeRequest.create({
      data: {
        userId: person.id,
        startDate: dayStart(input.date),
        endDate: dayStart(input.date),
        days: 1,
        dayKeys: [input.date],
        quarter,
        reason: input.note?.trim() || null,
        status: "APPROVED",
        overQuota,
        source: "IMPORT",
        dedupeKey,
        decidedById: input.actorId,
        decidedAt: new Date(),
        decisionNote: "Imported"
      }
    });
    return { outcome: "CREATED" as const, overQuota };
  };
  try {
    return await prisma.$transaction(run);
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "P2002") return { outcome: "DUPLICATE", overQuota: false };
    throw error;
  }
}
