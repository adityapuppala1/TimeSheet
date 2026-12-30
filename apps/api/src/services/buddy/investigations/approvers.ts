/**
 * What people are told about investigations, and since when the approvers count. How somebody becomes one: proposals.ts.
 *
 * OTHERS ARE TOLD of every change of the list, and when investigations are switched on or off: all super admins, and all old and new approvers. The notices are written in
 * the same transaction: no change without them. They name every change of how people sign in of the last 90 days, because nobody was told of one that came before there were
 * approvers. The mails follow after it, and can fail.
 *
 * THE SAME PEOPLE ARE TOLD when somebody changes how others sign in (services/sign-in-changes.ts): it could be to approve in their place.
 *
 * WHILE THE PART IS NOT RELEASED (BUDDY_NOT_READY) nothing is recorded and nobody is told. The three days begin with the first save after that.
 */
import type { Prisma } from "@prisma/client";
import { BUDDY_INVESTIGATIONS_PAGE, BUDDY_NOT_READY, type BuddySettings } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { templates } from "../../mail-templates.js";
import { sendMail } from "../../mail.service.js";
import { dispatchTransactional, emailPreferenceKey, getGlobalNotificationSettings, unmutedEmailAddresses } from "../../notify.service.js";
import { signInMarks } from "../../sign-in-people.js";
import { HOLDS_SUPER_ADMIN, PERSON } from "../reports/reviewers.js";
import { separatePeople } from "../../separate-people.js";
import { afterWait, whyTheyCant, workspaceChanges } from "./people.js";
import { dbNow } from "./log.js";

const CATEGORY = "buddy.investigation";
export interface InvestigationNotice {
  userIds: string[];
  title: string;
  text: string;
  /** It warns of somebody who may be acting as another person, so it is mailed whatever the workspace switched off, and in these words. */
  warning?: true;
}

export function wordsFor(list: boolean, before: BuddySettings, after: BuddySettings): Omit<InvestigationNotice, "userIds"> {
  const switched = before.investigationsEnabled !== after.investigationsEnabled;
  const state = after.investigationsEnabled ? "on" : "off";
  if (!switched) return { title: "The approvers of investigations were changed", text: "Somebody changed who may approve investigations in Buddy Chat. If you did not expect this, ask your super admins." };
  return { title: `Investigations were switched ${state}`, text: `Investigations in Buddy Chat were switched ${state}${list ? ", and who may approve them was changed" : ""}. If you did not expect this, ask your super admins.` };
}

