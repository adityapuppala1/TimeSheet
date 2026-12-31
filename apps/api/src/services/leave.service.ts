/**
 * V17 Phase B — leave: types, balances, requests, approval.
 *
 * THE GATE: GlobalAttendanceSettings.leaveEnabled AND PlanTierLimit.leaveManagementEnabled, the same
 * toggle-AND-entitlement rule as attendance (isLeaveOn / assertLeaveOn). Independent of the
 * attendance toggle: a workspace may run leave without punch-in.
 *
 * WHO DECIDES (decisionRight — pure, and the ONLY place the rule lives):
 *   - the person's manager (User.managerId, captured as LeaveRequest.approverId when the request is
 *     made) — while that manager is still an active account;
 *   - otherwise the admin pool: any ADMIN or SUPER_ADMIN, or SUPER_ADMIN only, per
 *     GlobalAttendanceSettings.leaveApprovalFallback;
 *   - a SUPER_ADMIN may decide ANY request. When it was not theirs to decide, the request is marked
 *     overriddenBySuperAdmin and the audit row says so;
 *   - nobody decides their own request, whichever role they switched into: the check is on the
 *     person. One exception (resolveDecisionRight): a super admin with nobody else to ask, because no
 *     other active account could decide it. That is an override, flagged.
 * The inbox lists exactly what decisionRight allows; a decision on anything else — including an id
 * that does not exist — is the SAME 403, so ids cannot be probed (IDOR).
 *
 * CONCURRENCY — why a double click can never debit twice:
 *   1. The decision is a CONDITIONAL update: `updateMany where { id, status: PENDING }`. Only one of
 *      two racing approvals sees count = 1; the other gets 409 and writes nothing.
 *   2. The debit is written in the SAME transaction with idempotencyKey `DEBIT:<requestId>`, which is
 *      UNIQUE in the database. Even if (1) were removed, the second insert fails and its transaction
 *      rolls back (tests/unit/leave-service.test.ts falsifies this guard on purpose).
 *   3. Writes that read a balance (apply, approve, cancel) first take a row lock on the person
 *      (SELECT … FOR UPDATE on User), so two different requests for the same person are judged one
 *      after the other, never both against the same stale sum.
 *
 * THE BALANCE is never stored: it is the sum of LeaveBalanceLedger rows (see schema.prisma). Days
 * are computed here from the dates (leave-calc.ts#countLeaveDays) and never accepted from a client.
 */
import type { RoleName } from "@timesheet/shared";
import { ownCancelRule, punchDaysForRequests } from "./attendance-leave-guards.service.js";
import { Prisma, type AttendanceSourceKind, type LeaveRequest, type LeaveRequestStatus, type LeaveType } from "@prisma/client";
import { scopeColumns } from "../utils/scope-columns.js";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { getAttendanceSettings, isoDate } from "./attendance-settings.service.js";
import { todayKeyFor } from "./attendance-day-status.js";
import { rosterWorksInRange } from "./attendance-shift.service.js";
import { assertTeamScope, loadHolidays, peopleWhere } from "./attendance-team.service.js";
import { recordOwnDecision, tellRoleHolders } from "./admin-notices.js";
import { audit } from "./audit.service.js";
import { holderWhere } from "./hr-recipients.js";
import { approverWithModule, assertInPlan } from "./module-access.service.js";
import { emitDomainEvent } from "./domain-events.js";
import { dispatchNotification } from "./notify.service.js";
import { templates } from "./mail-templates.js";
import { getPlanningSettings } from "./planning.service.js";
import { isPlanningCapabilityAllowed } from "./plan-limits.service.js";
import { NOT_DEACTIVATED, assertEmployee, isEmployee } from "./people-visibility.service.js";
import { carryChange, isYearSettled, settleLateMovement, settlementFacts } from "./leave-settlement.service.js";
import { leaveLedgerLabel } from "./leave-ledger-label.js";
import { runInBackground } from "../utils/run-in-background.js";
import { delegatesOf, delegatorsFor } from "./approval-delegation.service.js";
import { parseReason, REVOKE_REASON_MAX, REVOKE_REASON_MIN } from "./revoke-reason.js";
import { assertRangeOpen } from "./payroll-month-guard.service.js";
import { coverageForRequests } from "./leave-coverage.service.js";
import {
  accruedThrough,
  accrualJoinKey,
  type AccrualJoinFacts,
  ledgerFactsOf,
  type TypeBalanceFacts,
  addDaysKey,
  countLeaveDays,
  excludedDays,
  findClash,
  noticeVerdict,
  noticeWorkingDays,
  purposeList,
  sandwichedDays,
  EMPLOYMENT_TYPES,
  GENDERS,
  inPolicyScope,
  scopeList,
  leaveYearBounds,
  halfLabel,
  leaveYearOf,
  rangeLabel,
  spanErrors,
  type LeaveHalf
} from "./leave-calc.js";
import { countedDaysOf } from "./leave-counted-days.js";

/* ------------------------------------------------------------------ *
 * Gate
 * ------------------------------------------------------------------ */

export async function isLeaveOn(): Promise<boolean> {
  const settings = await getAttendanceSettings();
  if (!settings?.leaveEnabled) return false;
  return isPlanningCapabilityAllowed(requireTenantContext().orgId, "leaveManagementEnabled");
}

export async function assertLeaveOn(): Promise<void> {
  const settings = await getAttendanceSettings();
  if (!settings?.leaveEnabled) {
    throw new AppError(403, "Leave is off for this workspace. A super admin can enable it in Workspace Settings → Attendance & Leave.");
  }
  if (!(await isPlanningCapabilityAllowed(requireTenantContext().orgId, "leaveManagementEnabled"))) {
    throw new AppError(403, "Leave management is not included in this plan. Upgrade to Enterprise to use it.");
  }
}

/** Integrations (public API, HRMS webhook) additionally need the attendance-integrations entitlement. */
export async function assertLeaveIntegrationAllowed(): Promise<void> {
  await assertLeaveOn();
  if (!(await isPlanningCapabilityAllowed(requireTenantContext().orgId, "attendanceIntegrationsEnabled"))) {
    throw new AppError(403, "Attendance integrations are not included in this plan. Upgrade to Enterprise to use them.");
  }
  await assertInPlan("attendance.integrations");
  await assertInPlan("leave.requests");
}

/* ------------------------------------------------------------------ *
 * Validation shapes (no z.coerce: validate() discards its parse)
 * ------------------------------------------------------------------ */

const half = z.enum(["FULL", "FIRST_HALF", "SECOND_HALF"]);

export const leaveTypeBody = z
  .object({
    code: z.string().trim().regex(/^[A-Z][A-Z0-9_]{0,19}$/, "Upper-case letters, digits and underscores (max 20)"),
    name: z.string().trim().min(1).max(80),
    colour: z.string().trim().regex(/^[a-z][a-z0-9-]{0,31}$/, "A colour token name such as primary or warning"),
    annualQuota: z.number().min(0).max(366),
    accrual: z.enum(["YEARLY_UPFRONT", "MONTHLY_PRORATA"]),
    carryForwardMax: z.number().min(0).max(366),
    allowHalfDay: z.boolean(),
    isPaid: z.boolean(),
    requiresApproval: z.boolean(),
    requiresDocumentAfterDays: z.number().int().min(0).max(366).nullable(),
    allowNegative: z.boolean(),
    enabled: z.boolean(),
    sortOrder: z.number().int().min(0).max(10000),
    // 7.0.0 policy scope: empty / null = everyone on that axis.
    scopeEmploymentTypes: z.array(z.enum(EMPLOYMENT_TYPES)).max(4).nullable().optional(),
    scopeSiteIds: z.array(z.string().min(1).max(64)).max(200).nullable().optional(),
    // 7.6: genders the type applies to (maternity: FEMALE, paternity: MALE). Empty / null = everyone.
    scopeGenders: z.array(z.enum(GENDERS)).max(3).nullable().optional(),
    // 7.0.0: count weekends and holidays enclosed by leave days of one request. Off by default.
    sandwichRule: z.boolean().optional(),
    // 7.x absence insights: this type counts toward the absence score and pattern. Off by default.
    countsTowardAbsenceScore: z.boolean().optional(),
    // 7.6 HR policies: calendar-day counting (maternity), the notice rule, purposes and exit encashment.
    countCalendarDays: z.boolean().optional(),
    minNoticeWorkingDays: z.number().int().min(1).max(60).nullable().optional(),
    shortNoticeRule: z.enum(["WARN", "BLOCK"]).optional(),
    purposes: z
      .array(z.object({ label: z.string().trim().min(1).max(80), unplanned: z.boolean() }).strict())
      .max(20)
      .refine((list) => new Set(list.map((p) => p.label.toLowerCase())).size === list.length, "Each purpose needs a different name.")
      .nullable()
      .optional(),
    encashableOnExit: z.boolean().optional(),
    // 7.6: granted per event (maternity, bereavement): never reported as lapsing or as a liability.
    grantedPerEvent: z.boolean().optional()
  })
  .strict();

/** True when this leave type body switches on a 7.6 HR rule (needs the hrPoliciesEnabled plan capability). */
export function turnsOnTypeHrRule(body: { countCalendarDays?: boolean; minNoticeWorkingDays?: number | null; purposes?: unknown[] | null; encashableOnExit?: boolean }): boolean {
  return body.countCalendarDays === true || (body.minNoticeWorkingDays ?? null) !== null || Boolean(body.purposes?.length) || body.encashableOnExit === true;
}

/**
 * 7.6: a stored type's HR rules (calendar days, notice, purposes) count only while the plan includes HR
 * policies. After a downgrade or a featureOverrides restriction they lie dormant: kept, so an upgrade
 * brings them back, but nobody is refused or charged by a rule their plan no longer has.
 */
export async function withLiveHrRules<T extends { countCalendarDays: boolean | null; minNoticeWorkingDays: number | null; purposes: unknown }>(type: T): Promise<T> {
  const hasRule = Boolean(type.countCalendarDays) || type.minNoticeWorkingDays != null || purposeList(type.purposes).length > 0;
  if (!hasRule || (await isPlanningCapabilityAllowed(requireTenantContext().orgId, "hrPoliciesEnabled"))) return type;
  return { ...type, countCalendarDays: false, minNoticeWorkingDays: null, purposes: null };
}

/** Refuses an HR rule on a leave type when the plan lacks HR policies. Switching one off is always allowed. */
export async function assertTypeHrRuleAllowed(body: Parameters<typeof turnsOnTypeHrRule>[0]): Promise<void> {
  if (!turnsOnTypeHrRule(body)) return;
  if (!(await isPlanningCapabilityAllowed(requireTenantContext().orgId, "hrPoliciesEnabled"))) {
    throw new AppError(403, "Notice rules, purposes, calendar-day counting and exit encashment are part of HR policies, which are not included in this plan.");
  }
}

/** A leave type body → columns: scope arrays and purposes as JSON, an empty list stored as NULL. */
/** undefined = leave the column alone; empty or null = everyone (DB NULL); else the distinct genders. */
function genderColumn(list: string[] | null | undefined) {
  if (list === undefined) return undefined;
  return list?.length ? [...new Set(list)] : Prisma.DbNull;
}

