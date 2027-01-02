/**
 * WHAT: the large tenant-admin settings page — one tabbed surface over every per-org
 * configuration this app has: reminders/schedule, email channels, ticketing SLA/types, AI
 * provider/toggles/model/budget, email intake + routing rules, chat integrations + routing
 * rules, SSO (Google/Microsoft/SAML/LDAP), BCC/forms.
 * WHY one page with many tabs, not many separate pages: every tab reads/
 * writes the same small set of tenant-wide singleton settings rows (`GlobalSettings`,
 * `GlobalAISettings`, `GlobalTicketSettings`, etc.) — one page keeps the "you're editing
 * workspace-wide config" framing consistent instead of scattering it across the nav.
 * ACCESS: a super admin sees every tab. An HR Admin sees only "Attendance & Leave" and "People (HR)";
 * the other tabs are neither shown nor fetched for them. One rule decides, `canOpenWorkspaceSettings`
 * (utils/settings-tabs.ts), read by the route (App.tsx), Sidebar.tsx and command-palette.tsx. The server
 * decides again on every route (`requireSuperAdmin`, `requireAttendanceSettings`, `requireHrSettings`).
 * WHY `readOnly` is still threaded through the super admin's cards even though it's now always `false`: the
 * plumbing is kept deliberately, so re-introducing a read-only tier (e.g. letting ADMIN view but
 * not change) is a one-line change here rather than re-threading a prop through 14 cards. Cards
 * must keep honouring it.
 * NOTE for non-super-admin pages: they must NOT call `settingsApi.getAI`/`getTicketing` (both
 * super-admin-only now) — read `settingsApi.getEffectiveFlags` instead, a tiny auth-safe
 * projection of the few workspace flags ordinary pages need. See Tickets.tsx / Insights.tsx.
 * WHO calls the backing APIs: `controllers/settings.controller.ts`, `email-intake.controller.ts`,
 * `chat-integrations.controller.ts` — this page is the one UI surface for all three.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  emailMatchTypes,
  isEmailRoleMuted,
  notificationPreferenceKeys,
  type EmailMatchType,
  type EmailRoleMutes,
  type GlobalSettings,
  type GlobalTicketSettings,
  type NotificationPreferences,
  type RoleName,
  canChangeHrSettings
} from "@timesheet/shared";
import {
  AlarmClock,
  BellRing,
  CalendarClock,
  ChevronRight,
  Check,
  Clock,
  FileStack,
  Hourglass,
  Inbox,
  Loader2,
  Mail,
  MailCheck,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Save,
  ScanFace,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Sparkles,
  Timer,
  Trash2,
  Wrench,
  X,
  Zap, Bot, Target, Workflow, Tag, Tags
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useSearchParams, useLocation } from "react-router";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Separator } from "../components/ui/separator";
import { Skeleton } from "../components/ui/skeleton";
import { Switch } from "../components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { toast } from "../components/ui/toaster";
import { RoleAccessCard } from "./settings/RoleAccessCard";
import { MATRIX_ROLES } from "../utils/email-matrix-roles";
import { initialSettingsTab, settingsTabsFor } from "../utils/settings-tabs";
import {
  emailIntakeApi,
  labelApi,
  projectApi,
  settingsApi,
  ticketTypeApi,
  userApi,
  type TicketRuleInput
} from "../services/api";
import { useAuthStore } from "../store/auth";
import { ChatIntegrationsSettingsCard } from "./settings/ChatIntegrationsSettingsCard";
import { backdateTile, TimesheetBackdateCard } from "./settings/TimesheetBackdateCard";
import { MailServerSettingsCard } from "./settings/MailServerSettingsCard";
import { PublicApiSettingsCard } from "./settings/PublicApiSettingsCard";
import { McpServerSettingsCard } from "./settings/McpServerSettingsCard";
import { BillingSettingsCard } from "./settings/BillingSettingsCard";
import { ImapMark } from "../components/ui/connector-marks";
import { IntegrationsSettingsCard } from "./settings/IntegrationsSettingsCard";
import { SsoSettingsCard } from "./settings/SsoSettingsCard";
import { CompanyDomainsCard } from "./settings/CompanyDomainsCard";
import { SecurityDevOpsSettingsCard } from "./settings/SecurityDevOpsSettingsCard";
import { FaceVerificationSettingsCard } from "./settings/FaceVerificationSettingsCard";
import { HrSettingsSections } from "../components/people/HrSettingsSections";
import { PartClosed } from "../components/access/PartClosed";
import { UsageAndHealth } from "../components/buddy/dashboard/UsageAndHealth";
import { BuddyChatSettingsCard } from "./settings/BuddyChatSettingsCard";
import { useModuleAllowed } from "../lib/module-access";
import { AttendanceSettingsCard } from "./settings/AttendanceSettingsCard";
import { CompanyNewsCard } from "../components/push/CompanyNewsCard";
import { PushSettingsCard } from "../components/push/PushSettingsCard";
import { BrandingSettingsCard } from "./settings/BrandingSettingsCard";
import { PhoneDesignCard } from "./settings/PhoneDesignCard";
import { WeatherCard } from "./settings/WeatherCard";
import { MaintenanceSettingsCard } from "./settings/MaintenanceSettingsCard";
import { ChangeManagementSettingsCard } from "./settings/ChangeManagementSettingsCard";
import { PlanningSettingsCard } from "./settings/PlanningSettingsCard";
import { StorageAndLogsCard } from "./settings/StorageAndLogsCard";
import { AISettingsTab } from "./settings/AISettingsTab";
import { PageHeader } from "../components/PageHeader";
import { PhoneEmailChannels } from "../components/phone/settings/PhoneEmailChannels";
import { PhoneAreas, PhoneSettingsHead, useSettingsPlace } from "../components/phone/settings/SettingsPlace";
import { areaName } from "../components/phone/settings/areas";
import { SettingsArea } from "../components/settings/settings-area";
import { askOnPhone, PhoneAskHost } from "../components/phone/settings/phone-ask";
import { usePhoneFrame } from "../lib/phone-look";
import { SectionBoard, SettingsSection, useOpenSections, type BoardEntry } from "../components/settings/settings-sections";
import { VirusScanToggle } from "../components/settings/VirusScanToggle";
import { countOf, liveOrError, liveOrOff } from "../lib/settings-state";
import { runInBackground } from "../lib/run-in-background";
import { automatedDropsNote, INTAKE_NOT_IN_PLAN } from "../lib/email-intake-status";

interface ToggleRow {
  key: keyof NotificationPreferences;
  label: string;
  description: string;
  icon: ReactNode;
  /** Section heading this row sits under in the matrix. */
  group: "Timesheets" | "Tickets" | "Changes" | "Digests" | "Identity" | "Workspace";
}

/**
 * EVERY gateable email in the app, in one table. `notificationPreferenceKeys` is the contract:
 * a key that exists there but has no row here is a category the backend silently enforces and
 * no admin can find — which is exactly what had happened to the six `emailTicket*` rows below.
 * The `emailChannelCoverage` assertion under this list keeps that from recurring.
 */
