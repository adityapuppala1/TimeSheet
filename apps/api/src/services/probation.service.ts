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
 * NOTICES go through the `hr.probation` category, which shares the `leave.decided` email toggle (so one
 * switch still governs them) but is exempt from the audit BCC (every `hr.*` category is). The reminder
 * goes through `hr.probation_reminder` (the leave-requested toggle), also BCC-exempt. The extension's REASON stays in the app
 * (an email is copied to the super-admin BCC and outlives the decision).
 */
import { z } from "zod";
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

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const dayStart = (k: string) => new Date(`${k}T00:00:00.000Z`);

export const confirmBody = z.object({ note: z.string().trim().max(1000).optional() }).strict();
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
    throw new AppError(403, "Probation tracking is part of HR policies, which are not included in this plan.");
  }
  if (!(await getAttendanceSettings()).probationEnabled) {
    throw new AppError(403, "Probation tracking is off for this workspace. A super admin can enable it in Workspace Settings → Attendance & Leave.");
  }
}

/** HR and HR_ADMIN (who get the no-manager reminder) act on probation too; ADMIN keeps the access it had.
 *  Pinned in tests/unit/hrms-roles.test.ts: the hr:manage holders seeded by tenantRoleGrants, plus ADMIN. */
export const PROBATION_MANAGER_ROLES: ReadonlySet<string> = new Set(["SUPER_ADMIN", "ADMIN", "HR", "HR_ADMIN"]);

