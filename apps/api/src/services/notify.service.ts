/**
 * Single fan-out point for every in-app + email notification. `dispatchNotification()` always
 * writes the in-app `Notification` row (so the bell menu never misses anything), then only
 * sends the matching email if that category's `GlobalNotificationSettings` field is on —
 * `SETTINGS_FIELD` is the category -> settings-column map that makes that lookup generic
 * instead of a giant if/else per category. Adding a new notification (e.g. `digest.weekly`)
 * means adding one union member, one SETTINGS_FIELD entry, and one GlobalNotificationSettings
 * column — everything else (the admin toggle UI, the dispatch gating) follows automatically
 * because WorkspaceSettings.tsx renders its toggle list from `notificationPreferenceKeys`.
 * `dispatchTransactional()` is the sibling for mail that isn't tied to a registered User at all
 * (e.g. the email-intake confirmation reply to an external sender's address).
 */
import {
  isEmailRoleMuted,
  resolveHeldRoles,
  type EmailRoleMutes,
  type NotificationPreferences,
  type RoleName
} from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { sendMail } from "./mail.service.js";
import { renderEmailTemplate } from "./template-store.service.js";
import { templates } from "./mail-templates.js";
import { lazyCreateSettings } from "../utils/lazy-create-settings.js";
import { tenantBaseUrl } from "./workspace-directory.service.js";

