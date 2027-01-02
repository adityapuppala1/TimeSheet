/**
 * What a push says, and what it opens. THE ONE PLACE where a payload is made.
 *
 * A push goes through a company outside, stays on a lock screen, and can be read by whoever stands beside it. So it says that there is news and
 * never what: no title or text of a notification, no ticket, group, amount, reason, candidate or report. HR notices say no more than "a
 * notification", not even that they are about HR, but for the few kinds in PLAIN_OF that everybody gets. Two exceptions, each only when the person asked for it: the name of who wrote a chat message, and with
 * "Decide from notifications" who asks for what, with a button (requests.ts, approve.ts).
 *
 * A new category must be given its area in AREA_OF, or it does not compile.
 */
import { createHash } from "node:crypto";
import type { PushArea } from "@timesheet/shared";
import type { NotificationCategory } from "../notify.service.js";
import { PLAIN_BYTES } from "./encrypt.js";

/** null: never a push. It can wait for the next visit, or it goes to everybody at once. */
export const AREA_OF: Record<NotificationCategory, PushArea | null> = {
  "timesheet.submitted": null,
  "timesheet.awaiting_review": "time",
  "timesheet.approved": "time",
  "timesheet.rejected": "time",
  "timesheet.updated": "time",
  "timesheet.reopened": "time",
  "sla.breach": "time",
  "escalation": "time",
  "deadline.reminder": "time",
  "reminder.daily": "time",
  "reminder.escalation": "time",
  "reminder.punch_in": "time",
  "reminder.punch_out": "time",
  "leave.requested": "time",
  "leave.decided": "time",
  "leave.lapse_warning": "time",
  "leave.lapse_digest": null,
  "leave.lapse_summary": null,
  "attendance.roster": "time",
  "attendance.roster_action": "time",
  "attendance.unexplained_digest": null,
  "attendance.unexplained_day": "time",
  "attendance.auto_punch_out": "time",
  "attendance.late_mark_near": "time",
  "attendance.late_mark_decided": "time",
  "attendance.late_mark_review": "time",
  "attendance.payroll_ready": "other",
  "attendance.payroll_lock": "other",
  "attendance.absence_score": "other",
  "attendance.ai_weekly_summary": null,
  "attendance.anomaly": "other",
  "ticket.assigned": "tickets",
  "ticket.status_changed": "tickets",
  "ticket.commented": "tickets",
  "ticket.mentioned": "tickets",
  "ticket.comment_assigned": "tickets",
  "ticket.comment_resolved": "tickets",
  "ticket.sla_breach": "tickets",
  "ticket.escalation": "tickets",
  "ticket.needs_review": "tickets",
  "ticket.closed_digest": null,
  "ticket.reopened_digest": null,
  "ticket.stale_nudge": "tickets",
  "workflow.attention": "tickets",
  "workflow.approval": "tickets",
  "goal.digest": null,
  "ai.autonomy_applied": "tickets",
  "change.submitted": "tickets",
  "change.approval_requested": "tickets",
  "change.approved": "tickets",
  "change.rejected": "tickets",
  "change.scheduled": "tickets",
  "change.window_reminder": "tickets",
  "change.implementation_started": "tickets",
  "change.completed": "tickets",
  "change.failed": "tickets",
  "change.pir_due": "tickets",
  "change.freeze_conflict": "tickets",
  "change.overdue_approval": "tickets",
  "digest.change_weekly": null,
  "digest.weekly": null,
  "digest.practice_update": null,
  "digest.security_weekly": null,
  "digest.identity_weekly": null,
  "digest.bug_pattern": null,
  "security.verification_unverified": "other",
  "face.enrollment_required": "other",
  "face.enrollment_reminder": "other",
  "face.verification_flagged": "other",
  "face.review_overdue": "other",
  "face.data_deleted": "other",
  "face.entitlement_lost": "other",
  "maintenance.scheduled": "other",
  "release.published": null,
  "join.requested": "other",
  "sso.user_provisioned": null,
  "storage.warning": "other",
  "celebration.wishes": "news",
  "celebration.own_day": "news",
  "celebration.team_day": "news",
  "team.new_colleague": "news",
  "holiday.tomorrow": "news",
  "admin.notice": "other",
  "buddy.alert": "other",
  "buddy.report": "other",
  "buddy.report_looked_at": "other",
  // Not even that something came: the moment alone can tell somebody beside the phone too much.
  "buddy.investigation": null,
  "hr.probation": "other",
  "hr.probation_reminder": "other",
  "hr.change_requested": "other",
  "hr.change_decided": "other",
  "hr.change_notice": "other",
  "hr.document_decided": "other",
  "hr.document_expiring": "other",
  "hr.policy_published": "news",
  "hr.checklist_assigned": "other",
  "hr.checklist_overdue": "other",
  "hr.exit": "other",
  "hr.exit_action": "other",
  "hr.retention_due": null,
  "hr.payroll": "other",
  "hr.payroll_action": "other",
  "hr.approval_waiting": "other",
  "hr.approval_decided": "other",
  "hr.application_new": "other",
  "hr.interview": "other",
  "hr.feedback_due": "other",
  "hr.hiring_update": "other",
  "hr.help_update": "other",
  "hr.case_work": "other",
  "hr.expense_paid": "other",
  "hr.expense_returned": "other",
  "hr.asset": "other",
  "hr.joining_update": "other",
  "hr.exit_clearance": "other",
  "hr.exit_settlement": "other",
  "hr.exit_handover": "other",
  "hr.pay_record": "other",
  "hr.pay_round": "other",
  "hr.performance": "other",
  "hr.announcement": "news",
  "hr.survey": "news",
  "hr.training": "news",
  "hr.benefits": "other",
  "hr.salary": "other",
  "hr.service": "other",
  "hr.reminder": "other"
};