export function assertProbationRole(role: string): void {
  if (!PROBATION_MANAGER_ROLES.has(role)) throw new AppError(403, "Only administrators and HR can manage probation.");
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

async function settingsOf() {
  const s = await getAttendanceSettings();
  return { months: Number(s.probationMonths ?? 3), reminderDays: Number(s.probationReminderDays ?? 14) };
}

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

/**
 * Everyone whose probation is tracked: not confirmed, plus people confirmed in the last 90 days so a
 * confirmation does not vanish from the list the moment it is made. Admins only (the route checks).
 */
export async function listProbation(now: Date = new Date()) {
  await assertProbationOn();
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
    people: rows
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

/** Nobody signs off their own probation; a super admin (the workspace owner) may, as with leave. */
function assertNotSelf(actor: { id: string; role: string }, userId: string): void {
  if (actor.id === userId && actor.role !== "SUPER_ADMIN") {
    throw new AppError(403, "You cannot confirm or extend your own probation. Ask another administrator.", { code: "PROBATION_SELF_DECISION" });
  }
}

async function noticeRecipients(p: PersonRow): Promise<Array<{ id: string; name: string; isPerson: boolean }>> {
  const out = [{ id: p.id, name: p.name, isPerson: true }];
  if (p.managerId) {
    const m = await prisma.user.findFirst({ where: { id: p.managerId, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true } });
    if (m) out.push({ ...m, isPerson: false });
  }
  return out;
}

export async function confirmProbation(actor: { id: string; role: string }, userId: string, note: string | null, now: Date = new Date()) {
  await assertProbationOn();
  assertProbationRole(actor.role);
  assertNotSelf(actor, userId);
  const p = await loadPerson(userId);
  if (p.probationConfirmedAt) throw new AppError(409, `${p.name}'s employment is already confirmed.`, { code: "PROBATION_ALREADY_CONFIRMED" });
  const claimed = await prisma.user.updateMany({ where: { id: p.id, probationConfirmedAt: null }, data: { probationConfirmedAt: now } });
  if (claimed.count !== 1) throw new AppError(409, "This person's probation changed while you were confirming it. Refresh and try again.");
  await audit(actor.id, "hr.probation_confirmed", "User", p.id, { note: note?.trim() || null });
  const dateLabel = todayKeyFor(now, p.timezone, serverTimezone);
  for (const r of await noticeRecipients(p)) {
    const subject = r.isPerson ? "Your employment has been confirmed" : `${p.name}'s employment has been confirmed`;
    const message = r.isPerson
      ? `Your probation is complete and your employment is confirmed with effect from ${dateLabel}.`
      : `${p.name}'s probation is complete and their employment is confirmed with effect from ${dateLabel}.`;
    await dispatchNotification({
      userId: r.id,
      category: "hr.probation",
      title: subject,
      body: message,
      link: r.isPerson ? "/app/profile" : "/app/attendance/org?view=probation",
      email: { templateKey: "hr.probation", vars: { name: r.name, subject, message }, fallback: { subject, html: templates.hrNotice({ name: r.name, subject, message }) } },
      metadata: { probationUserId: p.id }
    });
  }
  return publicProbation({ ...p, probationConfirmedAt: now }, (await settingsOf()).months, dateLabel, (await settingsOf()).reminderDays, null);
}

export async function extendProbation(actor: { id: string; role: string }, userId: string, endDate: string, reason: string, now: Date = new Date()) {
  await assertProbationOn();
  assertProbationRole(actor.role);
  assertNotSelf(actor, userId);
  const p = await loadPerson(userId);
  const { months, reminderDays } = await settingsOf();
  const today = todayKeyFor(now, p.timezone, serverTimezone);
  const current = probationState(factsOf(p), months, today, reminderDays);
  if (p.probationConfirmedAt) throw new AppError(409, `${p.name}'s employment is already confirmed; there is no probation to extend.`, { code: "PROBATION_ALREADY_CONFIRMED" });
  if (!current.endDate) throw new AppError(422, `Set ${p.name}'s join date first, so the probation has a start.`, { code: "PROBATION_NO_JOIN_DATE" });
  if (endDate <= current.endDate) throw new AppError(422, `The new end date must be after the current one (${current.endDate}).`, { code: "PROBATION_END_NOT_LATER" });
  if (endDate > addDaysKey(today, 366)) throw new AppError(422, "A probation can be extended by at most a year at a time.", { code: "PROBATION_END_TOO_FAR" });
  await prisma.user.update({ where: { id: p.id }, data: { probationEndDate: dayStart(endDate), probationReminderFor: null } });
  await audit(actor.id, "hr.probation_extended", "User", p.id, { from: current.endDate, to: endDate, reason: reason.trim() });
  for (const r of await noticeRecipients(p)) {
    const subject = r.isPerson ? "Your probation has been extended" : `${p.name}'s probation has been extended`;
    const message = r.isPerson
      ? `Your probation has been extended to ${endDate}. Your manager or HR will discuss the reasons and what is expected with you.`
      : `${p.name}'s probation has been extended from ${current.endDate} to ${endDate}.`;
    await dispatchNotification({
      userId: r.id,
      category: "hr.probation",
      title: subject,
      // The in-app notice carries the reason (it is the written record the policy asks for); the email does not.
      body: `${message} Reason: ${reason.trim()}`,
      link: r.isPerson ? "/app/profile" : "/app/attendance/org?view=probation",
      email: { templateKey: "hr.probation", vars: { name: r.name, subject, message }, fallback: { subject, html: templates.hrNotice({ name: r.name, subject, message }) } },
      metadata: { probationUserId: p.id }
    });
  }
  const updated = await loadPerson(p.id);
  return publicProbation(updated, months, today, reminderDays, null);
}

/* ------------------------------------------------------------------ *
 * Reminder (daily worker)
 * ------------------------------------------------------------------ */

/**
 * Who hears about a probation ending when the person has no active manager: the roles seeded with
 * hr:manage (`tenantRoleGrants` in prisma/seed.ts). Plain ADMIN holds no hr:* key (spec C3), so it is
 * not here. Matched on the primary role or a held UserRole.
 */
export const PROBATION_REMINDER_FALLBACK_ROLES = ["SUPER_ADMIN", "HR", "HR_ADMIN"] as const;

/**
 * Once per person per end date: "X's probation ends on D" to the manager, else to the hr:manage
 * holders. Sent as `hr.probation_reminder`, so it never reaches the audit BCC. Claimed with a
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
    const recipients = manager
      ? [manager]
      : await prisma.user.findMany({
          where: {
            status: "ACTIVE",
            deletedAt: null,
            isAgent: false,
            OR: [
              { role: { name: { in: [...PROBATION_REMINDER_FALLBACK_ROLES] as never } } },
              { userRoles: { some: { role: { name: { in: [...PROBATION_REMINDER_FALLBACK_ROLES] as never } } } } }
            ]
          },
          select: { id: true, name: true },
          take: 25
        });
    for (const r of recipients) {
      const subject = `${p.name}'s probation ends on ${state.endDate}`;
      const message = `${p.name}'s probation ends on ${state.endDate}. Confirm their employment, or extend the probation in writing, before then.`;
      await dispatchNotification({
        userId: r.id,
        category: "hr.probation_reminder",
        title: subject,
        body: message,
        link: "/app/attendance/org?view=probation",
        email: { templateKey: "hr.probation", vars: { name: r.name, subject, message }, fallback: { subject, html: templates.hrNotice({ name: r.name, subject, message }) } },
        metadata: { probationUserId: p.id }
      });
    }
    sent++;
  }
  return sent;
}