export type NotificationCategory =
  | "timesheet.submitted"
  /** The APPROVER's side of a submission: an entry waiting on their decision. Its own category (and
   *  template) since audit 2026-10 R3 — it used to be `timesheet.submitted` with the names swapped.
   *  See SETTINGS_FIELD for which toggle gates it and why. */
  | "timesheet.awaiting_review"
  | "timesheet.approved"
  | "timesheet.rejected"
  | "sla.breach"
  | "escalation"
  | "deadline.reminder"
  | "reminder.daily"
  | "reminder.escalation"
  /** V17 A4: "you haven't punched in yet" at GlobalAttendanceSettings.punchInReminderHour. */
  | "reminder.punch_in"
  /** V17 Phase B: a leave request is waiting on this approver (manager, or the admin pool). */
  | "leave.requested"
  /** V17 Phase B: the requester's leave request was approved or rejected. */
  | "leave.decided"
  | "ticket.assigned"
  | "ticket.status_changed"
  | "ticket.commented"
  /** V12 8.1: somebody @mentioned this person in a ticket comment. Shares the comment email
   *  preference (see SETTINGS_FIELD) — a person who muted comment mail has muted this too. */
  | "ticket.mentioned"
  /** V12 8.3: a comment was assigned to this person as an action item / the item they assigned
   *  was resolved. Both share the comment email preference like mentions do. */
  | "ticket.comment_assigned"
  | "ticket.comment_resolved"
  | "ticket.sla_breach"
  | "ticket.escalation"
  | "ticket.needs_review"
  | "digest.weekly"
  | "digest.practice_update"
  | "ticket.closed_digest"
  /** A scan proved a claimed fix did not hold. Goes far wider than `ticket.closed_digest` — see
   *  security-report.service.ts#sendTicketReopenedDigest for who and why. */
  | "ticket.reopened_digest"
  /** In-app ONLY — see the `null` in SETTINGS_FIELD. A claimed fix ran out of its grace window with
   *  no qualifying scan. Deliberately has no email leg: "nothing has been proven either way" is the
   *  weakest message this system sends, and an inbox is where weak messages teach people to ignore
   *  the strong ones. The ticket comment the sweep posts carries the full explanation. */
  | "security.verification_unverified"
  | "digest.security_weekly"
  | "face.enrollment_required"
  | "face.enrollment_reminder"
  | "face.verification_flagged"
  | "face.review_overdue"
  | "face.data_deleted"
  | "face.entitlement_lost"
  | "digest.identity_weekly"
  | "digest.bug_pattern"
  | "ticket.stale_nudge"
  | "maintenance.scheduled"
  | "ai.autonomy_applied"
  /** In-app ONLY — see the `null` in SETTINGS_FIELD. Raised when a reviewer edits somebody
   *  else's timesheet entry, so the change never happens silently behind the author's back. */
  | "timesheet.updated"
  /** In-app ONLY — see the `null` in SETTINGS_FIELD. Raised when an approver sends an APPROVED entry
   *  back to the queue (POST /timesheets/:id/reopen), with their reason. */
  | "timesheet.reopened"
  /** In-app ONLY, and deliberately so — see the `null` in SETTINGS_FIELD. "The workspace is now
   *  running vX.Y.Z" is news, not correspondence: emailing every user of every tenant on every
   *  upgrade is the kind of send that gets a domain filtered, and no category in the email role
   *  matrix covers product announcements. Raised once per version per workspace by
   *  services/release-announce.service.ts. */
  | "release.published"
  /** In-app ONLY, deliberately. Raised by the Workflow Studio for news: a flow ran for the first
   *  time, or a step notified somebody. News does not need an email; a thing WAITING on somebody
   *  does, and that is `workflow.approval` below. */
  | "workflow.attention"
  /** A workflow has stopped at a gate and is waiting for this person to decide. The one workflow
   *  message with an email leg, because it is the only one that BLOCKS. */
  | "workflow.approval"
  /** Weekly, to a goal's owner: which of their goals are off track and which periods are closing. */
  | "goal.digest"
  /* --- Change management. Every one of these except the digest is a direct consequence of an
     action somebody took, which is this codebase's test for whether a message ships enabled. --- */
  /** A change has been raised and needs assessment or approval. */
  | "change.submitted"
  /** Sent to an approver the moment their step in a change's chain opens. */
  | "change.approval_requested"
  /** The board said yes — sent to the requester, implementer and watchers. */
  | "change.approved"
  /** The board said no, with the rejecting approver's comment. */
  | "change.rejected"
  /** An approved change has been given a window. */
  | "change.scheduled"
  /** The implementation window opens shortly — sent a day out and an hour out. */
  | "change.window_reminder"
  /** Work on an approved change has begun. */
  | "change.implementation_started"
  /** A change finished implementing, with its outcome. */
  | "change.completed"
  /** A change failed or was rolled back — sent to admins as well as the parties. */
  | "change.failed"
  /** A change is waiting on its post-implementation review. */
  | "change.pir_due"
  /** A change's window collides with a freeze period. */
  | "change.freeze_conflict"
  /** An approval has sat undecided past the workspace's approval SLA. */
  | "change.overdue_approval"
  /** Monday digest to change managers: next week's calendar, last week's outcomes. */
  | "digest.change_weekly"
  /** Somebody from the company's domain asked to join this workspace (signup Phase 1). In-app only
   *  here; the super admins' email is a transactional `workspace.join_request`, sent by the
   *  join-request service, because a request a person is waiting on must not be mutable away. */
  | "join.requested"
  /** In-app ONLY, to the super admins: somebody's first SSO sign-in created their account
   *  ("just-in-time" provisioning — auth.service.ts#provisionSsoUser). It was silent until now, and
   *  the people who can undo it should hear about it; news, not something to wait on, so no email. */
  | "sso.user_provisioned"
  /** V28, in-app ONLY: colleagues sent this person wishes on their birthday or work anniversary. ONE
   *  row per occasion, updated with the count as more arrive (celebrations.service.ts#notifyCelebrant),
   *  so a popular birthday is one line in the bell, never an inbox flood. */
  | "celebration.wishes";

interface EmailPayload {
  templateKey: string;
  vars: Record<string, string | number | undefined | null>;
  /** Compiled fallback used when no DB override exists. */
  fallback: { subject: string; html: string };
}

interface DispatchArgs {
  userId: string;
  category: NotificationCategory;
  title: string;
  body: string;
  link?: string;
  email?: EmailPayload;
  metadata?: Record<string, unknown>;
}

/**
 * `null` marks a category with NO email leg and therefore no toggle to gate — it exists only as a
 * bell-menu row. Written as an explicit null rather than an omission so the `Record` still forces
 * every new category to make the choice, and so that giving one of them an email payload later is
 * a visible edit here (adding the settings column) instead of an ungated send.
 */
