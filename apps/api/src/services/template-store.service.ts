/**
 * WHAT: the registry pairing every email template key with its expected `{{variable}}` names,
 * a human-readable description, and sample values — used to render live previews and validate
 * saved templates in the admin Email Templates editor.
 * WHY: `mail-templates.ts` defines what each template *looks like*; this file defines what
 * variables it *expects*, kept as one shared source of truth so the editor's preview and the
 * actual send always agree on what `{{name}}`-style placeholders are valid for a given key.
 * WHO calls this: `controllers/email-templates.controller.ts`.
 */
import { prisma } from "../config/prisma.js";
import { hrCandidateEmail, hrJoinerEmail, leaveLapseDigestRows, summaryListHtml, templates as compiledTemplates, unexplainedDigestRows } from "./mail-templates.js";

export const TEMPLATE_VARIABLES: Record<string, string[]> = {
  welcome: ["name", "appUrl"],
  reset: ["resetUrl", "appUrl"],
  "workspace.find": ["code", "appUrl"],
  "billing.trial_ending": ["workspace", "billingUrl", "appUrl"],
  "billing.trial_ended": ["workspace", "billingUrl", "appUrl"],
  "billing.payment_failed": ["workspace", "billingUrl", "appUrl"],
  "billing.plan_changed": ["workspace", "plan", "billingUrl", "appUrl"],
  // Storage phase B (storage-quota.service.ts), spelled like its notification category.
  "storage.warning": ["level", "used", "limit", "appUrl"],
  "buddy.alert": ["title", "text", "todo", "appUrl"],
  "buddy.report": ["title", "text", "appUrl"],
  "buddy.investigation": ["title", "text", "appUrl"],
  "buddy.mentions": ["name", "count", "mentions", "appUrl"],
  "timesheet.submitted": ["name", "hours", "date", "project", "managerName", "module", "submodule", "activity", "description", "ticketRef", "appUrl"],
  "timesheet.awaiting_review": ["name", "authorName", "hours", "date", "project", "module", "submodule", "activity", "description", "ticketRef", "appUrl"],
  "timesheet.approved": ["name", "hours", "date", "reviewer", "project", "module", "submodule", "activity", "description", "appUrl"],
  "timesheet.rejected": ["name", "date", "project", "reviewer", "reason", "entryId", "module", "submodule", "activity", "description", "appUrl"],
  "sla.breach": ["managerName", "employeeName", "date", "project", "deadline", "hoursOverdue", "appUrl"],
  escalation: ["targetName", "employeeName", "managerName", "date", "project", "appUrl"],
  "deadline.reminder": ["name", "daysLeft", "deadlineDay", "appUrl"],

  // Daily-reminder family
  "reminder.daily": ["name", "date", "deadlineHour", "appUrl"],
  "reminder.escalation.employee": ["name", "missedDate", "managerName", "appUrl"],
  "reminder.escalation.manager": ["managerName", "employeeName", "missedDate", "employeeEmail", "appUrl"],
  // V17 A4 attendance
  "reminder.punch_in": ["name", "date", "appUrl"],
  // Attendance alerts that began in-app only. Each key is spelled like its notification category, so
  // the delivery analytics map their EmailLog rows by identity.
  "reminder.punch_out": ["name", "date", "endTime", "appUrl"],
  "attendance.auto_punch_out": ["name", "date", "closedAt", "fixHint", "actionLabel", "appUrl"],
  "attendance.unexplained_day": ["name", "date", "appUrl"],
  "attendance.unexplained_digest": ["name", "totalDays", "peopleCount", "windowDays", "rowsHtml", "appUrl"],
  // Late marks (attendance-late-mark.service.ts), each spelled like its notification category.
  "attendance.late_mark_near": ["name", "lateCount", "threshold", "month", "appUrl"],
  "attendance.late_mark_decided": ["name", "month", "decision", "decidedBy", "daysText", "note", "appUrl"],
  "attendance.late_mark_review": ["name", "pendingCount", "newCount", "needsReviewText", "appUrl"],
  // Payroll month review and lock (payroll-lock.service.ts), each spelled like its notification category.
  "attendance.payroll_ready": ["name", "month", "pendingCount", "pendingText", "appUrl"],
  "attendance.payroll_lock": ["name", "month", "action", "actor", "reason", "appUrl"],
  // Absence insights (absence-score.service.ts), spelled like its notification category.
  "attendance.absence_score": ["name", "personName", "bandLabel", "appUrl"],
  // Leave lapse forecast (leave-liability.service.ts), each spelled like its notification category.
  "leave.lapse_warning": ["name", "lapseDays", "lapseText", "lapseDate", "lastDateText", "appUrl"],
  "leave.lapse_digest": ["name", "peopleCount", "lapseDate", "rowsHtml", "appUrl"],
  "leave.lapse_summary": ["name", "peopleCount", "totalDays", "lapseDate", "byTypeText", "appUrl"],
  // AI weekly summary and anomaly alerts, each spelled like its notification category.
  "attendance.ai_weekly_summary": ["name", "weekLabel", "summaryHtml", "sourceText", "appUrl"],
  "attendance.anomaly": ["name", "personName", "detail", "appUrl"],
  // V17 Phase B leave
  "leave.requested": ["approverName", "employeeName", "leaveType", "dates", "days", "appUrl"],
  "leave.decided": ["name", "leaveType", "decision", "decidedBy", "dates", "days", "note", "appUrl"],
  // Comp-off, attendance corrections and overtime claims share one pair, with the kind as a variable.
  "attendance.requested": ["approverName", "employeeName", "requestKind", "summary", "appUrl"],
  "attendance.decided": ["name", "requestKind", "decision", "decidedBy", "summary", "note", "appUrl"],
  "hr.probation": ["name", "subject", "message", "appUrl"],
  // HRMS 6 (D16): fixed copy; the exit and retention notices never hand them a name, a type, a date or a reason.
  "hr.exit": ["name", "subject", "message", "appUrl"],
  "hr.retention_due": ["name", "subject", "message", "appUrl"],
  // HRMS 7 (D17): fixed copy; the payroll notices never hand them a figure, a name of someone in the month or a reason.
  "hr.payroll": ["name", "subject", "message", "appUrl"],
  "hr.payroll_action": ["name", "subject", "message", "appUrl"],
  "hr.approval_waiting": ["name", "subject", "message", "appUrl"],
  "hr.approval_decided": ["name", "subject", "message", "appUrl"],
  // Programme phase 7 (D16, D31).
  "hr.help_update": ["name", "subject", "message", "appUrl"],
  "hr.case_work": ["name", "subject", "message", "appUrl"],
  "hr.expense_paid": ["name", "subject", "message", "appUrl"],
  "hr.expense_returned": ["name", "subject", "message", "appUrl"],
  // Programme phase 6 (D19).
  "hr.performance": ["name", "subject", "message", "appUrl"],
  "hr.announcement": ["name", "subject", "message", "appUrl"],
  "hr.survey": ["name", "subject", "message", "appUrl"],
  "hr.training": ["name", "subject", "message", "appUrl"],
  "hr.benefits": ["name", "subject", "message", "appUrl"],
  "hr.salary": ["name", "subject", "message", "appUrl"],
  "hr.service": ["name", "subject", "message", "appUrl"],
  // Programme phase 9 (D16, D21, notices of the roster).
  "hr.report_ready": ["name", "subject", "message", "appUrl"],
  "hr.reminder": ["name", "subject", "message", "appUrl"],
  "roster.notice": ["name", "subject", "message", "appUrl"],
  // Programme phase 3 (D12): to candidates, who have no account.
  "hr.candidate_received": ["name", "jobTitle", "companyName"],
  "hr.candidate_referred": ["name", "jobTitle", "companyName", "privacyNotice", "hiringContact"],
  "hr.candidate_board": ["name", "jobTitle", "companyName", "privacyNotice", "hiringContact"],
  "hr.candidate_rejected": ["name", "jobTitle", "companyName"],
  "hr.candidate_message": ["name", "subject", "message", "companyName"],
  // Programme phase 4 (D7, D24).
  "hr.candidate_interview": ["name", "jobTitle", "companyName", "when", "details"],
  "hr.candidate_interview_changed": ["name", "jobTitle", "companyName", "when", "details"],
  "hr.candidate_interview_cancelled": ["name", "jobTitle", "companyName", "when"],
  "hr.candidate_offer": ["name", "companyName", "lastDay", "offerLink"],
  "hr.candidate_offer_withdrawn": ["name", "companyName", "hiringContact"],
  "hr.candidate_offer_accepted": ["name", "companyName", "joiningDate"],
  "hr.joiner_link": ["name", "companyName", "lastDay", "joiningLink"],
  "hr.joiner_reminder": ["name", "companyName", "joiningDate", "lastDay", "joiningLink"],
  "hr.joiner_again": ["name", "companyName", "lastDay", "joiningLink"],
  "hr.joiner_answer": ["name", "companyName", "lastDay", "joiningLink"],
  "hr.joiner_bank_changed": ["name", "companyName"],
  "hr.asset_return": ["name", "companyName", "asset"],
  "hr.asset": ["name", "subject", "message", "appUrl"],
  "hr.exit_clearance": ["name", "subject", "message", "appUrl"],
  "hr.exit_settlement": ["name", "subject", "message", "appUrl"],
  "hr.exit_handover": ["name", "subject", "message", "appUrl"],
  "hr.pay_record": ["name", "subject", "message", "appUrl"],
  "hr.pay_round": ["name", "subject", "message", "appUrl"],
  "hr.interview": ["name", "subject", "message", "appUrl"],
  "hr.feedback_due": ["name", "subject", "message", "appUrl"],
  "hr.change_requested": ["name", "subject", "message", "appUrl"],
  "hr.change_decided": ["name", "subject", "message", "appUrl"],
  // HRMS 3a (D16): fixed copy; the service never hands it a document type, a reason or a file name.
  "hr.document_decided": ["name", "subject", "message", "appUrl"],
  // HRMS 3b (D10): fixed copy; the sweep never hands it a document type, a date or a count.
  "hr.document_expiring": ["name", "subject", "message", "appUrl"],
  // Deliberately absent: "hr.policy_published" (in-app only, plan 3b D16). No email leg, so nothing to edit.
  // HRMS 4a (D10): fixed copy; the digest never hands it a person, a task or a count.
  "hr.checklist_overdue": ["name", "subject", "message", "appUrl"],
  // Deliberately absent: hr.checklist_assigned (in-app only, plan 4a D10). No email leg, so nothing to edit.
  // Deliberately absent: admin.notice (in-app only).
  // Deliberately absent: "hr.change_notice", the subject's fraud-guard email (HRMS 1b D8). It is
  // sent with fixed copy straight through sendMail, so no super admin can reword or blank it.
  "hr.wfh_cancelled": ["name", "subject", "message", "appUrl"],

  // Ticketing
  "ticket.assigned": ["assigneeName", "ticketKey", "title", "priority", "assignedBy", "type", "module", "description", "appUrl"],
  "ticket.status_changed": ["ticketKey", "title", "from", "to", "changedBy", "type", "comment", "appUrl"],
  "ticket.commented": ["ticketKey", "title", "author", "type", "comment", "appUrl"],
  "ticket.sla_breach": ["assigneeName", "ticketKey", "title", "priority", "hoursOverdue", "appUrl"],
  "ticket.escalation": ["targetName", "ticketKey", "title", "assigneeName", "appUrl"],
  "ticket.received_via_email": ["senderName", "ticketKey", "title", "priority", "appUrl"],
  "ticket.needs_review": ["targetName", "ticketKey", "title", "senderEmail", "confidence", "ticketId", "appUrl"],
  "ticket.reporter_resolved": ["reporterName", "ticketKey", "title", "outcome", "appUrl"],
  "digest.weekly": ["name", "weekLabel", "summary", "expectedHoursHtml", "tablesHtml", "appUrl"],
  "digest.practice_update": ["periodLabel", "headline", "sectionsHtml", "appUrl"],
  "ticket.closed_digest": ["ticketKey", "title", "closedBy", "riskVerdict", "findingsText", "testStatus", "ticketId", "appUrl"],
  "ticket.reopened_digest": ["ticketKey", "title", "closedBy", "scanSummary", "riskVerdict", "survivedText", "fixedText", "slaText", "ticketId", "appUrl"],
  "digest.security_weekly": ["weekLabel", "summary", "riskScore", "appUrl"],
  // Both of these were being SENT and were missing from this registry, so the editor did not list
  // them and no administrator could change a word of them. Reconciled by a test now, not by care.
  "digest.bug_pattern": ["periodLabel", "summary", "appUrl"],
  "ticket.stale_nudge": ["assigneeName", "ticketKey", "title", "suggestion", "appUrl"],
  "goal.digest": ["name", "weekLabel", "summary", "linesText", "appUrl"],
  "report.scheduled": ["reportName", "dashboardName", "tablesHtml", "appUrl"],
  "workflow.approval": ["name", "flowName", "subject", "stepOrder", "appUrl"],

  // Maintenance mode — the "wrap up" warning a SUPER_ADMIN sends to online users.
  "maintenance.scheduled": ["name", "window", "message", "appUrl"],

  // Face (identity) verification — see docs/FACE_VERIFICATION.md. Deliberately variable-light:
  // these emails never carry scores, images, or anything biometric.
  "face.enrollment_required": ["name", "appUrl"],
  "face.verification_flagged": ["targetName", "employeeName", "failureCount", "context", "appUrl"],
  "face.review_overdue": ["targetName", "pendingCount", "oldestAgeHours", "appUrl"],
  "face.data_deleted": ["name", "appUrl"],
  "face.entitlement_lost": ["targetName", "graceDays", "appUrl"],
  "digest.identity_weekly": ["targetName", "weekLabel", "total", "passed", "failed", "flaggedPending", "notes", "appUrl"],
  "change.submitted": ["changeKey", "projectName", "title", "changeType", "riskLevel", "riskScore", "activityWindow", "description", "requestedBy", "receivedBy", "peopleInvolved", "appUrl"],
  "change.decided": ["changeKey", "projectName", "title", "changeType", "riskLevel", "riskScore", "activityWindow", "requestedBy", "decision", "decidedBy", "comments", "peopleInvolved", "appUrl"],
  "workspace.join_request": ["requesterName", "requesterEmail", "message", "workspaceName", "reviewUrl", "appUrl"],
  "workspace.join_approved": ["name", "workspaceName", "actionUrl", "actionLabel", "appUrl"],
  "workspace.join_declined": ["name", "workspaceName", "note", "appUrl"],
  // HRMS 4b (D7): an account made for someone else (an HR conversion). Sent sensitive: the body carries a set-password link.
  "user.invite": ["name", "workspaceName", "actionUrl", "actionLabel", "appUrl"],
  "account.password_changed": ["name", "changedAt", "how", "forgotUrl", "appUrl"],
  "account.device_key_changed": ["name", "what", "changedAt", "forgotUrl", "appUrl"],
  "account.role_access_changed": ["name", "actorName", "summaryHtml", "appUrl"]
};