const CHANGES: Record<string, string> = {
  SSO_GOOGLE: "sign-in with Google",
  SSO_MICROSOFT: "sign-in with Microsoft",
  SSO_SAML: "single sign-on (SAML)",
  SSO_LDAP: "sign-in through the directory (LDAP)",
  AUTH_METHOD: "the ways to sign in",
  MAIL_SERVER: "the mail server",
  MAIL_TEXT: "the text of a mail about signing in"
};
/** Of one person. */
const CHANGES_OF: Record<string, (whose: string) => string> = {
  PASSWORD: (whose) => `changed the password of ${whose}`,
  RESET_LINK: (whose) => `changed the password of ${whose} with an emailed link`,
  EMAIL: (whose) => `changed the email address of ${whose}`,
  ACTIVE: (whose) => `made the account of ${whose} active again`,
  CREATED: (whose) => `made the account of ${whose}`,
  ROLE: (whose) => `gave ${whose} a role with more rights`,
  TYPE: (whose) => `changed the account type of ${whose}`
};
const SHOWN = { days: 90, max: 12 };
/** One line for each kind of change, the newest first: for the whole workspace, and of these people. */
export async function signInChangesOf(tx: Prisma.TransactionClient, userIds: string[]): Promise<string[]> {
  const from = new Date((await dbNow(tx)).getTime() - SHOWN.days * 86_400_000);
  const rows = await tx.signInChange.findMany({ where: { at: { gt: from }, OR: [{ ofId: null }, { ofId: { in: userIds } }] }, orderBy: { id: "desc" }, distinct: ["what", "byId", "ofId"], select: { what: true, byId: true, ofId: true, at: true } });
  const names = new Map((await tx.user.findMany({ where: { id: { in: rows.flatMap((r) => [r.byId ?? [], r.ofId ?? []].flat()) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const nameOf = (id: string | null) => (id === null ? "Somebody outside the workspace" : (names.get(id) ?? "Somebody who has left"));
  return rows.map((r) => {
    const did = r.ofId === null ? `changed ${CHANGES[r.what] ?? "how people sign in"}` : (CHANGES_OF[r.what]?.(nameOf(r.ofId)) ?? `changed how ${nameOf(r.ofId)} signs in`);
    return `${nameOf(r.byId)} ${did} (${r.at.toISOString().slice(0, 10)})`;
  });
}
/** The same as a sentence behind a notice. */
export async function recentChanges(tx: Prisma.TransactionClient, userIds: string[]): Promise<string> {
  const all = await signInChangesOf(tx, userIds);
  if (all.length === 0) return ` Nobody changed how people sign in within the last ${SHOWN.days} days.`;
  const lines = all.slice(0, SHOWN.max);
  if (all.length > SHOWN.max) lines.push(`and ${all.length - SHOWN.max} more`);
  return ` Changes of how people sign in within the last ${SHOWN.days} days: ${lines.join("; ")}.`;
}

/** The settings with only those approvers who were confirmed. Anybody else in there was chosen before the part was released. */
export async function confirmedOnly(db: Prisma.TransactionClient, settings: BuddySettings): Promise<BuddySettings> {
  if (BUDDY_NOT_READY.investigationsEnabled !== undefined) return settings;
  const confirmed = (await db.buddyInvestigationApprover.findMany({ select: { userId: true } })).map((a) => a.userId);
  return { ...settings, investigationApproverIds: settings.investigationApproverIds.filter((id) => confirmed.includes(id)) };
}

export async function superAdminsAnd(tx: Prisma.TransactionClient, ids: string[]): Promise<string[]> {
  return (await tx.user.findMany({ where: { ...PERSON, OR: [...HOLDS_SUPER_ADMIN, { id: { in: ids } }] }, select: { id: true } })).map((row) => row.id);
}
/** In the transaction of what it tells of, so there is never one without the other, and never two. Its mail goes after the commit (mailInvestigationNotice), once, and can fail. */
export async function writeNotice(tx: Prisma.TransactionClient, notice: InvestigationNotice): Promise<InvestigationNotice> {
  await tx.notification.createMany({ data: notice.userIds.map((userId) => ({ userId, title: notice.title, body: notice.text, category: CATEGORY, link: BUDDY_INVESTIGATIONS_PAGE })) });
  return notice;
}

/** `ofId`: the approver whose sign-in somebody else changed. null: it was changed for the whole workspace. null comes back when there is nobody to tell. */
export async function tellSignInChanged(tx: Prisma.TransactionClient, ofId: string | null): Promise<InvestigationNotice | null> {
  if (BUDDY_NOT_READY.investigationsEnabled !== undefined) return null;
  const approvers = (await tx.buddyInvestigationApprover.findMany({ select: { userId: true } })).map((a) => a.userId);
  if (approvers.length === 0 || (ofId !== null && !approvers.includes(ofId))) return null;
  const what = ofId === null ? "how people sign in to this workspace, or the mails that belong to it" : "how one of the approvers signs in, or made the account active again";
  return writeNotice(tx, {
    userIds: await superAdminsAnd(tx, approvers),
    title: "How people sign in was changed",
    text: `Somebody changed ${what}. Whoever this affects can't decide about investigations in Buddy Chat, or read for one, for three days. If you did not expect this, ask your super admins.`,
    warning: true
  });
}

/** The notices are there already. One mail for each, so that nobody sees who else got it. */
export async function mailInvestigationNotice({ userIds, title, text, warning }: InvestigationNotice): Promise<void> {
  try {
    if (warning) {
      const people = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { email: true } });
      await Promise.all(people.map(({ email }) => sendMail({ to: email, subject: title, html: templates.buddyInvestigation({ title, text }), template: CATEGORY, skipBcc: true })));
      return;
    }
    const field = emailPreferenceKey(CATEGORY);
    const settings = (await getGlobalNotificationSettings()) as unknown as Record<string, unknown>;
    if (field && !settings[field]) return;
    const people = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { email: true } });
    const addresses = await unmutedEmailAddresses(CATEGORY, people.map((p) => p.email));
    await Promise.all(addresses.map((to) => dispatchTransactional({ to, templateKey: CATEGORY, vars: { title, text }, fallback: { subject: title, html: templates.buddyInvestigation({ title, text }) }, preferenceKey: field ?? undefined, skipBcc: true })));
  } catch (error) {
    console.error(`[buddy-investigations] mails could not be sent: ${errorCodeOf(error)}`);
  }
}

/** For the settings screen: "counts from ...", later when somebody changed how they sign in since, and why they can't decide about anything. */
export async function approversSince(): Promise<{ id: string; countsFrom: string; cantDecide: string | null }[]> {
  const rows = await prisma.buddyInvestigationApprover.findMany({ orderBy: { userId: "asc" } });
  if (rows.length === 0) return [];
  const people = await separatePeople(prisma, rows.map((a) => a.userId));
  const marks = await signInMarks(prisma, rows.map((a) => a.userId));
  const changes = await workspaceChanges(prisma, await dbNow(prisma));
  return rows.map((a) => {
    const all = [a.since, marks(a.userId).changedAt, changes(a.userId)].flatMap((d) => d ?? []);
    const tie = people.tie({ choices: [{ approver: { id: a.userId }, proposer: { id: a.chosenById, behind: a.chosenBehind, then: true }, confirmer: { id: a.confirmedById, behind: a.confirmedBehind, then: true } }] });
    return { id: a.userId, countsFrom: afterWait(new Date(Math.max(...all.map((d) => d.getTime())))).toISOString(), cantDecide: whyTheyCant(tie) };
  });
}
