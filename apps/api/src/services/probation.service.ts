/**
 * 7.6 — probation: when it ends, confirm or extend it in writing, and remind the manager before it
 * ends. HR policy §1.2: "a probation period of three (3) months from the date of joining ...
 * may be extended at the discretion of management ... Employees will be notified in writing".
 *
 * THE GATE: the hrPoliciesEnabled plan capability AND GlobalAttendanceSettings.probationEnabled.
 * Nothing here needs attendance or leave to be on.
 *
 * THE DATES: the end is User.probationEndDate when set (an extension, or a non-standard probation),
 * else joinDate + probationMonths − 1 day (joined 1 Oct with 3 months → ends 31 Dec). No join date and
 * no end date = not tracked ("UNKNOWN"); the list says so instead of guessing.
 *
 * WHAT IT NEVER DOES: change leave accrual, deactivate anyone, or decide anything by itself. The
 * policy leaves "leave accrual during probation" unconfirmed, so confirmation is a record and a notice.
 *
 * WHO MANAGES IT (plan 5 D5, spec C5): SUPER_ADMIN and ADMIN by role, as before; everyone else only through the
 * hr:manage permission KEY (mayManageProbation), never a role name. assertProbationActor gates the list, confirm
 * and the legacy extend.
 *
 * CONFIRM (plan 5 D8, D13) runs in one READ COMMITTED transaction: the subject's and the actor's User rows FOR
 * UPDATE in one ascending statement (the HR engine's order), the re-read, then the refusals (already confirmed;
 * a PROBATION_EXTEND request waiting) and the write with its audit row. The engine's create and approve lock the
 * same subject row first, so a confirm and an extension serialise: exactly one outcome lands. Contention is a
 * 409 HR_REQUEST_BUSY, never a 500.
 *
 * EXTEND, the legacy direct route (plan 5 D9, C12): while People (HR) core and probation are on
 * (probationNeedsRequest), an extension needs a second person's approval, so this route refuses with 409
 * PROBATION_EXTEND_NEEDS_REQUEST and writes nothing; HR asks through PROBATION_EXTEND (hr-probation/). With People
 * (HR) off it behaves as before.
 *
 * NOTICES (plan 5 D11) go out after the commit, in the background (hr-probation/probation-notices.ts), through the
 * `hr.probation` category, which shares the `leave.decided` email toggle (so one switch still governs them) but
 * is exempt from the audit BCC (every `hr.*` category is). Every outcome EMAIL says only that an update is
 * waiting; the in-app notice carries the outcome, and the legacy extension's REASON stays in the app. The
 * reminder goes through `hr.probation_reminder` (the leave-requested toggle), also BCC-exempt; with no active
 * manager it goes to the HR digest recipients (hr:manage AND hr:view, hr-recipients.ts).
 *
 * IMPORT CYCLE: hr-probation/probation-access.ts imports isProbationOn from here, and this module imports
 * mayManageProbation, probationNeedsRequest and pendingProbationExtensionUserIds back. Safe as ESM because both
 * sides use the other's exports only inside functions: keep it that way (no top-level use).
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { permissions, type HrProbationListExtras } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { getAttendanceSettings, isoDate } from "./attendance-settings.service.js";
import { todayKeyFor } from "./attendance-day-status.js";
import { audit } from "./audit.service.js";
import { dispatchNotification } from "./notify.service.js";
import { templates } from "./mail-templates.js";
import { COUNTED_PEOPLE } from "./people-visibility.service.js";
import { addDaysKey } from "./leave-calc.js";
import { isPlanningCapabilityAllowed } from "./plan-limits.service.js";
import { getHrmsSettings, isHrmsModuleOn } from "./hrms-settings.service.js";
import { loadHrDigestRecipients } from "./hr-recipients.js";
import { auditTx } from "./audit.service.js";
import { hrSubjectTransaction, lockProfileSubject } from "./hr-profile/profile.service.js";
import { sameUserId } from "./hr-change/eligibility.js";
import {
  hasOpenHrExit,
  mayManageProbation,
  pendingProbationDecisionUserIds,
  pendingProbationExtensionUserIds,
  probationNeedsRequest,
  type ProbationActor
} from "./hr-probation/probation-access.js";
import { hrExitOpen } from "./hr-offboarding/exit-writes.js";
import { noticeProbationConfirmed, noticeProbationExtended } from "./hr-probation/probation-notices.js";
import { hrProbationListExtras } from "./hr-probation/review-summary.js";
import { isFinalReviewMissing, probationFinalReviewRequired, probationOverrideForbidden } from "./hr-probation/final-review-gate.js";
import { runInBackground } from "../utils/run-in-background.js";

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const dayStart = (k: string) => new Date(`${k}T00:00:00.000Z`);

export const confirmBody = z
  .object({
    note: z.string().trim().max(1000).optional(),
    /** Gap fix C5: confirm without the extended final review (hr:approve only; recorded on the audit row). */
    overrideReason: z.string().trim().min(3, "Give a reason of at least 3 characters.").max(500, "Keep the reason under 500 characters.").optional()
  })
  .strict();