export function leaveTypeColumns<T extends z.infer<ReturnType<typeof leaveTypeBody.partial>>>(body: T) {
  // 7.6: the gender axis is leave-type-only, so it is handled here rather than in scopeColumns.
  const genders = genderColumn(body.scopeGenders);
  const columns = { ...scopeColumns(body), scopeGenders: genders };
  if (body.purposes === undefined) return { ...columns, purposes: undefined };
  return { ...columns, purposes: body.purposes?.length ? body.purposes : Prisma.DbNull };
}

export const leaveSettingsBody = z
  .object({
    leaveEnabled: z.boolean(),
    leaveYearStartMonth: z.number().int().min(1).max(12),
    trustExternalApprovals: z.boolean(),
    leaveApprovalFallback: z.enum(["ADMINS", "SUPER_ADMINS"]),
    // 7.x leave liability and lapse forecast (leave-liability.service.ts). Read-only; OFF by default.
    leaveLiabilityEnabled: z.boolean(),
    leaveLapseNoticeFirstDays: z.number().int().min(1).max(180),
    leaveLapseNoticeSecondDays: z.number().int().min(1).max(180).nullable()
  })
  .partial()
  .strict();

/** The lapse notice lead times, as they would be after a save, or why they make no sense together. */
export function lapseLeadProblem(s: { leaveLapseNoticeFirstDays?: number | null; leaveLapseNoticeSecondDays?: number | null }): string | null {
  const first = s.leaveLapseNoticeFirstDays ?? 60;
  const second = s.leaveLapseNoticeSecondDays;
  if (second != null && second >= first) return "The second lapse notice must come after the first: give it fewer days before the year end.";
  return null;
}

/** Strings only, so the same schema reads a JSON body and a multipart form (with a document). */
export const applyLeaveBody = z
  .object({
    leaveTypeId: z.string().trim().min(1).max(64).optional(),
    leaveTypeCode: z.string().trim().min(1).max(20).optional(),
    startDate: isoDate,
    endDate: isoDate,
    startHalf: half.optional(),
    endHalf: half.optional(),
    reason: z.string().trim().max(2000).optional(),
    /** 7.6: one of the type's purposes (LeaveType.purposes), by label. */
    purpose: z.string().trim().max(80).optional()
  })
  .strict()
  .refine((b) => Boolean(b.leaveTypeId) !== Boolean(b.leaveTypeCode), { message: "Send leaveTypeId or leaveTypeCode (one of them)." });

export const decisionBody = z
  .object({
    decision: z.enum(["APPROVE", "REJECT"]),
    note: z.string().trim().max(2000).optional()
  })
  .strict()
  // A rejection with no word of why is the one message people complain about.
  .refine((b) => b.decision === "APPROVE" || Boolean(b.note), { message: "Add a note explaining the rejection." });

export const bulkDecisionBody = z
  .object({
    ids: z.array(z.string().min(1).max(64)).min(1).max(50),
    decision: z.enum(["APPROVE", "REJECT"]),
    note: z.string().trim().max(2000).optional()
  })
  .strict()
  .refine((b) => b.decision === "APPROVE" || Boolean(b.note), { message: "Add a note explaining the rejection." });

export const adjustmentBody = z
  .object({
    userId: z.string().min(1).max(64),
    leaveTypeId: z.string().min(1).max(64),
    leaveYear: z.number().int().min(2000).max(2100).optional(),
    delta: z.number().min(-366).max(366).refine((n) => n !== 0, "A zero adjustment changes nothing."),
    reason: z.string().trim().min(1).max(255)
  })
  .strict();

/* ------------------------------------------------------------------ *
 * Limits
 * ------------------------------------------------------------------ */

/** How far back a request may start: a forgotten sick day last month, not last year. */
export const MAX_BACKDATE_DAYS = 60;
/** How far ahead a request may end. */
export const MAX_AHEAD_DAYS = 366;
/** Calendar days one request may span. Longer absences are several requests (or an HR process). */
export const MAX_SPAN_DAYS = 93;
/** 7.6: the span for a type that counts calendar days (maternity: 26 weeks = 182 days, plus slack). */
export const CALENDAR_SPAN_DAYS = 190;
const POOL_NOTIFY_CAP = 25;
const EXTERNAL_SOURCES = new Set<AttendanceSourceKind>(["API", "WEBHOOK", "CSV"]);

/* ------------------------------------------------------------------ *
 * Decision rights (pure)
 * ------------------------------------------------------------------ */

export type Fallback = "ADMINS" | "SUPER_ADMINS";
export type DecisionRight = "APPROVER" | "OVERRIDE";

export function inApproverPool(role: string, fallback: Fallback): boolean {
  if (role === "SUPER_ADMIN") return true;
  return fallback === "ADMINS" && role === "ADMIN";
}

/** The roles that decide a request whose approver is missing. */
export const approverPoolRoles = (fallback: Fallback): RoleName[] => (fallback === "ADMINS" ? ["SUPER_ADMIN", "ADMIN"] : ["SUPER_ADMIN"]);

/**
 * Is there another active person holding one of these roles (switched into it or not)? Asked only when a super admin acts
 * on something of their own: with anybody else to ask, they may not.
 */
export async function anotherActiveHolder(exceptId: string, roleNames: readonly RoleName[]): Promise<boolean> {
  const other = await prisma.user.findFirst({ where: { ...holderWhere(roleNames), id: { not: exceptId } }, select: { id: true } });
  return other !== null;
}

/**
 * The approver a new request names: the manager, or null for the pool when "Roles & access" took `module` from every role they hold.
 * With nobody else in the pool the manager stays named: the request then waits for them, and never falls to the person who asked.
 */
export async function approverForNew(personId: string, managerId: string | null | undefined, module: string, fallback: Fallback): Promise<string | null> {
  if (!managerId) return null;
  if ((await approverWithModule(managerId, module)) !== null) return managerId;
  return (await anotherActiveHolder(personId, approverPoolRoles(fallback))) ? null : managerId;
}

/** Somebody's manager is there and lost the module: "nobody else could decide" is then a choice, not a fact. */
async function managerLostModule(userId: string, module: string): Promise<boolean> {
  const person = await prisma.user.findUnique({ where: { id: userId }, select: { managerId: true } });
  if (!person?.managerId || (await approverWithModule(person.managerId, module)) !== null) return false;
  return isActiveAccount(person.managerId);
}

/** A super admin's own request: theirs to decide only while nobody else could (see WHO DECIDES in the header). Everybody who holds the
 *  right counts as somebody else, also without the module: taking it from them must not make anybody the judge of their own request. */
async function mayDecideOwn(actor: { id: string; role: string }, request: { approverId: string | null }, approverActive: boolean, fallback: Fallback, module: string): Promise<boolean> {
  if (actor.role !== "SUPER_ADMIN") return false;
  if (approverActive && request.approverId !== null && request.approverId !== actor.id) return false;
  if (await anotherActiveHolder(actor.id, approverPoolRoles(fallback))) return false;
  return !(await managerLostModule(actor.id, module));
}

/**
 * May `actor` decide `request`, and as what? `approverActive` = the captured approver is still an
 * active account (a manager who left must not strand their reports' requests). Pure.
 */
export function decisionRight(
  actor: { id: string; role: string },
  request: { userId: string; approverId: string | null },
  approverActive: boolean,
  fallback: Fallback
): DecisionRight | null {
  if (actor.id === request.userId) return null;
  const effective = request.approverId && approverActive ? request.approverId : null;
  if (effective === actor.id) return "APPROVER";
  if (effective === null && inApproverPool(actor.role, fallback)) return "APPROVER";
  if (actor.role === "SUPER_ADMIN") return "OVERRIDE";
  return null;
}

export interface ResolvedRight {
  right: DecisionRight;
  onBehalfOfId: string | null;
  /** Their own request, and nobody else could decide it (mayDecideOwn). */
  own?: true;
}

/** Whose rows a decision queue reads: everybody's but the actor's, unless they may be the only one who could decide their own. */
export const queueOwnerWhere = (actor: { id: string; role: string }) => (actor.role === "SUPER_ADMIN" ? {} : { userId: { not: actor.id } });

/** Is it waiting on them? A super admin's OVERRIDE of somebody else's queue is not. */
export const waitsOnActor = (right: ResolvedRight | null): right is ResolvedRight => right !== null && (right.right !== "OVERRIDE" || right.own === true);

/** What a queue row says about the actor's right to decide it. */
export const queueRight = (right: ResolvedRight) => ({ onBehalfOf: right.onBehalfOfId, ...(right.own ? { soleDecider: true as const } : {}) });

/**
 * decisionRight plus everything that needs I/O (today: approval delegation). The ONE async entry
 * point every decision path (leave, comp-off) uses. `onBehalfOfId` is set when the actor decides
 * as someone's delegate. `module`: the request's sub-module in "Roles & access".
 */
export async function resolveDecisionRight(
  actor: { id: string; role: string },
  request: { userId: string; approverId: string | null },
  approverActive: boolean,
  fallback: Fallback,
  module: string,
  now: Date = new Date()
): Promise<ResolvedRight | null> {
  if (actor.id === request.userId) return (await mayDecideOwn(actor, request, approverActive, fallback, module)) ? { right: "OVERRIDE", onBehalfOfId: null, own: true } : null;
  const right = decisionRight(actor, request, approverActive, fallback);
  if (right === "APPROVER") return { right, onBehalfOfId: null };
  // A delegate decides the captured approver's requests (never their own) — even a super admin's
  // OVERRIDE is better recorded as "on behalf of" when a delegation covers it.
  if (request.approverId && approverActive && (await delegatorsFor(actor.id, now)).has(request.approverId)) {
    return { right: "APPROVER", onBehalfOfId: request.approverId };
  }
  return right ? { right, onBehalfOfId: null } : null;
}

const OUT_OF_SCOPE = "You can only decide leave requests that are waiting on you.";

/* ------------------------------------------------------------------ *
 * Shapes returned to clients
 * ------------------------------------------------------------------ */

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const num = (d: Prisma.Decimal | number) => Number(d);

type RequestRow = LeaveRequest & {
  leaveType: Pick<LeaveType, "id" | "code" | "name" | "colour" | "isPaid">;
  user?: { id: string; name: string; email: string; avatarUrl?: string | null } | null;
};

export function publicLeaveType(t: LeaveType) {
  return {
    id: t.id,
    code: t.code,
    name: t.name,
    colour: t.colour,
    annualQuota: num(t.annualQuota),
    accrual: t.accrual,
    carryForwardMax: num(t.carryForwardMax),
    allowHalfDay: t.allowHalfDay,
    isPaid: t.isPaid,
    requiresApproval: t.requiresApproval,
    requiresDocumentAfterDays: t.requiresDocumentAfterDays,
    allowNegative: t.allowNegative,
    enabled: t.enabled,
    sortOrder: t.sortOrder,
    scopeEmploymentTypes: scopeList(t.scopeEmploymentTypes),
    scopeSiteIds: scopeList(t.scopeSiteIds),
    scopeGenders: scopeList(t.scopeGenders),
    sandwichRule: Boolean(t.sandwichRule),
    countsTowardAbsenceScore: Boolean(t.countsTowardAbsenceScore),
    countCalendarDays: Boolean(t.countCalendarDays),
    minNoticeWorkingDays: t.minNoticeWorkingDays ?? null,
    shortNoticeRule: t.shortNoticeRule ?? "WARN",
    purposes: purposeList(t.purposes),
    encashableOnExit: Boolean(t.encashableOnExit),
    grantedPerEvent: Boolean(t.grantedPerEvent)
  };
}