export const TEMPLATE_DESCRIPTIONS: Record<string, string> = {
  welcome: "Sent the first time an account is created.",
  reset: "Password reset link with a 30-minute TTL.",
  "billing.trial_ending": "Sent 7, 3 and 1 days before a free trial ends, to the workspace's super admins.",
  "billing.trial_ended": "Sent when a free trial expires and the workspace enters its grace window.",
  "billing.payment_failed": "Sent when a renewal payment fails — the workspace is paused, not deleted.",
  "billing.plan_changed": "The receipt for a plan change — sent to the workspace's super admins when a tier actually changes, not when a seat count syncs.",
  "storage.warning":
    "To the workspace's super admins when its file storage passes 80% of the plan's limit, and again at 95%. Once per crossing; at 100% new uploads are refused.",
  "buddy.alert":
    "To the workspace's super admins when Buddy Chat has a problem (keys, saving, live updates, the nightly clean-up, storage, unusual sending), and once when it is solved. Totals only, never a name. Each alert has a switch in the Buddy Chat settings.",
  "buddy.report": "To the reviewers of reported messages when one waits in Buddy Chat, and once more after two days. It names nobody and no chat.",
  "buddy.investigation": "To the people who may look at a request for an investigation in Buddy Chat: it waits, was decided, was stopped, or access ends today. Also when the approvers are changed. It names nobody and no chat.",
  "buddy.mentions": "To a person whose mentions in Buddy Chat stayed unread for an hour, at most once every four hours, where the workspace switched it on. It says how many, never who or what.",
  "workspace.find": "Verification code for \"find my workspaces\" — sent only when the address matches one, and expires in 10 minutes.",
  "timesheet.submitted": "Confirmation to the employee when a timesheet enters the approval queue.",
  "timesheet.awaiting_review":
    "To the submitter's manager when a timesheet enters the approval queue — who submitted what, linked to Approvals. Follows the \"Approval SLA breached\" email setting.",
  "timesheet.approved": "Sent when a manager approves a timesheet.",
  "timesheet.rejected": "Sent when a manager rejects a timesheet — includes the reason.",
  "sla.breach": "Sent to the manager who missed an approval window before we escalate.",
  escalation: "Sent to the manager-of-manager (or admin) when an approval SLA is missed.",
  "deadline.reminder": "Reminder to log time before the monthly cutoff.",
  "reminder.daily": "Daily 4 PM nudge to log today's timesheet (weekdays only).",
  "reminder.escalation.employee": "Next-morning escalation reminder to the employee for a missed log day.",
  "reminder.escalation.manager": "Next-morning notification to the manager when a report missed yesterday's log.",
  "leave.requested": "Sent to the approver (the person's manager, or the admin pool when they have none) when a leave request needs a decision.",
  "leave.decided": "Sent to the person who asked for leave when their request is approved or rejected.",
  "attendance.requested": "Sent to the approver when a comp-off request, attendance correction or overtime claim needs a decision.",
  "attendance.decided": "Sent to the person who made a comp-off request, attendance correction or overtime claim when it is approved or rejected.",
  "hr.wfh_cancelled": "Work from home: an administrator cancelled someone's approved or pending work-from-home day(s) (to that person, with the reason).",
  "hr.change_requested": "HR change approvals: an HR change (for example a bank or ID detail) is waiting for a checker. No value is ever included.",
  "hr.change_decided": "HR change approvals: the person who asked for an HR change is told it was approved, rejected or expired. No value is ever included.",
  "hr.document_decided": "HR documents: the person is told one of their documents was verified or not accepted. Never the document type, the reason or a file name.",
  "hr.document_expiring": "HR documents: a person or HR is told some documents expire soon. Never a type, a date or a count.",
  "hr.checklist_overdue": "HR checklists: a person or HR is told some checklist tasks are overdue. Never a person, a task or a count.",
  "hr.probation": "Probation notices: confirmation and extension (to the person and their manager), and the reminder before a probation ends (to the manager, else HR: super admins, HR and HR admins).",
  "hr.exit": "Exit notices: a resignation to accept, an exit accepted, withdrawn or rescinded, a last working day changed, and a blocked deactivation. Never a name, a type, a date or a reason.",
  "hr.payroll":
    "Payroll outcomes: a month locked, a lock request sent back, or a month re-opened (to whoever asked and the payroll team). Never a figure, a name of someone in the month or a reason.",
  "hr.payroll_action":
    "Payroll requests: a month waiting for lock approval or a re-open waiting (to the HR approvers), and last month ready to export (to the payroll team). Never a figure, a name of someone in the month or a reason.",
  "hr.approval_waiting": "Approval requests: a requisition or a position is waiting for this person. Its code and title only, never the reason or a person.",
  "hr.approval_decided": "Approval requests: the requester is told that a requisition or a position was approved or rejected. Its code and title only, never the note.",
  "hr.help_update":
    "HR help: something moved in one of this person's HR cases or private reports, or on the committee. The words are the same for all of them on purpose, so an email never shows which. Do not add details to it.",
  "hr.case_work": "HR cases: a new case, an answer from the employee, or a case past its time, to the people who work on it. Its code and category only.",
  "hr.expense_paid": "Expenses: a claim was paid. Its code only, never an amount.",
  "hr.expense_returned": "Expenses: finance sent an approved claim back to be corrected. Its code only; the note is on the claim.",
  "hr.performance":
    "Performance: goals or a review waiting, reminders before and after a due date, and a result ready to read. The review cycle's name and a count only, never a person, a rating or a comment.",
  "hr.announcement": "News from HR: an announcement was published or changed, or waits to be confirmed. Its title and a link, never the text: reading it on the page is what counts.",
  "hr.survey": "A survey opened, or still waits for an answer. Its title and the last day. An anonymous one says so.",
  "hr.training": "Training: a course to take, a due date, a certificate that was sent back or that ends soon. To a manager: how many people are late, never who.",
  "hr.benefits": "Benefits: a window to choose opened, a choice was approved or not, HR has to look at a cover. Never a plan, an amount or a family member.",
  "hr.salary": "Salary: a run waits for approval, was sent back or was approved. Never an amount or the name of an employee.",
  "hr.service": "Outside services for hiring: a check, a signature or a posting finished, was declined or did not work. Never a name or a result.",
  "hr.report_ready": "Scheduled HR report: a link to the report, never a figure. Keep it that way: the email log keeps what is sent.",
  "hr.reminder": "A reminder HR wrote, to the people who have to act. The link goes to their own list.",
  "roster.notice": "Weekly roster: a new roster, or a swap that is asked for, waits, is answered or has ended. No person, shift or number.",
  "hr.candidate_received": "To a candidate: their application on the careers page has arrived.",
  "hr.candidate_referred": "To someone a colleague referred for a job, with the privacy notice from Hiring settings. Keep {{privacyNotice}} in it: it is how they learn that you hold their details. {{hiringContact}} is the contact address from Hiring settings, or \"the hiring team\" when there is none.",
  "hr.candidate_board": "To someone who applied through a connected job board, once, with the privacy notice from Hiring settings. Keep {{privacyNotice}} in it: they never saw your careers page, so it is how they learn what you do with their details.",
  "hr.candidate_rejected": "To a candidate who was not selected, when the recruiter chooses to send it. It never says why.",
  "hr.candidate_message": "The frame around a message a recruiter writes to a candidate.",
  "hr.candidate_interview": "To a candidate: an interview was arranged. The calendar invitation is attached. {{details}} holds the time, the place or link, the interviewers' names and the note.",
  "hr.candidate_interview_changed": "To a candidate: their interview has another time, place or interviewer. The new calendar invitation is attached.",
  "hr.candidate_interview_cancelled": "To a candidate: their interview will not take place. A calendar cancellation is attached.",
  "hr.candidate_offer": "To a candidate: the private link to their offer. Keep {{offerLink}} in it: it is the only way to read and answer the offer.",
  "hr.candidate_offer_withdrawn": "To a candidate whose offer was withdrawn after it was sent, when the recruiter chooses to send it. It never says why.",
  "hr.candidate_offer_accepted": "To a candidate: we have your answer, you accepted the offer.",
  "hr.joiner_link": "To a joiner: the private link to their joining page. Keep {{joiningLink}} in it: it is the only way in.",
  "hr.joiner_reminder": "To a joiner, once, some days before they join: steps of their joining page are still open. It does not say which.",
  "hr.joiner_again": "To a joiner: HR needs something again. It does not say what: the page does.",
  "hr.joiner_answer": "To a joiner: HR answered their question. The answer is on the page, not in the email.",
  "hr.joiner_bank_changed": "To a joiner: the bank account on their joining page was changed. It never shows a number.",
  "hr.asset_return": "To the personal address of somebody who has left and still has equipment: its type and number.",
  "hr.asset": "Assets: equipment was issued to this person, or must come back. Its type and number only.",
  "hr.exit_clearance": "Exits: a department has something to sign off for a leaver. It names nobody.",
  "hr.exit_settlement": "Exits: a final settlement is due, or overdue. It names nobody and holds no amount.",
  "hr.exit_handover": "Exits: work of a leaver was handed over to this person. How many of what only.",
  "hr.pay_record": "Pay records: a person's own pay record was updated. Never an amount.",
  "hr.pay_round": "Pay records: managers are asked for proposals, or lines were left out of a pay review. Never a name or an amount.",
  "hr.interview": "To an interviewer: an interview was arranged, changed or cancelled, with a calendar file. The job and the round only, never the candidate.",
  "hr.feedback_due": "To an interviewer whose feedback is due, or asked for by the recruiter. The job and the round only, never the candidate.",
  "hr.retention_due": "HR record retention: the weekly note to HR that some former employees' or candidates' records are due for review, with how many (plan 6 D10). Never a name, a date or a reason.",
  "reminder.punch_in":
    "Punch-in reminder at the hour set under Attendance & Leave (11:00 by default), in each person's timezone — only on their working days, never on a holiday, and only when no punch has arrived from any source.",
  "reminder.punch_out":
    "Sent once per day to someone still punched in after their shift end, when the punch-out reminder is on under Attendance & Leave. On by default; sends only while its Attendance & Leave feature is on.",
  "attendance.auto_punch_out":
    "Sent to the person when automatic punch-out closed a day they forgot to punch out of, with a link to request a correction.",
  "attendance.unexplained_day":
    "Sent the morning after a working day with no punch, no leave and no reason, to that person only, with a link to explain the day. On by default; sends only while its Attendance & Leave feature is on.",
  "attendance.unexplained_digest":
    "Monday morning, one email per manager listing their direct reports who have unexplained days and how many. On by default; sends only while its Attendance & Leave feature is on.",
  "attendance.late_mark_near":
    "Sent to a person when one more late punch-in this month would propose a leave deduction, while late-mark rules are on. On by default; sends only while its Attendance & Leave feature is on.",
  "attendance.late_mark_decided":
    "Sent to the person when a late-mark deduction on their own leave balance is confirmed or reversed.",
  "attendance.late_mark_review":
    "At most once a day, to the administrators who can confirm late-mark deductions, when new proposals are waiting. Counts only. On by default; sends only while its Attendance & Leave feature is on.",
  "attendance.payroll_ready":
    "Once a month, on the first working day, to the administrators who run the payroll export: last month is ready to review, with how many items are still waiting. On by default; sends only while its Attendance & Leave feature is on.",
  "attendance.payroll_lock":
    "To the administrators who run the payroll export, when a payroll month is locked or unlocked, with who did it and the reason.",
  "attendance.absence_score":
    "To a person's manager and the administrators when that person's absence score (Bradford factor) newly crosses a band. Never to the person. On by default; sends only while its Attendance & Leave feature is on.",
  "leave.lapse_warning":
    "To a person before their leave year ends, when days of their own leave will lapse (60 and 30 days before by default). Only to that person.",
  "leave.lapse_digest":
    "Once per leave year, to a manager whose direct reports have leave that will lapse, with names and days. On by default; sends only while its Attendance & Leave feature is on.",
  "leave.lapse_summary":
    "To the administrators 14 days before the leave year ends: how many people have leave that will lapse, and how many days. On by default; sends only while its Attendance & Leave feature is on.",
  "attendance.ai_weekly_summary":
    "Monday morning, to a manager: what changed in their direct reports' last week and what needs them, worded by the AI or a fixed template. On by default; sends only while its Attendance & Leave feature is on.",
  "attendance.anomaly":
    "To a person's manager and the administrators when an attendance pattern changes sharply (unusual punch location, punch-in time, unexplained days, new punch source). Never to the person. On by default; sends only while its Attendance & Leave feature is on.",

  "ticket.assigned": "Sent to the assignee when a ticket is assigned to them.",
  "ticket.status_changed": "Sent to the reporter, assignee, and watchers when a ticket's status changes.",
  "ticket.commented": "Sent to the reporter, assignee, and watchers when someone comments on a ticket.",
  "ticket.sla_breach": "Sent to the assignee when a ticket misses its resolution SLA.",
  "ticket.escalation": "Sent to the escalation target when a ticket's SLA breach is escalated.",
  "ticket.received_via_email": "Confirmation sent to an external sender whose email was auto-converted into a ticket.",
  "ticket.needs_review": "Sent to project admins/managers when an email-sourced ticket's AI confidence is below the threshold.",
  "ticket.reporter_resolved":
    "Sent to the outside person who reported a ticket (by email or a request form) when it is resolved or closed — only when Email intake → \"Tell the reporter when it's resolved\" is on.",
  "digest.weekly": "Monday-morning AI-authored recap of a person's ticket + timesheet activity for the past week.",
  "digest.practice_update":
    "The consolidated Weekly AI/ML Practice Update sent to a leadership distribution list — products, POCs, bugs, security, training, metrics, risks and the decisions being asked for. Sent on demand by a SUPER_ADMIN, and optionally every Monday.",
  "report.scheduled": "A custom dashboard sent on a schedule, to the addresses its owner chose. HR figures are never in it: the reader is told to open the dashboard.",
  "digest.bug_pattern": "Periodic AI-authored correlation of what keeps breaking, to whoever opted in.",
  "ticket.stale_nudge": "Nudge to a ticket's assignee when it has gone quiet, with an AI-suggested next step.",
  "goal.digest": "Weekly, to a goal's OWNER: which of their goals are off track and which periods close soon. Off by default.",
  "workflow.approval": "A workflow stopped at a gate and is waiting for this person to approve or decline. On by default — it blocks.",
  "ticket.closed_digest": "Security/test-status digest sent when a ticket with ingested findings closes — to the closer + their manager, cc this workspace's admins.",
  "ticket.reopened_digest":
    "Sent when a scan proves a claimed fix did not hold — to whoever closed the ticket, the current assignee, and everyone who logged time on it; cc the closer's manager and the module owner.",
  "digest.security_weekly": "Monday-morning AI-authored org-wide security recap (open findings, risk score, tickets past SLA) sent to every ADMIN/SUPER_ADMIN.",
  "maintenance.scheduled": "\"Save your work\" warning a super admin sends to online users before a maintenance window — quotes the window and the admin's message.",

  "face.enrollment_required": "Sent when the face-verification policy starts covering someone who hasn't enrolled (and as the follow-up reminder).",
  "face.verification_flagged":
    "Sent to the workspace's super admins when repeated failed identity checks flag an attempt for review — never to the person flagged; when they are the only super admin, to the admins instead.",
  "face.review_overdue": "Sent to admins when flagged identity checks have sat unreviewed for more than 48 hours.",
  "face.data_deleted": "Confirmation to the person whose face enrollment/captures were deleted (self-service or by an admin).",
  "face.entitlement_lost": "Sent to admins when the org's plan tier stops including face verification — enforcement pauses and a purge grace window starts.",
  "digest.identity_weekly":
    "Monday-morning deterministic identity-assurance recap (checks run, failures, flagged pending) sent to the super admins — the admins, in a workspace with no active super admin.",
  "change.submitted":
    "Sent the moment a change is submitted — to its approver, the requester, and everyone tagged on it. Super admins are BCC'd.",
  "change.decided":
    "Sent when a change is approved or rejected, carrying who decided and the comments they left.",
  "workspace.join_request":
    "To the workspace's super admins when someone from the company's email domain asks to join instead of opening a second workspace.",
  "workspace.join_approved":
    "To the person whose join request was approved — with a single-use, 72-hour link to choose a password, or a sign-in link if they already had an account or the workspace signs in through SSO only.",
  "workspace.join_declined": "To the person whose join request was declined, with the decider's note if they left one.",
  "user.invite":
    "A new account made for someone (for example an HR conversion). The link lets them choose a password, or sign in with the company account.",
  // Reviewed: a template KEY containing the word "password", described in prose — not a credential.
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- a description string, not a secret
  "account.password_changed": "To the account holder whenever their password changes — from Profile, or through a reset or welcome link — with a reset link in case it was not them.",
  "account.device_key_changed": "To the account holder when a phone is added or removed for signing in with fingerprint or face, by themselves or by an administrator.",
  "account.role_access_changed": "To the other super admins when one of them changes what a role can use in Roles & access: which modules went off or on, for which role."
};

