/**
 * HRMS phase 7 (plan 7 D17): the payroll notices, in-app and email.
 *
 * WHO:
 *   - a lock request (sent or sent again): every eligible checker, the hr:approve holders but the requester; when there
 *     is none, the S2 fallback set (super admins) while "Let a super admin approve" is on. Category hr.payroll_action.
 *   - locked or sent back: the requester and every hr:payroll holder, never the actor. Category hr.payroll.
 *   - re-opened (the PAYROLL_REOPEN handler's afterApproved): the maker and every hr:payroll holder, never the checker.
 *     Category hr.payroll. (The engine's own hr.change_* notices tell the checkers a re-open waits.)
 *   - last month is ready (runPayrollReadyNotice, module on): every hr:payroll holder. Category hr.payroll_action.
 *   Recipients are ACTIVE humans, never an AI agent; roles are HELD roles (User.roleId and every UserRole row).
 *
 * WHAT (fixed copy): the in-app notice may name the actor and the month. The EMAIL never carries a figure, a count, a
 * name of anyone in the month, a note or a reason: "Payroll for November 2026 is waiting for your approval. Open
 * TimeSphere to check it." Both categories start with "hr.", so they are exempt from the super-admin audit BCC (C10).
 *
 * Never throws: every failure is logged by user id (or month) and error code only, and never undoes the action.
 * Callers hand these to runInBackground after their commit.
 */
import { permissions } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { eligibleCheckerIds } from "../hr-change/hr-change.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { getHrmsSettings } from "../hrms-settings.service.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification, type NotificationCategory } from "../notify.service.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { ACTIVE_PERSON_WHERE } from "../people-visibility.service.js";

const LOG = "[hr.payroll]";
const OUTCOME = "hr.payroll" satisfies NotificationCategory;
const ACTION = "hr.payroll_action" satisfies NotificationCategory;

/** The month page (People > Payroll). */
export const payrollMonthLink = (month: string) => `/app/people/payroll/${month}`;

interface Person {
  id: string;
  name: string;
}

const ACTIVE_HUMAN = ACTIVE_PERSON_WHERE;

/** Active humans holding (any held role) a role granted `key`. */
function holdersWhere(key: string): Prisma.UserWhereInput {
  const grants: Prisma.RoleWhereInput = { permissions: { some: { permission: { key } } } };
  return { ...ACTIVE_HUMAN, OR: [{ role: grants }, { userRoles: { some: { role: grants } } }] };
}

/** D17: the payroll team: active humans holding a role granted hr:payroll, with the timezone the ready notice needs. */
export async function payrollTeam(): Promise<Array<{ id: string; name: string; timezone: string | null }>> {
  return prisma.user.findMany({ where: holdersWhere(permissions.HR_PAYROLL), select: { id: true, name: true, timezone: true }, orderBy: { id: "asc" } });
}

async function namesOf(ids: readonly string[]): Promise<Person[]> {
  if (ids.length === 0) return [];
  return prisma.user.findMany({ where: { id: { in: [...ids] }, ...ACTIVE_HUMAN }, select: { id: true, name: true } });
}

async function nameOf(id: string): Promise<string> {
  const row = await prisma.user.findUnique({ where: { id }, select: { name: true } });
  return row?.name?.trim() || "Someone";
}

async function sendOne(
  to: Person,
  category: NotificationCategory,
  inApp: { title: string; body: string },
  email: { subject: string; message: string },
  month: string
): Promise<boolean> {
  try {
    await dispatchNotification({
      userId: to.id,
      category,
      title: inApp.title,
      body: inApp.body,
      link: payrollMonthLink(month),
      metadata: { month },
      email: {
        templateKey: category,
        vars: { name: to.name, subject: email.subject, message: email.message },
        fallback: { subject: email.subject, html: templates.hrNotice({ name: to.name, subject: email.subject, message: email.message }) }
      }
    });
    return true;
  } catch (error) {
    console.error(`${LOG} notice failed for user ${to.id}: ${errorCodeOf(error)}`);
    return false;
  }
}