export function publicRequest(r: RequestRow) {
  return {
    id: r.id,
    user: r.user ? { id: r.user.id, name: r.user.name, email: r.user.email, avatarUrl: r.user.avatarUrl ?? null } : undefined,
    leaveType: { id: r.leaveType.id, code: r.leaveType.code, name: r.leaveType.name, colour: r.leaveType.colour, isPaid: r.leaveType.isPaid },
    startDate: toKey(r.startDate),
    endDate: toKey(r.endDate),
    startHalf: r.startHalf,
    endHalf: r.endHalf,
    days: num(r.days),
    leaveYear: r.leaveYear,
    reason: r.reason,
    /** 7.6: the purpose picked, and whether it was made with less than the type's notice. */
    purpose: r.purpose ?? null,
    shortNotice: Boolean(r.shortNotice),
    noticeWorkingDays: r.noticeWorkingDays ?? null,
    status: r.status,
    attachment: r.attachmentUrl ? { name: r.attachmentName, mimeType: r.attachmentMimeType, size: r.attachmentSize, url: r.attachmentUrl } : null,
    approverId: r.approverId,
    decidedById: r.decidedById,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    decisionNote: r.decisionNote,
    overriddenBySuperAdmin: r.overriddenBySuperAdmin,
    cancelledAt: r.cancelledAt?.toISOString() ?? null,
    /** Set when an administrator cancelled it (not the requester); the reason is private like `reason`. */
    cancelledById: r.cancelledById ?? null,
    cancelReason: r.cancelReason ?? null,
    source: r.source,
    externalRef: r.externalRef,
    createdAt: r.createdAt.toISOString()
  };
}

export type PublicLeaveRequest = ReturnType<typeof publicRequest>;

/** A request as someone OTHER than the requester and approver may see it: no reason, note or file. */
export function withoutPrivateText(r: PublicLeaveRequest): Omit<PublicLeaveRequest, "reason" | "decisionNote" | "attachment" | "cancelReason" | "purpose"> {
  const copy: Partial<PublicLeaveRequest> = { ...r };
  delete copy.reason;
  // 7.6: the purpose may be health information ("Sick"): the person and their approver only.
  delete copy.purpose;
  delete copy.decisionNote;
  delete copy.attachment;
  delete copy.cancelReason;
  return copy as Omit<PublicLeaveRequest, "reason" | "decisionNote" | "attachment" | "cancelReason" | "purpose">;
}

function autoNote(autoApprove: boolean, trusted: boolean): string | null {
  if (!autoApprove) return null;
  return trusted ? "Approved in the source system" : "Approved automatically (no approval needed)";
}

/** The webhook payload: facts an HRMS or payroll needs, never the free-text reason or note. */
function webhookPayload(r: RequestRow, person: { email: string; employeeCode?: string | null }) {
  return {
    id: r.id,
    employee: { email: person.email, employeeCode: person.employeeCode ?? null },
    leaveType: r.leaveType.code,
    startDate: toKey(r.startDate),
    endDate: toKey(r.endDate),
    startHalf: r.startHalf,
    endHalf: r.endHalf,
    days: num(r.days),
    status: r.status,
    source: r.source,
    externalRef: r.externalRef
  };
}

const REQUEST_INCLUDE = {
  leaveType: { select: { id: true, code: true, name: true, colour: true, isPaid: true } },
  user: { select: { id: true, name: true, email: true, avatarUrl: true } }
} as const;

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

/** The person facts a policy scope is judged on. */
const SCOPE_SELECT = { employmentType: true, siteId: true, gender: true } as const;

/**
 * Leave types. With `forUserId`, only the enabled types in that person's scope (7.0.0): a person
 * never sees a type they cannot apply for or accrue.
 */
export async function listLeaveTypes(includeDisabled: boolean, forUserId?: string) {
  const rows = await prisma.leaveType.findMany({
    where: includeDisabled ? {} : { enabled: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }]
  });
  if (!forUserId) return rows.map(publicLeaveType);
  const person = await prisma.user.findUnique({ where: { id: forUserId }, select: { accountType: true, ...SCOPE_SELECT } });
  if (!isEmployee(person ?? {})) return [];
  // The apply form must not ask for a purpose or warn about notice the plan no longer enforces.
  const live = await Promise.all(rows.filter((t) => inPolicyScope(t, person ?? {})).map(withLiveHrRules));
  return live.map(publicLeaveType);
}

const OUT_OF_SCOPE_TYPE = "That leave type does not apply to you.";

/** 7.0.0: 404 for no person, 422 LEAVE_TYPE_OUT_OF_SCOPE for a type outside their policy scope. */
function assertInScope<P extends { employmentType?: string | null; siteId?: string | null; gender?: string | null }>(type: LeaveType, person: P | null): asserts person is P {
  if (!person) throw new AppError(404, "User not found");
  if (!inPolicyScope(type, person)) throw new AppError(422, OUT_OF_SCOPE_TYPE, { code: "LEAVE_TYPE_OUT_OF_SCOPE" });
}

/* ------------------------------------------------------------------ *
 * Ledger helpers
 * ------------------------------------------------------------------ */

type Db = Prisma.TransactionClient | typeof prisma;

/** Serialises every balance-reading write for one person. Released at commit/rollback. Exported for
 *  the late-mark confirm/reverse (attendance-late-mark.service.ts), which writes this same ledger. */