const SETTINGS_FIELD: Record<NotificationCategory, string | null> = {
  "timesheet.submitted": "emailTimesheetSubmitted",
  // The approval REQUEST rides the approval-SLA toggle, not the receipt's. Same recipient (the
  // submitter's manager), same subject (an entry waiting on their decision), and the first rung of
  // the ladder that toggle already governs: request → SLA breached → escalation. Sharing the
  // receipt's toggle meant muting receipts for managers who also log time silenced the one email
  // asking them to decide. There is no column of its own; adding one is a schema change.
  "timesheet.awaiting_review": "emailSlaBreach",
  "timesheet.approved": "emailTimesheetApproved",
  "timesheet.rejected": "emailTimesheetRejected",
  "sla.breach": "emailSlaBreach",
  "escalation": "emailEscalation",
  "deadline.reminder": "emailDeadlineReminder",
  "reminder.daily": "emailDailyReminder",
  "reminder.escalation": "emailDailyEscalation",
  "reminder.punch_in": "emailPunchInReminder",
  "leave.requested": "emailLeaveRequested",
  "leave.decided": "emailLeaveDecided",
  "ticket.assigned": "emailTicketAssigned",
  "ticket.status_changed": "emailTicketStatusChanged",
  "ticket.commented": "emailTicketCommented",
  "ticket.mentioned": "emailTicketCommented",
  "ticket.comment_assigned": "emailTicketCommented",
  "ticket.comment_resolved": "emailTicketCommented",
  "ticket.sla_breach": "emailTicketSlaBreach",
  "ticket.escalation": "emailTicketEscalation",
  "ticket.needs_review": "emailTicketNeedsReview",
  "digest.weekly": "emailWeeklyDigest",
  "digest.practice_update": "emailPracticeUpdate",
  "ticket.closed_digest": "emailTicketClosedDigest",
  "ticket.reopened_digest": "emailTicketReopenedDigest",
  "security.verification_unverified": null,
  "digest.security_weekly": "emailSecurityWeeklyDigest",
  "face.enrollment_required": "emailFaceEnrollmentRequired",
  "face.enrollment_reminder": "emailFaceEnrollmentReminder",
  "face.verification_flagged": "emailFaceVerificationFlagged",
  "face.review_overdue": "emailFaceReviewOverdue",
  "face.data_deleted": "emailFaceDataDeleted",
  "face.entitlement_lost": "emailFaceEntitlementLost",
  "digest.identity_weekly": "emailIdentityWeeklyDigest",
  "digest.bug_pattern": "emailBugPatternDigest",
  "ticket.stale_nudge": "emailTicketStaleNudge",
  "maintenance.scheduled": "emailMaintenanceScheduled",
  "ai.autonomy_applied": "emailAiAutonomyApplied",
  "timesheet.updated": null,
  "timesheet.reopened": null,
  "release.published": null,
  "workflow.attention": null,
  "join.requested": null,
  "sso.user_provisioned": null,
  "celebration.wishes": null,
  "workflow.approval": "emailWorkflowApproval",
  "goal.digest": "emailGoalDigest",
  "change.submitted": "emailChangeSubmitted",
  "change.approval_requested": "emailChangeApprovalRequested",
  "change.approved": "emailChangeApproved",
  "change.rejected": "emailChangeRejected",
  "change.scheduled": "emailChangeScheduled",
  "change.window_reminder": "emailChangeWindowReminder",
  "change.implementation_started": "emailChangeImplementationStarted",
  "change.completed": "emailChangeCompleted",
  "change.failed": "emailChangeFailed",
  "change.pir_due": "emailChangePirDue",
  "change.freeze_conflict": "emailChangeFreezeConflict",
  "change.overdue_approval": "emailChangeOverdueApproval",
  "digest.change_weekly": "emailChangeWeeklyDigest"
};

const GLOBAL_ID = "global";

export async function getGlobalNotificationSettings() {
  // Lazily created on first read, so two concurrent reads on a workspace that has no row yet
  // both attempt the INSERT and the loser gets a P2002. See utils/lazy-create-settings.ts.
  return lazyCreateSettings(
    () => prisma.globalNotificationSettings.upsert({ where: { id: GLOBAL_ID }, update: {}, create: { id: GLOBAL_ID } }),
    () => prisma.globalNotificationSettings.findUnique({ where: { id: GLOBAL_ID } })
  );
}