export const TEMPLATE_KEYS = Object.keys(TEMPLATE_VARIABLES);

/**
 * The only variables a stored template substitutes as-is: HTML the sender built itself, every value
 * inside it already escaped (mail-templates.ts#unexplainedDigestRows, #leaveLapseDigestRows,
 * #summaryListHtml, the weekly/security digest table builders, the practice update's sections).
 * Every one is named `…Html` on purpose, and a test holds this set to exactly the registry's
 * `…Html` names, so a new one has to be added here deliberately.
 */
export const TRUSTED_HTML_VARIABLES: ReadonlySet<string> = new Set([
  "rowsHtml",
  "summaryHtml",
  "sectionsHtml",
  "expectedHoursHtml",
  "tablesHtml"
]);

const escapeHtml = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * WHAT: fills `{{name}}` placeholders in a stored (administrator-editable or seeded) template.
 *
 * WHY IT ESCAPES: the stored row is the path that actually sends whenever one exists and is
 * enabled, and the values are names, reasons and notes people typed. Senders used to be trusted to
 * escape for this path, and the newer ones did not, so a name like `<a href=…>` became a live link in
 * an administrator's inbox. Now every value is escaped here, once, and senders pass plain text.
 * - `html` (body): HTML-escaped, attribute-safe (quotes included, so `href="{{appUrl}}…"` holds),
 *   with line breaks kept as `<br />` — what the compiled templates' `quoted()` does with the same
 *   text. Only `TRUSTED_HTML_VARIABLES` go in as they are.
 * - `subject`: a mail header, not HTML, so nothing is escaped (no `&amp;` in an inbox list), but
 *   every line break is flattened so a value can never start a new header.
 */
export function applyVars(
  template: string,
  vars: Record<string, string | number | undefined | null>,
  context: "html" | "subject" = "html"
): string {
  const filled = template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, key: string) => {
    const value = vars[key];
    if (value === undefined || value === null) return "";
    const text = String(value);
    if (context === "subject") return text;
    if (TRUSTED_HTML_VARIABLES.has(key)) return text;
    return escapeHtml(text).replace(/\r?\n/g, "<br />");
  });
  return context === "subject" ? filled.replace(/[\r\n]+/g, " ") : filled;
}

interface RenderedEmail {
  subject: string;
  html: string;
}

export async function renderEmailTemplate(
  key: string,
  vars: Record<string, string | number | undefined | null>,
  defaults: RenderedEmail
): Promise<RenderedEmail> {
  const override = await prisma.emailTemplate.findUnique({ where: { key } }).catch(() => null);
  if (override && override.enabled) {
    return {
      subject: applyVars(override.subject, vars, "subject"),
      html: applyVars(override.bodyHtml, vars, "html")
    };
  }
  return defaults;
}