export async function lockPerson(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${userId} FOR UPDATE`;
}

async function ledgerFacts(db: Db, userId: string, leaveYear: number, leaveTypeId?: string): Promise<Map<string, TypeBalanceFacts>> {
  const rows = await db.leaveBalanceLedger.groupBy({
    by: ["leaveTypeId", "kind"],
    where: { userId, leaveYear, ...(leaveTypeId ? { leaveTypeId } : {}) },
    _sum: { delta: true }
  });
  // The kind → figure mapping lives in leave-calc.ts#ledgerFactsOf, shared with the lapse forecast.
  return ledgerFactsOf(rows.map((r) => ({ leaveTypeId: r.leaveTypeId, kind: r.kind, sum: Number(r._sum.delta ?? 0) })));
}

async function pendingDays(db: Db, userId: string, leaveYear: number, leaveTypeId?: string, excludeId?: string): Promise<Map<string, number>> {
  const rows = await db.leaveRequest.groupBy({
    by: ["leaveTypeId"],
    where: { userId, leaveYear, status: "PENDING", ...(leaveTypeId ? { leaveTypeId } : {}), ...(excludeId ? { id: { not: excludeId } } : {}) },
    _sum: { days: true }
  });
  return new Map(rows.map((r) => [r.leaveTypeId, Number(r._sum.days ?? 0)]));
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Accrual due by `asOf`, counted from the joining date (leave-calc.ts#accrualJoinKey: joinDate, else
 *  createdAt; a year with accrual already posted keeps createdAt). `posted` = that year's ACCRUAL sum. */
function dueAccrual(type: Pick<LeaveType, "annualQuota" | "accrual">, leaveYear: number, startMonth: number, asOf: string, person: AccrualJoinFacts | null, posted: number): number {
  return accruedThrough({ annualQuota: num(type.annualQuota), accrual: type.accrual }, leaveYear, startMonth, asOf, accrualJoinKey(person, posted));
}

/* ------------------------------------------------------------------ *
 * Balances
 * ------------------------------------------------------------------ */

export interface BalanceRow {
  leaveType: ReturnType<typeof publicLeaveType>;
  /** Ledger sum plus accrual that is due today but not yet posted by the worker. */
  balance: number;
  accrued: number;
  carriedForward: number;
  used: number;
  adjusted: number;
  expired: number;
  pending: number;
  /** balance − pending: what can still be asked for today. */
  available: number;
  /** Projected at year end: everything still to accrue, minus pending. */
  projectedYearEnd: number;
  /** Of the projected year-end balance, how much will NOT carry forward. */
  expiringAtYearEnd: number;
}

export async function getBalances(userId: string, opts: { year?: number; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const [settings, user, allTypes] = await Promise.all([
    getAttendanceSettings(),
    prisma.user.findUnique({ where: { id: userId }, select: { timezone: true, createdAt: true, joinDate: true, accountType: true, ...SCOPE_SELECT } }),
    prisma.leaveType.findMany({ where: { enabled: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] })
  ]);
  if (!user) throw new AppError(404, "User not found");
  // 7.0.0: only the types in this person's scope have a balance. An account that is not an employee has none.
  const types = isEmployee(user) ? allTypes.filter((t) => inPolicyScope(t, user)) : [];
  const startMonth = settings.leaveYearStartMonth ?? 1;
  const today = todayKeyFor(now, user.timezone, serverTimezone);
  const leaveYear = opts.year ?? leaveYearOf(today, startMonth);
  const bounds = leaveYearBounds(leaveYear, startMonth);
  // A past year is judged as of its last day; a future one as of the day before it starts.
  let asOf = today;
  if (today < bounds.from) asOf = addDaysKey(bounds.from, -1);
  else if (today > bounds.to) asOf = bounds.to;
  const [facts, pending] = await Promise.all([ledgerFacts(prisma, userId, leaveYear), pendingDays(prisma, userId, leaveYear)]);

  const rows: BalanceRow[] = types.map((t) => {
    const f = facts.get(t.id) ?? { ledgerSum: 0, accrued: 0, carried: 0, used: 0, adjusted: 0, expired: 0 };
    const unpostedNow = Math.max(0, r2(dueAccrual(t, leaveYear, startMonth, asOf, user, f.accrued) - f.accrued));
    const unpostedYear = Math.max(0, r2(dueAccrual(t, leaveYear, startMonth, bounds.to, user, f.accrued) - f.accrued));
    const p = pending.get(t.id) ?? 0;
    const balance = r2(f.ledgerSum + unpostedNow);
    const projectedYearEnd = r2(f.ledgerSum + unpostedYear - p);
    return {
      leaveType: publicLeaveType(t),
      balance,
      accrued: r2(f.accrued + unpostedNow),
      carriedForward: r2(f.carried),
      used: r2(f.used),
      adjusted: r2(f.adjusted),
      expired: r2(f.expired),
      pending: r2(p),
      available: r2(balance - p),
      projectedYearEnd,
      expiringAtYearEnd: projectedYearEnd > 0 ? r2(Math.max(0, projectedYearEnd - num(t.carryForwardMax))) : 0
    };
  });
  return { leaveYear, from: bounds.from, to: bounds.to, yearStartMonth: startMonth, balances: rows };
}

/** The ledger itself, newest first — "where did my days go?". */
export async function getLedger(userId: string, leaveYear: number) {
  const rows = await prisma.leaveBalanceLedger.findMany({
    where: { userId, leaveYear },
    orderBy: { createdAt: "desc" },
    take: 500,
    include: { leaveType: { select: { code: true, name: true } } }
  });
  return rows.map((r) => ({
    id: r.id,
    leaveType: r.leaveType,
    leaveYear: r.leaveYear,
    delta: num(r.delta),
    kind: r.kind,
    label: leaveLedgerLabel(r.kind, r.idempotencyKey),
    reason: r.reason,
    refRequestId: r.refRequestId,
    createdAt: r.createdAt.toISOString()
  }));
}

/* ------------------------------------------------------------------ *
 * Apply
 * ------------------------------------------------------------------ */

export interface LeaveAttachment {
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface ApplyInput {
  userId: string;
  leaveTypeId?: string;
  leaveTypeCode?: string;
  startDate: string;
  endDate: string;
  startHalf?: LeaveHalf;
  endHalf?: LeaveHalf;
  reason?: string | null;
  /** 7.6: the purpose label picked (LeaveType.purposes). */
  purpose?: string | null;
  attachment?: LeaveAttachment | null;
  source: AttendanceSourceKind;
  /** Who made the request (the person, or null for an integration). */
  actorId: string | null;
  externalRef?: string | null;
  dedupeKey?: string | null;
  /** An external system said "approved" and the workspace trusts it: approve as-is. */
  trustedApproval?: boolean;
  /** External sources: the HRMS owns the balance and the paperwork; record what it says. */
  external?: boolean;
  now?: Date;
}

export interface ApplyResult {
  request: PublicLeaveRequest;
  autoApproved: boolean;
}

async function resolveType(input: Pick<ApplyInput, "leaveTypeId" | "leaveTypeCode">) {
  const type = input.leaveTypeId
    ? await prisma.leaveType.findUnique({ where: { id: input.leaveTypeId } })
    : await prisma.leaveType.findUnique({ where: { code: (input.leaveTypeCode ?? "").toUpperCase() } });
  if (!type || !type.enabled) throw new AppError(422, "That leave type is not available.", { code: "LEAVE_TYPE_UNAVAILABLE" });
  return type;
}

const earlierOf = (a: string, b: string) => (a < b ? a : b);

/** Days between two keys (b − a). */
function daysBetween(a: string, b: string): number {
  return Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86_400_000);
}

/**
 * The date limits; returns the one leave year the span belongs to. External sources may record leave
 * further back or ahead (the HRMS already decided it), but never longer than a span or across years.
 */
function assertSpanAllowed(span: { startDate: string; endDate: string }, today: string, startMonth: number, external: boolean, calendarDays = false): number {
  const maxSpan = calendarDays ? CALENDAR_SPAN_DAYS : MAX_SPAN_DAYS;
  if (!external && daysBetween(span.startDate, today) > MAX_BACKDATE_DAYS) {
    throw new AppError(422, `Leave can start at most ${MAX_BACKDATE_DAYS} days in the past.`, { code: "LEAVE_OUT_OF_RANGE" });
  }
  if (!external && daysBetween(today, span.endDate) > MAX_AHEAD_DAYS) {
    throw new AppError(422, `Leave can end at most ${MAX_AHEAD_DAYS} days ahead.`, { code: "LEAVE_OUT_OF_RANGE" });
  }
  if (daysBetween(span.startDate, span.endDate) + 1 > maxSpan) {
    throw new AppError(422, `One request can span at most ${maxSpan} days. Split it into several.`, { code: "LEAVE_OUT_OF_RANGE" });
  }
  const leaveYear = leaveYearOf(span.startDate, startMonth);
  if (leaveYearOf(span.endDate, startMonth) !== leaveYear) {
    throw new AppError(422, "A request cannot cross into the next leave year. Split it at the year boundary.", { code: "LEAVE_CROSSES_YEAR" });
  }
  return leaveYear;
}

export async function applyLeave(input: ApplyInput): Promise<ApplyResult> {
  const now = input.now ?? new Date();
  const type = await withLiveHrRules(await resolveType(input));
  const span = {
    startDate: input.startDate,
    endDate: input.endDate,
    startHalf: input.startHalf ?? "FULL",
    endHalf: input.endHalf ?? input.startHalf ?? "FULL"
  };
  // A one-day request needs only startHalf; mirror it so clients need not send both.
  if (span.startDate === span.endDate && !input.endHalf) span.endHalf = span.startHalf;
  const shapeProblems = spanErrors(span, type.allowHalfDay);
  if (shapeProblems.length) throw new AppError(422, shapeProblems[0], { code: "LEAVE_INVALID_SPAN" });
  // Leave on a day of a locked payroll month could never be approved (or would change it at once):
  // refused for every source, an HRMS sync included (payroll-month-guard.service.ts).
  await assertRangeOpen(input.userId, span.startDate, span.endDate);

  const person = await prisma.user.findFirst({
    where: { id: input.userId, status: "ACTIVE", deletedAt: null },
    select: { id: true, name: true, email: true, employeeCode: true, timezone: true, holidayCalendarId: true, managerId: true, createdAt: true, joinDate: true, accountType: true, ...SCOPE_SELECT }
  });
  if (!person) throw new AppError(404, "User not found");
  assertEmployee(person);
  if (!inPolicyScope(type, person)) throw new AppError(422, OUT_OF_SCOPE_TYPE, { code: "LEAVE_TYPE_OUT_OF_SCOPE" });

  const settings = await getAttendanceSettings();
  const startMonth = settings.leaveYearStartMonth ?? 1;
  const today = todayKeyFor(now, person.timezone, serverTimezone);
  const leaveYear = assertSpanAllowed(span, today, startMonth, Boolean(input.external), type.countCalendarDays);

  const [planning, holidayOf, rosterWorks] = await Promise.all([
    getPlanningSettings(),
    loadHolidays([person.holidayCalendarId], span.startDate, span.endDate),
    rosterWorksInRange([person.id], earlierOf(today, span.startDate), span.endDate, { settings, now })
  ]);
  // 7.0.0: with the type's sandwich rule, enclosed weekends and holidays count too. The result is
  // stored on the request, so the debit, a reversal and any settlement use exactly this number.
  const isHoliday = (d: string) => Boolean(holidayOf(person.holidayCalendarId, d, person.id));
  const dayRules = { workingDays: planning.workingDays, worksOn: (d: string) => rosterWorks(person.id, d), isHoliday, sandwich: type.sandwichRule, calendarDays: type.countCalendarDays };
  const days = countLeaveDays(span, dayRules);
  if (days <= 0) throw new AppError(422, "Those dates are all weekends or holidays — there is nothing to take leave from.", { code: "LEAVE_NO_WORKING_DAYS" });

  // 7.6 notice rule and purpose. External leave was decided elsewhere and skips both.
  let notice: { purpose: string | null; shortNotice: boolean; noticeDays: number | null } = { purpose: null, shortNotice: false, noticeDays: null };
  if (!input.external) {
    const verdict = noticeVerdict(type, input.purpose, noticeWorkingDays(today, span.startDate, dayRules));
    if (!verdict.ok) throw new AppError(422, verdict.message, { code: verdict.code });
    notice = { purpose: verdict.purpose ?? null, shortNotice: verdict.shortNotice, noticeDays: verdict.noticeDays };
  }

  if (!input.external && type.requiresDocumentAfterDays != null && days > type.requiresDocumentAfterDays && !input.attachment) {
    throw new AppError(422, `${type.name} longer than ${type.requiresDocumentAfterDays} day(s) needs a supporting document.`, {
      code: "LEAVE_DOCUMENT_REQUIRED",
      details: { afterDays: type.requiresDocumentAfterDays }
    });
  }

  // The manager is the approver only while they are an active account; otherwise the pool.
  const manager = person.managerId
    ? await prisma.user.findFirst({ where: { id: person.managerId, ...NOT_DEACTIVATED }, select: { id: true } })
    : null;
  const approverId = await approverForNew(person.id, manager?.id, "leave.approvals", settings.leaveApprovalFallback ?? "ADMINS");
  const autoApprove = !type.requiresApproval || Boolean(input.trustedApproval);

  const created = await prisma.$transaction(async (tx) => {
    await lockPerson(tx, person.id);
    const existing = await tx.leaveRequest.findMany({
      where: {
        userId: person.id,
        status: { in: ["PENDING", "APPROVED"] },
        startDate: { lte: new Date(`${span.endDate}T00:00:00Z`) },
        endDate: { gte: new Date(`${span.startDate}T00:00:00Z`) }
      },
      select: { id: true, startDate: true, endDate: true, startHalf: true, endHalf: true }
    });
    const clash = findClash(
      span,
      existing.map((e) => ({ id: e.id, startDate: toKey(e.startDate), endDate: toKey(e.endDate), startHalf: e.startHalf, endHalf: e.endHalf }))
    );
    if (clash) {
      throw new AppError(409, `This overlaps your leave from ${clash.startDate} to ${clash.endDate}.`, {
        code: "LEAVE_OVERLAP",
        details: { requestId: clash.id }
      });
    }

    if (!input.external && !type.allowNegative) {
      const facts = (await ledgerFacts(tx, person.id, leaveYear, type.id)).get(type.id);
      const pending = (await pendingDays(tx, person.id, leaveYear, type.id)).get(type.id) ?? 0;
      // Accrual due by the START of the leave counts: monthly credits that land before the trip.
      const due = dueAccrual(type, leaveYear, startMonth, span.startDate < today ? today : span.startDate, person, facts?.accrued ?? 0);
      const available = availableAfterAccrual(facts, due, pending);
      if (available < days) {
        throw new AppError(422, `Not enough ${type.name}: ${available} day(s) available, ${days} requested.`, {
          code: "LEAVE_INSUFFICIENT_BALANCE",
          details: { available, requested: days }
        });
      }
      if (autoApprove) await assertSettledCarryCovers(tx, person.id, type, leaveYear, days, type.name, 422);
    }

    const row = await tx.leaveRequest.create({
      data: {
        userId: person.id,
        leaveTypeId: type.id,
        startDate: new Date(`${span.startDate}T00:00:00Z`),
        endDate: new Date(`${span.endDate}T00:00:00Z`),
        startHalf: span.startHalf,
        endHalf: span.endHalf,
        days,
        leaveYear,
        reason: input.reason?.trim() || null,
        purpose: notice.purpose,
        shortNotice: notice.shortNotice,
        noticeWorkingDays: notice.noticeDays,
        // Which days those are, for a roster published, changed or cleared later (leave-counted-days.ts).
        countedDays: { ...countedDaysOf(span, dayRules) },
        status: autoApprove ? "APPROVED" : "PENDING",
        attachmentUrl: input.attachment?.url ?? null,
        attachmentName: input.attachment?.fileName ?? null,
        attachmentMimeType: input.attachment?.mimeType ?? null,
        attachmentSize: input.attachment?.sizeBytes ?? null,
        approverId,
        decidedAt: autoApprove ? now : null,
        decisionNote: autoNote(autoApprove, Boolean(input.trustedApproval)),
        source: input.source,
        externalRef: input.externalRef ?? null,
        dedupeKey: input.dedupeKey ?? null
      },
      include: REQUEST_INCLUDE
    });
    if (autoApprove) {
      await tx.leaveBalanceLedger.create({
        data: {
          userId: person.id,
          leaveTypeId: type.id,
          leaveYear,
          delta: -days,
          kind: "DEBIT",
          reason: `${type.code} ${rangeLabel(span.startDate, span.endDate)}`,
          refRequestId: row.id,
          actorId: null,
          idempotencyKey: `DEBIT:${row.id}`
        }
      });
      await settleLateMovement(tx, { userId: person.id, type, year: leaveYear, sourceKey: `DEBIT:${row.id}` });
    }
    return row;
  });

  await audit(input.actorId ?? undefined, "leave.requested", "LeaveRequest", created.id, {
    leaveType: type.code,
    startDate: span.startDate,
    endDate: span.endDate,
    days,
    source: input.source,
    autoApproved: autoApprove
  });
  emitDomainEvent("leave.requested", webhookPayload(created, person));
  if (autoApprove) emitDomainEvent("leave.approved", webhookPayload(created, person));
  else await notifyApprovers(created, person, settings.leaveApprovalFallback);
  return { request: publicRequest(created), autoApproved: autoApprove };
}

/* ------------------------------------------------------------------ *
 * Preview — "what would this request cost?" without writing anything
 * ------------------------------------------------------------------ */

export const previewQuery = z
  .object({
    typeId: z.string().trim().min(1).max(64),
    start: isoDate,
    end: isoDate,
    startHalf: half.optional(),
    endHalf: half.optional(),
    purpose: z.string().trim().max(80).optional()
  })
  .passthrough();

export interface LeavePreview {
  /** True when applyLeave would accept this exact request right now. */
  ok: boolean;
  /** Why not, in the same `code`s applyLeave throws. The first is the one to show. */
  problems: Array<{ code: string; message: string }>;
  days: number;
  excluded: ReturnType<typeof excludedDays>;
  /** 7.0.0: weekends / holidays counted by the type's sandwich rule (empty when it is off). */
  sandwiched: string[];
  balanceBefore: number | null;
  balanceAfter: number | null;
  allowNegative: boolean;
  overlap: { requestId: string; startDate: string; endDate: string } | null;
  documentRequired: boolean;
  requiresApproval: boolean;
  approver: { id: string; name: string; avatarUrl: string | null } | null;
  /** 7.6: the type's notice rule for this start date (null when the type has none). */
  notice?: { requiredDays: number; givenDays: number; short: boolean; rule: "WARN" | "BLOCK"; exempt: boolean } | null;
}

/** assertSpanAllowed as data: the leave year, or the problem that stops the request. */
function spanLimits(span: { startDate: string; endDate: string }, today: string, startMonth: number, calendarDays = false): { leaveYear: number; problem: { code: string; message: string } | null } {
  try {
    return { leaveYear: assertSpanAllowed(span, today, startMonth, false, calendarDays), problem: null };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { leaveYear: leaveYearOf(span.startDate, startMonth), problem: { code: String(error.code ?? "LEAVE_OUT_OF_RANGE"), message: error.message } };
  }
}

/** Declined for lack of balance, unless the type allows a negative one. */
function shortBalanceProblem(type: { name: string; allowNegative: boolean }, available: number, days: number) {
  if (type.allowNegative || days <= 0 || available >= days) return null;
  return { code: "LEAVE_INSUFFICIENT_BALANCE", message: `Not enough ${type.name}: ${available} day(s) available, ${days} requested.` };
}

/** The person's manager as the approver, only while that account is active and one of its roles can decide leave. */
async function activeApprover(personId: string, managerId: string | null, fallback: Fallback) {
  const approverId = await approverForNew(personId, managerId, "leave.approvals", fallback);
  if (!approverId) return null;
  return prisma.user.findFirst({ where: { id: approverId, ...NOT_DEACTIVATED }, select: { id: true, name: true, avatarUrl: true } });
}

/**
 * Ledger sum plus accrual due but not yet posted, minus what is already pending. A year the
 * rollover has closed is judged as it stood BEFORE closing (its EXPIRY transfers are added back):
 * a December request decided in January draws on December's balance, and leave-settlement then
 * moves the effect into the new year.
 */
function availableAfterAccrual(facts: { ledgerSum: number; accrued: number; expired: number } | undefined, due: number, pending = 0): number {
  const ledger = (facts?.ledgerSum ?? 0) + (facts?.expired ?? 0);
  const posted = facts?.accrued ?? 0;
  return r2(ledger + Math.max(0, due - posted) - pending);
}

/**
 * Late marks (attendance-late-mark.service.ts): how many of `days` the person's balance of `type` can
 * cover in `leaveYear`, as of `asOf`, in half-day steps. Call INSIDE a transaction that already holds
 * lockPerson, so the answer cannot go stale before the debit lands. The same arithmetic applyLeave
 * uses (ledger + accrual due − pending). A type that allows a negative balance covers everything; a
 * closed year whose carried days are already spent covers nothing (the rest is unpaid, never a
 * silent overdraft of the next year).
 */
export async function coverableDays(
  tx: Prisma.TransactionClient,
  args: { userId: string; type: LeaveType; leaveYear: number; startMonth: number; asOf: string; joined: AccrualJoinFacts | null; days: number }
): Promise<number> {
  const { userId, type, leaveYear, days } = args;
  if (days <= 0) return 0;
  let cover = days;
  if (!type.allowNegative) {
    const facts = (await ledgerFacts(tx, userId, leaveYear, type.id)).get(type.id);
    const pending = (await pendingDays(tx, userId, leaveYear, type.id)).get(type.id) ?? 0;
    const available = availableAfterAccrual(facts, dueAccrual(type, leaveYear, args.startMonth, args.asOf, args.joined, facts?.accrued ?? 0), pending);
    cover = Math.max(0, Math.min(days, Math.floor(available * 2) / 2));
  }
  if (cover > 0) {
    try {
      await assertSettledCarryCovers(tx, userId, type, leaveYear, cover, type.name, 422);
    } catch (error) {
      if (error instanceof AppError) return 0;
      throw error;
    }
  }
  return cover;
}

/**
 * A closed year's days may already have been carried into the next year AND spent there. Taking
 * `days` more from the closed year shrinks that carry (leave-settlement.service.ts); refuse when
 * the next year cannot absorb the shrink (no type that forbids a negative balance goes negative).
 */
async function assertSettledCarryCovers(
  tx: Prisma.TransactionClient,
  userId: string,
  type: Pick<LeaveType, "id" | "carryForwardMax">,
  year: number,
  days: number,
  label: string,
  status: 409 | 422
): Promise<void> {
  if (!(await isYearSettled(tx, userId, type.id, year))) return;
  const f = await settlementFacts(tx, userId, type.id, year);
  const change = carryChange(r2(f.activity - days), f.carried, num(type.carryForwardMax));
  if (change < 0 && r2(f.newYearSum + change) < 0) {
    const left = r2(f.newYearSum);
    throw new AppError(status, `${label}: ${year} has been closed and its carried-forward days are already used in ${year + 1} (${left} day(s) left there).`, {
      code: "LEAVE_INSUFFICIENT_BALANCE",
      details: { available: left, requested: days, closedYear: year }
    });
  }
}

function previewSpan(q: z.infer<typeof previewQuery>): { startDate: string; endDate: string; startHalf: LeaveHalf; endHalf: LeaveHalf } {
  const startHalf: LeaveHalf = q.startHalf ?? "FULL";
  const sameDayDefault = q.start === q.end && !q.endHalf;
  return { startDate: q.start, endDate: q.end, startHalf, endHalf: sameDayDefault ? startHalf : (q.endHalf ?? startHalf) };
}

/**
 * Read-only mirror of applyLeave's checks, for the Apply screen's live summary. It reuses the same
 * pure functions (spanErrors, countLeaveDays, findClash) so the number shown is the number charged.
 * It returns `problems` instead of throwing for a bad request, and never writes.
 */
export async function previewLeave(userId: string, q: z.infer<typeof previewQuery>, now: Date = new Date()): Promise<LeavePreview> {
  const stored = await prisma.leaveType.findUnique({ where: { id: q.typeId } });
  if (!stored || !stored.enabled) throw new AppError(422, "That leave type is not available.", { code: "LEAVE_TYPE_UNAVAILABLE" });
  const type = await withLiveHrRules(stored);
  const span = previewSpan(q);
  const problems: LeavePreview["problems"] = [];
  const shape = spanErrors(span, type.allowHalfDay);
  if (shape.length) problems.push({ code: "LEAVE_INVALID_SPAN", message: shape[0] });

  const person = await prisma.user.findFirst({
    where: { id: userId, status: "ACTIVE", deletedAt: null },
    select: { id: true, timezone: true, holidayCalendarId: true, managerId: true, createdAt: true, joinDate: true, accountType: true, ...SCOPE_SELECT }
  });
  assertEmployee(person ?? {});
  assertInScope(type, person);
  const settings = await getAttendanceSettings();
  const startMonth = settings.leaveYearStartMonth ?? 1;
  const today = todayKeyFor(now, person.timezone, serverTimezone);
  const limits = shape.length ? { leaveYear: leaveYearOf(q.start, startMonth), problem: null } : spanLimits(span, today, startMonth, type.countCalendarDays);
  const leaveYear = limits.leaveYear;
  if (limits.problem) problems.push(limits.problem);
  const base = {
    allowNegative: type.allowNegative,
    documentRequired: false,
    requiresApproval: type.requiresApproval,
    approver: null as LeavePreview["approver"]
  };
  if (problems.length) {
    return { ok: false, days: 0, excluded: [], sandwiched: [], balanceBefore: null, balanceAfter: null, overlap: null, ...base, problems };
  }

  const [planning, holidayOf, rosterWorks, existing, facts, pending, manager] = await Promise.all([
    getPlanningSettings(),
    loadHolidays([person.holidayCalendarId], span.startDate, span.endDate),
    rosterWorksInRange([userId], earlierOf(today, span.startDate), span.endDate, { settings, now }),
    prisma.leaveRequest.findMany({
      where: {
        userId,
        status: { in: ["PENDING", "APPROVED"] },
        startDate: { lte: new Date(`${span.endDate}T00:00:00Z`) },
        endDate: { gte: new Date(`${span.startDate}T00:00:00Z`) }
      },
      select: { id: true, startDate: true, endDate: true, startHalf: true, endHalf: true }
    }),
    ledgerFacts(prisma, userId, leaveYear, type.id),
    pendingDays(prisma, userId, leaveYear, type.id),
    activeApprover(userId, person.managerId, settings.leaveApprovalFallback ?? "ADMINS")
  ]);
  const isHoliday = (d: string) => Boolean(holidayOf(person.holidayCalendarId, d, person.id));
  const dayRules = { workingDays: planning.workingDays, worksOn: (d: string) => rosterWorks(userId, d), isHoliday, sandwich: type.sandwichRule, calendarDays: type.countCalendarDays };
  const days = countLeaveDays(span, dayRules);
  const sandwiched = sandwichedDays(span, dayRules);
  const excluded = excludedDays(span, {
    ...dayRules,
    holidayName: (d) => holidayOf(person.holidayCalendarId, d, person.id)?.name ?? null
  });
  if (days <= 0) problems.push({ code: "LEAVE_NO_WORKING_DAYS", message: "Those dates are all weekends or holidays — there is nothing to take leave from." });

  const clash = findClash(
    span,
    existing.map((e) => ({ id: e.id, startDate: toKey(e.startDate), endDate: toKey(e.endDate), startHalf: e.startHalf, endHalf: e.endHalf }))
  );
  if (clash) problems.push({ code: "LEAVE_OVERLAP", message: `This overlaps your leave from ${clash.startDate} to ${clash.endDate}.` });

  const due = dueAccrual(type, leaveYear, startMonth, span.startDate < today ? today : span.startDate, person, facts.get(type.id)?.accrued ?? 0);
  const available = availableAfterAccrual(facts.get(type.id), due, pending.get(type.id));
  const short = shortBalanceProblem(type, available, days);
  if (short) problems.push(short);
  const givenDays = noticeWorkingDays(today, span.startDate, dayRules);
  const verdict = noticeVerdict(type, q.purpose, givenDays);
  if (!verdict.ok) problems.push({ code: verdict.code, message: verdict.message });
  const exempt = Boolean(purposeList(type.purposes).find((p) => p.unplanned && p.label.toLowerCase() === (q.purpose ?? "").trim().toLowerCase()));
  const notice = type.minNoticeWorkingDays
    ? { requiredDays: type.minNoticeWorkingDays, givenDays, short: !exempt && givenDays < type.minNoticeWorkingDays, rule: type.shortNoticeRule, exempt }
    : null;
  return {
    notice,
    ok: problems.length === 0,
    problems,
    days,
    excluded,
    sandwiched,
    balanceBefore: available,
    balanceAfter: r2(available - days),
    allowNegative: type.allowNegative,
    overlap: clash ? { requestId: clash.id, startDate: clash.startDate, endDate: clash.endDate } : null,
    documentRequired: type.requiresDocumentAfterDays != null && days > type.requiresDocumentAfterDays,
    requiresApproval: type.requiresApproval,
    approver: manager ? { id: manager.id, name: manager.name, avatarUrl: manager.avatarUrl ?? null } : null
  };
}

/* ------------------------------------------------------------------ *
 * Notifications
 * ------------------------------------------------------------------ */

function datesLabel(r: { startDate: Date; endDate: Date; startHalf: LeaveHalf; endHalf: LeaveHalf }): string {
  const s = toKey(r.startDate);
  const e = toKey(r.endDate);
  const h = (x: LeaveHalf) => (x === "FULL" ? "" : ` (${halfLabel(x)})`);
  return s === e ? `${s}${h(r.startHalf)}` : `${s}${h(r.startHalf)} to ${e}${h(r.endHalf)}`;
}

async function approverRecipients(request: { userId: string; approverId: string | null }, fallback: Fallback) {
  if (request.approverId) {
    const manager = await prisma.user.findFirst({ where: { id: request.approverId, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true } });
    // 7.0.0: whoever is covering for the approver right now is told too (never the requester).
    if (manager) return [manager, ...(await delegatesOf(manager.id)).filter((d) => d.id !== request.userId && d.id !== manager.id)];
  }
  const roles = approverPoolRoles(fallback);
  return prisma.user.findMany({
    where: { ...holderWhere(roles), id: { not: request.userId } },
    select: { id: true, name: true },
    take: POOL_NOTIFY_CAP
  });
}

/**
 * 7.x coverage warning: one extra line for the approver's IN-APP notice when this request would put
 * more of the group off than the threshold allows. Counts only, never a name. Not in the email: the
 * leave.requested template is stored per workspace (and may be customised), so an optional line
 * cannot be added to it cleanly. Advisory: a failure here never stops the notice.
 */
async function coverageLineFor(request: RequestRow): Promise<string> {
  try {
    const results = await coverageForRequests(
      [{ id: request.id, userId: request.userId, startDate: toKey(request.startDate), endDate: toKey(request.endDate), startHalf: request.startHalf, endHalf: request.endHalf }],
      null
    );
    const message = results?.get(request.id)?.message;
    return message ? ` · Coverage: ${message}` : "";
  } catch (error) {
    console.error("[leave] coverage line skipped:", (error as Error).message);
    return "";
  }
}

async function notifyApprovers(request: RequestRow, person: { name: string }, fallback: Fallback): Promise<void> {
  const recipients = await approverRecipients(request, fallback);
  const coverage = recipients.length ? await coverageLineFor(request) : "";
  const vars = {
    employeeName: person.name,
    leaveType: request.leaveType.name,
    // 7.6: short notice is the approver's to weigh, so it travels with the dates. The PURPOSE does
    // not (it can be health information, "Sick"), for the same reason the reason never does.
    dates: datesLabel(request) + (request.shortNotice ? ` (short notice: ${request.noticeWorkingDays ?? 0} working day(s))` : ""),
    days: String(num(request.days))
    // No reason on purpose: an email outlives the decision and is copied to the super-admin BCC.
    // The approver reads the reason (and any document) in the app.
  };
  for (const r of recipients) {
    await dispatchNotification({
      userId: r.id,
      category: "leave.requested",
      title: `${person.name} requested ${vars.leaveType}`,
      body: `${vars.dates} · ${vars.days} day(s)${coverage}`,
      link: "/app/my-approvals?type=leave",
      email: {
        templateKey: "leave.requested",
        vars: { ...vars, approverName: r.name },
        fallback: {
          subject: `${person.name} requested ${vars.days} day(s) of ${vars.leaveType}`,
          html: templates.leaveRequested({ ...vars, approverName: r.name })
        }
      },
      metadata: { leaveRequestId: request.id }
    });
  }
}

async function notifyRequester(request: RequestRow, decision: "approved" | "rejected", decidedBy: string): Promise<void> {
  const person = await prisma.user.findUnique({ where: { id: request.userId }, select: { name: true } });
  if (!person) return;
  const vars = {
    name: person.name,
    leaveType: request.leaveType.name,
    decision,
    decidedBy,
    dates: datesLabel(request),
    days: String(num(request.days)),
    note: request.decisionNote ?? "-"
  };
  await dispatchNotification({
    userId: request.userId,
    category: "leave.decided",
    title: `Your ${vars.leaveType} was ${decision}`,
    body: `${vars.dates} · ${vars.days} day(s)`,
    link: "/app/attendance/leave/requests",
    email: {
      templateKey: "leave.decided",
      vars,
      fallback: { subject: `Your ${vars.leaveType} request was ${decision}`, html: templates.leaveDecided(vars) }
    },
    metadata: { leaveRequestId: request.id }
  });
}

/* ------------------------------------------------------------------ *
 * Decide (approve / reject)
 * ------------------------------------------------------------------ */

async function isActiveAccount(id: string | null): Promise<boolean> {
  if (!id) return false;
  return Boolean(await prisma.user.findFirst({ where: { id, ...NOT_DEACTIVATED }, select: { id: true } }));
}

export interface DecideInput {
  actor: { id: string; role: string; name?: string | null };
  requestId: string;
  decision: "APPROVE" | "REJECT";
  note?: string | null;
  now?: Date;
}

export async function decideLeave(input: DecideInput): Promise<PublicLeaveRequest> {
  return decideOne(input, "await");
}

/**
 * Re-check the balance on approval? In-app requests always (unless the type allows a negative
 * balance). External ones (HRMS / API / CSV) only when the workspace does NOT trust the source's
 * approvals: an untrusted HRMS "approved" is just a request, and must not overdraw.
 */
function needsBalanceCheck(type: Pick<LeaveType, "allowNegative">, source: AttendanceSourceKind, trustExternal: boolean): boolean {
  if (type.allowNegative) return false;
  return !EXTERNAL_SOURCES.has(source) || !trustExternal;
}

async function decideOne(input: DecideInput, notify: "await" | "background"): Promise<PublicLeaveRequest> {
  const now = input.now ?? new Date();
  const settings = await getAttendanceSettings();
  const fallback: Fallback = settings.leaveApprovalFallback ?? "ADMINS";
  const request = await prisma.leaveRequest.findUnique({
    where: { id: input.requestId },
    include: { leaveType: true, user: { select: { id: true, name: true, email: true, employeeCode: true, avatarUrl: true, createdAt: true, joinDate: true } } }
  });
  // Unknown id and someone else's request: one answer, so ids cannot be probed.
  if (!request) throw new AppError(403, OUT_OF_SCOPE);
  const resolved = await resolveDecisionRight(input.actor, request, await isActiveAccount(request.approverId), fallback, "leave.approvals", now);
  if (!resolved) throw new AppError(403, OUT_OF_SCOPE);
  const right = resolved.right;
  if (request.status !== "PENDING") {
    throw new AppError(409, `This request is already ${request.status.toLowerCase()}.`, { code: "LEAVE_ALREADY_DECIDED" });
  }
  const approve = input.decision === "APPROVE";
  const overridden = right === "OVERRIDE";
  const days = num(request.days);
  const type = request.leaveType;
  // Approving leave changes its days' figures; a locked payroll month is frozen. Rejecting stays allowed.
  await assertLeaveMonthsOpen(request, approve);

  const decided = await prisma.$transaction(async (tx) => {
    await lockPerson(tx, request.userId);
    // THE guard: only the first of two racing decisions moves PENDING → anything.
    const claimed = await tx.leaveRequest.updateMany({
      where: { id: request.id, status: "PENDING" },
      data: {
        status: approve ? "APPROVED" : "REJECTED",
        decidedById: input.actor.id,
        decidedAt: now,
        decisionNote: input.note?.trim() || null,
        overriddenBySuperAdmin: overridden
      }
    });
    if (claimed.count !== 1) {
      throw new AppError(409, "This request has just been decided by someone else.", { code: "LEAVE_ALREADY_DECIDED" });
    }
    if (approve) {
      if (needsBalanceCheck(type, request.source, Boolean(settings.trustExternalApprovals))) {
        const startMonth = settings.leaveYearStartMonth ?? 1;
        const facts = (await ledgerFacts(tx, request.userId, request.leaveYear, type.id)).get(type.id);
        const due = dueAccrual(type, request.leaveYear, startMonth, toKey(request.startDate), request.user, facts?.accrued ?? 0);
        const balance = availableAfterAccrual(facts, due);
        if (balance < days) {
          throw new AppError(409, `${request.user.name} has ${balance} day(s) of ${type.name} left; this request needs ${days}.`, {
            code: "LEAVE_INSUFFICIENT_BALANCE",
            details: { available: balance, requested: days }
          });
        }
        await assertSettledCarryCovers(tx, request.userId, type, request.leaveYear, days, `${request.user.name}'s ${type.name}`, 409);
      }
      await tx.leaveBalanceLedger.create({
        data: {
          userId: request.userId,
          leaveTypeId: type.id,
          leaveYear: request.leaveYear,
          delta: -days,
          kind: "DEBIT",
          reason: `${type.code} ${rangeLabel(toKey(request.startDate), toKey(request.endDate))}`,
          refRequestId: request.id,
          actorId: input.actor.id,
          idempotencyKey: `DEBIT:${request.id}`
        }
      });
      await settleLateMovement(tx, { userId: request.userId, type, year: request.leaveYear, sourceKey: `DEBIT:${request.id}`, actorId: input.actor.id });
    }
    return tx.leaveRequest.findUniqueOrThrow({ where: { id: request.id }, include: REQUEST_INCLUDE });
  });

  await audit(input.actor.id, approve ? "leave.approved" : "leave.rejected", "LeaveRequest", request.id, {
    days,
    leaveType: type.code,
    overriddenBySuperAdmin: overridden,
    ...(overridden ? { designatedApproverId: request.approverId } : {}),
    ...(resolved.onBehalfOfId ? { onBehalfOf: resolved.onBehalfOfId } : {})
  });
  if (resolved.own) {
    await recordOwnDecision(input.actor, { action: "leave.self_decided", entity: "LeaveRequest", entityId: request.id, decision: approve ? "APPROVED" : "REJECTED", what: "leave request" });
  }
  emitDomainEvent(approve ? "leave.approved" : "leave.rejected", webhookPayload(decided, request.user));
  const told = notifyRequester(decided, approve ? "approved" : "rejected", input.actor.name ?? "your approver");
  if (notify === "await") await told;
  else runInBackground(told, "leave.decided notify");
  return publicRequest(decided);
}