export const extendBody = z.object({ endDate: isoDate, reason: z.string().trim().min(3).max(1000) }).strict();

export type ProbationStatus = "CONFIRMED" | "ON_PROBATION" | "DUE" | "OVERDUE" | "UNKNOWN";

/* ------------------------------------------------------------------ *
 * Pure
 * ------------------------------------------------------------------ */

/** joinDate + months − 1 day, the day clamped to the target month's length (31 Jan + 1 month → 28/29 Feb). */
export function defaultProbationEnd(joinDate: string, months: number): string {
  const [y, m, d] = joinDate.split("-").map(Number);
  const targetMonthIndex = m - 1 + months;
  const ty = y + Math.floor(targetMonthIndex / 12);
  const tm = (targetMonthIndex % 12) + 1;
  // A wrong joining date of one person must not stop the list and the nightly run of everybody.
  if (ty > 9999) return "9999-12-31";
  const lastDay = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  const same = `${ty}-${String(tm).padStart(2, "0")}-${String(Math.min(d, lastDay)).padStart(2, "0")}`;
  return addDaysKey(same, -1);
}

export interface ProbationFacts {
  joinDate: string | null;
  probationEndDate: string | null;
  confirmedAt: string | null;
}

/** A default probation that ended this long ago, never confirmed and never set by hand, predates tracking. */
export const SETTLED_AFTER_DAYS = 90;

/**
 * The end in force, whether it was extended past the default, and the status on `today`. Pure.
 * `settled`: the default end passed more than SETTLED_AFTER_DAYS ago with no confirmation and no
 * end set by hand. That is someone who joined before probation was tracked (switching it on in an
 * existing workspace must not call everyone "overdue"), so the list and the profile leave them out.
 */
export function probationState(f: ProbationFacts, months: number, today: string, reminderDays: number) {
  const defaultEnd = f.joinDate ? defaultProbationEnd(f.joinDate, months) : null;
  const endDate = f.probationEndDate ?? defaultEnd;
  const extended = Boolean(f.probationEndDate && defaultEnd && f.probationEndDate > defaultEnd);
  const settled = Boolean(!f.confirmedAt && !f.probationEndDate && endDate && endDate < addDaysKey(today, -SETTLED_AFTER_DAYS));
  let status: ProbationStatus;
  if (f.confirmedAt) status = "CONFIRMED";
  else if (!endDate) status = "UNKNOWN";
  else if (endDate < today) status = "OVERDUE";
  else if (endDate <= addDaysKey(today, reminderDays)) status = "DUE";
  else status = "ON_PROBATION";
  return { endDate, defaultEnd, extended, status, settled };
}

/* ------------------------------------------------------------------ *
 * Gate
 * ------------------------------------------------------------------ */

export async function isProbationOn(): Promise<boolean> {
  if (!(await getAttendanceSettings()).probationEnabled) return false;
  return isPlanningCapabilityAllowed(requireTenantContext().orgId, "hrPoliciesEnabled");
}