export async function dispatchNotification(args: DispatchArgs) {
  const recipient = await prisma.user.findUnique({
    where: { id: args.userId },
    select: {
      id: true,
      email: true,
      status: true,
      deletedAt: true,
      role: { select: { name: true } },
      userRoles: { select: { role: { select: { name: true } } } }
    }
  });
  if (!recipient || recipient.deletedAt || recipient.status !== "ACTIVE") return;

  await prisma.notification.create({
    data: {
      userId: args.userId,
      title: args.title,
      body: args.body,
      category: args.category,
      link: args.link
    }
  });

  if (!args.email) return;

  const settings = await getGlobalNotificationSettings();
  const field = SETTINGS_FIELD[args.category];
  if (field && !(settings as any)[field]) return;

  // Per-role suppression, layered under the category toggle above. Note the ordering: the
  // in-app Notification row is already written, so a muted role still sees the alert in the
  // bell menu — we are only declining to also put it in their inbox. Managers/super admins
  // who don't log time but do approve it are the motivating case.
  //
  // A recipient can hold MORE than one role (see UserRole in schema.prisma) — suppress the email
  // only if EVERY held role is muted for this category, not just their primary one. Without this,
  // muting a broadcast-noise role like SUPER_ADMIN for a category would also silently kill mail
  // that reached this person for an unrelated, targeted reason (e.g. they are also someone's real
  // manager, resolved via managerId, and hold the MANAGER role too) — this was a real reported bug.
  const heldRoleNames = resolveHeldRoles(
    recipient.role.name as RoleName,
    recipient.userRoles.map((ur) => ur.role.name as RoleName)
  );
  const mutes = settings.emailRoleMutes as EmailRoleMutes | null;
  if (field && heldRoleNames.every((name) => isEmailRoleMuted(mutes, field as keyof NotificationPreferences, name))) {
    return;
  }

  // The EMAIL leg is deliberately fire-and-forget. This function runs inside user request
  // paths (submit, approve, status change, face verify), and a real SMTP round-trip costs
  // 1–3 seconds PER RECIPIENT — measured: a face verify that notified four reviewers took
  // 8.7s wall-clock with the sends awaited, ~200ms without. The in-app row above IS awaited
  // (it's one cheap insert and the bell menu must never miss it); the email is a delivery
  // channel whose outcome nothing in the response depends on — sendMail cannot throw (it
  // resolves a status object and records every attempt in EmailLog either way), so detaching
  // changes WHEN the email leaves, never whether failures are recorded. Tenant context
  // propagates into the detached chain via AsyncLocalStorage, so sendMail still resolves the
  // right org's SMTP settings.
  void (async () => {
    const enrichedVars = { ...args.email!.vars, appUrl: args.email!.vars.appUrl ?? tenantBaseUrl() };
    const rendered = await renderEmailTemplate(args.email!.templateKey, enrichedVars, args.email!.fallback);
    await sendMail({
      to: recipient.email,
      subject: rendered.subject,
      html: rendered.html,
      template: args.category,
      preferenceKey: field ?? undefined,
      metadata: args.metadata
    });
  })().catch((error) => {
    console.error(`[notify] detached email send failed for ${args.category}:`, (error as Error).message);
  });
}

/**
 * One in-app row for many people at once, for a category that has NO email leg.
 *
 * WHY THIS EXISTS ALONGSIDE `dispatchNotification`: that function is per-recipient by necessity —
 * it reads the user to decide whether to email them and which role mutes apply. A workspace-wide
 * announcement has no email leg to decide anything about, so paying two queries per employee to
 * arrive at "write the row" is arithmetic, not safety. The recipient filtering that matters
 * (active, not deleted) is the caller's `where` clause on the same `User` table.
 *
 * The `null` assertion is the invariant, not a formality: giving `category` an email payload later
 * means adding a SETTINGS_FIELD column, and this path would have silently skipped the gate.
 */