export function sampleVariables(key: string): Record<string, string> {
  const samples: Record<string, Record<string, string>> = {
    welcome: { name: "Aanya Sharma", appUrl: "https://timesphere.local" },
    reset: { resetUrl: "https://timesphere.local/reset-password?token=demo", appUrl: "https://timesphere.local" },
    "workspace.find": { code: "418902", appUrl: "https://timesphere.local" },
    "billing.trial_ending": { workspace: "Acme", billingUrl: "https://timesphere.local/app/settings?tab=billing", appUrl: "https://timesphere.local" },
    "billing.trial_ended": { workspace: "Acme", billingUrl: "https://timesphere.local/app/settings?tab=billing", appUrl: "https://timesphere.local" },
    "billing.payment_failed": { workspace: "Acme", billingUrl: "https://timesphere.local/app/settings?tab=billing", appUrl: "https://timesphere.local" },
    "billing.plan_changed": { workspace: "Acme", plan: "Enterprise", billingUrl: "https://timesphere.local/app/settings?tab=billing", appUrl: "https://timesphere.local" },
    "buddy.alert": {
      title: "Buddy Chat: storage is filling up", text: "Chat data uses about 82% of the space in your plan.",
      todo: "Keep messages for a shorter time, or choose a plan with more space.", appUrl: "https://timesphere.local"
    },
    "buddy.report": { title: "A report is waiting", text: "A message was reported in Buddy Chat. Please look at it.", appUrl: "https://timesphere.local" },
    "buddy.investigation": { title: "An investigation request waits for you", text: "An investigation request waits for your decision in Buddy Chat.", appUrl: "https://timesphere.local" },
    "buddy.mentions": { name: "Aanya Sharma", count: "3", mentions: "3 messages mention you", appUrl: "https://timesphere.local" },
    "storage.warning": { level: "80", used: "820 MB", limit: "1 GB", appUrl: "https://timesphere.local" },
    "timesheet.submitted": {
      module: "Payments", submodule: "Checkout", activity: "Development",
      description: "Reworked the retry path so a declined card no longer double-charges.\n\nBlocked for an hour on the sandbox being down.",
      ticketRef: "HICS-OPS-88 — Invoice PDF renders blank",
      name: "Aanya Sharma", hours: "7.50", date: "2026-05-27",
      project: "HICS Operations Platform", managerName: "Mira Kapoor",
      appUrl: "https://timesphere.local"
    },
    "timesheet.awaiting_review": {
      module: "Payments", submodule: "Checkout", activity: "Development",
      description: "Reworked the retry path so a declined card no longer double-charges.\n\nBlocked for an hour on the sandbox being down.",
      ticketRef: "HICS-OPS-88 — Invoice PDF renders blank",
      name: "Mira Kapoor", authorName: "Aanya Sharma", hours: "7.50", date: "2026-05-27",
      project: "HICS Operations Platform",
      appUrl: "https://timesphere.local"
    },
    "timesheet.approved": {
      module: "Payments", submodule: "Checkout", activity: "Development",
      description: "Reworked the retry path so a declined card no longer double-charges.",
      name: "Aanya Sharma", hours: "7.50", date: "2026-05-27",
      reviewer: "Mira Kapoor", project: "HICS Operations Platform",
      appUrl: "https://timesphere.local"
    },
    "timesheet.rejected": {
      module: "Payments", submodule: "Checkout", activity: "Development",
      description: "Reworked the retry path so a declined card no longer double-charges.",
      name: "Aanya Sharma", date: "2026-05-27",
      project: "HICS Operations Platform", reviewer: "Mira Kapoor",
      reason: "Activity should be 'Bug Fixing'.", entryId: "sample-entry", appUrl: "https://timesphere.local"
    },
    "sla.breach": {
      managerName: "Mira Kapoor", employeeName: "Aanya Sharma", date: "2026-05-27",
      project: "HICS Operations Platform", deadline: "2026-05-29 18:00",
      hoursOverdue: "4.2", appUrl: "https://timesphere.local"
    },
    escalation: {
      targetName: "Avery Stone", employeeName: "Aanya Sharma", managerName: "Mira Kapoor",
      date: "2026-05-27", project: "HICS Operations Platform", appUrl: "https://timesphere.local"
    },
    "deadline.reminder": {
      name: "Aanya Sharma", daysLeft: "3", deadlineDay: "5", appUrl: "https://timesphere.local"
    },
    "reminder.daily": {
      name: "Aanya Sharma", date: "2026-05-27", deadlineHour: "17", appUrl: "https://timesphere.local"
    },
    "reminder.escalation.employee": {
      name: "Aanya Sharma", missedDate: "2026-05-26",
      managerName: "Mira Kapoor", appUrl: "https://timesphere.local"
    },
    "reminder.punch_in": { name: "Aanya Sharma", date: "2026-05-27", appUrl: "https://timesphere.local" },
    "reminder.punch_out": { name: "Aanya Sharma", date: "2026-05-27", endTime: "18:00", appUrl: "https://timesphere.local" },
    "attendance.auto_punch_out": {
      name: "Aanya Sharma",
      date: "2026-05-27",
      closedAt: "at your shift end (18:00)",
      fixHint: "Request a correction if the time is wrong.",
      actionLabel: "Request a correction",
      appUrl: "https://timesphere.local"
    },
    "attendance.unexplained_day": { name: "Aanya Sharma", date: "2026-05-27", appUrl: "https://timesphere.local" },
    "attendance.unexplained_digest": {
      name: "Meera Rao",
      totalDays: "3",
      peopleCount: "2",
      windowDays: "14",
      rowsHtml: unexplainedDigestRows([
        { name: "Aanya Sharma", days: 2 },
        { name: "Ravi Kumar", days: 1 }
      ]),
      appUrl: "https://timesphere.local"
    },
    "attendance.late_mark_near": { name: "Aanya Sharma", lateCount: "2", threshold: "3", month: "December 2026", appUrl: "https://timesphere.local" },
    "attendance.late_mark_decided": {
      name: "Aanya Sharma", month: "December 2026", decision: "confirmed", decidedBy: "Mira Kapoor",
      daysText: "0.5 day of Casual leave", note: "Per the attendance policy.", appUrl: "https://timesphere.local"
    },
    "attendance.late_mark_review": {
      name: "Mira Kapoor", pendingCount: "4", newCount: "2", needsReviewText: "1 confirmed deduction needs another look.", appUrl: "https://timesphere.local"
    },
    "attendance.payroll_ready": {
      name: "Mira Kapoor", month: "November 2026", pendingCount: "3", pendingText: "3 items are still waiting: 2 leave requests and 1 open punch-out.", appUrl: "https://timesphere.local"
    },
    "attendance.payroll_lock": {
      name: "Mira Kapoor", month: "November 2026", action: "unlocked", actor: "Ravi Kumar", reason: "A late leave approval for the 28th.", appUrl: "https://timesphere.local"
    },
    "attendance.absence_score": { name: "Mira Kapoor", personName: "Aanya Sharma", bandLabel: "Review", appUrl: "https://timesphere.local" },
    "leave.lapse_warning": {
      name: "Aanya Sharma", lapseDays: "4", lapseText: "4 days of Privilege leave", lapseDate: "31 Dec 2026",
      lastDateText: "To use them all, start leave by 24 Dec 2026.", appUrl: "https://timesphere.local"
    },
    "leave.lapse_digest": {
      name: "Mira Kapoor", peopleCount: "2", lapseDate: "31 Dec 2026",
      rowsHtml: leaveLapseDigestRows([
        { name: "Aanya Sharma", detail: "Privilege leave", days: 4 },
        { name: "Ravi Kumar", detail: "Casual leave", days: 1.5 }
      ]),
      appUrl: "https://timesphere.local"
    },
    "leave.lapse_summary": {
      name: "Mira Kapoor", peopleCount: "12", totalDays: "38.5", lapseDate: "31 Dec 2026",
      byTypeText: "Privilege leave 30 days, Casual leave 8.5 days.", appUrl: "https://timesphere.local"
    },
    "attendance.ai_weekly_summary": {
      name: "Mira Kapoor", weekLabel: "30 Nov to 6 Dec",
      summaryHtml: summaryListHtml([
        "Attendance rose to 94% from 88% the week before.",
        "Aanya Sharma has 2 working days with nothing recorded: ask her to add a reason."
      ]),
      sourceText: "Written by AI from the figures in Team insights. Check them before you act.", appUrl: "https://timesphere.local"
    },
    "attendance.anomaly": {
      name: "Mira Kapoor", personName: "Aanya Sharma", detail: "Punch-in 7.2 km from Aanya Sharma's usual location on 11 Dec.", appUrl: "https://timesphere.local"
    },
    "leave.requested": {
      approverName: "Mira Kapoor", employeeName: "Aanya Sharma", leaveType: "Privilege leave",
      dates: "2026-06-01 to 2026-06-03", days: "3", appUrl: "https://timesphere.local"
    },
    "leave.decided": {
      name: "Aanya Sharma", leaveType: "Privilege leave", decision: "approved", decidedBy: "Mira Kapoor",
      dates: "2026-06-01 to 2026-06-03", days: "3", note: "Enjoy!", appUrl: "https://timesphere.local"
    },
    "attendance.requested": {
      approverName: "Mira Kapoor", employeeName: "Aanya Sharma", requestKind: "a comp-off request",
      summary: "Worked 2026-06-06, 1 day(s)", appUrl: "https://timesphere.local"
    },
    "attendance.decided": {
      name: "Aanya Sharma", requestKind: "comp-off request", decision: "approved", decidedBy: "Mira Kapoor",
      summary: "Worked 2026-06-06, 1 day(s)", note: "Thanks for covering.", appUrl: "https://timesphere.local"
    },
    "hr.wfh_cancelled": {
      name: "Aanya Sharma", subject: "Your work-from-home day(s) were cancelled",
      message: "An administrator cancelled your work from home on 2026-12-23 to 2026-12-24 (2 day(s)). Reason: office audit those days.", appUrl: "https://timesphere.local"
    },
    "hr.change_requested": {
      name: "Mira Kapoor", subject: "HR change waiting for approval",
      message: "Dev Rao asked to change Bank account number for Aanya Sharma.", appUrl: "https://timesphere.local"
    },
    "hr.change_decided": {
      name: "Dev Rao", subject: "Your HR change was approved",
      message: "Bank account number for Aanya Sharma: approved by Mira Kapoor.", appUrl: "https://timesphere.local"
    },
    "hr.document_decided": {
      name: "Aanya Sharma", subject: "An HR document needs another look",
      message: "HR couldn't accept one of your documents. Open My HR profile > Documents to see why.", appUrl: "https://timesphere.local"
    },
    "hr.document_expiring": {
      name: "Aanya Sharma", subject: "Some of your HR documents expire soon",
      message: "Open My HR profile > Documents to see which ones and upload new copies.", appUrl: "https://timesphere.local"
    },
    "hr.checklist_overdue": {
      name: "Aanya Sharma", subject: "You have overdue checklist tasks",
      message: "Open My work to see them.", appUrl: "https://timesphere.local"
    },
    "hr.probation": {
      name: "Aanya Sharma", subject: "Your employment has been confirmed",
      message: "Your probation is complete and your employment is confirmed with effect from 2026-06-30.", appUrl: "https://timesphere.local"
    },
    "hr.exit": {
      name: "Aanya Sharma", subject: "There's an update about your employment",
      message: "Open TimeSphere to read it.", appUrl: "https://timesphere.local"
    },
    "hr.retention_due": {
      name: "Aanya Sharma", subject: "Some HR records are due for review",
      message: "Open People > Retention to review them.", appUrl: "https://timesphere.local"
    },
    "hr.payroll": {
      name: "Aanya Sharma", subject: "Payroll for November 2026 was locked",
      message: "Open TimeSphere to see it.", appUrl: "https://timesphere.local"
    },
    "hr.payroll_action": {
      name: "Aanya Sharma", subject: "Payroll for November 2026 is waiting for your approval",
      message: "Open TimeSphere to check it.", appUrl: "https://timesphere.local"
    },
    "hr.approval_waiting": {
      name: "Aanya Sharma", subject: "REQ-0042 is waiting for your approval",
      message: "Requisition REQ-0042, Backend engineer, is waiting for your approval.", appUrl: "https://timesphere.local"
    },
    "hr.approval_decided": {
      name: "Aanya Sharma", subject: "REQ-0042 was approved",
      message: "Requisition REQ-0042, Backend engineer, was approved.", appUrl: "https://timesphere.local"
    },
    "hr.help_update": { name: "Aanya Sharma", subject: "You have an update in HR help", message: "Open HR help to read it.", appUrl: "https://timesphere.local" },
    "hr.case_work": { name: "Aanya Sharma", subject: "HRC-0042 is new", message: "HR case HRC-0042, Payroll, is new.", appUrl: "https://timesphere.local" },
    "hr.expense_paid": { name: "Aanya Sharma", subject: "EXP-0042 was paid", message: "Your expense claim EXP-0042 was paid.", appUrl: "https://timesphere.local" },
    "hr.expense_returned": {
      name: "Aanya Sharma", subject: "EXP-0042 was sent back",
      message: "Finance sent your expense claim EXP-0042 back. Open it to see what to correct.", appUrl: "https://timesphere.local"
    },
    "hr.report_ready": { name: "Aanya Sharma", subject: "Your HR report is ready", message: "The report Headcount is ready. Sign in to open it.", appUrl: "https://timesphere.local" },
    "hr.reminder": { name: "Aanya Sharma", subject: "A reminder from HR", message: "Some joining tasks are overdue. Please finish them this week.", appUrl: "https://timesphere.local" },
    "roster.notice": { name: "Aanya Sharma", subject: "Your roster has changed", message: "A new roster was published for you. Open the roster to see your days.", appUrl: "https://timesphere.local" },
    "hr.performance": {
      name: "Aanya Sharma", subject: "H2 2026: your goals are approved",
      message: "Your goals for H2 2026 are approved. You can now add check-ins.", appUrl: "https://timesphere.local"
    },
    "hr.announcement": { name: "Aanya Sharma", subject: "News from HR: Office closed on Friday", message: "HR published \"Office closed on Friday\". Open Announcements to read it.", appUrl: "https://timesphere.local" },
    "hr.survey": { name: "Aanya Sharma", subject: "A survey for you: Working from home", message: "HR asks you to answer \"Working from home\" by 14 January 2027. It takes a few minutes. This survey is anonymous.", appUrl: "https://timesphere.local" },
    "hr.training": { name: "Aanya Sharma", subject: "A course for you: Fire safety", message: "HR asks you to take \"Fire safety\" by 14 January 2027. Open Training to see it.", appUrl: "https://timesphere.local" },
    "hr.benefits": { name: "Aanya Sharma", subject: "You can choose your benefits", message: "You can choose your benefits until 31 January 2027. Open My benefits to see the plans.", appUrl: "https://timesphere.local" },
    "hr.salary": { name: "Aanya Sharma", subject: "The salary run of January 2027 waits for your approval", message: "Open the run to check it.", appUrl: "https://timesphere.local" },
    "hr.service": { name: "Aanya Sharma", subject: "A signed letter came back", message: "Open the offer to see it.", appUrl: "https://timesphere.local" },
    "hr.candidate_received": { name: "Priya Nair", jobTitle: "Backend engineer", companyName: "Acme" },
    "hr.candidate_referred": {
      name: "Priya Nair", jobTitle: "Backend engineer", companyName: "Acme",
      privacyNotice: "We use the details and résumé you send only to consider you for a job here.",
      hiringContact: "the hiring team at Acme"
    },
    "hr.candidate_board": {
      name: "Priya Nair", jobTitle: "Backend engineer", companyName: "Acme",
      privacyNotice: "We use the details and résumé you send only to consider you for a job here.",
      hiringContact: "the hiring team at Acme"
    },
    "hr.candidate_rejected": { name: "Priya Nair", jobTitle: "Backend engineer", companyName: "Acme" },
    "hr.candidate_message": {
      name: "Priya Nair", subject: "Your application for Backend engineer",
      message: "Thank you for your patience. We are still reading applications and will write to you again.", companyName: "Acme"
    },
    "hr.candidate_interview": { name: "Priya Nair", jobTitle: "Backend engineer", companyName: "Acme", when: "Monday 11 January 2027, 10:00 to 11:00 (Asia/Kolkata)", details: "When: Monday 11 January 2027, 10:00 to 11:00 (Asia/Kolkata)\nHow: Video call\nLink: https://meet.example.com/abc\nWith: Mira Kapoor" },
    "hr.candidate_interview_changed": { name: "Priya Nair", jobTitle: "Backend engineer", companyName: "Acme", when: "Tuesday 12 January 2027, 10:00 to 11:00 (Asia/Kolkata)", details: "When: Tuesday 12 January 2027, 10:00 to 11:00 (Asia/Kolkata)\nHow: Phone call\nWith: Mira Kapoor" },
    "hr.candidate_interview_cancelled": { name: "Priya Nair", jobTitle: "Backend engineer", companyName: "Acme", when: "Monday 11 January 2027, 10:00 to 11:00 (Asia/Kolkata)" },
    "hr.candidate_offer": { name: "Priya Nair", companyName: "Acme", lastDay: "18 January 2027", offerLink: "https://timesphere.local/offer" },
    "hr.candidate_offer_withdrawn": { name: "Priya Nair", companyName: "Acme", hiringContact: "the hiring team at Acme" },
    "hr.candidate_offer_accepted": { name: "Priya Nair", companyName: "Acme", joiningDate: "1 February 2027" },
    "hr.joiner_link": { name: "Priya Nair", companyName: "Acme", lastDay: "18 January 2027", joiningLink: "https://timesphere.local/joining" },
    "hr.joiner_reminder": { name: "Priya Nair", companyName: "Acme", joiningDate: "1 February 2027", lastDay: "18 January 2027", joiningLink: "https://timesphere.local/joining" },
    "hr.joiner_again": { name: "Priya Nair", companyName: "Acme", lastDay: "18 January 2027", joiningLink: "https://timesphere.local/joining" },
    "hr.joiner_answer": { name: "Priya Nair", companyName: "Acme", lastDay: "18 January 2027", joiningLink: "https://timesphere.local/joining" },
    "hr.joiner_bank_changed": { name: "Priya Nair", companyName: "Acme" },
    "hr.asset_return": { name: "Priya Nair", companyName: "Acme", asset: "Laptop AST-00171" },
    "hr.asset": { name: "Aanya Sharma", subject: "You received a laptop", message: "Laptop AST-00171 was issued to you. Open My assets to confirm that you have it.", appUrl: "https://timesphere.local" },
    "hr.exit_clearance": { name: "Aanya Sharma", subject: "You have something to do for a leaver", message: "Somebody is leaving, and your part is waiting. Open Leavers to see what is still open.", appUrl: "https://timesphere.local" },
    "hr.exit_settlement": { name: "Aanya Sharma", subject: "A final settlement is due soon", message: "A final settlement is due soon and is not marked as paid. Open Leavers to see it.", appUrl: "https://timesphere.local" },
    "hr.exit_handover": { name: "Aanya Sharma", subject: "12 tickets were handed over to you", message: "12 tickets were handed over to you. Open your work to see them.", appUrl: "https://timesphere.local" },
    "hr.pay_record": { name: "Aanya Sharma", subject: "Your pay record was updated", message: "Your pay record was updated. Open My pay to see it.", appUrl: "https://timesphere.local" },
    "hr.pay_round": { name: "Aanya Sharma", subject: "Your proposals are asked for", message: "A pay review asks for your proposals by 12 January 2027. Open Pay records to fill them in.", appUrl: "https://timesphere.local" },
    "hr.interview": {
      name: "Aanya Sharma", subject: "Interview for JOB-0042: Skills",
      message: "You are an interviewer for Backend engineer, round Skills. When: Monday 11 January 2027, 10:00 to 11:00 (Asia/Kolkata).", appUrl: "https://timesphere.local"
    },
    "hr.feedback_due": {
      name: "Aanya Sharma", subject: "Your interview feedback is due",
      message: "Your feedback for Backend engineer, round Skills, is due.", appUrl: "https://timesphere.local"
    },
    "reminder.escalation.manager": {
      managerName: "Mira Kapoor", employeeName: "Aanya Sharma",
      employeeEmail: "aanya@example.com", missedDate: "2026-05-26",
      appUrl: "https://timesphere.local"
    },
    "ticket.assigned": {
      type: "BUG", module: "Checkout",
      description: "Customers on the annual plan see a blank invoice PDF. Reproduced on two accounts.",
      assigneeName: "Dev Patel", ticketKey: "HICS-OPS-1", title: "Login button misaligned on mobile",
      priority: "HIGH", assignedBy: "Mira Kapoor", appUrl: "https://timesphere.local"
    },
    "ticket.status_changed": {
      type: "BUG", comment: "Priya Raman: Fix is on staging — please retest with the annual plan account.",
      ticketKey: "HICS-OPS-1", title: "Login button misaligned on mobile",
      from: "In progress", to: "In review", changedBy: "Dev Patel", appUrl: "https://timesphere.local"
    },
    "ticket.commented": {
      type: "BUG", comment: "I can reproduce this on the annual plan only. The monthly invoice renders fine.",
      ticketKey: "HICS-OPS-1", title: "Login button misaligned on mobile",
      author: "Mira Kapoor", appUrl: "https://timesphere.local"
    },
    "ticket.sla_breach": {
      assigneeName: "Dev Patel", ticketKey: "HICS-OPS-1", title: "Login button misaligned on mobile",
      priority: "HIGH", hoursOverdue: "6.5", appUrl: "https://timesphere.local"
    },
    "ticket.escalation": {
      targetName: "Avery Stone", ticketKey: "HICS-OPS-1", title: "Login button misaligned on mobile",
      assigneeName: "Dev Patel", appUrl: "https://timesphere.local"
    },
    "ticket.received_via_email": {
      senderName: "Priya Nair", ticketKey: "HICS-OPS-1", title: "Checkout page throws a 500 error",
      priority: "HIGH", appUrl: "https://timesphere.local"
    },
    "ticket.needs_review": {
      targetName: "Avery Stone", ticketKey: "HICS-OPS-1", title: "Checkout page throws a 500 error",
      senderEmail: "priya@example.com", confidence: "0.42",
      ticketId: "6f1f0b4e-8d2a-4d55-9b1e-0f2c7a5d31aa", appUrl: "https://timesphere.local"
    },
    "ticket.reporter_resolved": {
      reporterName: "Priya Nair", ticketKey: "HICS-OPS-1", title: "Checkout page throws a 500 error", outcome: "resolved", appUrl: "https://timesphere.local"
    },
    "goal.digest": {
      name: "Priya Raman", weekLabel: "Aug 17 - Aug 23",
      summary: "One of your three goals is off track and one period closes this week.",
      linesText: "Cut SLA breaches by half — off track, 68% of the way with 20% of the period left\nShip the billing rewrite — on track\nKeep spend under 40k — period ends Friday",
      appUrl: "https://timesphere.local"
    },
    "workflow.approval": {
      name: "Avery Stone", flowName: "Ask before it acts", subject: "HICS-OPS-1340 — checkout timeout",
      stepOrder: "1", appUrl: "https://timesphere.local"
    },
    "digest.bug_pattern": {
      periodLabel: "Jul 21 - Aug 17",
      summary: "Checkout accounted for 6 of 14 bugs this period, all after the payment retry change on the 24th.",
      appUrl: "https://timesphere.local"
    },
    "ticket.stale_nudge": {
      assigneeName: "Dev Patel", ticketKey: "HICS-OPS-88", title: "Invoice PDF renders blank for one client",
      suggestion: "Nobody has commented in 9 days. Either ask the reporter for the failing invoice id, or close it as cannot-reproduce.",
      appUrl: "https://timesphere.local"
    },
    "report.scheduled": {
      reportName: "Monday update",
      dashboardName: "Delivery overview",
      tablesHtml:
        "<p style=\"color:#64748B;font-size:13px;\">(the figures and tables of the dashboard are shown here)</p>",
      appUrl: "https://timesphere.local"
    },
    "digest.practice_update": {
      periodLabel: "17 Aug – 23 Aug 2026",
      headline: "47 tickets closed and 128 hours logged across 6 initiatives; two are red.",
      sectionsHtml:
        "<p style=\"color:#64748B;font-size:13px;\">(the ten sections — executive summary, the five practice areas, releases, metrics, risks, priorities and decisions — render here)</p>",
      appUrl: "https://timesphere.local"
    },
    "digest.weekly": {
      expectedHoursHtml:
        "<p style=\"margin:0 0 12px;padding:10px 14px;border:1px solid #E2E8F0;border-left:4px solid #0EA5E9;border-radius:8px;background-color:#FAFBFC;font-size:14px;\">Expected last week: 32h (after 1 holiday). Logged: 30.5h.</p>",
      tablesHtml: "<p style=\"color:#64748B;font-size:13px;\">(the tables of last week, month-to-date and year-to-date figures render here)</p>",
      name: "Dev Patel", weekLabel: "Jun 29 - Jul 5",
      summary: "It was a solid week — you resolved 4 tickets and logged 32.5 hours, mostly on the Payments module. HICS-OPS-12 (checkout timeout) is still open and worth a look Monday morning.",
      appUrl: "https://timesphere.local"
    },
    "ticket.closed_digest": {
      ticketKey: "HICS-OPS-140", title: "Security ingestion test ticket", closedBy: "Avery Stone",
      riskVerdict: "Needs attention — 1 open CRITICAL finding, 1 open HIGH finding, latest test run FAILED.",
      findingsText: "Static analysis (SAST):\n  - [CRITICAL] SQL injection in login handler (semgrep)\n\nSecrets scanning (SSAT):\n  - [HIGH] Hardcoded AWS key (gitleaks)",
      testStatus: "FAILED", ticketId: "6f1f0b4e-8d2a-4d55-9b1e-0f2c7a5d31aa", appUrl: "https://timesphere.local"
    },
    "ticket.reopened_digest": {
      ticketKey: "HICS-OPS-140", title: "SQL injection in the login handler", closedBy: "Avery Stone",
      scanSummary: "semgrep on acme/api (main), commit 4f2a91c0be31",
      riskVerdict: "Needs attention — 1 open CRITICAL finding.",
      survivedText: "  - [CRITICAL] SQL injection in login handler (semgrep) — open 23 days, reported by 14 scans",
      fixedText: "  - [HIGH] Hardcoded AWS key (semgrep) — open 23 days, reported by 14 scans",
      slaText: "Reopened. The SLA clock has been restarted — due Wed, 02 Sep 2026 17:00:00 GMT.",
      // A real-looking id, because the sample set is also what renders the editor's preview — and the
      // preview's "Open ticket" button is built from it.
      ticketId: "6f1f0b4e-8d2a-4d55-9b1e-0f2c7a5d31aa",
      appUrl: "https://timesphere.local"
    },
    // The face family and the identity digest had NO sample values at all, so their previews rendered
    // the design with every field blank — which reads as a broken template rather than as an
    // unfilled one. Deliberately kept free of scores, images and anything biometric, matching what
    // these emails are allowed to carry.
    "face.enrollment_required": { name: "Dev Patel", appUrl: "https://timesphere.local" },
    "face.verification_flagged": {
      targetName: "Avery Stone", employeeName: "Dev Patel", failureCount: "3",
      context: "three failed checks while submitting a timesheet", appUrl: "https://timesphere.local"
    },
    "face.review_overdue": { targetName: "Avery Stone", pendingCount: "6", oldestAgeHours: "52", appUrl: "https://timesphere.local" },
    "face.data_deleted": { name: "Dev Patel", appUrl: "https://timesphere.local" },
    "face.entitlement_lost": { targetName: "Avery Stone", graceDays: "14", appUrl: "https://timesphere.local" },
    "digest.identity_weekly": {
      targetName: "Avery Stone", weekLabel: "Aug 10 - Aug 16", total: "128", passed: "124", failed: "3",
      flaggedPending: "1", notes: "One check is still awaiting review from Thursday.",
      appUrl: "https://timesphere.local"
    },
    "maintenance.scheduled": {
      name: "Aanya Sharma",
      window: "Sat, Aug 8, 10:00 PM until Sat, Aug 8, 11:30 PM",
      message: "We're upgrading the database. Timesheets submitted before 9:45 PM are safe.",
      appUrl: "https://timesphere.local"
    },
    "digest.security_weekly": {
      weekLabel: "Jun 29 - Jul 5",
      summary: "Risk dropped this week — 2 CRITICAL findings from last week were resolved and no new CRITICAL/HIGH issues landed. One security-linked ticket is still past its SLA and worth a look Monday morning.",
      riskScore: "18", appUrl: "https://timesphere.local"
    },
    "change.submitted": {
      changeKey: "HICS-TS-20260812-0001",
      projectName: "HICS Operations Platform",
      title: "Upgrade the payments database to 15.4",
      changeType: "NORMAL",
      riskLevel: "HIGH",
      riskScore: "72/100",
      activityWindow: "2026-08-29 22:00 to 2026-08-30 02:00 UTC",
      description: "15.2 leaves support in October and the CVE backlog is growing. Snapshot, upgrade in place, verify with the payment smoke suite.",
      requestedBy: "Dev Patel",
      receivedBy: "Mira Kapoor",
      peopleInvolved: "Dev Patel (requester), Mira Kapoor (approver), Aditya Teja",
      appUrl: "https://timesphere.local/app/changes"
    },
    "change.decided": {
      changeKey: "HICS-TS-20260812-0001",
      projectName: "HICS Operations Platform",
      title: "Upgrade the payments database to 15.4",
      changeType: "NORMAL",
      riskLevel: "HIGH",
      riskScore: "72/100",
      activityWindow: "2026-08-29 22:00 to 2026-08-30 02:00 UTC",
      requestedBy: "Dev Patel",
      decision: "APPROVED",
      decidedBy: "Mira Kapoor",
      comments: "Window is outside the billing run. Please confirm the snapshot completed before starting.",
      peopleInvolved: "Dev Patel (requester), Mira Kapoor (approver), Aditya Teja",
      appUrl: "https://timesphere.local/app/changes"
    },
    "workspace.join_request": {
      requesterName: "Sam Patel",
      requesterEmail: "sam@eng.northwind.co.uk",
      message: "I'm on the platform team — Priya said to ask here.",
      workspaceName: "Northwind",
      reviewUrl: "https://northwind.timesphere.local/app/users?tab=requests"
    },
    "workspace.join_approved": {
      name: "Sam Patel",
      workspaceName: "Northwind",
      actionUrl: "https://northwind.timesphere.local/reset-password?token=demo&welcome=1",
      actionLabel: "Choose your password"
    },
    "workspace.join_declined": { name: "Sam Patel", workspaceName: "Northwind", note: "Please use your client's workspace instead." },
    "user.invite": {
      name: "Sam Patel",
      workspaceName: "Northwind",
      actionUrl: "https://northwind.timesphere.local/reset-password?token=demo&welcome=1",
      actionLabel: "Choose your password"
    },
    "account.password_changed": {
      name: "Sam Patel",
      changedAt: "Thu, 02 Oct 2026 09:41:00 GMT",
      how: "from your profile",
      forgotUrl: "https://northwind.timesphere.local/forgot-password"
    },
    "account.device_key_changed": {
      name: "Sam Patel",
      what: 'Signing in with fingerprint or face was switched on for the phone "Pixel 8"',
      changedAt: "Thu, 02 Oct 2026 09:41:00 GMT",
      forgotUrl: "https://northwind.timesphere.local/forgot-password"
    },
    "account.role_access_changed": {
      name: "Sam Patel",
      actorName: "Mira Kapoor",
      summaryHtml: summaryListHtml(['Manager: "Leave: Work from home" switched off.', 'Team lead: "Reports: Timesheet reports" switched on.']),
      appUrl: "https://northwind.timesphere.local"
    },
  };
  return samples[key] ?? {};
}