export async function assertProbationOn(): Promise<void> {
  if (!(await isPlanningCapabilityAllowed(requireTenantContext().orgId, "hrPoliciesEnabled"))) {
    throw new AppError(403, "Probation tracking is part of HR policies, which are not included in this plan.", { code: "PROBATION_NOT_IN_PLAN" });
  }
  if (!(await getAttendanceSettings()).probationEnabled) {
    throw new AppError(403, "Probation tracking is off for this workspace. A super admin can enable it in Workspace Settings → Attendance & Leave.", {
      code: "PROBATION_OFF"
    });
  }
}

/** Plan 5 D5 (C5): SUPER_ADMIN and ADMIN by role, as before; HR and HR_ADMIN, and anyone else, only through the
 *  hr:manage key. Pinned in tests/unit/hrms-roles.test.ts against the seeded grants. */
export function assertProbationActor(actor: Pick<ProbationActor, "role" | "permissions">): void {
  if (!mayManageProbation(actor)) throw new AppError(403, "Only administrators and HR can manage probation.", { code: "PROBATION_FORBIDDEN" });
}

/* ------------------------------------------------------------------ *
 * Reads
 * ------------------------------------------------------------------ */

const PERSON_SELECT = {
  id: true,
  name: true,
  email: true,
  employeeCode: true,
  designation: true,
  department: true,
  employmentType: true,
  joinDate: true,
  probationEndDate: true,
  probationConfirmedAt: true,
  managerId: true,
  timezone: true
} as const;

type PersonRow = {
  id: string;
  name: string;
  email: string;
  employeeCode: string | null;
  designation: string | null;
  department: string | null;
  employmentType: string | null;
  joinDate: Date | null;
  probationEndDate: Date | null;
  probationConfirmedAt: Date | null;
  managerId: string | null;
  timezone: string | null;
};

function factsOf(p: PersonRow): ProbationFacts {
  return {
    joinDate: p.joinDate ? toKey(p.joinDate) : null,
    probationEndDate: p.probationEndDate ? toKey(p.probationEndDate) : null,
    confirmedAt: p.probationConfirmedAt?.toISOString() ?? null
  };
}

const rulesOf = (s: { probationMonths?: number | null; probationReminderDays?: number | null }) => ({ months: Number(s.probationMonths ?? 3), reminderDays: Number(s.probationReminderDays ?? 14) });
const settingsOf = async () => rulesOf(await getAttendanceSettings());

function publicProbation(p: PersonRow, months: number, today: string, reminderDays: number, managerName: string | null) {
  const facts = factsOf(p);
  const state = probationState(facts, months, today, reminderDays);
  return {
    userId: p.id,
    name: p.name,
    email: p.email,
    employeeCode: p.employeeCode,
    designation: p.designation,
    department: p.department,
    employmentType: p.employmentType,
    managerName,
    joinDate: facts.joinDate,
    confirmedAt: facts.confirmedAt,
    ...state
  };
}

type ProbationView = ReturnType<typeof publicProbation>;

/** One row of the list: the 7.6 view, plus the plan 5 extras (D17), null unless People (HR) core is on. */
export type ProbationListRow = ProbationView & { hrms: HrProbationListExtras | null };

export interface ProbationListResult {
  months: number;
  reminderDays: number;
  counts: { overdue: number; due: number; onProbation: number; unknown: number; settled: number };
  people: ProbationListRow[];
}

/** What a row without extras shows while People (HR) core is on: nothing waiting, reviews not shown. */
const NO_EXTRAS: HrProbationListExtras = { pendingExtension: false, reviews: null };

/** Plan 5 D17: the extras per row, only with People (HR) core on (a control-plane read, outside any transaction). */
async function listExtras(actor: ProbationActor, rows: readonly ProbationView[], today: string): Promise<Map<string, HrProbationListExtras> | null> {
  if (!(await isHrmsModuleOn("core"))) return null;
  const people = rows.map((r) => ({ userId: r.userId, joinDate: r.joinDate, endDate: r.endDate, confirmed: r.status === "CONFIRMED", settled: r.settled }));
  return hrProbationListExtras(actor, people, today);
}