/** One bulk call decides at most this many (the inbox selects a page; 50 keeps the response quick). */
export const BULK_DECISION_MAX = 50;

export async function decideMany(
  actor: DecideInput["actor"],
  ids: readonly string[],
  decision: "APPROVE" | "REJECT",
  note?: string | null
): Promise<Array<{ id: string; ok: boolean; status?: LeaveRequestStatus; error?: string; httpStatus?: number }>> {
  const unique = [...new Set(ids)];
  if (unique.length > BULK_DECISION_MAX) throw new AppError(422, `Decide at most ${BULK_DECISION_MAX} requests at a time.`);
  const results = [];
  // One by one: each is its own transaction, so one stale or out-of-scope id never undoes the rest.
  // The requester emails go out in the background: an SMTP round-trip per item would hold the
  // response open for minutes.
  for (const id of unique) {
    try {
      const r = await decideOne({ actor, requestId: id, decision, note }, "background");
      results.push({ id, ok: true, status: r.status });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      results.push({ id, ok: false, error: error.message, httpStatus: error.statusCode });
    }
  }
  return results;
}

/* ------------------------------------------------------------------ *
 * Cancel
 * ------------------------------------------------------------------ */

export interface CancelInput {
  actor: { id: string; role: string } | null;
  requestId: string;
  /** An HRMS cancelling its own leave may cancel leave that has started. */
  external?: boolean;
  /** Required when an administrator cancels someone else's leave (told to the person and audited), and
   *  when the owner cancels approved leave that starts today (audited). */
  comment?: string | null;
  now?: Date;
}