const emailRows = [
  { group: "Timesheets", key: "emailTimesheetSubmitted", label: "Submission confirmation", description: "Email the submitter a receipt when a timesheet enters the approval queue. The approver's request to review it is the \"Approval SLA breached\" row.", icon: <Check className="h-4 w-4 text-info" /> },
  { group: "Timesheets", key: "emailTimesheetApproved", label: "Timesheet approved", description: "Email the employee when their entry is approved.", icon: <Check className="h-4 w-4 text-success" /> },
  { group: "Timesheets", key: "emailTimesheetRejected", label: "Timesheet rejected", description: "Email the employee with the reviewer's reason and a fix link.", icon: <X className="h-4 w-4 text-destructive" /> },
  { group: "Timesheets", key: "emailSlaBreach", label: "Approval SLA breached", description: "Email the submitter's manager when a timesheet is waiting for their review, and again if they miss its approval window before we escalate.", icon: <Hourglass className="h-4 w-4 text-warning" /> },
  { group: "Timesheets", key: "emailEscalation", label: "Approval escalations", description: "Email the manager-of-manager (or admin) when an SLA is missed.", icon: <ShieldX className="h-4 w-4 text-destructive" /> },
  { group: "Timesheets", key: "emailDailyReminder", label: "Daily reminder (4 PM)", description: "Nudge employees who haven't logged today's time.", icon: <Clock className="h-4 w-4 text-primary" /> },
  { group: "Timesheets", key: "emailDailyEscalation", label: "Next-morning escalation (9 AM)", description: "Email both the employee and their manager when yesterday's log was missed.", icon: <Timer className="h-4 w-4 text-destructive" /> },
  { group: "Timesheets", key: "emailPunchInReminder", label: "Punch-in reminder (11 AM)", description: "Remind everyone, of every role, who has not punched in by the hour set under Attendance & Leave, on their working days. Untick a role to stop its emails. Only sends when attendance and its punch-in reminder are switched on.", icon: <Clock className="h-4 w-4 text-warning" /> },
  { group: "Timesheets", key: "emailLeaveRequested", label: "Leave and attendance requests", description: "Email the approver (the person's manager, or the admins when they have none) when a leave request, comp-off request, attendance correction or overtime claim needs a decision. It also covers HR requests and document expiry reminders. Only sends when the feature is switched on under Attendance & Leave.", icon: <CalendarClock className="h-4 w-4 text-primary" /> },
  { group: "Timesheets", key: "emailLeaveLapseWarning", label: "Leave about to lapse", description: "Email a person, from 9 AM in their timezone, when days of their leave would lapse at the leave-year end if not used: once at each reminder you set (60 and 30 days before by default) per leave year, and never when nothing would lapse. Only sends while the leave liability forecast is on under Attendance & Leave.", icon: <CalendarClock className="h-4 w-4 text-warning" /> },
  { group: "Timesheets", key: "emailLeaveDecided", label: "Leave and attendance decisions", description: "Email the person who made a leave request, comp-off request, attendance correction or overtime claim when it is approved or rejected. It also covers HR change and HR document decision emails (a profile change, or a document that was checked or needs another look).", icon: <Check className="h-4 w-4 text-success" /> },
  // Attendance alerts that began in-app only. The bell always rings; these gate the email copy, and
  // each still needs its own switch under Attendance & Leave before anything can send.
  { group: "Timesheets", key: "emailPunchOutReminder", label: "Punch-out reminder", description: "Email someone who is still punched in after their shift ends, once that day. On by default. Only sends when the punch-out reminder is switched on under Attendance & Leave.", icon: <Clock className="h-4 w-4 text-warning" /> },
  { group: "Timesheets", key: "emailAutoPunchOut", label: "Punch-out closed automatically", description: "Tell the person when automatic punch-out closed a day they forgot to punch out of, with a button to request a correction. On by default: the system changed their own record. Only sends when automatic punch-out is switched on under Attendance & Leave.", icon: <Timer className="h-4 w-4 text-warning" /> },
  { group: "Timesheets", key: "emailUnexplainedDayNudge", label: "Unexplained-day nudge", description: "At 9 AM on a working day, in each person's timezone, email them when their previous working day has no punch, no leave and no reason, with a link to explain it. On by default. Only sends while \"Also notify them at 9 AM\" is on for the unexplained-day card under Attendance & Leave.", icon: <CalendarClock className="h-4 w-4 text-warning" /> },
  { group: "Digests", key: "emailUnexplainedDayDigest", label: "Weekly unexplained-days digest", description: "Monday morning, one email per manager listing their direct reports who have unexplained days and how many, never one email per person. On by default. Needs the weekly digest on under Attendance & Leave.", icon: <BellRing className="h-4 w-4 text-warning" /> },
  // Late marks: each sends only while the late-mark rule is on under Attendance & Leave.
  { group: "Timesheets", key: "emailLateMarkNear", label: "One late punch-in from a deduction", description: "Email someone when one more late punch-in this month would propose a leave deduction, once per count. On by default. Only sends while late marks are on under Attendance & Leave.", icon: <Clock className="h-4 w-4 text-warning" /> },
  { group: "Timesheets", key: "emailLateMarkDecided", label: "Late-mark deduction confirmed or reversed", description: "Tell the person when a super admin confirms a late-mark deduction from their leave, or reverses one. On by default: it changes their own balance. A waived proposal is in-app only.", icon: <Timer className="h-4 w-4 text-warning" /> },
  { group: "Digests", key: "emailLateMarkReview", label: "Late-mark proposals waiting", description: "From 9 AM in each super admin's timezone, at most one email a day when new late-mark proposals wait for a decision. Counts only, never names. On by default. Only sends while late marks are on under Attendance & Leave.", icon: <BellRing className="h-4 w-4 text-warning" /> },
  // Payroll month review and lock: to the administrators who run the payroll export, never to employees.
  { group: "Digests", key: "emailPayrollReady", label: "Payroll month ready for review", description: "On the first working day of a month, from 9 AM in each admin's timezone, one email to the administrators who run the payroll export: last month is ready to review, with how many items are still waiting. On by default. Only sends while the payroll month lock is on under Attendance & Leave.", icon: <CalendarClock className="h-4 w-4 text-warning" /> },
  { group: "Timesheets", key: "emailPayrollLock", label: "Payroll month locked or unlocked", description: "Tell the administrators who run the payroll export when a payroll month is locked or unlocked, with who did it and the reason. On by default: an exported payroll month changed state.", icon: <BellRing className="h-4 w-4 text-warning" /> },
  { group: "Digests", key: "emailAbsenceScoreAlert", label: "Absence score crossed a band", description: "Email the person's manager and the admins when someone's absence score (Bradford factor) newly crosses a band, at most once per band per person in 52 weeks. Never sent to the person. On by default. Only sends while the absence score is on under Attendance & Leave.", icon: <BellRing className="h-4 w-4 text-warning" /> },
  { group: "Timesheets", key: "emailDeadlineReminder", label: "Monthly deadline reminder", description: "Email employees a few days before the monthly cutoff.", icon: <CalendarClock className="h-4 w-4 text-warning" /> },
  { group: "Digests", key: "emailLeaveLapseDigest", label: "Team leave about to lapse", description: "At the first lapse reminder, one email per manager listing their direct reports with days that would lapse at the leave-year end, once per leave year. On by default. Only sends while the leave liability forecast is on under Attendance & Leave.", icon: <CalendarClock className="h-4 w-4 text-warning" /> },
  { group: "Digests", key: "emailLeaveLapseSummary", label: "Leave lapse summary", description: "14 days before the leave-year end, one email to the admins with how many people and days would lapse, by leave type. Totals only, never names. On by default. Only sends while the leave liability forecast is on under Attendance & Leave.", icon: <CalendarClock className="h-4 w-4 text-warning" /> },
  { group: "Digests", key: "emailAiAttendanceSummary", label: "Weekly team attendance summary", description: "Monday from 8 AM in each manager's timezone, one email per manager with the summary of their direct reports' last week shown on Team insights (worded by AI when AI is on and within budget, otherwise from a fixed template). On by default. Only sends while the weekly summary is on under Attendance & Leave.", icon: <CalendarClock className="h-4 w-4 text-info" /> },
  { group: "Digests", key: "emailAttendanceAnomaly", label: "Attendance anomaly", description: "Email the person's manager and the admins when someone's attendance changes sharply: a punch far from their usual place, a much later or earlier punch-in, unexplained days after none, or a new punch source. At most once per person and kind every 14 days. Never sent to the person. On by default. Only sends while anomaly alerts are on under Attendance & Leave.", icon: <BellRing className="h-4 w-4 text-warning" /> },
  { group: "Digests", key: "emailWeeklyDigest", label: "Weekly digest", description: "AI-authored Monday-morning recap of your ticket and timesheet activity. Requires the \"Weekly digest\" capability in the AI tab.", icon: <BellRing className="h-4 w-4 text-info" /> },
  { group: "Digests", key: "emailPracticeUpdate", label: "Weekly AI/ML practice update", description: "The consolidated leadership update — products, POCs, bugs, security, training, metrics, risks and decisions required. Sent on demand from Practice Update, and optionally every Monday. Recipients are set there by a super admin.", icon: <BellRing className="h-4 w-4 text-primary" /> },
  { group: "Digests", key: "emailSecurityWeeklyDigest", label: "Weekly security digest", description: "AI-authored Monday-morning (08:30) org-wide security recap for every admin — open findings, risk score, tickets past SLA. Requires the \"Security weekly digest\" capability in the AI tab.", icon: <ShieldAlert className="h-4 w-4 text-destructive" /> },
  { group: "Digests", key: "emailBugPatternDigest", label: "Monthly bug-pattern digest", description: "AI-authored \"what kept breaking\" recap on the 1st of every month — recurring CI failures and security-finding hotspots. Requires the \"Bug pattern digest\" capability in the AI tab.", icon: <BellRing className="h-4 w-4 text-info" /> },
  { group: "Tickets", key: "emailTicketStaleNudge", label: "Stale-ticket nudge", description: "AI-suggested next action when the SLA sweep flags a ticket as stale. Requires the \"Stale ticket nudge\" capability in the AI tab.", icon: <Hourglass className="h-4 w-4 text-warning" /> },
  { group: "Workspace", key: "emailMaintenanceScheduled", label: "Maintenance warning", description: "\"Save your work\" email when a super admin sends the maintenance-window notice from the Maintenance tab. The in-app notification always fires — this only gates the email copy.", icon: <Wrench className="h-4 w-4 text-warning" /> },
  { group: "Workspace", key: "emailAiAutonomyApplied", label: "Assistant acted on its own", description: "Tells the person a change was made for them when a capability set to Apply or Act freely in the AI tab applies its own change set. On by default — those levels move your job from approving a change to vetoing it, and a veto nobody is told about is not a veto.", icon: <Bot className="h-4 w-4 text-primary" /> },
  { group: "Workspace", key: "emailWorkflowApproval", label: "A workflow is waiting for a decision", description: "Sent to the person a workflow's approval step names, when a run stops at that step. On by default: a gate blocks everything after it, sometimes for days, and an approval request nobody sees is a workflow that looks broken rather than blocked.", icon: <Workflow className="h-4 w-4 text-primary" /> },
  { group: "Workspace", key: "emailBuddyChatAlert", label: "Buddy Chat alert", description: "Tells the super admins about a problem of Buddy Chat, with what to do: once, again after a day while it lasts, and once when it is solved. On by default. Which problems are told is set under Buddy Chat, Alerts. The in-app notification always goes.", icon: <BellRing className="h-4 w-4 text-warning" /> },
  { group: "Workspace", key: "emailGoalDigest", label: "Weekly goal digest", description: "Monday morning, to a goal's OWNER only: which of their goals are off track and which periods close this week. Off by default, like every other digest — and it stays quiet in a week where nothing needs a look.", icon: <Target className="h-4 w-4 text-primary" /> },
  { group: "Tickets", key: "emailTicketNeedsReview", label: "Email-sourced ticket needs review", description: "Alert project admins/managers when an inbound email is classified with low confidence.", icon: <Sparkles className="h-4 w-4 text-warning" /> },
  // Face (identity) verification lifecycle — none of these ever carry a captured image or a
  // score; they link into the app, where authorization is checked.
  { group: "Identity", key: "emailFaceEnrollmentRequired", label: "Face enrollment required", description: "Tell someone the identity policy now covers them — before a blocked submission does.", icon: <ScanFace className="h-4 w-4 text-primary" /> },
  { group: "Identity", key: "emailFaceEnrollmentReminder", label: "Face enrollment reminder", description: "Daily follow-up (at most one per 3 days) while a covered person hasn't enrolled.", icon: <ScanFace className="h-4 w-4 text-warning" /> },
  { group: "Identity", key: "emailFaceVerificationFlagged", label: "Identity check flagged", description: "Alert the super admins — who review the log under Face verification — when repeated failed checks flag an attempt. Never the person flagged: if they are the only super admin, the admins are told instead.", icon: <ShieldAlert className="h-4 w-4 text-destructive" /> },
  { group: "Identity", key: "emailFaceReviewOverdue", label: "Identity review overdue", description: "Nudge the super admins when flagged attempts sit unreviewed for 48+ hours.", icon: <Hourglass className="h-4 w-4 text-warning" /> },
  { group: "Identity", key: "emailFaceDataDeleted", label: "Face data deleted", description: "Confirm to the person when their biometric data is deleted (self-service or by an admin).", icon: <ShieldCheck className="h-4 w-4 text-success" /> },
  { group: "Identity", key: "emailFaceEntitlementLost", label: "Face verification plan change", description: "Tell the super admins when the plan stops including face verification and the purge grace window starts.", icon: <ShieldX className="h-4 w-4 text-destructive" /> },
  { group: "Digests", key: "emailIdentityWeeklyDigest", label: "Weekly identity digest", description: "Monday-morning recap of identity checks, failures, and pending reviews for the super admins (the admins, if the workspace has no active super admin). Stats only — no AI.", icon: <BellRing className="h-4 w-4 text-info" /> },
  // Ticket lifecycle. These six were enforced by dispatchNotification from the day they shipped
  // but had no row here, so the only way to change them was a direct DB write.
  { group: "Tickets", key: "emailTicketAssigned", label: "Ticket assigned", description: "Email the assignee when a ticket is assigned to them.", icon: <Inbox className="h-4 w-4 text-primary" /> },
  { group: "Tickets", key: "emailTicketStatusChanged", label: "Ticket status changed", description: "Email the reporter and assignee when a ticket moves between statuses.", icon: <RefreshCw className="h-4 w-4 text-info" /> },
  { group: "Tickets", key: "emailTicketCommented", label: "Ticket commented", description: "Email the ticket's participants when someone adds a comment.", icon: <Pencil className="h-4 w-4 text-info" /> },
  { group: "Tickets", key: "emailTicketSlaBreach", label: "Ticket SLA breached", description: "Email the assignee when a ticket passes its priority's SLA window.", icon: <Hourglass className="h-4 w-4 text-warning" /> },
  { group: "Tickets", key: "emailTicketEscalation", label: "Ticket escalation", description: "Email the assignee's manager when a breached ticket escalates.", icon: <ShieldX className="h-4 w-4 text-destructive" /> },
  { group: "Tickets", key: "emailTicketClosedDigest", label: "Ticket-closed security digest", description: "Security/test-status recap to whoever closed a ticket, their manager, and this org's admins. Needs a connected scan source to be meaningful.", icon: <ShieldCheck className="h-4 w-4 text-success" /> },
  { group: "Tickets", key: "emailTicketReopenedDigest", label: "A fix did not hold", description: "When a scan still reports a finding that was marked fixed: goes to whoever closed the ticket, the current assignee and everyone who logged time on it, cc the closer's manager and the module owner. On by default — it can only fire when verified remediation is switched on in Security & DevOps, and it is the one message that whole feature exists to send.", icon: <ShieldX className="h-4 w-4 text-destructive" /> }
,
  /* --- Change management. Every one of these except the digest is the direct consequence of an
     action somebody took, which is why they ship enabled — see the schema comments. Muting one
     suppresses only the EMAIL leg; the in-app bell always fires, because an approval that goes
     quiet because somebody tidied their mail settings is a governance hole. --- */
  { group: "Changes", key: "emailChangeSubmitted", label: "Change submitted", description: "Tell the requester and implementer that a change has gone forward for assessment or approval.", icon: <FileStack className="h-4 w-4 text-info" /> },
  { group: "Changes", key: "emailChangeApprovalRequested", label: "Approval needed", description: "Email an approver the moment their step in a change's chain opens. The one that blocks everything after it.", icon: <ShieldCheck className="h-4 w-4 text-warning" /> },
  { group: "Changes", key: "emailChangeApproved", label: "Change approved", description: "The board said yes — sent to the requester, the implementer and anyone watching.", icon: <ShieldCheck className="h-4 w-4 text-success" /> },
  { group: "Changes", key: "emailChangeRejected", label: "Change rejected", description: "The board said no, carrying the rejecting approver's comment.", icon: <ShieldX className="h-4 w-4 text-destructive" /> },
  { group: "Changes", key: "emailChangeScheduled", label: "Change scheduled", description: "An approved change has been given an implementation window.", icon: <CalendarClock className="h-4 w-4 text-info" /> },
  { group: "Changes", key: "emailChangeWindowReminder", label: "Window reminder", description: "The implementation window opens shortly — sent a day out and again an hour out.", icon: <Hourglass className="h-4 w-4 text-warning" /> },
  { group: "Changes", key: "emailChangeImplementationStarted", label: "Implementation started", description: "Work on an approved change has begun. Off by default: the people who need this are already watching the change.", icon: <Hourglass className="h-4 w-4 text-muted-foreground" /> },
  { group: "Changes", key: "emailChangeCompleted", label: "Change completed", description: "A change finished implementing, with the outcome that was recorded.", icon: <ShieldCheck className="h-4 w-4 text-success" /> },
  { group: "Changes", key: "emailChangeFailed", label: "Change failed or rolled back", description: "Sent to this org's admins as well as the parties — a failed change is everyone's problem.", icon: <ShieldX className="h-4 w-4 text-destructive" /> },
  { group: "Changes", key: "emailChangePirDue", label: "Review due", description: "A change is waiting on its post-implementation review before it can close.", icon: <FileStack className="h-4 w-4 text-warning" /> },
  { group: "Changes", key: "emailChangeFreezeConflict", label: "Freeze conflict", description: "A change's window collides with a freeze period. Reported, never silently blocked.", icon: <ShieldX className="h-4 w-4 text-warning" /> },
  { group: "Changes", key: "emailChangeOverdueApproval", label: "Approval overdue", description: "An approval has sat undecided past the workspace's approval SLA — nudges the approver, then their manager.", icon: <Hourglass className="h-4 w-4 text-destructive" /> },
  { group: "Changes", key: "emailChangeWeeklyDigest", label: "Weekly change digest", description: "Monday morning to change managers: next week's calendar and last week's outcomes. Off by default, like every digest here.", icon: <CalendarClock className="h-4 w-4 text-muted-foreground" /> }
] as const satisfies readonly ToggleRow[];