/** The probations the list shows as due or overdue, by end date (programme phase 9). Empty while probation is off. The caller has checked who asks. */
export async function listProbationDue(now: Date = new Date()): Promise<Array<{ managerId: string | null; endDate: string }>> {
  const settings = await prisma.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { probationEnabled: true, probationMonths: true, probationReminderDays: true } });
  if (!settings?.probationEnabled || !(await isPlanningCapabilityAllowed(requireTenantContext().orgId, "hrPoliciesEnabled"))) return [];
  const { months, reminderDays } = rulesOf(settings);
  const today = todayKeyFor(now, null, serverTimezone);
  const people = await prisma.user.findMany({
    where: { ...COUNTED_PEOPLE, OR: [{ joinDate: { not: null } }, { probationEndDate: { not: null } }], probationConfirmedAt: null },
    select: { managerId: true, joinDate: true, probationEndDate: true }
  });
  return people
    .flatMap((p) => {
      const { status, settled, endDate } = probationState({ joinDate: p.joinDate ? toKey(p.joinDate) : null, probationEndDate: p.probationEndDate ? toKey(p.probationEndDate) : null, confirmedAt: null }, months, today, reminderDays);
      return !settled && endDate !== null && (status === "DUE" || status === "OVERDUE") ? [{ managerId: p.managerId, endDate }] : [];
    })
    .sort((a, b) => a.endDate.localeCompare(b.endDate));
}

/**
 * Everyone whose probation is tracked: not confirmed, plus people confirmed in the last 90 days so a
 * confirmation does not vanish from the list the moment it is made. Probation managers only (D5; the route
 * checks too). With People (HR) core on, each row gains `hrms` (D17).
 */
export async function listProbation(actor: ProbationActor, now: Date = new Date()): Promise<ProbationListResult> {
  await assertProbationOn();
  assertProbationActor(actor);
  const { months, reminderDays } = await settingsOf();
  const since = new Date(now.getTime() - 90 * 86_400_000);
  const people = await prisma.user.findMany({
    where: {
      ...COUNTED_PEOPLE,
      OR: [{ joinDate: { not: null } }, { probationEndDate: { not: null } }],
      AND: [{ OR: [{ probationConfirmedAt: null }, { probationConfirmedAt: { gte: since } }] }]
    },
    select: PERSON_SELECT,
    orderBy: { name: "asc" },
    take: 2000
  });
  const managerIds = [...new Set(people.map((p) => p.managerId).filter((x): x is string => Boolean(x)))];
  const managers = managerIds.length ? await prisma.user.findMany({ where: { id: { in: managerIds } }, select: { id: true, name: true } }) : [];
  const nameOf = new Map(managers.map((m) => [m.id, m.name]));
  const today = todayKeyFor(now, null, serverTimezone);
  const all = people.map((p) => publicProbation(p, months, today, reminderDays, p.managerId ? (nameOf.get(p.managerId) ?? null) : null));
  const rows = all.filter((r) => !r.settled);
  // Overdue first, then due, then the rest by end date: the order things need deciding in.
  const rank: Record<ProbationStatus, number> = { OVERDUE: 0, DUE: 1, ON_PROBATION: 2, UNKNOWN: 3, CONFIRMED: 4 };
  rows.sort((a, b) => rank[a.status] - rank[b.status] || (a.endDate ?? "9999").localeCompare(b.endDate ?? "9999"));
  const extras = await listExtras(actor, rows, today);
  return {
    months,
    reminderDays,
    counts: {
      overdue: rows.filter((r) => r.status === "OVERDUE").length,
      due: rows.filter((r) => r.status === "DUE").length,
      onProbation: rows.filter((r) => r.status === "ON_PROBATION").length,
      unknown: rows.filter((r) => r.status === "UNKNOWN").length,
      // Joined before probation was tracked: not listed (see probationState).
      settled: all.length - rows.length
    },
    people: rows.map((r) => ({ ...r, hrms: extras ? (extras.get(r.userId) ?? NO_EXTRAS) : null }))
  };
}

/** The person's own probation (Profile). Null when probation is off or not tracked for them. */
export async function myProbation(userId: string, now: Date = new Date()) {
  if (!(await isProbationOn())) return null;
  const { months, reminderDays } = await settingsOf();
  const p = await prisma.user.findUnique({ where: { id: userId }, select: PERSON_SELECT });
  if (!p) return null;
  const view = publicProbation(p, months, todayKeyFor(now, p.timezone, serverTimezone), reminderDays, null);
  return view.status === "UNKNOWN" || view.settled ? null : view;
}

