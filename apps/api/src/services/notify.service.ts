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
import { randomUUID } from "node:crypto";
import { prisma } from "../config/prisma.js";
import { sendMail, type MailAttachment } from "./mail.service.js";
import { isNoticeHeldBack, keepReachable } from "./module-access.service.js";
import { isPrivateMail } from "./private-mail.js";
import { requestOf, tellPush } from "./push/hook.js";
import { errorCodeOf } from "../utils/error-code.js";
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
  /**
   * HRMS C10: probation confirm and extend notices (a confidential HR outcome). Never copied to the
   * audit BCC: every `hr.*` category is exempt (`skipsAuditBcc`). It shares the leave-decided email
   * toggle and role-mute row (`SETTINGS_FIELD`), so no new preference key exists.
   */
  | "hr.probation"
  /**
   * HRMS C10: "X's probation ends on D", to the manager or else the hr:manage holders (an action
   * request, so it shares the leave-requested toggle and role-mute row). Exempt from the audit BCC
   * like every `hr.*` category.
   */
  | "hr.probation_reminder"
  /**
   * HRMS 1b: an HR change is waiting on this checker. An action request, so it shares the
   * leave-requested toggle and role-mute row. Exempt from the audit BCC like every `hr.*` category.
   */
  | "hr.change_requested"
  /** HRMS 1b: the maker's change was approved, rejected or expired. Shares the leave-decided toggle. */
  | "hr.change_decided"
  /**
   * HRMS 1b (D8): the subject's notice that their own HR record was asked to change / was changed.
   * No toggle and no role mute (the S1 fraud guard must not be silenceable): an in-app row, and its
   * email is fixed copy sent by hr-change/notices.ts straight through `sendMail({ skipBcc: true })`
   * (never BCC'd, not an editable template), never through `dispatchNotification`.
   */
  | "hr.change_notice"
  /**
   * HRMS 3a (D16): one of the person's own HR documents was verified or not accepted. Fixed copy:
   * never the document type, the reason or a file name. Shares the leave-decided toggle like
   * `hr.change_decided`; exempt from the audit BCC like every `hr.*` category.
   */
  | "hr.document_decided"
  /**
   * HRMS 3b (D9, D10): some HR documents expire soon, from the daily expiry sweep: one notice per
   * person ("Some of your HR documents expire soon") and one digest per hr:manage holder ("Some HR
   * documents expire soon"). Fixed copy: never a type, a date or a count. It asks someone to act, so
   * it shares the leave-requested toggle like `hr.probation_reminder`; exempt from the audit BCC like
   * every `hr.*` category.
   */
  | "hr.document_expiring"
  /**
   * HRMS 3b (D16): a new policy or privacy notice version asks the people it applies to to accept it.
   * In-app ONLY (see the `null` in SETTINGS_FIELD): a company-wide email per version is mass mail,
   * and the app-wide banner carries the request anyway. Fixed copy that names no policy.
   */
  | "hr.policy_published"
  /**
   * HRMS 4a (D10): someone has new checklist tasks (a checklist started, HR gave them a task, or their
   * report's manager tasks followed them). In-app ONLY (see the `null` in SETTINGS_FIELD), like
   * `hr.policy_published`: the overdue digest is the only checklist mail. Fixed copy that names no
   * person, no task and no count.
   */
  | "hr.checklist_assigned"
  /**
   * An administrator did something the others should know about: decided a request of their own because nobody
   * else could, changed an approval chain, added a kiosk (admin-notices.ts). In-app ONLY (`null` below).
   */
  | "admin.notice"
  /**
   * HRMS 4a (D10): the daily overdue digest, one notice per assignee ("You have overdue checklist
   * tasks") and one per HR digest recipient for tasks nobody owns. Fixed copy: never a person, a task
   * or a count. It asks someone to act, so it shares the leave-requested toggle like
   * `hr.document_expiring`; exempt from the audit BCC like every `hr.*` category.
   */
  | "hr.checklist_overdue"
  /**
   * HRMS 6 (D16): an exit's outcome (accepted, withdrawn, rescinded, the last day changed, access ended), to the
   * person, their manager and the HR set. The email is fixed copy with no name, type, date or reason ("There's an
   * update about your employment."); the in-app row carries the name and the days, never a reason. Shares the
   * leave-decided toggle like `hr.probation`; exempt from the audit BCC like every `hr.*` category.
   */
  | "hr.exit"
  /**
   * HRMS 6 (D16): an exit asks someone to act: a resignation for the manager (or the HR set) to accept, or a
   * deactivation that was blocked. Same fixed-copy rule as `hr.exit`. Shares the leave-requested toggle like
   * `hr.probation_reminder`; exempt from the audit BCC like every `hr.*` category.
   */
  | "hr.exit_action"
  /**
   * HRMS 6 (D10, D16): the weekly retention digest to the hr:config holders ("Some HR records are due for review").
   * Fixed copy with one count (plan 6 D10: "<n> HR records are past their retention date."): never a name, a date or
   * a reason. It asks someone to act, so it shares the leave-requested toggle;
   * exempt from the audit BCC like every `hr.*` category.
   */
  | "hr.retention_due"
  /**
   * HRMS 7 (D17): a payroll outcome (a month locked, a lock request sent back, a month re-opened), to the requester and
   * the hr:payroll holders but the actor. The email is fixed copy with no figures, no names of the people in the month
   * and no reasons ("Payroll for November 2026 was locked. Open TimeSphere to see it."); the in-app row may name the
   * actor and the month. Shares the leave-decided toggle like `hr.probation`; exempt from the audit BCC like every
   * `hr.*` category.
   */
  | "hr.payroll"
  /**
   * HRMS 7 (D17): payroll asks someone to act: a month waits for lock approval or a re-open waits (to the eligible
   * checkers), or last month is ready (to the hr:payroll holders, with the module on). Same fixed-copy rule as
   * `hr.payroll`. Shares the leave-requested toggle like `hr.probation_reminder`; exempt from the audit BCC like every
   * `hr.*` category.
   */
  | "hr.payroll_action"
  /**
   * HRMS programme phase 2 (D12): an approval request (a requisition or a position) waits for this person. The code and the title
   * only, never the reason or a person. Shares the leave-requested toggle like `hr.exit_action`; exempt from the audit BCC like
   * every `hr.*` category.
   */
  | "hr.approval_waiting"
  /** The same request was approved or rejected: to the requester. Shares the leave-decided toggle like `hr.exit`. */
  | "hr.approval_decided"
  /** Programme phase 3 (D12): a new application, to the job's recruiter. In-app only: the job's code and title, never the candidate. */
  | "hr.application_new"
  /** Programme phase 4 (D7): an interview was arranged, changed or called off, to its interviewers. The email with the .ics goes through
   *  dispatchTransactional: an invitation has no toggle. Job and round only, never the candidate. */
  | "hr.interview"
  /** Programme phase 4 (D12): feedback is due, to the interviewer. It asks someone to act, like hr.approval_waiting. */
  | "hr.feedback_due"
  /** Programme phase 4 (D12, D13, D26): what became of an offer or of missing feedback. In-app only: a code and a title, never the
   *  candidate or the pay. */
  | "hr.hiring_update"
  /** Programme phase 7 (D16): something moved in HR help, an HR case or a private report. The same words for both, to the person and
   *  to the committee, without metadata: admins read the email log. */
  | "hr.help_update"
  /** Programme phase 7 (D31): to the people who work on an HR case: new, answered or past its time. Code and category only. */
  | "hr.case_work"
  /** Programme phase 7 (D31): an expense claim was paid, or sent back by finance. The code only. */
  | "hr.expense_paid"
  | "hr.expense_returned"
  /** Programme phase 5 (D26, D28): equipment was issued to this person, or must come back. Its type and number only. */
  | "hr.asset"
  /** Programme phase 5 (D12, D19, D20): joining, in-app only: a joiner asked something, details were decided, a letter is ready. */
  | "hr.joining_update"
  /** Programme phase 8 (D26): exits and pay. Fixed copy: never the leaver, a type, a reason or an amount.
   *  A department has something to sign off; a settlement is due; work was handed over to this person. */
  | "hr.exit_clearance"
  | "hr.exit_settlement"
  | "hr.exit_handover"
  /** To the person, on the first day of a pay record they may see. To managers and the maker of a pay review. */
  | "hr.pay_record"
  | "hr.pay_round"
  /** Programme phase 6 (D19): goals, reviews, feedback and improvement plans. The cycle's name and a count only. */
  | "hr.performance"
  | "hr.announcement"
  | "hr.survey"
  | "hr.training"
  /** A window opened, a choice was decided, HR has to look at a cover. Never a plan, an amount or a family member. */
  | "hr.benefits"
  /** A salary run waits for approval, was sent back or approved. Never an amount or a name from it. */
  | "hr.salary"
  /** An outside service: a check is finished, a letter came back, something could not be sent. Never a name or a result. */
  | "hr.service"
  /** Programme phase 9 (D21): HR reminds the people who have to act. The text is HR's own; the link goes to that person's own list. */
  | "hr.reminder"
  /** Programme phase 9: the weekly roster. News (a new roster, an answer to a swap), and what waits for this person (a swap). Never a
   *  name, a shift or a number. */
  | "attendance.roster"
  | "attendance.roster_action"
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
  /** To the super admins: the workspace crossed 80% or 95% of its file storage (storage-quota.service.ts).
   *  Once per crossing; at 100% new uploads are refused. The bell row is this category (no toggle: see the
   *  `null` in SETTINGS_FIELD); the email is the `storage.warning` template, sent transactionally like the
   *  billing mail, to the same super admins. */
  | "storage.warning"
  /** V28, in-app ONLY: colleagues sent this person wishes on their birthday or work anniversary. ONE
   *  row per occasion, updated with the count as more arrive (celebrations.service.ts#notifyCelebrant),
   *  so a popular birthday is one line in the bell, never an inbox flood. */
  | "celebration.wishes"
  /** What TimeSphere tells by itself (services/company-news/), in the app and by push, never by email: the person's own day, a day of somebody
   *  in their team, somebody new in it, and a holiday of their calendar. */
  | "celebration.own_day"
  | "celebration.team_day"
  | "team.new_colleague"
  | "holiday.tomorrow"
  /** Once a week (Monday, the manager's own timezone), "N unexplained days in your team": past working
   *  days with no punch, no leave and no reason (attendance-leave-guards.service.ts). ONE message per
   *  manager per week listing their direct reports; the email copy is ON by default (emailUnexplainedDayDigest). */
  | "attendance.unexplained_digest"
  /** The morning after a working day with no punch, no leave and no reason, to the person themselves
   *  (attendance-leave-guards.service.ts#runUnexplainedNudge). Swept only while its email copy
   *  (emailUnexplainedDayNudge) is on: the My attendance card is the in-app surface otherwise. */
  | "attendance.unexplained_day"
  /** "You are still punched in", once per person per day, N minutes after their shift end
   *  (attendance-punch-out.service.ts). The email copy is ON by default (emailPunchOutReminder). */
  | "reminder.punch_out"
  /** The sweep closed this person's forgotten punch-out at their shift end, with a link to request a
   *  correction (attendance-punch-out.service.ts). Once per record; emailed by default (emailAutoPunchOut). */
  | "attendance.auto_punch_out"
  /** Late marks (attendance-late-mark.service.ts): the person is one late punch-in away from a proposed
   *  leave deduction this month. Once per (month, late count); the email copy is ON by default. */
  | "attendance.late_mark_near"
  /** A late-mark deduction on the person's own balance was confirmed or reversed (emailed by default:
   *  their balance changed), or waived (in-app only). */
  | "attendance.late_mark_decided"
  /** To the administrators who can confirm: new late-mark proposals are waiting. At most one per admin
   *  per day, counts only; the email copy is ON by default. */
  | "attendance.late_mark_review"
  /** Payroll (payroll-lock.service.ts), to payroll admins: last month is ready to review, once a month
   *  on the first working day (email ON by default), and a payroll month was locked or unlocked (emailed). */
  | "attendance.payroll_ready"
  | "attendance.payroll_lock"
  /** Absence insights (absence-score.service.ts): a person newly crossed a Bradford factor band
   *  upward, to their manager and the admins. Once per person per band per rolling 52 weeks; NEVER to
   *  the person themselves. The email copy is ON by default (emailAbsenceScoreAlert). */
  | "attendance.absence_score"
  /** Leave lapse forecast (leave-liability.service.ts), to the person: days of their own leave will
   *  lapse at the leave-year end. Once per person per lead time per leave year; emailed by default
   *  (emailLeaveLapseWarning): it is their own entitlement. */
  | "leave.lapse_warning"
  /** To a manager, once per leave year at the first lead time: their direct reports with days that
   *  will lapse. The email copy is ON by default (emailLeaveLapseDigest). */
  | "leave.lapse_digest"
  /** To the administrators, 14 days before the leave-year end: totals of days that will lapse. The
   *  email copy is ON by default (emailLeaveLapseSummary). */
  | "leave.lapse_summary"
  /** Monday morning (the manager's own timezone), to a manager: the weekly summary of their direct
   *  reports, worded by the AI or a fixed template (attendance-ai-summary.service.ts). Once per manager
   *  per week (claimed). The email copy is ON by default (emailAiAttendanceSummary). */
  | "attendance.ai_weekly_summary"
  /** An attendance pattern changed sharply for one person (attendance-anomaly.service.ts), to their
   *  manager and the admins; NEVER to the person or a peer. Once per person per rule per 14 days. The
   *  email copy is ON by default (emailAttendanceAnomaly). */
  | "attendance.anomaly"
  /** Something is wrong with Buddy Chat, or is solved (services/buddy/dashboard/alerts.ts), to every super admin. Totals only: never a person, a chat
   *  or a group. Once for each problem and at most once a day; the email copy is ON by default (emailBuddyChatAlert). */
  | "buddy.alert"
  /** A reported message waits, to the reviewers it does not concern (services/buddy/reports/tell.ts). It names nobody. Email: emailBuddyChatAlert. */
  | "buddy.report"
  /** A request for an investigation waits, was decided, stopped or ends today, or the approvers were changed (services/buddy/investigations/), to whoever may look at it.
   *  Never to somebody involved, and it names nothing. Email: emailBuddyChatAlert. */
  | "buddy.investigation"
  /** To whoever reported a message: somebody looked at it. In-app only, and never what was decided. */
  | "buddy.report_looked_at";