export { compiledTemplates };

/* ================================================================== *
 * The shipped default for every key
 * ================================================================== */

/**
 * WHAT: each template's real subject and real body, with `{{placeholders}}` where the values go.
 *
 * WHY IT EXISTS: the Email Templates editor had no idea what any un-customised template actually
 * looked like. The list route returned `bodyHtml: null` when there was no override, and the editor
 * fell back to a three-line stub reading "Title / Hi {{name}}, your action is required." So the
 * preview was near-blank for every template nobody had already edited — which is most of them — and,
 * far worse, pressing Save on that screen REPLACED a carefully built email with the stub. An editor
 * whose default action destroys the thing it is editing is not an editor.
 *
 * HOW: the compiled templates in `mail-templates.ts` are called with each of their own arguments set
 * to that argument's `{{name}}`. The result is the genuine design — shell, heading, info card,
 * button, footer — with placeholders exactly where a real value would land. `escape()` leaves
 * `{{name}}` untouched (it holds no HTML-special characters), and the five numeric fields go through
 * `num`/`pct`, which pass a placeholder straight through rather than calling `.toFixed` on a string.
 *
 * WHY IT IS NOT DERIVED AUTOMATICALLY: every compiled template takes a differently-shaped argument
 * object, and nothing can invent one. A test reconciles this map against `TEMPLATE_KEYS` and against
 * every `templateKey` actually dispatched in the codebase, so the drift that hid `digest.bug_pattern`
 * and `ticket.stale_nudge` from the editor entirely cannot recur silently.
 */