/* ------------------------------------------------------------------ *
 * Decisions
 * ------------------------------------------------------------------ */

async function loadPerson(userId: string): Promise<PersonRow> {
  const p = await prisma.user.findFirst({ where: { id: userId, ...COUNTED_PEOPLE }, select: PERSON_SELECT });
  if (!p) throw new AppError(404, "User not found");
  return p;
}

/** Nobody signs off their own probation; a super admin (the workspace owner) may, as with leave, unless `strict` (plan 5
 *  review SF2: with People (HR) core and probation on, nobody confirms their own, a super admin included, matching the
 *  person view's can.confirm and the extension request's maker rule). Ids compare as the database does
 *  (case-insensitively), so a re-cased id is still yourself. */
function assertNotSelf(actor: { id: string; role: string }, userId: string, strict = false): void {
  if (sameUserId(actor.id, userId) && (actor.role !== "SUPER_ADMIN" || strict)) {
    throw new AppError(403, "You cannot confirm or extend your own probation. Ask another administrator.", { code: "PROBATION_SELF_DECISION" });
  }
}

/** Plan 5 D8: confirm lost to lock contention (it waits on the same User row as an extension request or its
 *  decision): nothing was written, and trying again is safe. */
const probationBusy = () => new AppError(409, "Someone else is changing this person's probation. Try again.", { code: "HR_REQUEST_BUSY" });

const noticePerson = (p: PersonRow) => ({ id: p.id, name: p.name, managerId: p.managerId });

/**
 * Plan 5 D8, plan 6 D7, under the subject's lock, People (HR) core on: a waiting extension is 409 PROBATION_EXTENSION_PENDING (as
 * before), a waiting PROBATION_TERMINATE is 409 PROBATION_DECISION_PENDING. (With core off no such request can be approved, the
 * engine's module gate, so a leftover one blocks nothing and is not read.)
 */
async function assertNoProbationDecisionPending(tx: Prisma.TransactionClient, userId: string, now: Date): Promise<void> {
  if ((await pendingProbationExtensionUserIds([userId], tx, now)).size > 0) {
    throw new AppError(409, "An extension is waiting for approval. Reject or cancel it in HR approvals before confirming.", { code: "PROBATION_EXTENSION_PENDING" });
  }
  if ((await pendingProbationDecisionUserIds([userId], tx, now)).size > 0) {
    throw new AppError(409, "A decision about this probation is waiting for approval. Reject or cancel it in HR approvals before confirming.", {
      code: "PROBATION_DECISION_PENDING"
    });
  }
}

export interface ConfirmProbationOptions {
  /** Gap fix C5: confirm without the extended final review. Needs hr:approve; recorded on the audit row only when used. */
  overrideReason?: string | null;
}

/** Gap fix C5: the settings the final-review rule reads, before the transaction (plain tenant reads). */
async function finalReviewSettings() {
  const [{ months }, hrms] = await Promise.all([settingsOf(), getHrmsSettings()]);
  return { months, checkpoints: hrms.probationReviewCheckpoints };
}

/**
 * Plan 5 D8. The gate, the actor and the self rule first; then ONE READ COMMITTED transaction: the subject's and
 * the actor's User rows FOR UPDATE in one ascending statement (D13: the actor's row too, because the audit insert
 * share-locks it), the re-read, the already-confirmed and pending-extension refusals, the write and its audit row.
 * The notices go after the commit.
 *
 * Gap fix C5 (People (HR) on): after an APPROVED extension, a confirm before the new end needs the extended final review
 * submitted (hr-probation/final-review-gate.ts, read under the subject's lock), else 409 PROBATION_FINAL_REVIEW_REQUIRED, unless
 * an hr:approve holder sends `overrideReason` (403 PROBATION_OVERRIDE_FORBIDDEN for anyone else, before any read). A used
 * override puts the reason on the hr.probation_confirmed row; an unneeded one is dropped.
 */