/**
 * Approving leave, or cancelling it after approval, changes the days of every month it spans: refused
 * (409 PAYROLL_MONTH_LOCKED) when one of them is a locked payroll month. Rejecting, or cancelling a
 * PENDING request, changes nothing a payroll run counted, so `applies` is false for those.
 */
async function assertLeaveMonthsOpen(request: { userId: string; startDate: Date; endDate: Date }, applies: boolean): Promise<void> {
  if (applies) await assertRangeOpen(request.userId, toKey(request.startDate), toKey(request.endDate));
}

export async function cancelLeave(input: CancelInput): Promise<PublicLeaveRequest> {
  const now = input.now ?? new Date();
  const request = await prisma.leaveRequest.findUnique({
    where: { id: input.requestId },
    include: { leaveType: true, user: { select: { id: true, name: true, email: true, employeeCode: true, timezone: true, avatarUrl: true } } }
  });
  const own = request && input.actor && request.userId === input.actor.id;
  const superAdmin = input.actor?.role === "SUPER_ADMIN" || input.actor?.role === "ADMIN";
  if (!request || (!input.external && !own && !superAdmin)) throw new AppError(404, "Leave request not found");
  const byAdmin = !own && !input.external;
  // An administrator (ADMIN or SUPER_ADMIN) cancelling someone else's leave gives a reason under the
  // same rule as the super-admin revoke flow: trimmed, 5 to 500 characters. The person is told it.
  const reason = byAdmin ? parseReason(input.comment) : null;
  if (byAdmin && request.status !== "CANCELLED" && reason === null) {
    throw new AppError(422, `Give a reason between ${REVOKE_REASON_MIN} and ${REVOKE_REASON_MAX} characters saying why you are cancelling this leave; the person is told.`, {
      code: "LEAVE_CANCEL_COMMENT_REQUIRED"
    });
  }
  const comment = reason ?? "";
  if (request.status === "CANCELLED") return publicRequest({ ...request });
  if (request.status === "REJECTED") throw new AppError(409, "A rejected request cannot be cancelled.", { code: "LEAVE_NOT_CANCELLABLE" });

  const today = todayKeyFor(now, request.user.timezone, serverTimezone);
  const wasApproved = request.status === "APPROVED";
  // Cancelling APPROVED leave changes its days' figures (an admin's cancel comes through here too); a
  // locked payroll month is frozen. Withdrawing a PENDING request changes nothing and stays allowed.
  await assertLeaveMonthsOpen(request, wasApproved);
  // Reaching here without being the owner means an administrator or an HRMS, whose rules are above.
  const ownReason = own && !input.external ? assertOwnCancel(request, today, input) : null;

  const updated = await prisma.$transaction(async (tx) => {
    await lockPerson(tx, request.userId);
    const claimed = await tx.leaveRequest.updateMany({
      where: { id: request.id, status: request.status },
      data: { status: "CANCELLED", cancelledAt: now, ...(byAdmin ? { cancelledById: input.actor?.id ?? null, cancelReason: comment.slice(0, 500) } : {}) }
    });
    if (claimed.count !== 1) throw new AppError(409, "This request changed while you were cancelling it. Refresh and try again.");
    if (wasApproved) {
      await tx.leaveBalanceLedger.create({
        data: {
          userId: request.userId,
          leaveTypeId: request.leaveTypeId,
          leaveYear: request.leaveYear,
          delta: num(request.days),
          kind: "CREDIT_REVERSAL",
          reason: `Cancelled ${request.leaveType.code} ${toKey(request.startDate)}`,
          refRequestId: request.id,
          actorId: input.actor?.id ?? null,
          idempotencyKey: `REVERSAL:${request.id}`
        }
      });
      await settleLateMovement(tx, {
        userId: request.userId,
        type: request.leaveType,
        year: request.leaveYear,
        sourceKey: `REVERSAL:${request.id}`,
        actorId: input.actor?.id ?? null
      });
    }
    return tx.leaveRequest.findUniqueOrThrow({ where: { id: request.id }, include: REQUEST_INCLUDE });
  });
  await audit(input.actor?.id, "leave.cancelled", "LeaveRequest", request.id, {
    targetUserId: request.userId,
    before: request.status,
    after: "CANCELLED",
    wasApproved,
    reversedDays: wasApproved ? num(request.days) : 0,
    byAdmin,
    ...(byAdmin ? { comment, reason: comment } : {}),
    ...(ownReason ? { selfCancelStartingToday: true, reason: ownReason } : {})
  });
  emitDomainEvent("leave.cancelled", webhookPayload(updated, request.user));
  if (byAdmin) await notifyCancelledByAdmin(request, comment.slice(0, 500));
  return publicRequest(updated);
}