/**
 * Compile-time proof that every gateable email category has a row above. If a new key is added
 * to `notificationPreferenceKeys` without a matching `emailRows` entry, this errors — the whole
 * point being that the backend already enforces such a key, so a missing row is an invisible
 * setting rather than a cosmetic gap. Deliberately a type-level check, not a runtime one: the
 * failure has to surface in CI, not in a super admin's browser.
 */
type UncoveredEmailKey = Exclude<keyof NotificationPreferences, (typeof emailRows)[number]["key"]>;
const _emailChannelCoverage: UncoveredEmailKey extends never ? true : never = true;
void _emailChannelCoverage;

const EMAIL_GROUP_ORDER: ReadonlyArray<ToggleRow["group"]> = ["Timesheets", "Tickets", "Changes", "Digests", "Identity", "Workspace"];

/**
 * Transactional mail that deliberately has NO toggle and no role column. These go to one specific
 * person as the direct result of an action they or an admin just took, and are listed purely so
 * "which emails does this app send?" has a single complete answer on this screen.
 *
 * Not gateable on purpose: a role filter over a password reset is an account-lockout waiting to
 * happen, and `dispatchTransactional()` has no recipient User row to read a role from anyway.
 */
const ALWAYS_SENT_ROWS: ReadonlyArray<{ label: string; description: string }> = [
  { label: "welcome", description: "Sent once, the first time an account is created." },
  { label: "reset", description: "Password-reset link with a 30-minute TTL." },
  { label: "Email-intake confirmation", description: "Auto-reply to an external sender whose email created a ticket." }
];

const HOURS_24 = Array.from({ length: 24 }, (_, i) => i);

function formatHour(hour: number): string {
  const suffix = hour < 12 ? "AM" : "PM";
  const h12 = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
  return `${h12.toString().padStart(2, "0")}:00 ${suffix}  (${hour.toString().padStart(2, "0")}:00)`;
}

export function WorkspaceSettingsPage() {
  const user = useAuthStore((s) => s.user);
  const isSuperAdmin = user?.role === "SUPER_ADMIN";
  const mayChangeHr = canChangeHrSettings(user);
  /* Controlled rather than `defaultValue` so one panel can send an admin to another — the
     Integrations tab points at Single sign-on now that SCIM lives there, and a pointer nobody can
     follow is just an apology. Seeded from the URL for the same reason: a link that names a tab and
     doesn't open it is the same broken promise, just made by an email instead of a card. */
  const [searchParams] = useSearchParams();
  const attendanceMine = useModuleAllowed("attendance.setup");
  const hrMine = useModuleAllowed("hr_settings");
  const buddyMine = useModuleAllowed("buddy.setup");
  const [tab, setTab] = useState(() => {
    const first = initialSettingsTab(searchParams, user?.role);
    return first === "attendance" && !searchParams.has("tab") && !attendanceMine && hrMine ? "people" : first;
  });
  // A link inside a tab (to another tab's section) changes only the address, so follow it.
  const { key: locationKey } = useLocation();
  useEffect(() => {
    const requested = searchParams.get("tab");
    if (requested && settingsTabsFor(user?.role).has(requested)) setTab(requested);
  }, [locationKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const { phone, shown, open, back, stays, onFocusCapture } = useSettingsPlace(user?.role, tab, setTab);
  // The long tabs stay mounted once opened: a link to another tab must not drop a staged draft.
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  if (["attendance", "people", "access", "buddy"].includes(shown) && !seen.has(shown)) setSeen(new Set([...seen, shown]));
  // On the phone every area stays once opened: going back to the list must not drop a draft, or a key that is shown only once.
  const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set());
  if (stays && shown && !kept.has(shown)) setKept(new Set([...kept, shown]));
  const keep = (value: string, className = "") =>
    kept.has(value) ? { forceMount: true as const, className: `${className} data-[state=inactive]:hidden`.trim() } : { className: className || undefined };
  const description = isSuperAdmin
    ? "How this workspace works: its features, rules, reminders and looks. Changes apply to everyone."
    : "Attendance, leave and People (HR) for this workspace. Changes apply to everyone. A super admin runs the other settings.";

  return (
    <div className="grid min-w-0 gap-5">
      {phone ? <PhoneSettingsHead area={shown} onBack={back} description={description} /> : <PageHeader title="Workspace settings" icon={ShieldCheck} description={description} />}

      {/* `grid-cols-[minmax(0,1fr)]` is load-bearing, not tidying — and `min-w-0` alone is NOT
          enough here, which is the subtle part. A grid ITEM defaults to `min-width: auto`, so the
          column track sizes itself to the widest panel's min-content no matter how narrow the
          container is allowed to get. Any one tab with a wide element therefore stretched the
          whole page past the viewport, and `overflow-x: clip` on html/body hid the damage rather
          than scrolling it — which is how the Face verification tab rendered 512px wide inside a
          390px phone while the page-level overflow test stayed green. An explicit `minmax(0,1fr)`
          track lets the column shrink below min-content, making each panel responsible for its
          own overflow instead of exporting it to the page. */}
      <Tabs value={shown} onValueChange={setTab} onFocusCapture={onFocusCapture} className={phone ? "phone-set-tabs grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4" : "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"}>
        {phone && !shown && <PhoneAreas role={user?.role} onOpen={open} />}
        {/* On the phone the list above chooses; this unseen trigger only gives the open panel its name. */}
        {phone && shown && <div hidden><TabsList><TabsTrigger value={shown}>{areaName(shown)}</TabsTrigger></TabsList></div>}
        {!phone && <TabsList data-tour="settings-tabs" className="h-auto w-full justify-start sm:w-auto [&>[role=tab]]:min-h-[44px]">
          {isSuperAdmin && (
            <>
              {/* First: it is the one tab about what the product LOOKS like rather than what it does,
                  and it is the first thing a new workspace personalises. */}
              <TabsTrigger value="branding">Branding</TabsTrigger>
              <TabsTrigger value="reminders">Reminders & schedule</TabsTrigger>
              <TabsTrigger value="emails">Email channels</TabsTrigger>
              <TabsTrigger value="access">Roles & access</TabsTrigger>
              <TabsTrigger value="mail-server">Mail server</TabsTrigger>
              <TabsTrigger value="ticketing">Ticketing</TabsTrigger>
              {/* Sits next to Ticketing on purpose: planning extends the ticket, it isn't a separate
                  product, and an admin looking for "where do I turn on the Gantt" looks near the
                  thing it plans. */}
              <TabsTrigger value="planning">Planning</TabsTrigger>
              <TabsTrigger value="changes">Change management</TabsTrigger>
              <TabsTrigger value="ai">AI</TabsTrigger>
              <TabsTrigger value="email-intake">Email intake</TabsTrigger>
              <TabsTrigger value="buddy">Buddy Chat</TabsTrigger>
              <TabsTrigger value="chat-integrations">Chat integrations</TabsTrigger>
              <TabsTrigger value="security-devops">Security & DevOps</TabsTrigger>
              <TabsTrigger value="face-verification">Face verification</TabsTrigger>
            </>
          )}
          <TabsTrigger value="attendance">Attendance & Leave</TabsTrigger>
          <TabsTrigger value="people">People (HR)</TabsTrigger>
          {isSuperAdmin && (
            <>
              <TabsTrigger value="integrations">Integrations</TabsTrigger>
              <TabsTrigger value="billing">Billing</TabsTrigger>
              <TabsTrigger value="public-api">Public API</TabsTrigger>
              {/* Next to Public API on purpose: both hand an outside system a bearer token against
                  this workspace. The difference an admin must not miss is that this one's caller is a
                  language model, which is why its own tab leads with that. */}
              <TabsTrigger value="mcp">MCP server</TabsTrigger>
              <TabsTrigger value="sso">Single sign-on</TabsTrigger>
              <TabsTrigger value="maintenance">Maintenance</TabsTrigger>
              <TabsTrigger value="storage">Storage & logs</TabsTrigger>
              <TabsTrigger value="bcc">BCC & forms</TabsTrigger>
            </>
          )}
        </TabsList>}

        {isSuperAdmin && (
          <>
            {/* No readOnly prop: the card's own mutations are SUPER_ADMIN-gated on the server, and a
    non-admin never gets this tab. */}
            <TabsContent value="branding" {...keep("branding")}>
              <div className="grid min-w-0 gap-6">
                <BrandingSettingsCard />
                <PhoneDesignCard />
                <WeatherCard />
              </div>
            </TabsContent>

            <TabsContent value="reminders" {...keep("reminders")}>
              <ReminderScheduleCard readOnly={!isSuperAdmin} />
            </TabsContent>

            <TabsContent value="emails" {...keep("emails")}>
              <div className="grid min-w-0 gap-6">
                <PushSettingsCard />
                <CompanyNewsCard />
                <EmailChannelsCard readOnly={!isSuperAdmin} />
              </div>
            </TabsContent>

            {/* Kept mounted once opened: staged changes survive a look at another tab. */}
            <TabsContent value="access" forceMount={seen.has("access") || undefined} className="data-[state=inactive]:hidden">
              <SettingsArea shown={shown === "access"}><RoleAccessCard /></SettingsArea>
            </TabsContent>

            <TabsContent value="buddy" forceMount={seen.has("buddy") || undefined} className="data-[state=inactive]:hidden">
              {buddyMine ? (
                <SettingsArea shown={shown === "buddy"}><BuddyChatSettingsCard active={shown === "buddy"} /></SettingsArea>
              ) : (
                <div className="grid min-w-0 gap-6">
                  <PartClosed part="buddy.setup" />
                  {/* What was counted before stays, with the reason. */}
                  <UsageAndHealth active={shown === "buddy"} />
                </div>
              )}
            </TabsContent>

            <TabsContent value="mail-server" {...keep("mail-server")}>
              <SettingsArea shown={shown === "mail-server"}><MailServerSettingsCard readOnly={!isSuperAdmin} /></SettingsArea>
            </TabsContent>

            <TabsContent value="ticketing" {...keep("ticketing")}>
              <TicketingSettingsCard readOnly={!isSuperAdmin} />
            </TabsContent>

            <TabsContent value="changes" {...keep("changes")}>
              <ChangeManagementSettingsCard readOnly={!isSuperAdmin} />
            </TabsContent>

            <TabsContent value="planning" {...keep("planning")}>
              <PlanningSettingsCard readOnly={!isSuperAdmin} />
            </TabsContent>

            <TabsContent value="ai" {...keep("ai")}>
              <AISettingsTab readOnly={!isSuperAdmin} />
            </TabsContent>

            <TabsContent value="email-intake" {...keep("email-intake")}>
              <EmailIntakeSettingsCard readOnly={!isSuperAdmin} />
            </TabsContent>

            <TabsContent value="chat-integrations" {...keep("chat-integrations")}>
              <ChatIntegrationsSettingsCard readOnly={!isSuperAdmin} />
            </TabsContent>

            <TabsContent value="face-verification" {...keep("face-verification")}>
              <FaceVerificationSettingsCard readOnly={!isSuperAdmin} />
            </TabsContent>
          </>
        )}

        <TabsContent value="attendance" forceMount={seen.has("attendance") || undefined} className="data-[state=inactive]:hidden">
          {attendanceMine ? <AttendanceSettingsCard readOnly={!isSuperAdmin && !mayChangeHr} /> : <PartClosed part="attendance.setup" />}
        </TabsContent>

        {/* The only place HR settings are changed: a super admin or an HR Admin, holding hr:config. */}
        <TabsContent value="people" forceMount={seen.has("people") || undefined} className="data-[state=inactive]:hidden">
          {hrMine ? <HrSettingsSections readOnly={!mayChangeHr} /> : <PartClosed part="hr_settings" />}
        </TabsContent>

        {isSuperAdmin && (
          <>
            <TabsContent value="security-devops" {...keep("security-devops")}>
              <SecurityDevOpsSettingsCard readOnly={!isSuperAdmin} />
            </TabsContent>

            <TabsContent value="integrations" {...keep("integrations")}>
              <IntegrationsSettingsCard readOnly={!isSuperAdmin} onGoToSso={() => open("sso")} />
            </TabsContent>

            <TabsContent value="billing" {...keep("billing")}>
              <BillingSettingsCard readOnly={!isSuperAdmin} />
            </TabsContent>

            <TabsContent value="public-api" {...keep("public-api")}>
              <PublicApiSettingsCard readOnly={!isSuperAdmin} />
            </TabsContent>

            <TabsContent value="mcp" {...keep("mcp")}>
              <McpServerSettingsCard readOnly={!isSuperAdmin} />
            </TabsContent>

            <TabsContent value="sso" {...keep("sso", "grid gap-5")}>
              <SsoSettingsCard readOnly={!isSuperAdmin} />
              <CompanyDomainsCard />
            </TabsContent>

            <TabsContent value="maintenance" {...keep("maintenance")}>
              <SettingsArea shown={shown === "maintenance"}><MaintenanceSettingsCard readOnly={!isSuperAdmin} /></SettingsArea>
            </TabsContent>

            {/* No readOnly prop: this tab is diagnostics only — the paths are env-managed and there
                is nothing on it to write. See StorageAndLogsCard's header for why. */}
            <TabsContent value="storage" {...keep("storage")}>
              <StorageAndLogsCard />
            </TabsContent>

            <TabsContent value="bcc" {...keep("bcc")}>
              <BccAndFormsCard readOnly={!isSuperAdmin} />
            </TabsContent>
          </>
        )}
      </Tabs>
      <PhoneAskHost key={shown} />
    </div>
  );
}

function useSettings() {
  return useQuery({ queryKey: ["settings", "notifications"], queryFn: settingsApi.getNotifications });
}

function useUpdate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Partial<GlobalSettings>) => settingsApi.updateNotifications(payload),
    onMutate: async (payload) => {
      await queryClient.cancelQueries({ queryKey: ["settings", "notifications"] });
      const previous = queryClient.getQueryData<GlobalSettings>(["settings", "notifications"]);
      if (previous) queryClient.setQueryData(["settings", "notifications"], { ...previous, ...payload });
      return { previous };
    },
    onError: (err: any, _p, context) => {
      if (context?.previous) queryClient.setQueryData(["settings", "notifications"], context.previous);
      toast.error("Could not save", { description: err?.response?.data?.message ?? "Try again." });
    },
    onSuccess: () => {
      runInBackground(queryClient.invalidateQueries({ queryKey: ["settings", "notifications"] }));
    }
  });
}