export async function confirmProbation(actor: ProbationActor, userId: string, note: string | null, now: Date = new Date(), options: ConfirmProbationOptions = {}) {
  await assertProbationOn();
  assertProbationActor(actor);
  const overrideReason = options.overrideReason?.trim() || null;
  if (overrideReason !== null && !actor.permissions.includes(permissions.HR_APPROVE)) throw probationOverrideForbidden();
  // Control plane: read before the transaction, never under the lock (D1). With probation asserted on above, it is
  // People (HR) core's switch.
  const strict = await probationNeedsRequest();
  assertNotSelf(actor, userId, strict);
  const found = await loadPerson(userId);
  // Again on the LOADED row's id (Task 6 review): a route id the collation pads or folds can find your own row.
  assertNotSelf(actor, found.id, strict);
  const reviewRule = strict ? await finalReviewSettings() : null;
  const today = todayKeyFor(now, null, serverTimezone);
  const p = await hrSubjectTransaction(async (tx) => {
    await lockProfileSubject(tx, found.id, actor.id);
    const locked = await tx.user.findFirst({ where: { id: found.id, ...COUNTED_PEOPLE }, select: PERSON_SELECT });
    if (!locked) throw new AppError(404, "User not found");
    if (locked.probationConfirmedAt) throw new AppError(409, `${locked.name}'s employment is already confirmed.`, { code: "PROBATION_ALREADY_CONFIRMED" });
    // With People (HR) core off no PROBATION_EXTEND can be approved (the engine's module gate), so a leftover PENDING
    // one blocks nothing and is not read.
    if (strict) await assertNoProbationDecisionPending(tx, locked.id, now);
    // Plan 6 D7, D8: an open exit refuses a confirm whatever the switches (an accepted exit outlives a switch-off, D1).
    if (await hasOpenHrExit(locked.id, tx)) throw hrExitOpen();
    // Gap fix C5: the extended final review, under the lock (a review submit takes no User lock: one landing meanwhile is
    // simply not seen, and the confirm is refused; trying again sees it).
    const facts = factsOf(locked);
    const overridden =
      reviewRule !== null &&
      (await isFinalReviewMissing(tx, {
        userId: locked.id,
        joinDate: facts.joinDate,
        confirmed: false,
        state: probationState(facts, reviewRule.months, today, 0),
        checkpoints: reviewRule.checkpoints,
        today
      }));
    if (overridden && overrideReason === null) throw probationFinalReviewRequired();
    // The row is locked FOR UPDATE and was just read unconfirmed, so this conditional update always lands (the old
    // "changed while you were confirming" 409 was unreachable and is gone).
    await tx.user.updateMany({ where: { id: locked.id, probationConfirmedAt: null }, data: { probationConfirmedAt: now } });
    await auditTx(tx, actor.id, "hr.probation_confirmed", "User", locked.id, { note: note?.trim() || null, overrideReason: overridden ? overrideReason : null });
    return locked;
  }, probationBusy);
  const dateLabel = todayKeyFor(now, p.timezone, serverTimezone);
  runInBackground(noticeProbationConfirmed(noticePerson(p), dateLabel), "hr.probation");
  const { months, reminderDays } = await settingsOf();
  return publicProbation({ ...p, probationConfirmedAt: now }, months, dateLabel, reminderDays, null);
}

/**
 * The legacy direct extension. Plan 5 D9: while People (HR) core and probation are on, 409
 * PROBATION_EXTEND_NEEDS_REQUEST and nothing is written (HR asks through PROBATION_EXTEND instead). Otherwise as
 * before; the notices (with the reason, in the app only) go after the write.
 */