/**
 * The owner's own cancel, under ownCancelRule (attendance-leave-guards.service.ts), the same rule the
 * punch-in prompt shows. Throws when it is refused; returns the reason when one is required, else null.
 * Approved leave that starts today: the owner may cancel it (they came in after all) with a reason
 * under the same 5–500 rule as an administrator's cancel. The reason is audited, not stored on the
 * row, whose cancelReason is an administrator's note to the person.
 */
function assertOwnCancel(request: { status: string; startDate: Date }, today: string, input: CancelInput): string | null {
  const rule = ownCancelRule(request.status, toKey(request.startDate), today, input.actor?.role);
  if (rule === "ADMIN_ONLY") {
    throw new AppError(409, "Leave that started before today can only be cancelled by an administrator. Ask your manager or an administrator.", {
      code: "LEAVE_NOT_CANCELLABLE"
    });
  }
  if (rule !== "NEEDS_REASON") return null;
  const reason = parseReason(input.comment);
  if (reason === null) {
    throw new AppError(422, `Give a reason between ${REVOKE_REASON_MIN} and ${REVOKE_REASON_MAX} characters saying why you are cancelling leave that starts today.`, {
      code: "LEAVE_CANCEL_COMMENT_REQUIRED"
    });
  }
  return reason;
}

async function notifyCancelledByAdmin(
  request: { id: string; userId: string; startDate: Date; endDate: Date; days: unknown; leaveType: { name: string } },
  comment: string
): Promise<void> {
  const dates = toKey(request.startDate) === toKey(request.endDate) ? toKey(request.startDate) : `${toKey(request.startDate)} to ${toKey(request.endDate)}`;
  await dispatchNotification({
    userId: request.userId,
    category: "leave.decided",
    title: `Your ${request.leaveType.name} was cancelled by an administrator`,
    body: `${dates} · ${comment}`,
    link: "/app/attendance/leave/requests",
    metadata: { leaveRequestId: request.id }
  });
}

/* ------------------------------------------------------------------ *
 * Lists
 * ------------------------------------------------------------------ */

export async function listMyRequests(userId: string, opts: { status?: LeaveRequestStatus; year?: number } = {}) {
  const rows = await prisma.leaveRequest.findMany({
    where: { userId, ...(opts.status ? { status: opts.status } : {}), ...(opts.year ? { leaveYear: opts.year } : {}) },
    orderBy: { startDate: "desc" },
    take: 500,
    include: REQUEST_INCLUDE
  });
  return withCancellerNames(rows.map(publicRequest));
}

/** Adds `cancelledByName` (the administrator who cancelled) for the person's own history. */
async function withCancellerNames<T extends { cancelledById: string | null }>(rows: T[]): Promise<Array<T & { cancelledByName: string | null }>> {
  const ids = [...new Set(rows.map((r) => r.cancelledById).filter((id): id is string => Boolean(id)))];
  const people = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const names = new Map(people.map((u) => [u.id, u.name]));
  return rows.map((r) => ({ ...r, cancelledByName: r.cancelledById ? (names.get(r.cancelledById) ?? "An administrator") : null }));
}

/**
 * The approver's inbox, as a Prisma filter — the SAME rule as decisionRight, expressed as a query:
 * requests whose captured approver is me; plus, for pool members, those with no approver or whose
 * approver is no longer active; plus a super admin's own, while nobody else could decide them. `scope: "all"` (ADMIN / SUPER_ADMIN) is every request.
 */
export async function inboxWhere(
  actor: { id: string; role: string },
  scope: "mine" | "all",
  fallback: Fallback
): Promise<Prisma.LeaveRequestWhereInput> {
  if (scope === "all") {
    // ADMIN may cancel anyone's leave (cancelLeave), so they may list it too. Reasons and documents
    // are still stripped per row unless decisionRight says the actor may decide that request.
    if (actor.role !== "SUPER_ADMIN" && actor.role !== "ADMIN") throw new AppError(403, "Only an administrator can see every leave request.");
    return {};
  }
  const clauses: Prisma.LeaveRequestWhereInput[] = [{ approverId: actor.id }];
  // 7.0.0: the requests of every (active) approver this actor is covering for right now.
  const covering = [...(await delegatorsFor(actor.id))];
  if (covering.length) clauses.push({ approverId: { in: covering } });
  if (inApproverPool(actor.role, fallback)) {
    // Approvers of pending requests who have since been deactivated: their queue falls to the pool.
    const captured = await prisma.leaveRequest.findMany({
      where: { status: "PENDING", approverId: { not: null } },
      select: { approverId: true },
      distinct: ["approverId"],
      take: 5000
    });
    const ids = captured.map((c) => c.approverId).filter((id): id is string => Boolean(id));
    const active = ids.length ? await prisma.user.findMany({ where: { id: { in: ids }, ...NOT_DEACTIVATED }, select: { id: true } }) : [];
    const activeIds = new Set(active.map((u) => u.id));
    const stale = ids.filter((id) => !activeIds.has(id));
    clauses.push({ approverId: null }, ...(stale.length ? [{ approverId: { in: stale } }] : []));
  }
  const others: Prisma.LeaveRequestWhereInput = { OR: clauses, userId: { not: actor.id } };
  const own = await ownInboxWhere(actor, fallback);
  return own ? { OR: [others, own] } : others;
}