export async function dispatchInAppToMany(args: {
  userIds: string[];
  category: NotificationCategory;
  title: string;
  body: string;
  link?: string;
}): Promise<number> {
  if (SETTINGS_FIELD[args.category] !== null) {
    throw new Error(`dispatchInAppToMany refuses "${args.category}": it has an email leg, use dispatchNotification`);
  }
  if (args.userIds.length === 0) return 0;

  const created = await prisma.notification.createMany({
    data: args.userIds.map((userId) => ({
      userId,
      title: args.title,
      body: args.body,
      category: args.category,
      link: args.link
    }))
  });
  return created.count;
}

export async function dispatchTransactional(args: {
  /** May be a comma-separated list of addresses (nodemailer/most SMTP servers accept this
   *  directly as the `to` header) — used by the ticket-closed digest to put the closer and
   *  their manager both as primary recipients rather than cc'ing one of them. */
  to: string;
  templateKey: string;
  vars: Record<string, string | number | undefined | null>;
  fallback: { subject: string; html: string };
  /** Real Cc, not the hidden super-admin bcc — see mail.service.ts#SendArgs.cc. */
  cc?: string[];
  /** "The rendered body carries a credential." Set it on anything that emails a reset link or a
   *  generated password — see mail.service.ts#SendArgs.sensitive for what it changes and why. */
  sensitive?: boolean;
  /** Extra headers and a fixed Message-ID — see mail.service.ts#SendArgs.headers. */
  headers?: Record<string, string>;
  messageId?: string;
  /** The category's settings field (`emailPreferenceKey`), when the send belongs to one. Without
   *  it the super-admin audit BCC cannot tell what kind of mail this is and ignores its own mute. */
  preferenceKey?: string;
}) {
  if (!args.to) {
    return { ok: false, status: "SKIPPED" as const, errorMessage: "Recipient missing" };
  }
  const enrichedVars = { ...args.vars, appUrl: args.vars.appUrl ?? tenantBaseUrl() };
  const rendered = await renderEmailTemplate(args.templateKey, enrichedVars, args.fallback);
  return sendMail({
    to: args.to,
    cc: args.cc,
    subject: rendered.subject,
    html: rendered.html,
    template: args.templateKey,
    sensitive: args.sensitive,
    headers: args.headers,
    messageId: args.messageId,
    preferenceKey: args.preferenceKey
  });
}

/** The settings field — and so the preference key and the role-mute column — a category's email
 *  is governed by, or null for a category with no email toggle. */
export function emailPreferenceKey(category: NotificationCategory): string | null {
  return SETTINGS_FIELD[category] ?? null;
}

/**
 * The addresses a category's email may go to once per-role mutes are applied — for senders that
 * build their own recipient lists and go through `dispatchTransactional` (one mail, a real To and
 * Cc) rather than `dispatchNotification` (one person at a time, which applies the mutes itself).
 *
 * THE SAME RULE as `dispatchNotification`: a workspace member is left out only when EVERY role
 * they hold is muted for the category. An address that is nobody in the workspace is kept — a
 * role mute is a statement about roles, and an outside recipient has none.
 *
 * WHY IT EXISTS: the ticket-closed and "fix did not hold" security digests CC every admin and
 * never consulted the mutes, so unticking ADMIN and SUPER_ADMIN for those categories on the
 * Email channels screen changed nothing.
 */
export async function unmutedEmailAddresses(category: NotificationCategory, addresses: string[]): Promise<string[]> {
  const field = SETTINGS_FIELD[category];
  if (!field || addresses.length === 0) return addresses;
  const settings = await getGlobalNotificationSettings();
  const mutes = settings?.emailRoleMutes as EmailRoleMutes | null;
  if (!mutes) return addresses;

  const people = await prisma.user.findMany({
    where: { email: { in: addresses } },
    select: { email: true, role: { select: { name: true } }, userRoles: { select: { role: { select: { name: true } } } } }
  });
  const muted = new Set(
    people
      .filter((person) =>
        resolveHeldRoles(person.role.name as RoleName, person.userRoles.map((ur) => ur.role.name as RoleName)).every((name) =>
          isEmailRoleMuted(mutes, field as keyof NotificationPreferences, name)
        )
      )
      .map((person) => person.email.toLowerCase())
  );
  return addresses.filter((address) => !muted.has(address.toLowerCase()));
}

export { templates };