/** About the edge of the working day itself: held outside working hours, they would never come. */
export const EVEN_OUTSIDE_HOURS: ReadonlySet<NotificationCategory> = new Set(["reminder.punch_in", "reminder.punch_out"]);

const TEXT_OF: Record<Exclude<PushArea, "chat">, string> = {
  tickets: "There is news about your work.",
  time: "There is news about your time or a request.",
  news: "You have a new notification.",
  other: "You have a new notification."
};
/** The kinds that are no secret, by name. Never the title, and nothing about pay, HR help, cases, letters, exits or performance. */
const PLAIN_OF: Partial<Record<NotificationCategory, string>> = {
  "hr.announcement": "New HR announcement",
  "hr.survey": "A survey for you",
  "hr.training": "Training for you",
  "hr.policy_published": "A company policy to read",
  "celebration.own_day": "Celebrations today",
  "celebration.team_day": "Celebrations today"
};
/** A manager hears of somebody else's training under the same category: then it is not "for you". */
const ABOUT_THE_TEAM = "/app/team/";
const NAME_CHARS = 60;
const NEW_MESSAGE = "You have a new message.";

/** What the service worker gets (apps/web/public/sw.js). */
export interface PushPayload {
  /** The device it is for: the worker shows a neutral text when it is another one. */
  d: string;
  title: string;
  body: string;
  /** A path of this app. */
  url: string;
  /** A second one with the same tag takes the place of the first. */
  tag: string;
  /** What the button Approve sends back, once (approve.ts). Without it there is no button. An older worker knows nothing of it and shows none. */
  approve?: string;
}
export type PushWords = Omit<PushPayload, "d" | "title">;

/** `about`: which notice it is. `link` only decides the words, and is never sent. */
export function noticeWords(area: Exclude<PushArea, "chat">, notificationId: string, about?: { category: NotificationCategory; link?: string }): PushWords {
  const plain = about && !about.link?.startsWith(ABOUT_THE_TEAM) ? PLAIN_OF[about.category] : undefined;
  return { body: plain ?? TEXT_OF[area], url: `/app/open/${notificationId}`, tag: `notice-${notificationId}` };
}

/** null: without a name. */
const shortName = (name: string | null): string | undefined => name?.replace(/\s+/g, " ").trim().slice(0, NAME_CHARS);
/** Control characters, and those that turn the direction of a line: a name must not rewrite the words after it. */
const UNSEEN = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** "Asha Rao asks for leave: 12 Jan 2027, 1 day". `secret`: null when it needs a look in the app first. */
export function requestWords({ who, asks }: { who: string; asks: string }, notificationId: string, secret: string | null): PushWords {
  const name = shortName(who.replace(UNSEEN, " ")) || "Somebody";
  return { ...noticeWords("time", notificationId), body: `${name} ${asks}`, ...(secret === null ? {} : { approve: secret }) };
}

/** `senderName`: only when the person allows names. */
export function chatWords({ chatId, seq, threadSeq, why }: { chatId: number; seq: number; threadSeq: number | null; why: "DIRECT" | "MENTION" }, senderName: string | null): PushWords {
  const name = shortName(senderName);
  const thread = threadSeq === null ? "" : `thread=${threadSeq}&`;
  const said = why === "MENTION" ? `${name} mentioned you` : `New message from ${name}`;
  return { body: name ? said : NEW_MESSAGE, url: `/app/chat/${chatId}?${thread}message=${seq}`, tag: `chat-${chatId}` };
}

/** For Private chat. It reads like any other chat message and says no more: neither which chat it is in, nor what kind of chat. One tag for all, so the newest takes the place of the one before. */
export function newMessageWords(senderName: string | null): PushWords {
  const name = shortName(senderName);
  return { body: name ? `New message from ${name}` : NEW_MESSAGE, url: "/app/chat", tag: "chat-new" };
}

export const trialWords = (): PushWords => ({ body: "Notifications work on this device.", url: "/app/profile?tab=account#devices", tag: "trial" });

export function payloadOf(deviceId: string, appName: string, words: PushWords): Buffer {
  const payload: PushPayload = { d: deviceId, title: appName.slice(0, NAME_CHARS), ...words };
  const bytes = Buffer.from(JSON.stringify(payload));
  if (bytes.length > PLAIN_BYTES) throw new Error("The push is too long.");
  return bytes;
}

/** The push service replaces one that still waits with the next of the same topic. Different for each device, so that it can't tell that two people were told the same. */
export const topicOf = (deviceId: string, tag: string): string => createHash("sha256").update(`${deviceId} ${tag}`).digest("base64url").slice(0, 32);