export async function extendProbation(actor: ProbationActor, userId: string, endDate: string, reason: string, now: Date = new Date()) {
  await assertProbationOn();
  assertProbationActor(actor);
  assertNotSelf(actor, userId);
  if (await probationNeedsRequest()) {
    throw new AppError(409, "With People (HR) on, an extension needs a second person's approval. Use Request extension.", { code: "PROBATION_EXTEND_NEEDS_REQUEST" });
  }
  const p = await loadPerson(userId);
  // Again on the LOADED row's id (Task 6 review), as confirmProbation does.
  assertNotSelf(actor, p.id);
  const { months, reminderDays } = await settingsOf();
  const today = todayKeyFor(now, p.timezone, serverTimezone);
  const current = probationState(factsOf(p), months, today, reminderDays);
  if (p.probationConfirmedAt) throw new AppError(409, `${p.name}'s employment is already confirmed; there is no probation to extend.`, { code: "PROBATION_ALREADY_CONFIRMED" });
  if (!current.endDate) throw new AppError(422, `Set ${p.name}'s join date first, so the probation has a start.`, { code: "PROBATION_NO_JOIN_DATE" });
  if (endDate <= current.endDate) throw new AppError(422, `The new end date must be after the current one (${current.endDate}).`, { code: "PROBATION_END_NOT_LATER" });
  if (endDate > addDaysKey(today, 366)) throw new AppError(422, "A probation can be extended by at most a year at a time.", { code: "PROBATION_END_TOO_FAR" });
  // Plan 6 D7, D8: someone with an open exit is leaving; their probation is not extended (whatever the switches).
  if (await hasOpenHrExit(p.id)) throw hrExitOpen();
  await prisma.user.update({ where: { id: p.id }, data: { probationEndDate: dayStart(endDate), probationReminderFor: null } });
  await audit(actor.id, "hr.probation_extended", "User", p.id, { from: current.endDate, to: endDate, reason: reason.trim() });
  // The in-app notice carries the reason (it is the written record the policy asks for); the email does not (D11).
  runInBackground(noticeProbationExtended(noticePerson(p), { from: current.endDate, to: endDate, reason: reason.trim() }), "hr.probation");
  const updated = await loadPerson(p.id);
  return publicProbation(updated, months, today, reminderDays, null);
}

/* ------------------------------------------------------------------ *
 * Reminder (daily worker)
 * ------------------------------------------------------------------ */

/**
 * Once per person per end date: "X's probation ends on D" to the manager, else to the HR digest recipients
 * (plan 5 D5: active humans holding one role granting hr:manage AND hr:view, by permission key, never a role
 * name; plain ADMIN holds no hr:* key, spec C3). Sent as `hr.probation_reminder`, so it never reaches the audit BCC. Claimed with a
 * conditional update on User.probationReminderFor, so overlapping runs remind once.
 */
export async function runProbationReminders(now: Date = new Date()): Promise<number> {
  if (!(await isProbationOn())) return 0;
  const { months, reminderDays } = await settingsOf();
  const people = await prisma.user.findMany({
    where: { ...COUNTED_PEOPLE, probationConfirmedAt: null, OR: [{ joinDate: { not: null } }, { probationEndDate: { not: null } }] },
    select: { ...PERSON_SELECT, probationReminderFor: true },
    take: 5000
  });
  let sent = 0;
  for (const p of people) {
    const today = todayKeyFor(now, p.timezone, serverTimezone);
    const state = probationState(factsOf(p), months, today, reminderDays);
    if (state.status !== "DUE" || !state.endDate) continue;
    if (p.probationReminderFor && toKey(p.probationReminderFor) === state.endDate) continue;
    const claimed = await prisma.user.updateMany({
      where: { id: p.id, OR: [{ probationReminderFor: null }, { probationReminderFor: { not: dayStart(state.endDate) } }] },
      data: { probationReminderFor: dayStart(state.endDate) }
    });
    if (claimed.count !== 1) continue;
    const manager = p.managerId ? await prisma.user.findFirst({ where: { id: p.managerId, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true } }) : null;
    // Final review N3: an HR holder with no manager is never reminded about their own probation.
    const recipients = manager ? [manager] : (await loadHrDigestRecipients()).filter((r) => !sameUserId(r.id, p.id));
    for (const r of recipients) {
      const subject = `${p.name}'s probation ends on ${state.endDate}`;
      const message = `${p.name}'s probation ends on ${state.endDate}. Confirm their employment, or extend the probation in writing, before then.`;
      await dispatchNotification({
        userId: r.id,
        category: "hr.probation_reminder",
        title: subject,
        body: message,
        link: "/app/people/probation",
        email: { templateKey: "hr.probation", vars: { name: r.name, subject, message }, fallback: { subject, html: templates.hrNotice({ name: r.name, subject, message }) } },
        metadata: { probationUserId: p.id }
      });
    }
    sent++;
  }
  return sent;
}