interface EmailPayload {
  templateKey: string;
  vars: Record<string, string | number | undefined | null>;
  /** Compiled fallback used when no DB override exists. */
  fallback: { subject: string; html: string };
  /** Optional text/plain alternative sent alongside the HTML. Built from the same facts as the in-app
   *  row, so it stays true even when an administrator has restyled the HTML template. `{{appUrl}}` in
   *  it becomes the tenant's own host, as it does in the HTML; nothing else is substituted. */
  text?: string;
}

interface DispatchArgs {
  userId: string;
  category: NotificationCategory;
  title: string;
  body: string;
  link?: string;
  email?: EmailPayload;
  /** No row in the bell and no push, only the email: a receipt for something the person just did themselves. */
  emailOnly?: boolean;
  /** No push: the caller sends it itself, less often (celebrations-page.service.ts). */
  noPush?: boolean;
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
  // Same toggle and role-mute row as before the category moved off `leave.decided`.
  "hr.probation": "emailLeaveDecided",
  // The reminder asks someone to act, like a leave request does, and used to be sent as one.
  "hr.probation_reminder": "emailLeaveRequested",
  "hr.change_requested": "emailLeaveRequested",
  "hr.change_decided": "emailLeaveDecided",
  // In-app only here: the subject's email is transactional (D8), outside the toggles and mutes.
  "hr.change_notice": null,
  "hr.document_decided": "emailLeaveDecided",
  // A request to act (renew a document), like hr.probation_reminder.
  "hr.document_expiring": "emailLeaveRequested",
  // In-app only (plan 3b D16): no email leg, so no toggle.
  "hr.policy_published": null,
  // In-app only (plan 4a D10): the overdue digest is the one checklist mail.
  "hr.checklist_assigned": null,
  // In-app only: see admin-notices.ts.
  "admin.notice": null,
  // A request to act (overdue tasks), like hr.document_expiring.
  "hr.checklist_overdue": "emailLeaveRequested",
  // Plan 6 D16: outcomes like hr.probation; requests to act (and the retention digest) like hr.probation_reminder.
  "hr.exit": "emailLeaveDecided",
  "hr.exit_action": "emailLeaveRequested",
  "hr.retention_due": "emailLeaveRequested",
  // Plan 7 D17: outcomes like hr.probation; requests to act like hr.probation_reminder.
  "hr.payroll": "emailLeaveDecided",
  "hr.payroll_action": "emailLeaveRequested",
  // Programme phase 2 D12: a request to act, and its outcome.
  "hr.approval_waiting": "emailLeaveRequested",
  "hr.approval_decided": "emailLeaveDecided",
  // Programme phase 3 D12: in-app only. The emails to candidates go through dispatchTransactional.
  "hr.application_new": null,
  // Programme phase 4: the invitation email is transactional; the updates are in-app only.
  "hr.interview": null,
  "hr.feedback_due": "emailLeaveRequested",
  "hr.hiring_update": null,
  // Programme phase 7.
  "hr.help_update": "emailLeaveDecided",
  "hr.case_work": "emailLeaveRequested",
  "hr.expense_paid": "emailLeaveDecided",
  "hr.expense_returned": "emailLeaveDecided",
  // Programme phase 5: a request to act; the updates are in-app only.
  "hr.asset": "emailLeaveRequested",
  "hr.joining_update": null,
  // Programme phase 8 D26: requests to act; the pay record is an outcome.
  "hr.exit_clearance": "emailLeaveRequested",
  "hr.exit_settlement": "emailLeaveRequested",
  "hr.exit_handover": "emailLeaveRequested",
  "hr.pay_record": "emailLeaveDecided",
  "hr.pay_round": "emailLeaveRequested",
  // Programme phase 6 D19: mostly a request to act.
  "hr.performance": "emailLeaveRequested",
  // News from HR, a survey to answer, a course to take.
  "hr.announcement": "emailLeaveRequested",
  "hr.survey": "emailLeaveRequested",
  "hr.training": "emailLeaveRequested",
  "hr.benefits": "emailLeaveRequested",
  "hr.salary": "emailLeaveRequested",
  "hr.service": "emailLeaveRequested",
  // Programme phase 9: news like a decided request, and requests to act.
  "hr.reminder": "emailLeaveRequested",
  "attendance.roster": "emailLeaveDecided",
  "attendance.roster_action": "emailLeaveRequested",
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
  // Storage phase B: the bell row has no toggle. Its email is a plan-limit notice sent like the billing mail
  // (dispatchTransactional, template `storage.warning`, no audit BCC), not a per-person activity email.
  "storage.warning": null,
  "celebration.wishes": null,
  "celebration.own_day": null,
  "celebration.team_day": null,
  "team.new_colleague": null,
  "holiday.tomorrow": null,
  "attendance.unexplained_digest": "emailUnexplainedDayDigest",
  "attendance.unexplained_day": "emailUnexplainedDayNudge",
  "reminder.punch_out": "emailPunchOutReminder",
  "attendance.auto_punch_out": "emailAutoPunchOut",
  "attendance.late_mark_near": "emailLateMarkNear",
  "attendance.late_mark_decided": "emailLateMarkDecided",
  "attendance.late_mark_review": "emailLateMarkReview",
  "attendance.payroll_ready": "emailPayrollReady",
  "attendance.payroll_lock": "emailPayrollLock",
  "attendance.absence_score": "emailAbsenceScoreAlert",
  "leave.lapse_warning": "emailLeaveLapseWarning",
  "leave.lapse_digest": "emailLeaveLapseDigest",
  "leave.lapse_summary": "emailLeaveLapseSummary",
  "attendance.ai_weekly_summary": "emailAiAttendanceSummary",
  "attendance.anomaly": "emailAttendanceAnomaly",
  "buddy.alert": "emailBuddyChatAlert",
  "buddy.report": "emailBuddyChatAlert",
  "buddy.investigation": "emailBuddyChatAlert",
  "buddy.report_looked_at": null,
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

/**
 * Categories whose email is never copied to the super-admin audit BCC (`bccSuperAdminOnAllEmails`).
 *
 * That blanket switch exists for governance mail. These are attendance nudges about ONE person's own
 * day (or, for the digest, a manager's own team): copying every super admin on each of them is the
 * inbox flooding the role matrix was built to stop, and it would put an employee's attendance in
 * the inbox of people who are not their manager. A super admin still gets the email when they are
 * the person it is about, or the manager the digest is for, through the ordinary To line.
 *
 * Every `hr.*` category is exempt structurally (`skipsAuditBcc` checks the prefix): HR-confidential
 * mail is never copied to the audit BCC (HRMS anti-goal), and a new hr.* category needs no list edit.
 */
const NO_AUDIT_BCC: ReadonlySet<NotificationCategory> = new Set<NotificationCategory>([
  "reminder.punch_out",
  "attendance.auto_punch_out",
  "attendance.unexplained_day",
  "attendance.unexplained_digest",
  // Late marks: the first two are about the recipient's OWN month and balance. The review summary
  // goes to the super admins who can decide, so the audit BCC would only copy them a second time.
  "attendance.late_mark_near",
  "attendance.late_mark_decided",
  "attendance.late_mark_review",
  // Payroll: the recipients ARE the admin audience (the payroll-export role), so the audit BCC would
  // only copy the super admins a second time.
  "attendance.payroll_ready",
  "attendance.payroll_lock",
  // Absence score: a sensitive judgement about one person, for their manager and the admins only.
  // The audit BCC would copy it to every super admin whatever the role matrix says.
  "attendance.absence_score",
  // Leave lapse: the warning is about the recipient's OWN balance, the digest about a manager's own
  // team and the summary goes to the admins already. The audit BCC would copy an employee's balance
  // to every super admin.
  "leave.lapse_warning",
  "leave.lapse_digest",
  "leave.lapse_summary",
  // AI weekly summary: about a manager's own team, for that manager. Anomalies: a sensitive observation
  // about one person, for their manager and the admins only (like the absence score).
  "attendance.ai_weekly_summary",
  "attendance.anomaly",
  // The roster: about the recipient's own days, or a swap they have to answer.
  "attendance.roster",
  "attendance.roster_action",
  // Goes to every super admin already: the audit BCC would only send each of them more copies.
  "buddy.alert",
  // Not every reviewer gets it: a copy would show who did not, and so whom a report is about.
  "buddy.report",
  // The same: whoever is involved gets none.
  "buddy.investigation"
]);

/** True when a category's email goes to its recipient only, never to the audit BCC. */
export function skipsAuditBcc(category: NotificationCategory): boolean {
  return NO_AUDIT_BCC.has(category) || category.startsWith("hr.");
}

const GLOBAL_ID = "global";

export async function getGlobalNotificationSettings() {
  // Lazily created on first read, so two concurrent reads on a workspace that has no row yet
  // both attempt the INSERT and the loser gets a P2002. See utils/lazy-create-settings.ts.
  return lazyCreateSettings(
    () => prisma.globalNotificationSettings.upsert({ where: { id: GLOBAL_ID }, update: {}, create: { id: GLOBAL_ID } }),
    () => prisma.globalNotificationSettings.findUnique({ where: { id: GLOBAL_ID } })
  );
}

async function tellInApp({ userId, title, body, category, link, metadata, noPush }: DispatchArgs): Promise<void> {
  const id = randomUUID();
  await prisma.notification.create({ data: { id, userId, title, body, category, link } });
  // After the row, and without waiting: a push on the person's devices, when they switched it on (services/push/).
  if (!noPush) tellPush({ kind: "notices", category, notices: [{ id, userId, request: requestOf(category, metadata), link }] });
}

export async function dispatchNotification(args: DispatchArgs) {
  const recipient = await prisma.user.findUnique({
    where: { id: args.userId },
    select: {
      id: true,
      email: true,
      status: true,
      deletedAt: true,
      accountType: true,
      role: { select: { name: true } },
      userRoles: { select: { role: { select: { name: true } } } }
    }
  });
  if (!recipient || recipient.deletedAt || recipient.status !== "ACTIVE") return;

  // Roles & access: no notice and no mail about a module this person has lost in every role they hold
  // (module-access.service.ts). A cached read, and no work at all while nothing is switched off.
  const heldRoleNames = resolveHeldRoles(
    recipient.role.name as RoleName,
    recipient.userRoles.map((ur) => ur.role.name as RoleName)
  );
  if (await isNoticeHeldBack(heldRoleNames, { templateKey: args.email?.templateKey ?? args.category, link: args.link, accountType: recipient.accountType })) return;

  if (!args.emailOnly) await tellInApp(args);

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
    // Only `{{appUrl}}` is filled in the text part: the rest of it is literal, already-final wording.
    const text = args.email!.text?.replaceAll("{{appUrl}}", String(enrichedVars.appUrl ?? ""));
    await sendMail({
      to: recipient.email,
      subject: rendered.subject,
      html: rendered.html,
      ...(text ? { text } : {}),
      template: args.category,
      preferenceKey: field ?? undefined,
      metadata: args.metadata,
      ...(skipsAuditBcc(args.category) ? { skipBcc: true } : {})
    });
  })().catch((error) => {
    // A private notice is not named, and the message of its error is not repeated (see private-mail.ts).
    if (isPrivateMail(args.category)) console.error(`[notify] detached email send failed: ${errorCodeOf(error)}`);
    else console.error(`[notify] detached email send failed for ${args.category}:`, (error as Error).message);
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
  const userIds = await keepReachable(args.userIds, { templateKey: args.category, link: args.link });
  if (userIds.length === 0) return 0;

  const notices = userIds.map((userId) => ({ id: randomUUID(), userId }));
  const created = await prisma.notification.createMany({
    data: notices.map(({ id, userId }) => ({
      id,
      userId,
      title: args.title,
      body: args.body,
      category: args.category,
      link: args.link
    }))
  });
  tellPush({ kind: "notices", category: args.category, notices });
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
  /** Never copied to the super-admin audit BCC: for mail whose recipients ARE the super admins (the
   *  storage warning), where the BCC would only send them a second copy. */
  skipBcc?: boolean;
  /** See mail.service.ts#SendArgs.attachments. */
  attachments?: MailAttachment[];
  /** Kept on the email log's row: ids and codes only. */
  metadata?: Record<string, string>;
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
    preferenceKey: args.preferenceKey,
    ...(args.metadata ? { metadata: args.metadata } : {}),
    ...(args.attachments ? { attachments: args.attachments } : {}),
    ...(args.skipBcc ? { skipBcc: true } : {})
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