/** Their own open requests that nobody else could decide, or null. */
async function ownInboxWhere(actor: { id: string; role: string }, fallback: Fallback): Promise<Prisma.LeaveRequestWhereInput | null> {
  if (actor.role !== "SUPER_ADMIN") return null;
  const open = await prisma.leaveRequest.findMany({ where: { userId: actor.id, status: "PENDING" }, select: { id: true, userId: true, status: true, approverId: true } });
  const ids = await soleDeciderIds(actor, open, fallback);
  return ids.size > 0 ? { id: { in: [...ids] } } : null;
}

/** Of these requests, the actor's own open ones that nobody else could decide. */
async function soleDeciderIds(actor: { id: string; role: string }, rows: ReadonlyArray<Pick<LeaveRequest, "id" | "userId" | "status" | "approverId">>, fallback: Fallback): Promise<Set<string>> {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.userId !== actor.id || r.status !== "PENDING") continue;
    if (await mayDecideOwn(actor, r, await isActiveAccount(r.approverId), fallback, "leave.approvals")) out.add(r.id);
  }
  return out;
}

export async function listInbox(
  actor: { id: string; role: string },
  opts: { scope?: "mine" | "all"; status?: LeaveRequestStatus | "ALL"; page?: number; pageSize?: number } = {}
) {
  const settings = await getAttendanceSettings();
  const where = await inboxWhere(actor, opts.scope ?? "mine", settings.leaveApprovalFallback ?? "ADMINS");
  const status = opts.status ?? "PENDING";
  const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 1), 200);
  const page = Math.max(opts.page ?? 1, 1);
  const full: Prisma.LeaveRequestWhereInput = { ...where, ...(status === "ALL" ? {} : { status }) };
  const [total, rows] = await Promise.all([
    prisma.leaveRequest.count({ where: full }),
    prisma.leaveRequest.findMany({
      where: full,
      orderBy: status === "PENDING" ? { startDate: "asc" } : { updatedAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: REQUEST_INCLUDE
    })
  ]);
  const fallback = settings.leaveApprovalFallback ?? "ADMINS";
  const [after, mayDecide, punchDays, soleDecider] = await Promise.all([
    balanceAfterFor(rows),
    decisionRightsFor(actor, rows, fallback),
    punchDaysForRequests(rows),
    soleDeciderIds(actor, rows, fallback)
  ]);
  return {
    total,
    page,
    pageSize,
    items: rows.map((r) => {
      const item = publicRequest(r);
      // The reason, the purpose, the decider's note and the document are for whoever DECIDES this request, and nobody else.
      const visible = mayDecide(r) ? item : { ...item, reason: null, purpose: null, decisionNote: null, attachment: null, cancelReason: null };
      // Punch/leave guard: "has a punch on N of these days", for the approver.
      const sole = soleDecider.has(r.id) ? { soleDecider: true as const } : {};
      return { ...visible, balanceAfter: after.get(r.id) ?? null, punchDays: punchDays.get(r.id) ?? 0, ...sole };
    })
  };
}

/**
 * Per row: does `actor` hold a decision right over it (decisionRight, the one rule)? The inbox
 * query already expresses the same rule, so this normally passes every row — it is the second
 * lock on the door, so a future change to inboxWhere cannot leak a reason by itself.
 */
async function decisionRightsFor(actor: { id: string; role: string }, rows: ReadonlyArray<RequestRow>, fallback: Fallback) {
  const approverIds = [...new Set(rows.map((r) => r.approverId).filter((x): x is string => Boolean(x)))];
  const active = approverIds.length ? await prisma.user.findMany({ where: { id: { in: approverIds }, ...NOT_DEACTIVATED }, select: { id: true } }) : [];
  const activeIds = new Set(active.map((u) => u.id));
  const covering = await delegatorsFor(actor.id);
  return (r: RequestRow) => {
    // Their own row: nothing in it is hidden from the person who wrote it.
    if (r.userId === actor.id) return true;
    const approverActive = Boolean(r.approverId && activeIds.has(r.approverId));
    if (decisionRight(actor, r, approverActive, fallback) !== null) return true;
    return approverActive && Boolean(r.approverId && covering.has(r.approverId));
  };
}

/**
 * For each PENDING row: what the requester will have left of this type if it is approved (balance
 * counting accrual due by the start date, minus this request). One ledger read per distinct
 * person-type-year on the page, so a page of fifty is a few queries, not fifty.
 */
async function balanceAfterFor(rows: ReadonlyArray<RequestRow>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const pending = rows.filter((r) => r.status === "PENDING");
  if (pending.length === 0) return out;
  const settings = await getAttendanceSettings();
  const startMonth = settings.leaveYearStartMonth ?? 1;
  const people = await prisma.user.findMany({ where: { id: { in: [...new Set(pending.map((r) => r.userId))] } }, select: { id: true, createdAt: true, joinDate: true } });
  const joined = new Map(people.map((u) => [u.id, u]));
  const types = new Map<string, LeaveType>();
  for (const t of await prisma.leaveType.findMany({ where: { id: { in: [...new Set(pending.map((r) => r.leaveTypeId))] } } })) types.set(t.id, t);
  const facts = new Map<string, Awaited<ReturnType<typeof ledgerFacts>>>();
  for (const r of pending) {
    const type = types.get(r.leaveTypeId);
    if (!type) continue;
    const key = r.userId + "|" + r.leaveYear;
    if (!facts.has(key)) facts.set(key, await ledgerFacts(prisma, r.userId, r.leaveYear));
    const f = facts.get(key)!.get(type.id);
    const due = dueAccrual(type, r.leaveYear, startMonth, toKey(r.startDate), joined.get(r.userId) ?? null, f?.accrued ?? 0);
    out.set(r.id, r2(availableAfterAccrual(f, due) - num(r.days)));
  }
  return out;
}

/**
 * One request from the actor's own decision inbox, by id: the SAME filter as the inbox (inboxWhere
 * "mine") plus the per-row decisionRight check. Anything the actor could not decide is a 404, so a
 * confirm dialog showing these facts can never describe a request the decision would not reach.
 */
export async function getInboxRequest(actor: { id: string; role: string }, id: string) {
  const settings = await getAttendanceSettings();
  const fallback = settings.leaveApprovalFallback ?? "ADMINS";
  const where = await inboxWhere(actor, "mine", fallback);
  const row = await prisma.leaveRequest.findFirst({ where: { AND: [where, { id }] }, include: REQUEST_INCLUDE });
  if (!row) throw new AppError(404, "Leave request not found");
  const mayDecide = await decisionRightsFor(actor, [row], fallback);
  if (!mayDecide(row)) throw new AppError(404, "Leave request not found");
  const [after, punchDays] = await Promise.all([balanceAfterFor([row]), punchDaysForRequests([row])]);
  // Only what a confirm dialog shows: never the reason (may be medical), the decider's note, the
  // document, or integration ids. Those stay on the inbox list and the request's own page.
  const r = publicRequest(row);
  return {
    id: r.id,
    user: r.user ? { id: r.user.id, name: r.user.name, email: r.user.email } : undefined,
    leaveType: r.leaveType,
    startDate: r.startDate,
    endDate: r.endDate,
    startHalf: r.startHalf,
    endHalf: r.endHalf,
    days: r.days,
    status: r.status,
    balanceAfter: after.get(row.id) ?? null,
    punchDays: punchDays.get(row.id) ?? 0
  };
}

/** A person's own request by id (404 for anyone else's — it is theirs, not an approver view). */
export async function getMyRequest(userId: string, id: string) {
  const row = await prisma.leaveRequest.findFirst({ where: { id, userId }, include: REQUEST_INCLUDE });
  if (!row) throw new AppError(404, "Leave request not found");
  return (await withCancellerNames([publicRequest(row)]))[0];
}

/* ------------------------------------------------------------------ *
 * Admin: manual adjustment
 * ------------------------------------------------------------------ */

/** Their own balance: a super admin with no other super admin or HR admin to ask, and nobody else. */
export async function assertMayAdjustOwn(actor: { id: string; role: string }): Promise<void> {
  if (actor.role === "SUPER_ADMIN" && !(await anotherActiveHolder(actor.id, ["SUPER_ADMIN", "HR_ADMIN"]))) return;
  throw new AppError(403, "You can't adjust your own balance. Ask another super admin or HR admin.", { code: "LEAVE_ADJUST_SELF" });
}

/** The audit row says whose, which type and year; the days and the reason are in the ledger. */
export async function adjustBalance(actor: { id: string; role: string; name?: string | null }, body: z.infer<typeof adjustmentBody>) {
  const [type, person, settings] = await Promise.all([
    prisma.leaveType.findUnique({ where: { id: body.leaveTypeId }, select: { id: true, code: true } }),
    prisma.user.findFirst({ where: { id: body.userId, deletedAt: null }, select: { id: true, timezone: true, accountType: true } }),
    getAttendanceSettings()
  ]);
  if (!type) throw new AppError(404, "Leave type not found");
  if (!person) throw new AppError(404, "User not found");
  assertEmployee(person);
  const own = person.id === actor.id;
  if (own) await assertMayAdjustOwn(actor);
  const leaveYear = body.leaveYear ?? leaveYearOf(todayKeyFor(new Date(), person.timezone, serverTimezone), settings.leaveYearStartMonth ?? 1);
  const row = await prisma.leaveBalanceLedger.create({
    data: { userId: person.id, leaveTypeId: type.id, leaveYear, delta: body.delta, kind: "ADJUSTMENT", reason: body.reason, actorId: actor.id }
  });
  await audit(actor.id, own ? "leave.own_balance_adjusted" : "leave.balance_adjusted", "LeaveBalanceLedger", row.id, { userId: person.id, leaveTypeId: type.id, leaveYear });
  if (own) {
    await tellRoleHolders(["SUPER_ADMIN", "ADMIN", "HR_ADMIN"], actor.id, {
      title: `${actor.name?.trim() || "A super admin"} adjusted their own leave balance`,
      body: "Nobody else could do it. The audit log has the entry."
    });
  }
  return { id: row.id, leaveYear, delta: body.delta };
}

/* ------------------------------------------------------------------ *
 * Team calendar
 * ------------------------------------------------------------------ */

/**
 * Who in my team is off (approved or pending) over [from, to] — Team Activity's visibility rule
 * (managers: direct reports; admins: everyone; others: 403). Dates, type and status only: the
 * reason stays with the person and their approver's inbox.
 */
export async function listTeamLeave(actor: { id: string; role: string }, from: string, to: string, managerId?: string | null) {
  const scope = assertTeamScope(actor.role);
  const rows = await prisma.leaveRequest.findMany({
    where: {
      user: peopleWhere(scope, actor.id, managerId),
      status: { in: ["PENDING", "APPROVED"] },
      startDate: { lte: new Date(`${to}T00:00:00Z`) },
      endDate: { gte: new Date(`${from}T00:00:00Z`) }
    },
    orderBy: { startDate: "asc" },
    take: 2000,
    include: REQUEST_INCLUDE
  });
  return {
    from,
    to,
    items: rows.map((r) => withoutPrivateText(publicRequest(r)))
  };
}