function SettingsLoadError({ onRetry }: Readonly<{ onRetry: () => void }>) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-3">
      <p className="text-sm text-destructive">These settings couldn&apos;t be loaded. No value has been changed.</p>
      <Button size="sm" variant="outline" onClick={onRetry}>Retry</Button>
    </div>
  );
}

function ReminderScheduleCard({ readOnly }: { readOnly: boolean }) {
  const settings = useSettings();
  const update = useUpdate();
  const [draftDaily, setDraftDaily] = useState<number | null>(null);
  const [draftEscalation, setDraftEscalation] = useState<number | null>(null);

  useEffect(() => {
    if (settings.data) {
      setDraftDaily(settings.data.dailyReminderHour);
      setDraftEscalation(settings.data.escalationReminderHour);
    }
  }, [settings.data]);

  const dailyChanged = draftDaily !== null && settings.data && draftDaily !== settings.data.dailyReminderHour;
  const escalationChanged = draftEscalation !== null && settings.data && draftEscalation !== settings.data.escalationReminderHour;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <AlarmClock className="h-4 w-4 text-primary" />
          Daily reminder schedule
        </CardTitle>
        <CardDescription>
          When TimeSphere should nudge employees about today's timesheet, and when to escalate yesterday's missed logs.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        {settings.isError && !settings.data && <SettingsLoadError onRetry={() => settings.refetch()} />}
        {settings.data?.serverTimezone && (
          <div className="flex items-start gap-3 rounded-lg border border-info/40 bg-info/10 p-3 text-sm">
            <AlarmClock className="mt-0.5 h-4 w-4 shrink-0 text-info" />
            <div className="flex-1">
              <p className="font-semibold">
                Reminder hours fire in <span className="text-info">{settings.data.serverTimezone}</span>{" "}
                <span className="text-xs font-normal text-muted-foreground">({settings.data.serverUtcOffset})</span>
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Set in the API's <code className="rounded bg-background/60 px-1">TZ</code> env var. Restart the API after changing it.
              </p>
            </div>
          </div>
        )}
        {settings.isLoading && (
          <>
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </>
        )}
        {!settings.isLoading && !settings.isError && settings.data && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="daily-hour" className="flex items-center justify-between">
                  <span>Daily reminder time</span>
                  <span className="text-xs font-normal text-muted-foreground">Mon–Fri only</span>
                </Label>
                <div className="flex gap-2">
                  <Select
                    value={String(draftDaily ?? settings.data.dailyReminderHour)}
                    onValueChange={(value) => setDraftDaily(parseInt(value, 10))}
                    disabled={readOnly}
                  >
                    <SelectTrigger id="daily-hour"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {HOURS_24.map((h) => (
                        <SelectItem key={h} value={String(h)}>{formatHour(h)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {dailyChanged && (
                    <Button
                      size="sm"
                      disabled={readOnly || update.isPending}
                      onClick={() => draftDaily !== null && update.mutate({ dailyReminderHour: draftDaily })}
                    >
                      <Save className="h-4 w-4" />Save
                    </Button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Nudges every active employee who hasn't logged time for today.
                </p>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="esc-hour" className="flex items-center justify-between">
                  <span>Next-day escalation time</span>
                  <span className="text-xs font-normal text-muted-foreground">Mon–Fri only</span>
                </Label>
                <div className="flex gap-2">
                  <Select
                    value={String(draftEscalation ?? settings.data.escalationReminderHour)}
                    onValueChange={(value) => setDraftEscalation(parseInt(value, 10))}
                    disabled={readOnly}
                  >
                    <SelectTrigger id="esc-hour"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {HOURS_24.map((h) => (
                        <SelectItem key={h} value={String(h)}>{formatHour(h)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {escalationChanged && (
                    <Button
                      size="sm"
                      disabled={readOnly || update.isPending}
                      onClick={() => draftEscalation !== null && update.mutate({ escalationReminderHour: draftEscalation })}
                    >
                      <Save className="h-4 w-4" />Save
                    </Button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  If yesterday's log is still missing, both employee and manager get a heads-up at this hour.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-4 rounded-lg border border-border bg-muted/30 p-4">
              <div className="mt-1 grid h-8 w-8 place-items-center rounded-md bg-muted">
                <CalendarClock className="h-4 w-4 text-primary" />
              </div>
              <div className="flex-1 min-w-0">
                <Label htmlFor="weekdays-only" className={readOnly ? "" : "cursor-pointer"}>Weekdays only</Label>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Skip Saturdays and Sundays. Recommended for office-based teams; turn off for 24/7 operations.
                </p>
              </div>
              <Switch
                id="weekdays-only"
                checked={settings.data.remindOnWeekdaysOnly}
                disabled={readOnly}
                onCheckedChange={(checked) => update.mutate({ remindOnWeekdaysOnly: checked })}
              />
            </div>

            <Alert variant="info">
              <AlarmClock />
              <AlertTitle>How the escalation chain works</AlertTitle>
              <AlertDescription>
                At <strong>{formatHour(settings.data.dailyReminderHour).split("  ")[0]}</strong> {settings.data.serverTimezone ? `${settings.data.serverTimezone}` : "local"} each weekday, anyone without a log entry today gets a reminder.
                If they still haven't logged by <strong>{formatHour(settings.data.escalationReminderHour).split("  ")[0]}</strong> the next business day, they receive a "this was escalated" follow-up and their manager is notified.
              </AlertDescription>
            </Alert>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Email channels — a category × role matrix.
 *
 * Two independent gates per cell, and the distinction matters when reading this:
 *  - the row's `Switch` is the category master (`GlobalNotificationSettings.emailDailyReminder`
 *    and friends). Off = nobody gets that email, whatever the ticks say.
 *  - each role `Checkbox` is the per-role audience (`emailRoleMutes`). Unticked = that role is
 *    muted for that category. Stored inverted (we persist the MUTES, not the ticks) so that a
 *    workspace which never opens this screen — and every category added after it shipped — keeps
 *    defaulting to "everyone", with no backfill.
 *
 * Both gate the EMAIL leg only; the in-app bell notification always fires. That's the property
 * that makes muting MANAGER/SUPER_ADMIN safe: an approver still SEES an escalation in the app,
 * they just stop getting a copy per employee per day in their inbox.
 */
function EmailChannelsCard({ readOnly }: { readOnly: boolean }) {
  const settings = useSettings();
  const update = useUpdate();
  const phone = usePhoneFrame();
  // The phone's two sheets, held here so that turning the phone does not close them.
  const [phonePicked, setPhonePicked] = useState<string | null>(null);
  const [phoneColumns, setPhoneColumns] = useState(false);

  const allOff = settings.data ? notificationPreferenceKeys.every((key) => !settings.data?.[key]) : false;
  const mutes: EmailRoleMutes = (settings.data?.emailRoleMutes as EmailRoleMutes | null) ?? {};

  /** Persist the whole map — see settings.controller.ts, which replaces rather than merges. */
  const saveMutes = (next: EmailRoleMutes) =>
    update.mutate({ emailRoleMutes: next } as Partial<GlobalSettings>);

  const toggleCell = (key: keyof NotificationPreferences, role: RoleName, receives: boolean) => {
    const current = mutes[key] ?? [];
    const next = receives ? current.filter((r) => r !== role) : Array.from(new Set([...current, role]));
    saveMutes({ ...mutes, [key]: next });
  };

  /** Column header acts as select-all/none for that role across every category. */
  const toggleColumn = (role: RoleName, receivesAll: boolean) => {
    const next: EmailRoleMutes = { ...mutes };
    for (const row of emailRows) {
      const current = next[row.key] ?? [];
      next[row.key] = receivesAll ? current.filter((r) => r !== role) : Array.from(new Set([...current, role]));
    }
    saveMutes(next);
  };

  const columnFullyOn = (role: RoleName) => emailRows.every((row) => !isEmailRoleMuted(mutes, row.key, role));

  // Collapsed sections are held as a set of what's CLOSED, so a group added later opens by
  // default rather than being invisible until someone thinks to look for it.
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<ToggleRow["group"]>>(() => new Set(phone ? EMAIL_GROUP_ORDER : []));
  const toggleGroup = (group: ToggleRow["group"]) =>
    setCollapsedGroups((previous) => {
      const next = new Set(previous);
      if (!next.delete(group)) next.add(group);
      return next;
    });

  /** How many cells in a group are muted — the one fact worth surfacing on a collapsed header,
   *  since a closed section that is silently muting mail is exactly what this screen exists to
   *  prevent. `0` renders nothing rather than a "0 muted" badge nobody needs to read. */
  const mutedCountIn = (group: ToggleRow["group"]) =>
    emailRows
      .filter((row) => row.group === group)
      .reduce((total, row) => total + MATRIX_ROLES.filter((c) => isEmailRoleMuted(mutes, row.key, c.role)).length, 0);

  const isSaving = (key: keyof NotificationPreferences) =>
    update.isPending && !!update.variables && Object.prototype.hasOwnProperty.call(update.variables, key);
  const phoneRow = (row: (typeof emailRows)[number]) => ({
    key: row.key,
    label: row.label,
    description: row.description,
    enabled: Boolean(settings.data?.[row.key]),
    saving: isSaving(row.key),
    receives: MATRIX_ROLES.map((c) => !isEmailRoleMuted(mutes, row.key, c.role))
  });
  const phoneGroups = () =>
    EMAIL_GROUP_ORDER.map((name) => ({
      name,
      open: !collapsedGroups.has(name),
      muted: mutedCountIn(name),
      rows: emailRows.filter((row) => row.group === name).map(phoneRow)
    })).filter((group) => group.rows.length > 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Mail className="h-4 w-4 text-primary" />
          Email channels
        </CardTitle>
        <CardDescription>
          Which roles receive which emails. The switch turns a category off for everyone; the ticks choose the audience
          within it. In-app alerts always fire — this screen only mutes outbound email.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {allOff && !settings.isLoading && (
          <Alert variant="warning">
            <ShieldAlert />
            <AlertTitle>All email channels are off</AlertTitle>
            <AlertDescription>No outbound email will be sent. Users will still see in-app alerts in the bell menu.</AlertDescription>
          </Alert>
        )}

        {settings.isLoading && (
          <div className="grid gap-3 rounded-lg border border-border p-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={`s-${i}`} className="flex items-center gap-4">
                <Skeleton className="h-8 w-8 rounded-md" />
                <Skeleton className="h-4 flex-1" />
                <Skeleton className="h-4 w-40" />
              </div>
            ))}
          </div>
        )}

        {settings.isError && !settings.data && <SettingsLoadError onRetry={() => settings.refetch()} />}

        {phone && !settings.isLoading && !settings.isError && settings.data && (
          <PhoneEmailChannels
            groups={phoneGroups()}
            roles={MATRIX_ROLES.map((c) => ({ role: c.role, label: c.label, all: columnFullyOn(c.role) }))}
            readOnly={readOnly}
            onFold={(name) => toggleGroup(name as ToggleRow["group"])}
            onSwitch={(key, on) => update.mutate({ [key]: on } as Partial<GlobalSettings>)}
            onCell={(key, role, receives) => toggleCell(key as keyof NotificationPreferences, role, receives)}
            onColumn={(role, receives) =>
              askOnPhone(receives ? "Send every category to this role?" : "Mute every category for this role?", () => toggleColumn(role, receives), {
                text: "The choices made for single emails are replaced for this role.",
                yes: receives ? "Send all" : "Mute all"
              })
            }
            picked={phonePicked}
            onPick={setPhonePicked}
            columns={phoneColumns}
            onColumns={setPhoneColumns}
          />
        )}

        {!phone && !settings.isLoading && !settings.isError && settings.data && (
          // Horizontal scroll is contained HERE rather than on the page: seven columns cannot fit
          // a phone, and letting the page scroll sideways breaks every other card on the tab.
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-230 border-collapse text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/40">
                  <th
                    scope="col"
                    className="sticky left-0 z-10 bg-muted/40 px-4 py-2 text-left align-bottom font-semibold backdrop-blur-sm"
                  >
                    Email template
                  </th>
                  <th scope="col" className="w-16 px-2 py-2 text-center align-bottom text-xs font-semibold">
                    On
                  </th>
                  <th
                    scope="colgroup"
                    colSpan={MATRIX_ROLES.length}
                    className="border-l border-border px-2 pt-2 text-center text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    Roles that receive it
                  </th>
                </tr>
                <tr className="border-b border-border bg-muted/20">
                  <th scope="col" className="sticky left-0 z-10 bg-muted/20 px-4 py-2" />
                  <th scope="col" className="px-2 py-2" />
                  {MATRIX_ROLES.map((column, index) => {
                    const fullyOn = columnFullyOn(column.role);
                    return (
                      <th
                        key={column.role}
                        scope="col"
                        className={`w-24 px-2 py-2 text-center text-xs font-semibold ${index === 0 ? "border-l border-border" : ""}`}
                      >
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => toggleColumn(column.role, !fullyOn)}
                          title={`${fullyOn ? "Mute" : "Unmute"} every category for ${column.label}`}
                          className="focus-ring min-h-11 rounded px-1 py-0.5 leading-tight transition hover:text-primary sm:min-h-0 disabled:cursor-not-allowed disabled:hover:text-inherit"
                        >
                          <span className="hidden sm:inline">{column.label}</span>
                          <span className="sm:hidden">{column.short}</span>
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {EMAIL_GROUP_ORDER.flatMap((group) => {
                  const rowsInGroup = emailRows.filter((row) => row.group === group);
                  if (rowsInGroup.length === 0) return [];
                  const collapsed = collapsedGroups.has(group);
                  const mutedInGroup = mutedCountIn(group);
                  return [
                    <tr key={`group-${group}`} className="bg-muted/40">
                      {/* Not sticky, unlike the data rows' first cell: this cell already spans the
                          full table width, so pinning it left would only risk it ghosting over the
                          columns scrolling beneath a translucent background.

                          Collapsing hides rows inside ONE table rather than giving each group its
                          own — separate tables would size their columns independently, and a
                          matrix whose role columns stop lining up between sections is unreadable. */}
                      <th scope="colgroup" colSpan={2 + MATRIX_ROLES.length} className="p-0">
                        <button
                          type="button"
                          onClick={() => toggleGroup(group)}
                          aria-expanded={!collapsed}
                          className="focus-ring flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground transition hover:text-foreground"
                        >
                          <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform ${collapsed ? "" : "rotate-90"}`} />
                          <span>{group}</span>
                          <span className="font-normal normal-case text-muted-foreground/70">
                            {rowsInGroup.length} {rowsInGroup.length === 1 ? "email" : "emails"}
                          </span>
                          {mutedInGroup > 0 && (
                            <Badge variant="muted" className="ml-auto font-normal normal-case">
                              {mutedInGroup} muted
                            </Badge>
                          )}
                        </button>
                      </th>
                    </tr>,
                    ...(collapsed ? [] : rowsInGroup.map((row) => {
                  const enabled = Boolean(settings.data?.[row.key]);
                  const inputId = `gns-${row.key}`;
                  const isUpdatingThis = isSaving(row.key);
                  // No zebra striping: the frozen first column has to be OPAQUE to occlude the
                  // cells sliding under it, which rules out the usual translucent `bg-muted/10`
                  // stripe — an opaque stripe that matched would have to be repeated here by
                  // index anyway, since a `even:` variant on the cell keys off its position among
                  // siblings (always 1st), not the row's. `divide-y` carries row separation.
                  return (
                    <tr key={row.key} className="align-top">
                      <th scope="row" className="sticky left-0 z-10 max-w-sm bg-background px-4 py-3 text-left font-normal">
                        <div className="flex items-start gap-3">
                          <div className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-md bg-muted">{row.icon}</div>
                          <div className="min-w-0">
                            <Label htmlFor={inputId} className={readOnly ? "" : "cursor-pointer"}>
                              {row.label}
                            </Label>
                            <p className="mt-0.5 text-xs font-normal text-muted-foreground">{row.description}</p>
                          </div>
                        </div>
                      </th>
                      <td className="px-2 py-3 text-center">
                        <div className="flex items-center justify-center gap-1">
                          {isUpdatingThis && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
                          <Switch
                            id={inputId}
                            checked={enabled}
                            disabled={readOnly}
                            onCheckedChange={(value) => update.mutate({ [row.key]: value } as Partial<GlobalSettings>)}
                            aria-label={`${row.label} — email on or off for everyone`}
                          />
                        </div>
                      </td>
                      {MATRIX_ROLES.map((column, index) => {
                        const receives = !isEmailRoleMuted(mutes, row.key, column.role);
                        return (
                          <td
                            key={column.role}
                            className={`px-2 py-3 text-center ${index === 0 ? "border-l border-border" : ""}`}
                          >
                            <Checkbox
                              className="mx-auto"
                              // Greyed, not hidden, when the master switch is off: the audience is
                              // still meaningful config, it just isn't reachable until the category
                              // is on — and hiding it would read as "this row has no roles".
                              disabled={readOnly || !enabled}
                              checked={receives}
                              onCheckedChange={(value) => toggleCell(row.key, column.role, value === true)}
                              aria-label={`${column.label} receives ${row.label}`}
                            />
                          </td>
                        );
                      })}
                    </tr>
                  );
                    }))
                  ];
                })}
              </tbody>
            </table>
          </div>
        )}

        {!settings.isLoading && !settings.isError && settings.data && (
          <div className="rounded-lg border border-dashed border-border p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Always sent</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Direct replies to an action someone just took. These have no toggle and no audience — they go to one
              specific person, and a role filter over a password reset would lock people out of the app.
            </p>
            <ul className="mt-3 grid gap-2 sm:grid-cols-3">
              {ALWAYS_SENT_ROWS.map((row) => (
                <li key={row.label} className="flex items-start gap-2">
                  <MailCheck className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{row.label}</p>
                    <p className="text-xs text-muted-foreground">{row.description}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          {phone ? "Tip: \"A role, for every email\" mutes or unmutes it everywhere." : "Tip: click a role name to mute or unmute that whole column."} Managers and super admins normally approve time
          rather than log it, so muting them on the two reminder rows removes the bulk of their inbox traffic without
          touching escalations they still need.
        </p>
      </CardContent>
    </Card>
  );
}

function BccAndFormsCard({ readOnly }: { readOnly: boolean }) {
  const settings = useSettings();
  const update = useUpdate();
  const [formConfig, setFormConfig] = useState({
    maxDailyHours: "12",
    approval: "Manager approval",
    mandatory: "Project, activity, date, time, task"
  });

  return (
    <div className="grid gap-5">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <MailCheck className="h-4 w-4 text-primary" />
            BCC behavior
          </CardTitle>
          <CardDescription>
            Optionally BCC every active super admin on outbound transactional email. Useful for compliance & training visibility.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-start gap-4 rounded-lg border border-border bg-muted/30 p-4">
            <div className="mt-1 grid h-8 w-8 place-items-center rounded-md bg-muted">
              <ShieldCheck className="h-4 w-4 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <Label htmlFor="bcc-admin" className={readOnly ? "" : "cursor-pointer"}>
                BCC super admin on all outbound emails
              </Label>
              <p className="mt-0.5 text-xs text-muted-foreground">
                When enabled, every welcome / reset / submission / approval / SLA / reminder email also delivers a silent copy to each
                active super admin. The recipient never sees the BCC list.
              </p>
            </div>
            {settings.isLoading ? (
              <Skeleton className="h-6 w-11 rounded-full" />
            ) : settings.isError && !settings.data ? (
              <Button variant="outline" size="sm" onClick={() => settings.refetch()}>Retry</Button>
            ) : (
              <Switch
                id="bcc-admin"
                checked={Boolean(settings.data?.bccSuperAdminOnAllEmails)}
                disabled={readOnly}
                onCheckedChange={(checked) => update.mutate({ bccSuperAdminOnAllEmails: checked })}
              />
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Timesheet validation</CardTitle>
          <CardDescription>Applies to every new timesheet across the workspace.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label>Max daily hours</Label>
              <Input value={formConfig.maxDailyHours} onChange={(e) => setFormConfig({ ...formConfig, maxDailyHours: e.target.value })} disabled={readOnly} />
            </div>
            <div className="grid gap-1.5">
              <Label>Approval workflow</Label>
              <Input value={formConfig.approval} onChange={(e) => setFormConfig({ ...formConfig, approval: e.target.value })} disabled={readOnly} />
            </div>
            <div className="grid gap-1.5">
              <Label>Mandatory fields</Label>
              <Input value={formConfig.mandatory} onChange={(e) => setFormConfig({ ...formConfig, mandatory: e.target.value })} disabled={readOnly} />
            </div>
          </div>
          <Button
            disabled={readOnly}
            className="self-start"
            onClick={() => toast.success("Configuration saved", { description: "Persisted locally for this demo build." })}
          >
            <Save />Save configuration
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

function TicketingSettingsCard({ readOnly }: { readOnly: boolean }) {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["settings", "ticketing"], queryFn: settingsApi.getTicketing });
  const [sla, setSla] = useState<Pick<GlobalTicketSettings, "slaLowHours" | "slaMediumHours" | "slaHighHours" | "slaCriticalHours"> | null>(null);

  useEffect(() => {
    if (settings.data) {
      setSla({
        slaLowHours: settings.data.slaLowHours,
        slaMediumHours: settings.data.slaMediumHours,
        slaHighHours: settings.data.slaHighHours,
        slaCriticalHours: settings.data.slaCriticalHours
      });
    }
  }, [settings.data]);

  const update = useMutation({
    mutationFn: (payload: Partial<GlobalTicketSettings>) => settingsApi.updateTicketing(payload),
    onSuccess: () => {
      toast.success("Saved");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["settings", "ticketing"] }));
      // The date pickers read the back-date window from the all-roles projection, so refresh that too:
      // an admin who changes it and opens the timesheet form should see the new window, not a cached one.
      runInBackground(queryClient.invalidateQueries({ queryKey: ["settings", "effective-flags"] }));
    },
    onError: (err: any) => toast.error("Could not save", { description: err?.response?.data?.message ?? "Try again." })
  });

  const types = useQuery({ queryKey: ["ticket-types", "all"], queryFn: () => ticketTypeApi.list(true) });
  const [newType, setNewType] = useState({ name: "", color: "#3B82F6" });
  const createType = useMutation({
    mutationFn: () => ticketTypeApi.create(newType),
    onSuccess: () => {
      toast.success("Type added");
      setNewType({ name: "", color: "#3B82F6" });
      runInBackground(queryClient.invalidateQueries({ queryKey: ["ticket-types"] }));
    },
    onError: (err: any) => toast.error("Could not add type", { description: err?.response?.data?.message ?? "Try again." })
  });
  const toggleType = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) => ticketTypeApi.update(id, { isActive }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ticket-types"] }),
    onError: (err: any) => toast.error("Could not update type", { description: err?.response?.data?.message ?? "Try again." })
  });

  const labels = useQuery({ queryKey: ["labels"], queryFn: labelApi.list });
  const [newLabel, setNewLabel] = useState({ name: "", color: "#8B5CF6" });
  const createLabel = useMutation({
    mutationFn: () => labelApi.create(newLabel),
    onSuccess: () => {
      toast.success("Label added");
      setNewLabel({ name: "", color: "#8B5CF6" });
      runInBackground(queryClient.invalidateQueries({ queryKey: ["labels"] }));
    },
    onError: (err: any) => toast.error("Could not add label", { description: err?.response?.data?.message ?? "Try again." })
  });
  const removeLabel = useMutation({
    mutationFn: (id: string) => labelApi.remove(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["labels"] }),
    onError: (err: any) => toast.error("Could not remove label", { description: err?.response?.data?.message ?? "Try again." })
  });

  // ── The board's figures: the queries this tab already runs, plus the rules list under the key
  // TicketRulesCard fetches, so nothing is requested twice.
  const rules = useQuery({ queryKey: ["settings", "ticket-rules"], queryFn: settingsApi.listTicketRules });
  const sections = useOpenSections("ts.settings.ticketing.open", ["sla"]);
  const slaHours = settings.data;
  const activeTypes = (types.data ?? []).filter((t: { isActive?: boolean }) => t.isActive !== false).length;
  const ruleCount = rules.data?.length ?? 0;
  const typesV = liveOrError(types.isError, activeTypes > 0, "Offered on the form", "None active", types.data ? `${activeTypes} active` : undefined);
  const labelCount = labels.data?.length ?? 0;
  const labelsV = liveOrError(labels.isError, labelCount > 0, "In use", "None yet", labels.data ? countOf(labelCount, "label") : undefined);
  const rulesV = liveOrOff(ruleCount > 0, "Running on new tickets", "None yet", rules.data ? countOf(ruleCount, "rule") : undefined);
  const backdateV = backdateTile(settings);
  const board: BoardEntry[] = [
    {
      id: "sla",
      name: "SLA & policies",
      blurb: "Hours to resolve by priority, cost analytics, the leaderboard, CI gates, malware scanning, attestations.",
      Icon: Timer,
      value: slaHours ? `${slaHours.slaCriticalHours}h critical · ${slaHours.slaHighHours}h high · ${slaHours.slaMediumHours}h medium · ${slaHours.slaLowHours}h low` : undefined,
      state: settings.isError ? "attention" : "live",
      stateLabel: settings.isError ? "Could not load" : "In force"
    },
    { id: "backdate", name: "Timesheet back-dating", blurb: "How far back an entry can be dated — today only, a week, a month, or no limit.", Icon: CalendarClock, value: backdateV.value, state: backdateV.state, stateLabel: backdateV.label },
    { id: "types", name: "Ticket types", blurb: "Bug, task, improvement — and your own.", Icon: Tag, value: typesV.value, state: typesV.state, stateLabel: typesV.label },
    { id: "labels", name: "Labels", blurb: "Cross-cutting tags: regression, customer-reported…", Icon: Tags, value: labelsV.value, state: labelsV.state, stateLabel: labelsV.label },
    { id: "rules", name: "Automation rules", blurb: "The first matching rule assigns, labels and notifies a new ticket.", Icon: Workflow, value: rules.isError ? "Retry in section" : rulesV.value, state: rules.isError ? "attention" : rulesV.state, stateLabel: rules.isError ? "Could not load" : rulesV.label }
  ];
  const shell = (id: string) => {
    const e = board.find((b) => b.id === id)!;
    return { id, prefix: "ticketing", name: e.name, blurb: e.blurb, state: e.state, stateLabel: e.stateLabel, Icon: e.Icon, value: e.value, open: sections.isOpen(id), onToggle: () => sections.toggle(id) };
  };

  return (
    <div className="grid gap-4">
      <SectionBoard
        title="Ticketing"
        summary="How tickets are timed, typed, labelled and routed. Pick an area to open it."
        entries={board}
        onPick={(id) => sections.reveal(id, "ticketing")}
        columns={3}
      />

      <SettingsSection {...shell("sla")}>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Timer className="h-4 w-4 text-primary" />
            Ticket SLA hours
          </CardTitle>
          <CardDescription>
            How many hours a ticket has to be resolved before it's flagged overdue and escalated, by priority.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {settings.isError && !settings.data ? (
            <SettingsLoadError onRetry={() => settings.refetch()} />
          ) : (settings.isLoading || !sla) ? (
            <Skeleton className="h-24 w-full" />
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-4">
                <div className="grid gap-1.5">
                  <Label>Low</Label>
                  <Input type="number" min={1} value={sla.slaLowHours} disabled={readOnly} onChange={(e) => setSla({ ...sla, slaLowHours: Number(e.target.value) })} />
                </div>
                <div className="grid gap-1.5">
                  <Label>Medium</Label>
                  <Input type="number" min={1} value={sla.slaMediumHours} disabled={readOnly} onChange={(e) => setSla({ ...sla, slaMediumHours: Number(e.target.value) })} />
                </div>
                <div className="grid gap-1.5">
                  <Label>High</Label>
                  <Input type="number" min={1} value={sla.slaHighHours} disabled={readOnly} onChange={(e) => setSla({ ...sla, slaHighHours: Number(e.target.value) })} />
                </div>
                <div className="grid gap-1.5">
                  <Label>Critical</Label>
                  <Input type="number" min={1} value={sla.slaCriticalHours} disabled={readOnly} onChange={(e) => setSla({ ...sla, slaCriticalHours: Number(e.target.value) })} />
                </div>
              </div>
              {!readOnly && (
                <Button size="sm" className="justify-self-start" disabled={update.isPending} onClick={() => sla && update.mutate(sla)}>
                  <Save className="h-4 w-4" />Save SLA hours
                </Button>
              )}
              <Separator />
              <div className="flex items-start gap-4 rounded-lg border border-border bg-muted/30 p-4">
                <div className="flex-1">
                  <Label>Cost analytics</Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">Requires hourly rates on user profiles. Off by default.</p>
                </div>
                <Switch checked={settings.data?.enableCostAnalytics ?? false} disabled={readOnly} onCheckedChange={(v) => update.mutate({ enableCostAnalytics: v })} />
              </div>
              <div className="flex items-start gap-4 rounded-lg border border-border bg-muted/30 p-4">
                <div className="flex-1">
                  <Label>Team leaderboard</Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">Resolved-ticket rankings on the Insights page. Off by default.</p>
                </div>
                <Switch checked={settings.data?.enableLeaderboard ?? false} disabled={readOnly} onCheckedChange={(v) => update.mutate({ enableLeaderboard: v })} />
              </div>
              <div className="flex items-start gap-4 rounded-lg border border-border bg-muted/30 p-4">
                <div className="flex-1">
                  <Label>Block resolve on failing CI</Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    A ticket can't move to Resolved while its latest ingested test run (Security & DevOps webhook) is
                    failing. Off by default — has no effect until your CI actually posts test runs.
                  </p>
                </div>
                <Switch
                  checked={settings.data?.blockResolveOnFailingTests ?? false}
                  disabled={readOnly}
                  onCheckedChange={(v) => update.mutate({ blockResolveOnFailingTests: v })}
                />
              </div>
              {/* Directly beneath its sibling, deliberately. The two are the same decision about two
                  different signals, and an admin who is choosing one wants to see the other. */}
              <div className="flex items-start gap-4 rounded-lg border border-border bg-muted/30 p-4">
                <div className="flex-1">
                  <Label>Block resolve on failing quality gate</Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    A ticket can't move to Resolved while the latest SonarQube quality gate on a branch linked to it (Ticket →
                    Branches) has failed. Off by default — has no effect until Sonar's webhook actually posts a gate. Point it at
                    the quality-gate URL in Security &amp; DevOps.
                  </p>
                </div>
                <Switch
                  checked={settings.data?.blockResolveOnFailingQualityGate ?? false}
                  disabled={readOnly}
                  onCheckedChange={(v) => update.mutate({ blockResolveOnFailingQualityGate: v })}
                />
              </div>

              <Separator />
              <div className="grid gap-1.5">
                <Label className="text-sm font-semibold">Malware scanning on upload</Label>
                <p className="text-xs text-muted-foreground">
                  Every file is checked before it is stored — attachments, avatars, workspace logos, imported
                  requirements documents, and the attachments that arrive by email. Nothing is written anywhere
                  reachable until it comes back clean.
                </p>
              </div>
              <VirusScanToggle
                enabled={settings.data?.virusScanEnabled}
                readOnly={readOnly}
                saving={update.isPending}
                onToggle={(v) => update.mutate({ virusScanEnabled: v })}
              />

              <Separator />
              <div className="grid gap-1.5">
                <Label className="text-sm font-semibold">Verified work attestations</Label>
                <p className="text-xs text-muted-foreground">
                  A client-facing record that approved hours map to real tickets, done by identity-verified people and approved by a
                  named manager — priced at the rate frozen when each entry was approved. Issued from the Reports page.
                </p>
              </div>
              <div className="flex items-start gap-4 rounded-lg border border-border bg-muted/30 p-4">
                <div className="flex-1">
                  <Label>Enable attestations</Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Off by default. Set a project's rate and client name under Projects → Billing so amounts appear on the artifact.
                  </p>
                </div>
                <Switch
                  checked={settings.data?.enableAttestations ?? false}
                  disabled={readOnly}
                  onCheckedChange={(v) => update.mutate({ enableAttestations: v })}
                />
              </div>
              <div className="flex items-start gap-4 rounded-lg border border-border bg-muted/30 p-4">
                <div className="flex-1">
                  <Label>Allow public share links</Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Lets a super admin mint an expiring, revocable public URL so a client can verify an attestation without an
                    account. Deliberately separate from the toggle above — publishing to an unauthenticated URL is a different
                    decision from producing an internal artifact. Off by default.
                  </p>
                </div>
                <Switch
                  checked={settings.data?.enableAttestationSharing ?? false}
                  disabled={readOnly || !(settings.data?.enableAttestations ?? false)}
                  onCheckedChange={(v) => update.mutate({ enableAttestationSharing: v })}
                />
              </div>
              <div className="grid gap-1.5 sm:max-w-xs">
                <Label htmlFor="attestation-currency">Default currency</Label>
                <Input
                  id="attestation-currency"
                  value={settings.data?.defaultCurrency ?? "USD"}
                  maxLength={3}
                  disabled={readOnly}
                  onChange={(e) => update.mutate({ defaultCurrency: e.target.value.toUpperCase() })}
                />
                <p className="text-xs text-muted-foreground">
                  ISO-4217 code, used when a project sets no currency of its own. An attestation refuses to mix currencies in one
                  period rather than silently summing them.
                </p>
              </div>
            </>
          )}
        </CardContent>
      </Card>
      </SettingsSection>

      <SettingsSection {...shell("backdate")}>
        <TimesheetBackdateCard
          settings={settings}
          readOnly={readOnly}
          saving={update.isPending}
          onSave={(days) => update.mutate({ timesheetBackdateDays: days })}
        />
      </SettingsSection>

      <SettingsSection {...shell("types")}>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Ticket types</CardTitle>
          <CardDescription>Bug/Task/Improvement are seeded defaults — add your own or retire ones you don't use.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {types.isError && <SettingsLoadError onRetry={() => types.refetch()} />}
          {types.isLoading && <Skeleton className="h-16 w-full" />}
          {!readOnly && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="grid gap-1.5">
                <Label className="text-xs">Name</Label>
                <Input className="w-48" value={newType.name} onChange={(e) => setNewType({ ...newType, name: e.target.value })} placeholder="e.g. Support Request" />
              </div>
              <div className="grid gap-1.5">
                <Label className="text-xs">Color</Label>
                <Input type="color" className="h-9 w-14 p-1" value={newType.color} onChange={(e) => setNewType({ ...newType, color: e.target.value })} />
              </div>
              <Button size="sm" disabled={!newType.name.trim() || createType.isPending} onClick={() => createType.mutate()}>
                <Plus className="h-4 w-4" />Add type
              </Button>
            </div>
          )}
          <div className="divide-y divide-border rounded-lg border border-border">
            {!types.isError && (types.data ?? []).map((t) => (
              <div key={t.id} className="flex items-center gap-3 p-3">
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: t.color ?? "#94A3B8" }} />
                <span className="flex-1 text-sm font-medium">{t.name}</span>
                <Badge variant={t.isActive ? "success" : "muted"}>{t.isActive ? "Active" : "Inactive"}</Badge>
                {!readOnly && <Switch checked={t.isActive} onCheckedChange={(v) => toggleType.mutate({ id: t.id, isActive: v })} />}
              </div>
            ))}
            {!types.isLoading && !types.isError && (types.data ?? []).length === 0 && <p className="p-3 text-sm text-muted-foreground">No ticket types yet.</p>}
          </div>
        </CardContent>
      </Card>
      </SettingsSection>

      <SettingsSection {...shell("labels")}>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Labels</CardTitle>
          <CardDescription>Cross-cutting tags for tickets (e.g. "regression", "customer-reported").</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {labels.isError && <SettingsLoadError onRetry={() => labels.refetch()} />}
          {labels.isLoading && <Skeleton className="h-12 w-full" />}
          {!readOnly && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="grid gap-1.5">
                <Label className="text-xs">Name</Label>
                <Input className="w-48" value={newLabel.name} onChange={(e) => setNewLabel({ ...newLabel, name: e.target.value })} placeholder="e.g. regression" />
              </div>
              <div className="grid gap-1.5">
                <Label className="text-xs">Color</Label>
                <Input type="color" className="h-9 w-14 p-1" value={newLabel.color} onChange={(e) => setNewLabel({ ...newLabel, color: e.target.value })} />
              </div>
              <Button size="sm" disabled={!newLabel.name.trim() || createLabel.isPending} onClick={() => createLabel.mutate()}>
                <Plus className="h-4 w-4" />Add label
              </Button>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {!labels.isError && (labels.data ?? []).map((l) => (
              <span key={l.id} className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs font-medium">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: l.color ?? "#94A3B8" }} />
                {l.name}
                {!readOnly && (
                  <button type="button" aria-label={`Remove ${l.name} label`} onClick={() => askOnPhone(`Remove the label ${l.name}?`, () => removeLabel.mutate(l.id))} className="ml-1 text-muted-foreground hover:text-destructive">
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
            {!labels.isLoading && !labels.isError && (labels.data ?? []).length === 0 && <p className="text-sm text-muted-foreground">No labels yet.</p>}
          </div>
        </CardContent>
      </Card>
      </SettingsSection>

      <SettingsSection {...shell("rules")}>
        <TicketRulesCard readOnly={readOnly} />
      </SettingsSection>
    </div>
  );
}

function TicketRulesCard({ readOnly }: { readOnly: boolean }) {
  const queryClient = useQueryClient();
  const rules = useQuery({ queryKey: ["settings", "ticket-rules"], queryFn: settingsApi.listTicketRules });
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => projectApi.list() });
  const users = useQuery({ queryKey: ["users"], queryFn: userApi.list });
  const labels = useQuery({ queryKey: ["labels"], queryFn: labelApi.list });

  const emptyDraft: TicketRuleInput = {
    name: "",
    conditionProjectId: null,
    conditionPriority: null,
    conditionSource: null,
    actionAssigneeId: null,
    actionLabelId: null,
    actionNotifyUserId: null
  };
  const [draft, setDraft] = useState<TicketRuleInput>(emptyDraft);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["settings", "ticket-rules"] });

  const create = useMutation({
    mutationFn: () => settingsApi.createTicketRule({ ...draft, order: rules.data?.length ?? 0 }),
    onSuccess: () => {
      toast.success("Rule added");
      setDraft(emptyDraft);
      void invalidate();
    },
    onError: (err: any) => toast.error("Could not add rule", { description: err?.response?.data?.message ?? "Try again." })
  });
  const toggleActive = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) => settingsApi.updateTicketRule(id, { isActive }),
    onSuccess: invalidate,
    onError: () => toast.error("Could not update rule", { description: "Try again." })
  });
  const remove = useMutation({
    mutationFn: (id: string) => settingsApi.deleteTicketRule(id),
    onSuccess: () => {
      toast.success("Rule deleted");
      void invalidate();
    },
    onError: () => toast.error("Could not delete rule", { description: "Try again." })
  });

  const hasAnyAction = Boolean(draft.actionAssigneeId || draft.actionLabelId || draft.actionNotifyUserId);
  const hasAnyCondition = Boolean(draft.conditionProjectId || draft.conditionPriority || draft.conditionSource || draft.conditionSenderDomain);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Zap className="h-4 w-4 text-primary" />
          Automation rules
        </CardTitle>
        <CardDescription>
          If/then automation on manually-created tickets — the first rule (in order below) whose every condition matches gets its
          actions applied. Only runs when the creator didn't already pick an assignee themselves; a rule is a fallback default, not
          an override. Email/chat intake keep using their own existing routing rules.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {rules.isLoading && <Skeleton className="h-24 w-full" />}

        {rules.isError && <SettingsLoadError onRetry={() => rules.refetch()} />}
        {(projects.isError || users.isError || labels.isError) && (
          <div className="grid gap-2 rounded-md border border-destructive/30 p-3">
            <p role="alert" className="text-sm text-destructive">Some rule options could not be loaded. Your draft is unchanged.</p>
            <div className="flex flex-wrap gap-2">
              {projects.isError && <Button size="sm" variant="outline" onClick={() => projects.refetch()}>Retry projects</Button>}
              {users.isError && <Button size="sm" variant="outline" onClick={() => users.refetch()}>Retry people</Button>}
              {labels.isError && <Button size="sm" variant="outline" onClick={() => labels.refetch()}>Retry labels</Button>}
            </div>
          </div>
        )}

        {!rules.isLoading && !rules.isError && (
          <div className="grid gap-2">
            {(rules.data ?? []).length === 0 && <p className="text-sm text-muted-foreground">No automation rules yet.</p>}
            {(rules.data ?? []).map((rule, index) => (
              <div key={rule.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-mono text-muted-foreground">#{index + 1}</span>
                    <p className="text-sm font-medium">{rule.name}</p>
                    {!rule.isActive && <Badge variant="muted">Inactive</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    If{" "}
                    {[
                      rule.conditionProject && `project = ${rule.conditionProject.name}`,
                      rule.conditionPriority && `priority = ${rule.conditionPriority}`,
                      rule.conditionSource && `source = ${rule.conditionSource}`,
                      rule.conditionSenderDomain && `sender domain = ${rule.conditionSenderDomain}`
                    ]
                      .filter(Boolean)
                      .join(" AND ") || "any ticket"}
                    {" → "}
                    {[
                      rule.actionAssignee && `assign to ${rule.actionAssignee.name}`,
                      rule.actionLabel && `label "${rule.actionLabel.name}"`,
                      rule.actionNotifyUser && `notify ${rule.actionNotifyUser.name}`
                    ]
                      .filter(Boolean)
                      .join(", ") || "no action"}
                  </p>
                </div>
                {!readOnly && (
                  <div className="flex items-center gap-2">
                    <Switch
                      checked={rule.isActive}
                      onCheckedChange={(value) => toggleActive.mutate({ id: rule.id, isActive: value })}
                      disabled={toggleActive.isPending}
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => askOnPhone(`Remove the rule ${rule.name}?`, () => remove.mutate(rule.id))}
                      disabled={remove.isPending}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {!readOnly && (
          <>
            <Separator />
            <div className="grid gap-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">New rule</p>
              <div className="grid gap-1.5">
                <Label className="text-xs">Name</Label>
                <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Route payments bugs to Priya" />
              </div>
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="grid gap-1.5">
                  <Label className="text-xs">If project</Label>
                  <Select value={draft.conditionProjectId ?? "__any__"} onValueChange={(v) => setDraft({ ...draft, conditionProjectId: v === "__any__" ? null : v })}>
                    <SelectTrigger><SelectValue placeholder="Any" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__any__">Any</SelectItem>
                      {(projects.data ?? []).map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs">If priority</Label>
                  <Select value={draft.conditionPriority ?? "__any__"} onValueChange={(v) => setDraft({ ...draft, conditionPriority: v === "__any__" ? null : (v as TicketRuleInput["conditionPriority"]) })}>
                    <SelectTrigger><SelectValue placeholder="Any" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__any__">Any</SelectItem>
                      {["LOW", "MEDIUM", "HIGH", "CRITICAL"].map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs">If source</Label>
                  <Select value={draft.conditionSource ?? "__any__"} onValueChange={(v) => setDraft({ ...draft, conditionSource: v === "__any__" ? null : (v as TicketRuleInput["conditionSource"]) })}>
                    <SelectTrigger><SelectValue placeholder="Any" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__any__">Any</SelectItem>
                      {["MANUAL", "EMAIL", "API", "CHAT"].map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs">If sender domain</Label>
                  <Input
                    value={draft.conditionSenderDomain ?? ""}
                    onChange={(e) => setDraft({ ...draft, conditionSenderDomain: e.target.value || null })}
                    placeholder="e.g. acme.com"
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="grid gap-1.5">
                  <Label className="text-xs">Then assign to</Label>
                  <Select value={draft.actionAssigneeId ?? "__none__"} onValueChange={(v) => setDraft({ ...draft, actionAssigneeId: v === "__none__" ? null : v })}>
                    <SelectTrigger><SelectValue placeholder="No change" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">No change</SelectItem>
                      {(users.data ?? []).map((u: any) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs">Then label</Label>
                  <Select value={draft.actionLabelId ?? "__none__"} onValueChange={(v) => setDraft({ ...draft, actionLabelId: v === "__none__" ? null : v })}>
                    <SelectTrigger><SelectValue placeholder="No label" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">No label</SelectItem>
                      {(labels.data ?? []).map((l: any) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs">Then notify</Label>
                  <Select value={draft.actionNotifyUserId ?? "__none__"} onValueChange={(v) => setDraft({ ...draft, actionNotifyUserId: v === "__none__" ? null : v })}>
                    <SelectTrigger><SelectValue placeholder="No one" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">No one</SelectItem>
                      {(users.data ?? []).map((u: any) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <Button
                  size="sm"
                  disabled={!draft.name.trim() || !hasAnyAction || create.isPending}
                  onClick={() => create.mutate()}
                >
                  <Plus className="h-4 w-4" />Add rule
                </Button>
                {!hasAnyCondition && draft.name.trim() && (
                  <span className="ml-2 text-xs text-muted-foreground">No conditions set — this rule matches every ticket.</span>
                )}
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

interface ConnectionDraft {
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
  imapPassword: string;
  pollIntervalMinutes: number;
  fallbackProjectId: string;
}

function EmailIntakeSettingsCard({ readOnly }: { readOnly: boolean }) {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["settings", "email-intake"], queryFn: emailIntakeApi.getSettings });
  const dropsNote = automatedDropsNote(settings.data?.automatedDrops);
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => projectApi.list() });
  const users = useQuery({ queryKey: ["users"], queryFn: userApi.list });
  const routingRules = useQuery({ queryKey: ["email-intake", "routing-rules"], queryFn: emailIntakeApi.routingRules.list });
  const assigneeRules = useQuery({ queryKey: ["email-intake", "assignee-rules"], queryFn: emailIntakeApi.assigneeRules.list });

  const [draft, setDraft] = useState<ConnectionDraft | null>(null);
  useEffect(() => {
    if (settings.data) {
      setDraft({
        imapHost: settings.data.imapHost ?? "",
        imapPort: settings.data.imapPort,
        imapSecure: settings.data.imapSecure,
        imapUser: settings.data.imapUser ?? "",
        imapPassword: "",
        pollIntervalMinutes: settings.data.pollIntervalMinutes,
        fallbackProjectId: settings.data.fallbackProjectId ?? ""
      });
    }
  }, [settings.data]);

  const notifyReporter = useMutation({
    mutationFn: (on: boolean) => emailIntakeApi.updateSettings({ notifyReporterOnResolve: on }),
    onSuccess: (_data, on) => {
      toast.success(on ? "Reporters will be told when their ticket is resolved" : "Reporters won't be emailed on resolution");
      queryClient.invalidateQueries({ queryKey: ["settings", "email-intake"] }).catch(() => undefined);
    },
    onError: () => toast.error("Couldn't change that setting. Try again.")
  });

  const update = useMutation({
    mutationFn: () =>
      emailIntakeApi.updateSettings({
        imapHost: draft!.imapHost || null,
        imapPort: draft!.imapPort,
        imapSecure: draft!.imapSecure,
        imapUser: draft!.imapUser || null,
        imapPassword: draft!.imapPassword || undefined,
        pollIntervalMinutes: draft!.pollIntervalMinutes,
        fallbackProjectId: draft!.fallbackProjectId || null
      }),
    onSuccess: () => {
      toast.success("Saved");
      setDraft((d) => (d ? { ...d, imapPassword: "" } : d));
      runInBackground(queryClient.invalidateQueries({ queryKey: ["settings", "email-intake"] }));
    },
    onError: (err: any) => toast.error("Could not save", { description: err?.response?.data?.message ?? "Try again." })
  });

  const testConnection = useMutation({
    mutationFn: () =>
      emailIntakeApi.testConnection(
        draft
          ? {
              host: draft.imapHost || undefined,
              port: draft.imapPort,
              secure: draft.imapSecure,
              user: draft.imapUser || undefined,
              password: draft.imapPassword || undefined
            }
          : undefined
      ),
    onSuccess: (res) => {
      if (res.ok) toast.success("Connection succeeded");
      else toast.error("Connection failed", { description: res.error });
    },
    onError: (err: any) => toast.error("Could not test connection", { description: err?.response?.data?.message ?? "Try again." })
  });

  const [newRule, setNewRule] = useState({ matchType: "TO_ADDRESS" as EmailMatchType, matchValue: "", projectId: "", defaultModuleId: "" });
  const createRule = useMutation({
    mutationFn: () =>
      emailIntakeApi.routingRules.create({
        matchType: newRule.matchType,
        matchValue: newRule.matchValue,
        projectId: newRule.projectId,
        defaultModuleId: newRule.defaultModuleId || undefined
      }),
    onSuccess: () => {
      toast.success("Routing rule added");
      setNewRule({ matchType: "TO_ADDRESS", matchValue: "", projectId: "", defaultModuleId: "" });
      runInBackground(queryClient.invalidateQueries({ queryKey: ["email-intake", "routing-rules"] }));
    },
    onError: (err: any) => toast.error("Could not add rule", { description: err?.response?.data?.message ?? "Try again." })
  });
  const toggleRule = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) => emailIntakeApi.routingRules.update(id, { isActive }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["email-intake", "routing-rules"] }),
    onError: (err: any) => toast.error("Could not update rule", { description: err?.response?.data?.message ?? "Try again." })
  });
  const removeRule = useMutation({
    mutationFn: (id: string) => emailIntakeApi.routingRules.remove(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["email-intake", "routing-rules"] }),
    onError: (err: any) => toast.error("Could not remove rule", { description: err?.response?.data?.message ?? "Try again." })
  });

  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState({ matchType: "TO_ADDRESS" as EmailMatchType, matchValue: "", projectId: "", defaultModuleId: "" });
  function startEditRule(rule: { id: string; matchType: EmailMatchType; matchValue: string; projectId: string; defaultModuleId: string | null }) {
    setEditingRuleId(rule.id);
    setEditDraft({ matchType: rule.matchType, matchValue: rule.matchValue, projectId: rule.projectId, defaultModuleId: rule.defaultModuleId ?? "" });
  }
  const saveEditRule = useMutation({
    mutationFn: () =>
      emailIntakeApi.routingRules.update(editingRuleId as string, {
        matchType: editDraft.matchType,
        matchValue: editDraft.matchValue,
        projectId: editDraft.projectId,
        defaultModuleId: editDraft.defaultModuleId || null
      }),
    onSuccess: () => {
      toast.success("Routing rule updated");
      setEditingRuleId(null);
      runInBackground(queryClient.invalidateQueries({ queryKey: ["email-intake", "routing-rules"] }));
    },
    onError: (err: any) => toast.error("Could not update rule", { description: err?.response?.data?.message ?? "Try again." })
  });

  const [newAssignee, setNewAssignee] = useState({ projectId: "", moduleId: "", defaultAssigneeId: "" });
  const selectedProjectForAssignee = (projects.data ?? []).find((p: any) => p.id === newAssignee.projectId);
  const saveAssigneeRule = useMutation({
    mutationFn: () => emailIntakeApi.assigneeRules.save({ moduleId: newAssignee.moduleId, defaultAssigneeId: newAssignee.defaultAssigneeId }),
    onSuccess: () => {
      toast.success("Assignee rule saved");
      setNewAssignee({ projectId: "", moduleId: "", defaultAssigneeId: "" });
      runInBackground(queryClient.invalidateQueries({ queryKey: ["email-intake", "assignee-rules"] }));
    },
    onError: (err: any) => toast.error("Could not save rule", { description: err?.response?.data?.message ?? "Try again." })
  });
  const removeAssigneeRule = useMutation({
    mutationFn: (id: string) => emailIntakeApi.assigneeRules.remove(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["email-intake", "assignee-rules"] }),
    onError: (err: any) => toast.error("Could not remove rule", { description: err?.response?.data?.message ?? "Try again." })
  });

  return (
    <div className="grid gap-5">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            {/* The IMAP mark, which is the inbound half of the pair whose outbound half sits on
                the Mail server tab — see connector-marks.tsx. */}
            <ImapMark className="h-4 w-4 text-primary" />
            Mailbox connection
          </CardTitle>
          <CardDescription>
            IMAP mailbox polled for inbound bug-report emails. Master switch is the "Email-to-ticket intake" toggle on the AI tab.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {settings.isError && !settings.data && <SettingsLoadError onRetry={() => settings.refetch()} />}
          {settings.isLoading || !draft ? (
            !settings.isError && <Skeleton className="h-40 w-full" />
          ) : (
            <>
              {settings.data?.notInPlan && (
                <Alert variant="warning">
                  <ShieldAlert />
                  <AlertTitle>Email intake is not running</AlertTitle>
                  <AlertDescription>{INTAKE_NOT_IN_PLAN}</AlertDescription>
                </Alert>
              )}
              {settings.data?.lastPollError && (
                <Alert variant="destructive">
                  <ShieldAlert />
                  <AlertTitle>Last poll failed</AlertTitle>
                  <AlertDescription>{settings.data.lastPollError}</AlertDescription>
                </Alert>
              )}
              {settings.data?.lastPolledAt && !settings.data.lastPollError && (
                <p className="text-xs text-muted-foreground">Last polled {new Date(settings.data.lastPolledAt).toLocaleString()}</p>
              )}
              {/* What the loop guard dropped, so a guard that misfires is something an admin sees. */}
              {dropsNote && <p className="text-xs text-muted-foreground">{dropsNote}</p>}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label>IMAP host</Label>
                  <Input value={draft.imapHost} disabled={readOnly} onChange={(e) => setDraft({ ...draft, imapHost: e.target.value })} placeholder="imap.gmail.com" />
                </div>
                <div className="grid gap-1.5">
                  <Label>Port</Label>
                  <Input type="number" value={draft.imapPort} disabled={readOnly} onChange={(e) => setDraft({ ...draft, imapPort: Number(e.target.value) })} />
                </div>
                <div className="grid gap-1.5">
                  <Label>Username</Label>
                  <Input value={draft.imapUser} disabled={readOnly} onChange={(e) => setDraft({ ...draft, imapUser: e.target.value })} placeholder="bugs@yourcompany.com" />
                </div>
                <div className="grid gap-1.5">
                  <Label>
                    Password / app password{" "}
                    {settings.data?.imapPasswordSet && <span className="font-normal text-muted-foreground">(saved — leave blank to keep)</span>}
                  </Label>
                  <Input
                    type="password"
                    value={draft.imapPassword}
                    disabled={readOnly}
                    onChange={(e) => setDraft({ ...draft, imapPassword: e.target.value })}
                    placeholder={settings.data?.imapPasswordSet ? "••••••••" : ""}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>Poll interval (minutes)</Label>
                  <Input
                    type="number"
                    min={1}
                    value={draft.pollIntervalMinutes}
                    disabled={readOnly}
                    onChange={(e) => setDraft({ ...draft, pollIntervalMinutes: Number(e.target.value) })}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>
                    Fallback project <span className="text-muted-foreground">(no routing rule match)</span>
                  </Label>
                  <Select
                    value={draft.fallbackProjectId || "none"}
                    onValueChange={(v) => setDraft({ ...draft, fallbackProjectId: v === "none" ? "" : v })}
                    disabled={readOnly}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">None — drop unmatched mail</SelectItem>
                      {(projects.data ?? []).map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="flex items-center gap-4 rounded-lg border border-border bg-muted/30 p-4">
                <div className="flex-1">
                  <Label>Use TLS (secure)</Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">Almost always on for port 993.</p>
                </div>
                <Switch checked={draft.imapSecure} disabled={readOnly} onCheckedChange={(v) => setDraft({ ...draft, imapSecure: v })} />
              </div>
              {/* Its own immediate save, not part of the connection form: it is a policy, not a mailbox
                  detail, and it should not wait on a Save next to IMAP credentials. */}
              <div className="flex items-center gap-4 rounded-lg border border-border bg-muted/30 p-4">
                <div className="flex-1">
                  <Label htmlFor="notify-reporter">Tell the reporter when it's resolved</Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Emails the person outside the company who reported a ticket — by email or a request form — when it's resolved or
                    closed. The wording is editable under Email templates.
                  </p>
                </div>
                <Switch
                  id="notify-reporter"
                  checked={settings.data?.notifyReporterOnResolve ?? false}
                  disabled={readOnly || notifyReporter.isPending}
                  onCheckedChange={(v) => notifyReporter.mutate(v)}
                />
              </div>
              {!readOnly && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={update.isPending} onClick={() => update.mutate()}>
                    <Save className="h-4 w-4" />Save
                  </Button>
                  <Button size="sm" variant="outline" disabled={testConnection.isPending} onClick={() => testConnection.mutate()}>
                    <PlugZap className="h-4 w-4" />Test connection
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Routing rules</CardTitle>
          <CardDescription>First active match (in creation order) wins. No match falls back to the project above.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {projects.isError && <SettingsLoadError onRetry={() => projects.refetch()} />}
          {routingRules.isError && <SettingsLoadError onRetry={() => routingRules.refetch()} />}
          {assigneeRules.isError && <SettingsLoadError onRetry={() => assigneeRules.refetch()} />}
          {users.isError && <SettingsLoadError onRetry={() => users.refetch()} />}
          {!readOnly && (
            <div className="grid gap-2 sm:grid-cols-5 sm:items-end">
              <div className="grid gap-1.5">
                <Label className="text-xs">Match on</Label>
                <Select value={newRule.matchType} onValueChange={(v) => setNewRule({ ...newRule, matchType: v as EmailMatchType })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {emailMatchTypes.map((t) => <SelectItem key={t} value={t}>{t.replace(/_/g, " ")}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label className="text-xs">Value</Label>
                <Input
                  value={newRule.matchValue}
                  onChange={(e) => setNewRule({ ...newRule, matchValue: e.target.value })}
                  placeholder={newRule.matchType === "SUBJECT_PREFIX" ? "[BUG]" : newRule.matchType === "TO_PLUS_TAG" ? "bugs" : "bugs@yourcompany.com"}
                />
              </div>
              <div className="grid gap-1.5">
                <Label className="text-xs">Project</Label>
                <Select value={newRule.projectId} onValueChange={(v) => setNewRule({ ...newRule, projectId: v, defaultModuleId: "" })}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    {(projects.data ?? []).map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label className="text-xs">
                  Default module <span className="text-muted-foreground">(optional)</span>
                </Label>
                <Select
                  value={newRule.defaultModuleId}
                  onValueChange={(v) => setNewRule({ ...newRule, defaultModuleId: v })}
                  disabled={!newRule.projectId}
                >
                  <SelectTrigger><SelectValue placeholder="Any" /></SelectTrigger>
                  <SelectContent>
                    {(projects.data ?? [])
                      .find((p: any) => p.id === newRule.projectId)
                      ?.modules?.map((m: any) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <Button size="sm" disabled={!newRule.matchValue.trim() || !newRule.projectId || createRule.isPending} onClick={() => createRule.mutate()}>
                <Plus className="h-4 w-4" />Add rule
              </Button>
            </div>
          )}
          <div className="divide-y divide-border rounded-lg border border-border">
            {(routingRules.data ?? []).map((rule) =>
              editingRuleId === rule.id ? (
                <div key={rule.id} className="grid gap-2 p-3 sm:grid-cols-5 sm:items-end">
                  <Select value={editDraft.matchType} onValueChange={(v) => setEditDraft({ ...editDraft, matchType: v as EmailMatchType })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {emailMatchTypes.map((t) => <SelectItem key={t} value={t}>{t.replace(/_/g, " ")}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Input value={editDraft.matchValue} onChange={(e) => setEditDraft({ ...editDraft, matchValue: e.target.value })} />
                  <Select value={editDraft.projectId} onValueChange={(v) => setEditDraft({ ...editDraft, projectId: v, defaultModuleId: "" })}>
                    <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                    <SelectContent>
                      {(projects.data ?? []).map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={editDraft.defaultModuleId} onValueChange={(v) => setEditDraft({ ...editDraft, defaultModuleId: v })}>
                    <SelectTrigger><SelectValue placeholder="Any module" /></SelectTrigger>
                    <SelectContent>
                      {(projects.data ?? [])
                        .find((p: any) => p.id === editDraft.projectId)
                        ?.modules?.map((m: any) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <div className="flex gap-2">
                    <Button size="sm" disabled={!editDraft.matchValue.trim() || !editDraft.projectId || saveEditRule.isPending} onClick={() => saveEditRule.mutate()}>
                      <Check className="h-4 w-4" />Save
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditingRuleId(null)}>
                      <X className="h-4 w-4" />Cancel
                    </Button>
                  </div>
                </div>
              ) : (
              <div key={rule.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                <Badge variant="muted">{rule.matchType.replace(/_/g, " ")}</Badge>
                <span className="font-mono text-xs">{rule.matchValue}</span>
                <span className="flex-1 text-muted-foreground">
                  &rarr; {rule.project.name}
                  {rule.defaultModule ? ` / ${rule.defaultModule.name}` : ""}
                </span>
                {!readOnly && (
                  <>
                    <Switch checked={rule.isActive} onCheckedChange={(v) => toggleRule.mutate({ id: rule.id, isActive: v })} />
                    <Button variant="ghost" size="icon" className="h-9 w-9" onClick={() => startEditRule(rule)}>
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-9 w-9 text-destructive" onClick={() => askOnPhone(`Remove the rule for ${rule.matchValue}?`, () => removeRule.mutate(rule.id))}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </>
                )}
              </div>
              )
            )}
            {!routingRules.isError && (routingRules.data ?? []).length === 0 && (
              <p className="p-3 text-sm text-muted-foreground">No routing rules yet — inbound mail lands in the fallback project.</p>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Module auto-assignment</CardTitle>
          <CardDescription>
            Once a module is resolved for an email-sourced ticket, assign it to this person automatically — only when it isn't flagged "needs review".
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {!readOnly && (
            <div className="grid gap-2 sm:grid-cols-4 sm:items-end">
              <div className="grid gap-1.5">
                <Label className="text-xs">Project</Label>
                <Select value={newAssignee.projectId} onValueChange={(v) => setNewAssignee({ projectId: v, moduleId: "", defaultAssigneeId: "" })}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    {(projects.data ?? []).map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label className="text-xs">Module</Label>
                <Select
                  value={newAssignee.moduleId}
                  onValueChange={(v) => setNewAssignee({ ...newAssignee, moduleId: v })}
                  disabled={!newAssignee.projectId}
                >
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    {selectedProjectForAssignee?.modules?.map((m: any) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label className="text-xs">Assignee</Label>
                <Select value={newAssignee.defaultAssigneeId} onValueChange={(v) => setNewAssignee({ ...newAssignee, defaultAssigneeId: v })}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    {(users.data ?? []).map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <Button
                size="sm"
                disabled={!newAssignee.moduleId || !newAssignee.defaultAssigneeId || saveAssigneeRule.isPending}
                onClick={() => saveAssigneeRule.mutate()}
              >
                <Plus className="h-4 w-4" />Save rule
              </Button>
            </div>
          )}
          <div className="divide-y divide-border rounded-lg border border-border">
            {(assigneeRules.data ?? []).map((rule) => (
              <div key={rule.id} className="flex items-center gap-3 p-3 text-sm">
                <span className="flex-1">{rule.module.name}</span>
                <span className="text-muted-foreground">&rarr; {rule.defaultAssignee.name}</span>
                {!readOnly && (
                  <Button variant="ghost" size="icon" className="h-9 w-9 text-destructive" onClick={() => askOnPhone(`Remove the rule for ${rule.module.name}?`, () => removeAssigneeRule.mutate(rule.id))}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            ))}
            {!assigneeRules.isError && (assigneeRules.data ?? []).length === 0 && <p className="p-3 text-sm text-muted-foreground">No auto-assignment rules yet.</p>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