async function sendAll(
  recipients: readonly Person[],
  category: NotificationCategory,
  inApp: { title: string; body: string },
  email: { subject: string; message: string },
  month: string
): Promise<void> {
  for (const to of recipients) await sendOne(to, category, inApp, email, month);
}

/** D17: the people who could approve a lock asked for by `requesterId`: regular checkers, else the fallback set. */
export async function lockCheckerRecipients(requesterId: string): Promise<Person[]> {
  const [{ regular, superAdmins }, settings] = await Promise.all([eligibleCheckerIds([requesterId]), getHrmsSettings()]);
  if (regular.length > 0) return namesOf(regular);
  return namesOf(settings.checkerFallbackToSuperAdmin ? superAdmins : []);
}

/** A month was sent (or sent again) for lock approval: every eligible checker is told. Never throws. */
export async function noticeLockRequested(month: string, requesterId: string): Promise<void> {
  try {
    const label = payrollMonthLabel(month);
    const [actor, recipients] = await Promise.all([nameOf(requesterId), lockCheckerRecipients(requesterId)]);
    await sendAll(
      recipients,
      ACTION,
      { title: `${label} is waiting for lock approval`, body: `${actor} sent ${label} for lock approval.` },
      { subject: `Payroll for ${label} is waiting for your approval`, message: "Open TimeSphere to check it." },
      month
    );
  } catch (error) {
    console.error(`${LOG} lock request notices failed for ${month}: ${errorCodeOf(error)}`);
  }
}

/** The requester and the payroll team, never the actor. */
async function outcomeRecipients(actorId: string, alsoId: string | null): Promise<Person[]> {
  const team = await payrollTeam();
  const extra = alsoId && !team.some((p) => sameUserId(p.id, alsoId)) ? await namesOf([alsoId]) : [];
  return [...team, ...extra].filter((p) => !sameUserId(p.id, actorId));
}

const OUTCOME_COPY: Record<"locked" | "sent_back" | "reopened", (actor: string, label: string) => { title: string; body: string; subject: string }> = {
  locked: (actor, label) => ({ title: `${label} payroll is locked`, body: `${actor} approved and locked ${label}.`, subject: `Payroll for ${label} was locked` }),
  sent_back: (actor, label) => ({
    title: `${label} was sent back`,
    body: `${actor} sent ${label} back. Open the month to see why.`,
    subject: `Payroll for ${label} was sent back`
  }),
  reopened: (actor, label) => ({ title: `${label} payroll was re-opened`, body: `${actor} approved re-opening ${label} for corrections.`, subject: `Payroll for ${label} was re-opened` })
};

/** D17: a month was locked, sent back or re-opened. To `requesterId` (the requester or the re-open's maker) and the
 *  payroll team, never the actor. Never throws. */
export async function noticeLockOutcome(month: string, outcome: "locked" | "sent_back" | "reopened", actorId: string, requesterId: string | null): Promise<void> {
  try {
    const label = payrollMonthLabel(month);
    const [actor, recipients] = await Promise.all([nameOf(actorId), outcomeRecipients(actorId, requesterId)]);
    const copy = OUTCOME_COPY[outcome](actor, label);
    await sendAll(recipients, OUTCOME, { title: copy.title, body: copy.body }, { subject: copy.subject, message: "Open TimeSphere to see it." }, month);
  } catch (error) {
    console.error(`${LOG} ${outcome} notices failed for ${month}: ${errorCodeOf(error)}`);
  }
}

/** D17: "last month is ready" to one payroll team member: the in-app notice may say what is pending; the email never
 *  carries a count. True when it was handed to the pipeline. */
export async function noticeMonthReady(to: { id: string; name: string | null }, month: string, pendingText: string): Promise<boolean> {
  const label = payrollMonthLabel(month);
  return sendOne(
    { id: to.id, name: to.name ?? "" },
    ACTION,
    { title: `${label} is ready for payroll review`, body: pendingText },
    { subject: `Payroll for ${label} is ready to review`, message: "Open TimeSphere to check it." },
    month
  );
}
