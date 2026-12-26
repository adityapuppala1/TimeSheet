/**
 * WHAT: the scheduled jobs shown on "Runs on its own" (`#automation`), as data. Every time and interval
 * below is the one in the worker's own cron string; the worker and line are named per entry so the claim
 * can be checked. Nothing here says how much time a job saves, and no job is described as doing more than
 * its worker's header says.
 *
 * TIMES ARE THE SERVER'S CLOCK. The cron strings carry no timezone, so they fire in the zone the API
 * runs in; the page says "server time" instead of pretending they follow the reader.
 *
 * WHERE A SCHEDULE IS CONFIGURABLE the entry has no `at`, and prints the knob instead ("every 15 minutes
 * by default", "at the hour your admin sets", "at the hour you choose"):
 *  - ticket and approval SLA sweeps: env TICKET_SLA_CRON_SCHEDULE / SLA_CRON_SCHEDULE, default every 15 minutes (config/env.ts:387,397);
 *  - mailbox and Telegram polling: a one-minute tick that follows the configured poll interval;
 *  - the daily timesheet reminder: `dailyReminderHour` and `escalationReminderHour`, edited at runtime;
 *  - report subscriptions: each subscription's own `hourUtc` and cadence.
 *
 * PLAN PILLS are derived from `gate` through `pillFor` (PLAN_TIER_LIMITS), as everywhere on this page.
 */
import type { CapabilityGate } from "./tier-gates";

export interface TimedJob {
  id: string;
  /** Minutes after midnight, server time. */
  at: number;
  /** "Daily" or "Mondays". */
  when: "Daily" | "Mondays";
  title: string;
  body: string;
  gate?: CapabilityGate;
}

export interface FlexJob {
  id: string;
  /** What the schedule is: the default interval, or who sets it. */
  cadence: string;
  title: string;
  body: string;
  gate?: CapabilityGate;
}

const at = (h: number, m: number) => h * 60 + m;

/** In time order. */
export const TIMED_JOBS: TimedJob[] = [
  {
    // workers/project-risk.worker.ts:90 "15 2 * * *"; narrative only when the AI narrator is on (:51)
    id: "project-risk",
    at: at(2, 15),
    when: "Daily",
    title: "Project risk snapshot",
    body: "Scores every active project's schedule risk and stores it, so a trend exists. The score is arithmetic; a sentence is added only if the AI narrator is on."
  },
  {
    // workers/leave-accrual.worker.ts:221 "20 2 * * *"
    id: "leave-accrual",
    at: at(2, 20),
    when: "Daily",
    title: "Leave accrual and year-end rollover",
    body: "Posts the leave credit that is due and settles carry-forward at year end. Safe to re-run: every ledger row has a unique key.",
    gate: "leaveManagementEnabled"
  },
  {
    // workers/goal-digest.worker.ts:138 "0 8 * * 1"
    id: "goal-digest",
    at: at(8, 0),
    when: "Mondays",
    title: "Goal digest",
    body: "Each goal's owner hears where it stands, in one message per person.",
    gate: "goalsEnabled"
  },
  {
    // workers/hr-document-expiry.worker.ts:45 "15 8 * * *"; stages are 30 and 7 days before expiry (header)
    id: "hr-document-expiry",
    at: at(8, 15),
    when: "Daily",
    title: "HR document expiry reminders",
    body: "Reminds the person and HR 30 and 7 days before a document expires.",
    gate: "hrmsDocumentsEnabled"
  },
  {
    // workers/hr-checklist-digest.worker.ts:51 "30 8 * * *"; repeats every 7 days while a task stays open (header)
    id: "hr-checklist-digest",
    at: at(8, 30),
    when: "Daily",
    title: "Overdue checklist digest",
    body: "Tells each assignee, and HR for tasks nobody owns, that onboarding checklist tasks are overdue, then weekly while they stay open.",
    gate: "hrmsOnboardingEnabled"
  },
  {
    // workers/hr-probation-review.worker.ts:40 "45 8 * * *"; once per review, ever (header)
    id: "hr-probation-review",
    at: at(8, 45),
    when: "Daily",
    title: "Probation review reminders",
    body: "Tells a manager, or HR if there is none, that a probation review has fallen due. Once per review.",
    gate: "hrmsCoreEnabled"
  },
  {
    // workers/deadline-reminder.worker.ts:98 "0 9 * * *"; REMINDER_OFFSET_DAYS = [3, 1] (:17)
    id: "deadline-reminder",
    at: at(9, 0),
    when: "Daily",
    title: "Monthly deadline reminders",
    body: "For projects with a monthly submission deadline, reminds people who have logged nothing yet, 3 days and 1 day before."
  },
  {
    // workers/weekly-digest.worker.ts:257 "0 10 * * 1"
    id: "weekly-digest",
    at: at(10, 0),
    when: "Mondays",
    title: "Weekly digest",
    body: "Last week's numbers beside month-to-date and year-to-date, per person and per project, with an AI opening when a model is on."
  }
];

export const FLEX_JOBS: FlexJob[] = [
  {
    // workers/ticket-escalation.worker.ts:30 env.TICKET_SLA_CRON_SCHEDULE (default "*/15 * * * *", config/env.ts:397)
    id: "ticket-sla",
    cadence: "Every 15 minutes by default",
    title: "Ticket SLA sweep",
    body: "Finds tickets past their due date, marks the breach once, and notifies the assignee and the escalation target."
  },
  {
    // workers/escalation.worker.ts:32 env.SLA_CRON_SCHEDULE (default "*/15 * * * *", config/env.ts:387)
    id: "approval-sla",
    cadence: "Every 15 minutes by default",
    title: "Timesheet approval SLA sweep",
    body: "Notices a submitted timesheet whose approval is overdue and escalates it up the reporting chain to someone who may decide it."
  },
  {
    // workers/inbound-email.worker.ts:30 (one-minute tick) and chat-telegram.worker.ts:34; cadence follows the configured poll interval
    id: "intake-poll",
    cadence: "At the poll interval you set",
    title: "Mailbox and Telegram intake",
    body: "Checks the configured mailbox and Telegram bot for new reports and turns each into a ticket."
  },
  {
    // workers/daily-reminder.worker.ts:30-38 dailyReminderHour / escalationReminderHour, "edit the reminder hours at runtime"
    id: "daily-reminder",
    cadence: "At the hours your admin sets",
    title: "Timesheet reminder",
    body: "Emails people who have not logged today, then the next business day tells them it was escalated and notifies their manager."
  },
  {
    // workers/report-subscription.worker.ts:239 "5 * * * *" checks each subscription's own hourUtc and cadence (:38-42)
    id: "report-subscription",
    cadence: "On your schedule",
    title: "Report subscriptions",
    body: "Emails a saved dashboard daily, weekly or monthly, at the hour its subscriber picked."
  }
];

/** "02:15". */
export function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}