const V = (name: string) => `{{${name}}}`;

export const TEMPLATE_DEFAULTS: Record<string, { subject: string; html: string }> = {
  welcome: { subject: "Welcome to TimeSphere", html: compiledTemplates.welcome(V("name")) },
  "workspace.join_request": {
    subject: "{{requesterName}} asked to join {{workspaceName}}",
    html: compiledTemplates.joinRequest({
      requesterName: V("requesterName"),
      requesterEmail: V("requesterEmail"),
      message: V("message"),
      workspaceName: V("workspaceName"),
      reviewUrl: V("reviewUrl")
    })
  },
  "workspace.join_approved": {
    subject: "You're in: {{workspaceName}} approved your request",
    html: compiledTemplates.joinApproved({ name: V("name"), workspaceName: V("workspaceName"), actionUrl: V("actionUrl"), actionLabel: V("actionLabel") })
  },
  "account.password_changed": {
    subject: "Your TimeSphere password was changed",
    html: compiledTemplates.passwordChanged({ name: V("name"), changedAt: V("changedAt"), how: V("how"), forgotUrl: V("forgotUrl") })
  },
  "account.device_key_changed": {
    subject: "Signing in with fingerprint or face was changed",
    html: compiledTemplates.deviceKeyChanged({ name: V("name"), what: V("what"), changedAt: V("changedAt"), forgotUrl: V("forgotUrl") })
  },
  "account.role_access_changed": {
    subject: "Role access was changed",
    html: compiledTemplates.roleAccessChanged({ name: V("name"), actorName: V("actorName"), summaryHtml: V("summaryHtml") })
  },
  "user.invite": {
    subject: "Your {{workspaceName}} account is ready",
    html: compiledTemplates.userInvite({ name: V("name"), workspaceName: V("workspaceName"), actionUrl: V("actionUrl"), actionLabel: V("actionLabel") })
  },
  "workspace.join_declined": {
    subject: "Your request to join {{workspaceName}}",
    html: compiledTemplates.joinDeclined({ name: V("name"), workspaceName: V("workspaceName"), note: V("note") })
  },
  reset: { subject: "Reset your TimeSphere password", html: compiledTemplates.reset(V("resetUrl")) },
  "workspace.find": {
    // THE CODE IS NOT IN THE SUBJECT, deliberately. `sensitive: true` keeps the rendered BODY out
    // of EmailLog, but the subject is always stored — and the Email templates page shows recent
    // sends to any workspace admin. A code in the subject would therefore be a live,
    // readable credential for ten minutes to an admin of an unrelated workspace, which is exactly
    // the cross-workspace disclosure this whole flow is built to prevent. Caught by reading the
    // EmailLog rows a real send produced.
    subject: "Your TimeSphere verification code",
    html: compiledTemplates.workspaceFind(V("code"))
  },
  "billing.trial_ending": { subject: "Your TimeSphere trial ends soon", html: compiledTemplates.trialEnding(V("workspace"), 3, V("billingUrl")) },
  "billing.trial_ended": { subject: "Your TimeSphere trial has ended", html: compiledTemplates.trialEnded(V("workspace"), 14, V("billingUrl")) },
  "billing.payment_failed": { subject: "A payment for TimeSphere didn't go through", html: compiledTemplates.paymentFailed(V("workspace"), 14, V("billingUrl")) },
  "billing.plan_changed": { subject: "Your TimeSphere plan is now {{plan}}", html: compiledTemplates.planChanged(V("workspace"), V("plan"), V("billingUrl")) },
  "buddy.alert": { subject: "{{title}}", html: compiledTemplates.buddyAlert({ title: V("title"), text: V("text"), todo: V("todo") }) },
  "buddy.report": { subject: "{{title}}", html: compiledTemplates.buddyReport({ title: V("title"), text: V("text") }) },
  "buddy.investigation": { subject: "{{title}}", html: compiledTemplates.buddyInvestigation({ title: V("title"), text: V("text") }) },
  "buddy.mentions": { subject: "You were mentioned in Buddy Chat", html: compiledTemplates.buddyMentions({ name: V("name"), mentions: V("mentions") }) },
  "storage.warning": { subject: "File storage is {{level}}% full", html: compiledTemplates.storageWarning({ level: V("level"), used: V("used"), limit: V("limit") }) },

  "timesheet.submitted": {
    subject: "Timesheet submitted - {{date}}",
    html: compiledTemplates.timesheetSubmitted({
      name: V("name"), hours: V("hours"), date: V("date"), project: V("project"), managerName: V("managerName"),
      module: V("module"), submodule: V("submodule"), activity: V("activity"), description: V("description"), ticketRef: V("ticketRef")
    })
  },
  "timesheet.awaiting_review": {
    subject: "{{authorName}} submitted a timesheet - {{date}}",
    html: compiledTemplates.timesheetAwaitingReview({
      name: V("name"), authorName: V("authorName"), hours: V("hours"), date: V("date"), project: V("project"),
      module: V("module"), submodule: V("submodule"), activity: V("activity"), description: V("description"), ticketRef: V("ticketRef")
    })
  },
  "timesheet.approved": {
    subject: "Your timesheet was approved",
    html: compiledTemplates.timesheetApproved({
      name: V("name"), hours: V("hours"), date: V("date"), reviewer: V("reviewer"), project: V("project"),
      module: V("module"), submodule: V("submodule"), activity: V("activity"), description: V("description")
    })
  },
  "timesheet.rejected": {
    subject: "Timesheet rejected - action required",
    html: compiledTemplates.timesheetRejected({
      name: V("name"), date: V("date"), project: V("project"), reviewer: V("reviewer"), reason: V("reason"), entryId: V("entryId"),
      module: V("module"), submodule: V("submodule"), activity: V("activity"), description: V("description")
    })
  },

  "sla.breach": {
    subject: "[SLA breach] Approve the timesheet for {{employeeName}}",
    html: compiledTemplates.slaBreach({
      managerName: V("managerName"), employeeName: V("employeeName"), date: V("date"), project: V("project"),
      deadline: V("deadline"), hoursOverdue: V("hoursOverdue")
    })
  },
  escalation: {
    subject: "[Escalation] Approve the timesheet for {{employeeName}}",
    html: compiledTemplates.escalation({
      targetName: V("targetName"), employeeName: V("employeeName"), managerName: V("managerName"), date: V("date"), project: V("project")
    })
  },
  "deadline.reminder": {
    subject: "{{daysLeft}} day(s) left to submit timesheets",
    html: compiledTemplates.deadlineReminder({ name: V("name"), daysLeft: V("daysLeft"), deadlineDay: V("deadlineDay") })
  },

  "reminder.daily": {
    subject: "Log your hours for {{date}}",
    html: compiledTemplates.deadlineReminder({ name: V("name"), daysLeft: V("date"), deadlineDay: V("deadlineHour") })
  },
  "reminder.escalation.employee": {
    subject: "You missed logging time on {{missedDate}}",
    html: compiledTemplates.escalation({
      targetName: V("name"), employeeName: V("name"), managerName: V("managerName"), date: V("missedDate"), project: "-"
    })
  },
  "leave.requested": {
    subject: "{{employeeName}} requested {{days}} day(s) of {{leaveType}}",
    html: compiledTemplates.leaveRequested({
      approverName: V("approverName"), employeeName: V("employeeName"), leaveType: V("leaveType"),
      dates: V("dates"), days: V("days")
    })
  },
  "leave.decided": {
    subject: "Your {{leaveType}} request was {{decision}}",
    html: compiledTemplates.leaveDecided({
      name: V("name"), leaveType: V("leaveType"), decision: V("decision"), decidedBy: V("decidedBy"),
      dates: V("dates"), days: V("days"), note: V("note")
    })
  },
  "attendance.requested": {
    subject: "{{employeeName}} sent {{requestKind}} for your decision",
    html: compiledTemplates.attendanceRequested({
      approverName: V("approverName"), employeeName: V("employeeName"), requestKind: V("requestKind"), summary: V("summary")
    })
  },
  "attendance.decided": {
    subject: "Your {{requestKind}} was {{decision}}",
    html: compiledTemplates.attendanceDecided({
      name: V("name"), requestKind: V("requestKind"), decision: V("decision"), decidedBy: V("decidedBy"),
      summary: V("summary"), note: V("note")
    })
  },
  "hr.wfh_cancelled": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.change_requested": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.change_decided": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  // The button opens the person's own HR profile, where the document (and a reject reason) is shown.
  "hr.document_decided": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message"), path: "/app/profile/hr" })
  },
  // One template for both audiences (the person and HR), so its button opens the app; the code's own copy
  // (the fallback) sends each audience to its page.
  "hr.document_expiring": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  // One template for both audiences (an assignee and HR), like hr.document_expiring: its button opens the app; the
  // code's own copy (the fallback) sends each audience to its page.
  "hr.checklist_overdue": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.probation": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  // HRMS 6 (D16): fixed copy from the service, like hr.probation.
  "hr.exit": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.retention_due": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  // HRMS 7 (D17): fixed copy from the service, like hr.exit.
  "hr.payroll": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.payroll_action": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  // Programme phase 2 (D12): fixed copy from the service, like hr.exit.
  "hr.approval_waiting": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.approval_decided": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  // Programme phase 7 (D16, D31): fixed copy from the services.
  "hr.help_update": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.case_work": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.expense_paid": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.expense_returned": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  // Programme phase 6 (D19): fixed copy from the service.
  "hr.report_ready": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.announcement": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message"), path: "/app/announcements" })
  },
  "hr.survey": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message"), path: "/app/surveys" })
  },
  "hr.training": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message"), path: "/app/training" })
  },
  "hr.benefits": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message"), path: "/app/benefits" })
  },
  "hr.salary": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message"), path: "/app/people/salary" })
  },
  "hr.service": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message"), path: "/app/hiring" })
  },
  "hr.reminder": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "roster.notice": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.performance": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  // Programme phase 3 (D12): the sender renders the same texts.
  "hr.candidate_received": hrCandidateEmail("hr.candidate_received", { name: V("name"), jobTitle: V("jobTitle"), companyName: V("companyName") }),
  "hr.candidate_referred": hrCandidateEmail("hr.candidate_referred", { name: V("name"), jobTitle: V("jobTitle"), companyName: V("companyName"), privacyNotice: V("privacyNotice"), hiringContact: V("hiringContact") }),
  "hr.candidate_board": hrCandidateEmail("hr.candidate_board", { name: V("name"), jobTitle: V("jobTitle"), companyName: V("companyName"), privacyNotice: V("privacyNotice"), hiringContact: V("hiringContact") }),
  "hr.candidate_rejected": hrCandidateEmail("hr.candidate_rejected", { name: V("name"), jobTitle: V("jobTitle"), companyName: V("companyName") }),
  "hr.candidate_message": hrCandidateEmail("hr.candidate_message", { name: V("name"), subject: V("subject"), message: V("message"), companyName: V("companyName") }),
  "hr.candidate_interview": hrCandidateEmail("hr.candidate_interview", { name: V("name"), jobTitle: V("jobTitle"), companyName: V("companyName"), details: V("details") }),
  "hr.candidate_interview_changed": hrCandidateEmail("hr.candidate_interview_changed", { name: V("name"), jobTitle: V("jobTitle"), companyName: V("companyName"), details: V("details") }),
  "hr.candidate_interview_cancelled": hrCandidateEmail("hr.candidate_interview_cancelled", { name: V("name"), jobTitle: V("jobTitle"), companyName: V("companyName"), when: V("when") }),
  "hr.candidate_offer": hrCandidateEmail("hr.candidate_offer", { name: V("name"), companyName: V("companyName"), lastDay: V("lastDay"), offerLink: V("offerLink") }),
  "hr.candidate_offer_withdrawn": hrCandidateEmail("hr.candidate_offer_withdrawn", { name: V("name"), companyName: V("companyName"), hiringContact: V("hiringContact") }),
  "hr.candidate_offer_accepted": hrCandidateEmail("hr.candidate_offer_accepted", { name: V("name"), companyName: V("companyName"), joiningDate: V("joiningDate") }),
  "hr.joiner_link": hrJoinerEmail("hr.joiner_link", { name: V("name"), companyName: V("companyName"), lastDay: V("lastDay"), joiningLink: V("joiningLink") }),
  "hr.joiner_reminder": hrJoinerEmail("hr.joiner_reminder", { name: V("name"), companyName: V("companyName"), joiningDate: V("joiningDate"), lastDay: V("lastDay"), joiningLink: V("joiningLink") }),
  "hr.joiner_again": hrJoinerEmail("hr.joiner_again", { name: V("name"), companyName: V("companyName"), lastDay: V("lastDay"), joiningLink: V("joiningLink") }),
  "hr.joiner_answer": hrJoinerEmail("hr.joiner_answer", { name: V("name"), companyName: V("companyName"), lastDay: V("lastDay"), joiningLink: V("joiningLink") }),
  "hr.joiner_bank_changed": hrJoinerEmail("hr.joiner_bank_changed", { name: V("name"), companyName: V("companyName") }),
  "hr.asset_return": hrJoinerEmail("hr.asset_return", { name: V("name"), companyName: V("companyName"), asset: V("asset") }),
  "hr.asset": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  // Programme phase 8 (D26): fixed copy from the services.
  "hr.exit_clearance": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.exit_settlement": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.exit_handover": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.pay_record": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.pay_round": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message") })
  },
  "hr.interview": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message"), path: "/app/my-interviews" })
  },
  "hr.feedback_due": {
    subject: "{{subject}}",
    html: compiledTemplates.hrNotice({ name: V("name"), subject: V("subject"), message: V("message"), path: "/app/my-interviews" })
  },
  "reminder.punch_in": {
    subject: "You haven't punched in yet ({{date}})",
    html: compiledTemplates.punchInReminder({ name: V("name"), date: V("date") })
  },
  "reminder.punch_out": {
    subject: "You are still punched in ({{date}})",
    html: compiledTemplates.punchOutReminder({ name: V("name"), date: V("date"), endTime: V("endTime") })
  },
  "attendance.auto_punch_out": {
    subject: "Your punch-out for {{date}} was closed automatically",
    html: compiledTemplates.autoPunchOut({
      name: V("name"), date: V("date"), closedAt: V("closedAt"), fixHint: V("fixHint"), actionLabel: V("actionLabel")
    })
  },
  "attendance.unexplained_day": {
    subject: "Nothing recorded for {{date}}",
    html: compiledTemplates.unexplainedDay({ name: V("name"), date: V("date") })
  },
  "attendance.late_mark_near": {
    subject: "{{lateCount}} late punch-ins in {{month}}",
    html: compiledTemplates.lateMarkNear({ name: V("name"), lateCount: V("lateCount"), threshold: V("threshold"), month: V("month") })
  },
  "attendance.late_mark_decided": {
    subject: "Late-mark deduction for {{month}} {{decision}}",
    html: compiledTemplates.lateMarkDecided({
      name: V("name"), month: V("month"), decision: V("decision"), decidedBy: V("decidedBy"), daysText: V("daysText"), note: V("note")
    })
  },
  "attendance.late_mark_review": {
    subject: "{{pendingCount}} late-mark proposal(s) waiting for review",
    html: compiledTemplates.lateMarkReview({ name: V("name"), pendingCount: V("pendingCount"), newCount: V("newCount"), needsReviewText: V("needsReviewText") })
  },
  "attendance.payroll_ready": {
    subject: "{{month}} is ready for payroll review",
    html: compiledTemplates.payrollReady({ name: V("name"), month: V("month"), pendingText: V("pendingText") })
  },
  "attendance.payroll_lock": {
    subject: "Payroll month {{month}} was {{action}}",
    html: compiledTemplates.payrollLock({ name: V("name"), month: V("month"), action: V("action"), actor: V("actor"), reason: V("reason") })
  },
  "attendance.absence_score": {
    subject: "{{personName}} reached the {{bandLabel}} absence band",
    html: compiledTemplates.absenceScoreAlert({ name: V("name"), personName: V("personName"), bandLabel: V("bandLabel") })
  },
  "leave.lapse_warning": {
    subject: "{{lapseDays}} day(s) of your leave will lapse on {{lapseDate}}",
    html: compiledTemplates.leaveLapseWarning({ name: V("name"), lapseDays: V("lapseDays"), lapseText: V("lapseText"), lapseDate: V("lapseDate"), lastDateText: V("lastDateText") })
  },
  "leave.lapse_digest": {
    subject: "{{peopleCount}} people in your team have leave that will lapse",
    html: compiledTemplates.leaveLapseDigest({ name: V("name"), peopleCount: V("peopleCount"), lapseDate: V("lapseDate"), rowsHtml: V("rowsHtml") })
  },
  "leave.lapse_summary": {
    subject: "The leave year ends on {{lapseDate}}: {{totalDays}} day(s) will lapse",
    html: compiledTemplates.leaveLapseSummary({ name: V("name"), peopleCount: V("peopleCount"), totalDays: V("totalDays"), lapseDate: V("lapseDate"), byTypeText: V("byTypeText") })
  },
  "attendance.ai_weekly_summary": {
    subject: "Your team's week: {{weekLabel}}",
    html: compiledTemplates.aiWeeklySummary({ name: V("name"), weekLabel: V("weekLabel"), summaryHtml: V("summaryHtml"), sourceText: V("sourceText") })
  },
  "attendance.anomaly": {
    subject: "Something looks different for {{personName}}",
    html: compiledTemplates.attendanceAnomaly({ name: V("name"), personName: V("personName"), detail: V("detail") })
  },
  "attendance.unexplained_digest": {
    subject: "{{totalDays}} unexplained day(s) in your team",
    html: compiledTemplates.unexplainedDigest({
      name: V("name"), totalDays: V("totalDays"), peopleCount: V("peopleCount"), windowDays: V("windowDays"), rowsHtml: V("rowsHtml")
    })
  },
  "reminder.escalation.manager": {
    subject: "{{employeeName}} missed a timesheet on {{missedDate}}",
    html: compiledTemplates.escalation({
      targetName: V("managerName"), employeeName: V("employeeName"), managerName: V("managerName"), date: V("missedDate"), project: "-"
    })
  },

  "ticket.assigned": {
    subject: "{{ticketKey}} assigned to you",
    html: compiledTemplates.ticketAssigned({
      assigneeName: V("assigneeName"), ticketKey: V("ticketKey"), title: V("title"), priority: V("priority"),
      assignedBy: V("assignedBy"), type: V("type"), module: V("module"), description: V("description")
    })
  },
  "ticket.status_changed": {
    subject: "{{ticketKey}} moved to {{to}}",
    html: compiledTemplates.ticketStatusChanged({
      ticketKey: V("ticketKey"), title: V("title"), from: V("from"), to: V("to"), changedBy: V("changedBy"),
      type: V("type"), comment: V("comment")
    })
  },
  "ticket.commented": {
    subject: "New comment on {{ticketKey}}",
    html: compiledTemplates.ticketCommented({
      ticketKey: V("ticketKey"), title: V("title"), author: V("author"), type: V("type"), comment: V("comment")
    })
  },
  "ticket.sla_breach": {
    subject: "[SLA breach] {{ticketKey}} is {{hoursOverdue}}h overdue",
    html: compiledTemplates.ticketSlaBreach({
      assigneeName: V("assigneeName"), ticketKey: V("ticketKey"), title: V("title"), priority: V("priority"), hoursOverdue: V("hoursOverdue")
    })
  },
  "ticket.escalation": {
    subject: "[Escalation] {{ticketKey}} needs attention",
    html: compiledTemplates.ticketEscalation({
      targetName: V("targetName"), ticketKey: V("ticketKey"), title: V("title"), assigneeName: V("assigneeName")
    })
  },
  "ticket.received_via_email": {
    subject: "[{{ticketKey}}] We received your report",
    html: compiledTemplates.ticketReceivedViaEmail({
      senderName: V("senderName"), ticketKey: V("ticketKey"), title: V("title"), priority: V("priority")
    })
  },
  "ticket.reporter_resolved": {
    subject: "[{{ticketKey}}] Your request has been {{outcome}}",
    html: compiledTemplates.ticketReporterResolved({ reporterName: V("reporterName"), ticketKey: V("ticketKey"), title: V("title"), outcome: V("outcome") })
  },
  "ticket.needs_review": {
    subject: "{{ticketKey}} needs a human look",
    html: compiledTemplates.ticketNeedsReview({
      targetName: V("targetName"), ticketKey: V("ticketKey"), title: V("title"), senderEmail: V("senderEmail"), confidence: V("confidence"),
      ticketId: V("ticketId")
    })
  },
  "ticket.stale_nudge": {
    subject: "Suggested next step - {{ticketKey}}",
    html: compiledTemplates.ticketStaleNudge({
      assigneeName: V("assigneeName"), ticketKey: V("ticketKey"), title: V("title"), suggestion: V("suggestion")
    })
  },
  "ticket.closed_digest": {
    subject: "{{ticketKey}} closed - security summary",
    html: compiledTemplates.ticketClosedDigest({
      ticketKey: V("ticketKey"), title: V("title"), closedBy: V("closedBy"), riskVerdict: V("riskVerdict"),
      findingsText: V("findingsText"), testStatus: V("testStatus"), ticketId: V("ticketId")
    })
  },
  "ticket.reopened_digest": {
    subject: "[{{ticketKey}}] A fix did not hold",
    html: compiledTemplates.ticketReopenedDigest({
      ticketKey: V("ticketKey"), title: V("title"), closedBy: V("closedBy"), scanSummary: V("scanSummary"),
      riskVerdict: V("riskVerdict"), survivedText: V("survivedText"), fixedText: V("fixedText"),
      slaText: V("slaText"), ticketId: V("ticketId")
    })
  },

  "report.scheduled": {
    subject: "{{reportName}} — {{dashboardName}}",
    html: compiledTemplates.scheduledReport({ reportName: V("reportName"), dashboardName: V("dashboardName"), tablesHtml: V("tablesHtml") })
  },
  "digest.practice_update": {
    subject: "Weekly AI/ML Practice Update - {{periodLabel}}",
    html: compiledTemplates.practiceUpdate({ periodLabel: V("periodLabel"), headline: V("headline"), sectionsHtml: V("sectionsHtml") })
  },
  "digest.weekly": {
    subject: "Your week in review - {{weekLabel}}",
    html: compiledTemplates.weeklyDigest({ name: V("name"), weekLabel: V("weekLabel"), summary: V("summary"), expectedHoursHtml: V("expectedHoursHtml"), tablesHtml: V("tablesHtml") })
  },
  "digest.security_weekly": {
    subject: "Security digest - week of {{weekLabel}}",
    html: compiledTemplates.securityWeeklyDigest({ weekLabel: V("weekLabel"), summary: V("summary"), riskScore: V("riskScore") })
  },
  "digest.bug_pattern": {
    subject: "What kept breaking - {{periodLabel}}",
    html: compiledTemplates.bugPatternDigest({ periodLabel: V("periodLabel"), summary: V("summary") })
  },
  "digest.identity_weekly": {
    subject: "Identity review - week of {{weekLabel}}",
    html: compiledTemplates.identityWeeklyDigest({
      targetName: V("targetName"), weekLabel: V("weekLabel"), total: V("total"), passed: V("passed"),
      failed: V("failed"), flaggedPending: V("flaggedPending"), notes: V("notes")
    })
  },

  "goal.digest": {
    subject: "Your goals - {{weekLabel}}",
    html: compiledTemplates.goalDigest({ name: V("name"), weekLabel: V("weekLabel"), summary: V("summary"), lines: [V("linesText")] })
  },
  "workflow.approval": {
    subject: "{{flowName}} needs your approval",
    html: compiledTemplates.workflowApproval({
      name: V("name"), flowName: V("flowName"), subject: V("subject"), stepOrder: V("stepOrder")
    })
  },
  "maintenance.scheduled": {
    subject: "Scheduled maintenance - {{window}}",
    html: compiledTemplates.maintenanceScheduled({ name: V("name"), window: V("window"), message: V("message") })
  },

  "face.enrollment_required": {
    subject: "Set up face verification",
    html: compiledTemplates.faceEnrollmentRequired({ name: V("name") })
  },
  "face.verification_flagged": {
    subject: "A verification needs review",
    html: compiledTemplates.faceVerificationFlagged({
      targetName: V("targetName"), employeeName: V("employeeName"), failureCount: V("failureCount"), context: V("context")
    })
  },
  "face.review_overdue": {
    subject: "Face reviews are overdue",
    html: compiledTemplates.faceReviewOverdue({ targetName: V("targetName"), pendingCount: V("pendingCount"), oldestAgeHours: V("oldestAgeHours") })
  },
  "face.data_deleted": {
    subject: "Your face data was deleted",
    html: compiledTemplates.faceDataDeleted({ name: V("name"), byAdmin: false })
  },
  "face.entitlement_lost": {
    subject: "Face verification is no longer active",
    html: compiledTemplates.faceEntitlementLost({ targetName: V("targetName"), graceDays: V("graceDays") })
  },

  "change.submitted": {
    subject: "Approval needed: {{changeKey}} - {{title}}",
    html: compiledTemplates.changeSubmitted({
      changeKey: V("changeKey"), projectName: V("projectName"), title: V("title"), changeType: V("changeType"),
      riskLevel: V("riskLevel"), riskScore: V("riskScore"), activityWindow: V("activityWindow"),
      description: V("description"), requestedBy: V("requestedBy"), receivedBy: V("receivedBy"),
      peopleInvolved: V("peopleInvolved"), appUrl: V("appUrl")
    })
  },

  "change.decided": {
    subject: "Change {{decision}}: {{changeKey}} - {{title}}",
    html: compiledTemplates.changeDecided({
      changeKey: V("changeKey"), projectName: V("projectName"), title: V("title"), changeType: V("changeType"),
      riskLevel: V("riskLevel"), riskScore: V("riskScore"), activityWindow: V("activityWindow"),
      requestedBy: V("requestedBy"), decision: V("decision"), decidedBy: V("decidedBy"),
      comments: V("comments"), peopleInvolved: V("peopleInvolved"), appUrl: V("appUrl")
    })
  }
};

/** The shipped default for one key, or null for a key with no compiled template behind it. */
export function templateDefault(key: string): { subject: string; html: string } | null {
  return TEMPLATE_DEFAULTS[key] ?? null;
}
