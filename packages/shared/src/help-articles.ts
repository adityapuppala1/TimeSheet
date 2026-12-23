/**
 * The in-app help: every article, in one place, for BOTH of its consumers.
 *
 * WHY THIS LIVES IN `packages/shared` and not in the web app: the Help page renders these articles
 * and Ask AI answers "how do I…" questions from them, and those are different processes — the page
 * is a browser bundle, the assistant is the API. Two copies of "how to raise a change" would
 * disagree within a month, which is the exact failure this repo has now fixed three times
 * (connectors, proposal target types, the pitch exports). One module, two importers, and a search
 * function they share — so what the page shows and what the assistant says are the same words
 * filtered by the same role predicate.
 *
 * THE RULES FOR WRITING AN ARTICLE, because docs rot in a specific way here:
 *  - Every claim maps to shipped UI. `where` is a real navigation path; `steps` are the real
 *    clicks. The marketing pages' rule applies doubly to documentation — a doc that describes a
 *    button that isn't there costs more trust than no doc.
 *  - `roles` is the VIEWER gate, absent meaning everyone. It drives the Help page's filter and the
 *    assistant's, through the same helper, so neither can show an employee a super-admin SOP.
 *  - `screenshot` names a file in `apps/web/public/product/` — the twelve real captures. No
 *    screenshot is invented for an article that lacks one; a test asserts every named file exists.
 *  - Keywords carry the words people actually type ("raise", "SOP", "FAQ"), not taxonomy.
 */

import type { RoleName } from "./index.js";

export interface HelpArticle {
  /** Stable anchor — the Help page's deep link and the assistant's reference. */
  id: string;
  category: HelpCategory;
  title: string;
  /** Who this is FOR. Absent = every role. Also the visibility gate on both surfaces. */
  roles?: RoleName[];
  /** The navigation path, as a person would read it. */
  where: string;
  /** When somebody should reach for this. One or two sentences. */
  when: string;
  /** The actual clicks, in order. */
  steps: string[];
  /** Anything worth knowing that is not a step — limits, gotchas, what happens next. */
  notes?: string;
  /** A file in apps/web/public/product/. Only real captures. */
  screenshot?: string;
  keywords: string[];
}

export const HELP_CATEGORIES = [
  "Getting started",
  "Timesheets",
  "Tickets",
  "Change management",
  "Dashboards & reports",
  "People & roles",
  "People (HR)",
  "AI",
  "Workspace settings",
  "Platform & operations"
] as const;
export type HelpCategory = (typeof HELP_CATEGORIES)[number];

const ADMIN: RoleName[] = ["ADMIN", "SUPER_ADMIN"];
const APPROVERS: RoleName[] = ["MANAGER", "TEAM_LEAD", "ADMIN", "SUPER_ADMIN"];
const SA: RoleName[] = ["SUPER_ADMIN"];

export const HELP_ARTICLES: HelpArticle[] = [
  /* ── Getting started ─────────────────────────────────────────────────────────────────────── */
  {
    id: "sign-in",
    category: "Getting started",
    title: "Signing in",
    where: "The sign-in page at /login",
    when: "Every session. The page shows only the methods your workspace has switched on.",
    steps: [
      "Pick a method: Continue with Google / Microsoft / single sign-on if your admin enabled them, or the Password tab.",
      "If your workspace uses a directory (LDAP / Active Directory), switch to the Directory tab and use your directory credentials.",
      "Press the round fingerprint sensor (or Enter) to sign in — it scans while your credentials are checked, turns green on success and red on failure.",
      "Wrong workspace? Use “Not your workspace? Find yours” at the bottom — every workspace has its own address.",
      "Only know your email address? Open Find your workspace, type it, and enter the six-digit code sent to that address. You will get a list of every workspace that address can sign in to, with a link to each.",
      "Remember me is off by default. Unticked, your session ends when you close the browser; tick it on your own device to stay signed in for up to 30 days.",
      "Forgot your password? Use Forgot password: the link works once, for 30 minutes, and at most three are sent to one address an hour. A workspace that signs in through SSO only doesn't offer it — use your company's sign-in button.",
      "Five wrong passwords lock the account for 5 minutes; each further wrong one locks it for 15, then 60 minutes. Resetting your password lifts the lock straight away.",
      "If an administrator set your password, you'll be asked to choose your own before anything else opens. You get an email whenever your password changes.",
      "If single sign-on fails, the sign-in page says why — cancelled, expired, your account isn't active, no free seat, or your administrator hasn't allowed new accounts from your address."
    ],
    notes:
      "Already signed in? Opening /login sends you straight into the app. To sign in as somebody else on a shared machine, sign out first from the profile menu. The fingerprint is the submit button, not a biometric check. Your workspace address is part of who you are signing in as: the same email address can belong to two different workspaces with different names, roles and passwords, so the page always shows which workspace you are about to enter. If your company address has no workspace name in front of it, you will be taken to Find your workspace instead of a sign-in form — there is no one workspace that address belongs to.",
    keywords: ["login", "log in", "sso", "google", "microsoft", "ldap", "directory", "password", "fingerprint", "workspace", "find workspace", "wrong workspace", "which workspace", "verification code", "two accounts", "same email", "remember me", "forgot password", "reset password", "locked", "lockout", "too many attempts", "change password"]
  },
  {
    id: "profile-and-appearance",
    category: "Getting started",
    title: "Your profile, avatar and theme",
    where: "Profile menu (top-right avatar) → Profile; theme toggle in the top bar",
    when: "First day, and whenever your details change.",
    steps: [
      "Open the profile menu (your avatar, top right) and choose Profile. If your workspace has People (HR), these settings are on the Account tab.",
      "Upload a profile photo — images are re-encoded, and scanned first when your admin has malware scanning on.",
      "Add your phone number so approvers can reach you about urgent items.",
      "Until you choose a theme, the app follows your device's light/dark setting, including changes while the app is open. Toggle light/dark with the sun/moon button in the top bar or Toggle theme in the command palette to save an explicit choice for this browser. The top-bar button uses a sweep animation unless reduced motion is enabled.",
      "Under Profile → Appearance, pick System, Light or Dark, and one of seven accent colours. The choice saves to your profile the moment you click it — no Save button — so every device you sign in on matches, and a saved profile choice wins over whatever this browser remembered from before.",
      "Every accent meets WCAG AA contrast in both themes; that was measured, not assumed (npm run check:contrast re-measures it), and the default Teal is the app's own primary.",
      "Density: Comfortable (the default) or Compact, which tightens the type scale while every button and field keeps its 44px target. It saves to your profile like the theme and accent."
    ],
    keywords: ["profile", "avatar", "photo", "phone", "theme", "dark mode", "light mode", "appearance", "accent", "colour", "color", "system theme", "palette", "density", "compact"]
  },
  {
    id: "keyboard-shortcuts",
    category: "Getting started",
    title: "Keyboard shortcuts",
    where: "Anywhere in the app. Press ? to see the full list for your role.",
    when: "When you would rather not reach for the mouse: opening the palette, logging time, raising a ticket, or jumping between pages.",
    steps: [
      "Press Ctrl K (⌘ K on a Mac) to open the command palette from anywhere, even while typing in a field. Search pages, records and actions together; a full question can be handed directly to Ask AI.",
      "Press ? to open the shortcuts dialog. It lists only the shortcuts your role can use.",
      "Press N to go and log time, or C to create a ticket (the dialog opens on arrival).",
      "Press G then another letter to jump: G H home, G L log timesheet, G T tickets, G W my work, G I inbox, G P your profile.",
      "In the Inbox: J and K move between items, E marks the selected item done (or undoes it), S snoozes it until later today. These four work only on the Inbox page."
    ],
    notes:
      "Single keys and sequences are ignored while you are typing in a field, an editor or an open dialog, so a letter is always just a letter there. The browser keeps Ctrl N, Ctrl T and Ctrl W for itself, which is why none of the app's shortcuts use them.",
    keywords: ["keyboard", "shortcut", "shortcuts", "hotkey", "palette", "command", "ctrl k", "cmd k", "g t", "?", "inbox", "triage", "j k"]
  },
  {
    id: "contextual-ai-copilot",
    category: "Getting started",
    title: "The contextual AI copilot",
    where: "The sparkle button at the lower-right of every app page",
    when: "When you want an answer about the work on the screen without leaving your current workflow.",
    steps: [
      "Press the sparkle button. The suggested questions adapt to the page you are viewing.",
      "Choose a suggestion or ask in plain language; press Enter to send, or Shift Enter for a new line.",
      "Read the answer in the side panel while the current page remains in place.",
      "With a ticket open, an \"Asking about: This ticket\" chip sits above the box, so \"this\" and \"here\" mean that ticket. The same works for the sprint selected on Sprints, a project whose dialog is open on Projects, and a person you opened on Users, Team or Attendance → Team (\"This sprint\", \"This project\", \"This person\"). Remove it with its × to ask without it.",
      "Choose Open full Ask AI history when you need previous answers, charts, feedback or the complete capability list."
    ],
    notes: "The copilot uses the same permission-filtered tools as Ask AI. It can only read data your role may already see.",
    keywords: ["copilot", "contextual", "assistant", "sparkle", "side panel", "ask ai", "suggestions"]
  },
  {
    id: "notifications",
    category: "Getting started",
    title: "The notification bell",
    where: "Top bar → the bell",
    when: "Anything addressed to you lands here: approvals waiting, mentions, escalations, release announcements.",
    steps: [
      "Click the bell to open the panel; unread items are marked.",
      "Click a notification to jump to the thing it is about.",
      "Release announcements appear here once per upgrade — What's new in the profile menu keeps the full history.",
      "In the Inbox (sidebar → Inbox), notices that say the same thing about the same place are shown as one row with a ×N beside it, so a run of a hundred alerts cannot bury everything else. Nothing is lost: marking that row done marks all of them, the count beside the tab still counts every notice, and opening the row lists each different message it stands for."
    ],
    keywords: ["notifications", "bell", "alerts", "unread", "mentions", "inbox", "duplicate", "repeated", "grouped"]
  },

  /* ── Timesheets ──────────────────────────────────────────────────────────────────────────── */
  {
    id: "log-time",
    category: "Timesheets",
    title: "Logging a timesheet entry",
    where: "Sidebar → Log timesheet",
    when: "Daily, for the work you actually did — entries feed approvals, utilisation and the client-facing record.",
    steps: [
      "Pick the project, then module and submodule — the pickers only offer what you are assigned to.",
      "Set the date, start time and hours. You can log for today and back as far as your workspace allows (7 days unless your admin changed it) — older days are greyed out in the calendar — and not for a future day. Overlapping another of your entries is flagged before you save.",
      "Describe the task. “Refine with AI” tightens grammar and clarity only — it will not add facts or change numbers, because an approver signs this text.",
      "Attach evidence if useful (files are scanned first when scanning is on), then save. The entry starts as a draft.",
      "Submit it to start the review clock — your manager sees it instantly."
    ],
    notes: "A daily-cap warning appears when your own hours for that day (rejected ones aside) pass 12 — it is a warning on this form, not a rule. “Today” is your own calendar day, from your profile's time zone, and the back-date limit counts back from it: with the default 7 days, on a Tuesday the earliest day you can log is last Tuesday. A super admin sets the window — a number of days, today only, or no limit — under Workspace Settings → Ticketing → Timesheet back-dating. The limit applies when you create an entry, when you move one to another date, and when you submit a draft — a draft left until it is older than the window can no longer be submitted, so submit or delete it in time. Correcting the hours or project of an entry that is already saved does not move its date and is still allowed. The dashboard's “No entry for today yet” banner is the shortcut back here.",
    screenshot: "timesheet.png",
    keywords: ["log", "time", "timesheet", "entry", "hours", "submit", "draft", "task", "attachment"]
  },
  {
    id: "draft-my-week",
    category: "Timesheets",
    title: "Draft my week from your ticket work",
    where: "Log timesheet → Draft my week (the panel above the entry form)",
    when: "At the end of a day or week, when your hours went into tickets and you'd rather check a draft than rebuild the week from memory.",
    steps: [
      "Open Log timesheet and choose This week or Last week in the Draft my week panel.",
      "Press Find this week's work. You get suggested entries, grouped by day, built from the tickets you updated or commented on.",
      "Each row shows the ticket, project and module, the activity type, the time slot and how much activity it came from. A \"module guessed\" tag means the ticket had no module and the project's first one was used.",
      "Untick anything that isn't right, then press Add as drafts.",
      "Open History to adjust any draft and submit it — nothing is submitted for you."
    ],
    notes:
      "Suggestions only fill the time still free on each weekday up to today: your daily capacity (weekly capacity ÷ 5, otherwise 8 hours) minus what you have already logged, split by how active each ticket was, in quarter hours and never under half an hour. A ticket already on a timesheet for that day is not suggested again, and deleted tickets never are. If a row can't be added (an overlap, a project you are no longer on), it stays ticked with the reason beside it.",
    keywords: ["draft my week", "suggest", "auto fill", "autofill", "prefill", "week", "from tickets", "ai timesheet", "draft"]
  },
  {
    id: "two-factor",
    category: "Getting started",
    title: "Two-factor sign-in",
    where: "Profile → Two-factor sign-in",
    when: "To protect your account with a code from your phone, or when your workspace requires it.",
    steps: [
      "Open Profile and press Set up two-factor.",
      "Scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy). Can't scan? Type the key shown beside it.",
      "Enter the 6-digit code the app shows and press Turn on two-factor.",
      "Save the ten recovery codes — copy or download them. Each one signs you in once if you lose your phone, and they are not shown again.",
      "From now on, after your password you'll be asked for the current code. Lost your phone? Choose Use a recovery code on that step."
    ],
    notes:
      "Two-factor applies to password sign-in; Google, Microsoft, SAML and directory sign-ins use your company's own checks. A code works once. Wrong codes count toward the same temporary lockout as wrong passwords. Running low on recovery codes? Make new ones from Profile (the old ones stop working). If your workspace requires two-factor, you'll be taken to setup at your next sign-in and can't turn it off; a super admin turns the requirement on under Workspace Settings → Single sign-on (Require two-factor sign-in), after setting it up on their own account.",
    keywords: ["two-factor", "2fa", "mfa", "authenticator", "totp", "one-time code", "verification code", "recovery code", "lost phone", "security"]
  },
  {
    id: "close-without-fix",
    category: "Tickets",
    title: "Closing a ticket without a fix",
    where: "Tickets → a ticket's status (the pill in the list, the ticket's status, or a drag to Closed on the board)",
    when: "When a ticket won't be fixed — a duplicate, out of scope, or works as designed.",
    steps: [
      "Change the ticket's status to Closed straight from Open, In progress or Reopened.",
      "Say why in the box that appears, for example \"Duplicate of WEB-12\" or \"Works as designed\".",
      "Press Close without a fix. The reason is added to the ticket as a comment."
    ],
    notes: "Keep it open cancels and nothing changes. A ticket that was resolved first closes without the question. An assigner or admin can reopen a closed ticket later.",
    keywords: ["won't fix", "wont fix", "close", "duplicate", "out of scope", "reject ticket", "closed"]
  },
  {
    id: "timesheet-statuses",
    category: "Timesheets",
    title: "What the timesheet statuses mean",
    where: "Sidebar → History (your entries), or the dashboard's This week card",
    when: "When you want to know where an entry is in the pipeline.",
    steps: [
      "DRAFT — not submitted yet. You can edit or delete it; approvers (and anyone who can view reports) can see it, and an approver can edit or submit it for you.",
      "PENDING — submitted, waiting on a decision. You can still edit it and your reviewer is told; changing the date, times, project or module restarts the review clock and removes the identity-verified badge. A submitted entry can't be deleted.",
      "APPROVED — locked into the record at the rate that applied on approval. An approver (never you) can Reopen it with a reason: it goes back to pending, the frozen rate is cleared, and you're told.",
      "REJECTED — comes back with the approver's note. You can't edit or resubmit it: log a fresh entry for that time (the rejected one no longer holds the slot)."
    ],
    keywords: ["status", "draft", "pending", "approved", "rejected", "resubmit", "history"]
  },
  {
    id: "attendance-punch-in",
    category: "Timesheets",
    title: "Punch in for the day",
    where: "The punch-in prompt when you open the app, or Sidebar → Attendance (shown once your workspace turns attendance on)",
    when: "When your workspace has attendance on and you want to mark the start of your working day, or you were asked to.",
    steps: [
      "Open the app on a working day. If you have not punched in, a prompt appears (a bottom sheet on a phone).",
      "If your workspace asks for location, accept the one-time consent and allow the browser to share it. If the browser cannot, your network address is used instead where the workspace allows it.",
      "If your workspace asks for face verification, follow the on-screen check. A weak enrolment links you to the pose wizard to improve it.",
      "Press Punch in. A ring scans while your location is found (with the accuracy it found), then closes into a tick; if your workspace has work sites it also says which site you were at. If something goes wrong the prompt says why (location blocked, took too long, or outside every work site) and Try again is one press away. The prompt does not return that day once you are in.",
      "Optional mode: you can dismiss the prompt, then the banner, and either stays away for the rest of the day. Mandatory mode: the app is locked to Profile and sign-out until you punch in."
    ],
    notes:
      "A punch recorded by a device, HRMS, API or CSV import counts too, and you then see a small notice instead of the prompt. Weekends and workspace holidays never ask. Punch-in time, source and (if collected) location are visible to your manager and the workspace's admins.",
    keywords: ["punch", "punch in", "attendance", "check in", "clock in", "location", "face", "mandatory", "banner"]
  },
  {
    id: "attendance-missed-day-reason",
    category: "Timesheets",
    title: "Give a reason for a missed day",
    where: "Sidebar → Timesheet → log time for a past working day",
    when: "When you add the first entry for a past working day that has no time logged and your workspace requires a reason.",
    steps: [
      "Pick the past date and fill the entry as usual.",
      "A reason field appears. Choose one of the listed reasons (for example Sick, Travel or Forgot).",
      "If the reason needs a note (Other always does), write it in the note box.",
      "Save or submit. The reason is recorded once for that day."
    ],
    notes:
      "There is no approval step. Weekends and workspace holidays never ask. The same rule applies to the API and the AI assistant, which answer with a clear field error naming the reason code.",
    keywords: ["missed day", "reason", "forgot", "sick", "past date", "backdate", "attendance"]
  },
  {
    id: "attendance-my-attendance",
    category: "Timesheets",
    title: "See my attendance and insights",
    where: "Sidebar → Attendance → My attendance",
    when: "When you want your recent punch-ins, day status and your own patterns.",
    steps: [
      "Open Sidebar → Attendance. My attendance is the first tab.",
      "Read the last 30 days: each day shows its status (present, weekend, holiday or absent) and your punch-in time.",
      "Scroll to the analytics for your own punch-in consistency and timesheet follow-through.",
      "Where your plan includes AI insights and your admin turned them on for individuals, suggestions appear beside the numbers; otherwise you get the rule-based tips."
    ],
    notes: "Only you see this view. Suggestions are built from aggregates, never raw coordinates, face data or anyone else's text.",
    screenshot: "attendance-my.png",
    keywords: ["my attendance", "history", "insights", "analytics", "punch history", "suggestions"]
  },
  {
    id: "attendance-team-activity",
    category: "People & roles",
    title: "Check team attendance and a person's timeline",
    roles: ["MANAGER", "TEAM_LEAD", "ADMIN", "SUPER_ADMIN"],
    where: "Sidebar → Attendance → Team",
    when: "When you want to know who has punched in today, who is missing a timesheet, or what one person did on a given day.",
    steps: [
      "Open Sidebar → Attendance → Team. Today lists everyone you can see with their day status.",
      "Filter by status or by source (web, API, webhook, MCP, CSV), or search by name.",
      "Open a person to see a profile with today's status, four weekly figures (attendance %, average in-time, hours and late days), a 7-day strip of punch-in to punch-out, and their activity grouped by day. Filter the activity by punches, sign-ins, timesheets, reminders or leave and reasons. On a phone it opens full screen.",
      "Open Leave calendar (Calendar on a phone) for the week or month: every person's day shows as present with hours, late, half day, absent, on leave (pending is dashed), holiday or weekend, with a legend and a team summary of attendance %, late arrivals, leave days and absent days. Attendance % is present working days over working days that are over, so weekends, holidays and approved leave never count against anyone.",
      "Switch to Insights for team aggregates and suggestions.",
      "On the Team board, the Late tile counts everyone in your scope who punched in after the expected start (only when an admin switched lateness on), not just the people on the current page. A suggestion you dismiss under Insights stays dismissed for that view and date range, on every device."
    ],
    notes:
      "Managers see their direct reports; admins and super admins see everyone. Insights for groups smaller than the workspace minimum are suppressed so no individual can be inferred.",
    screenshot: "attendance-team.png",
    keywords: ["team", "attendance", "who punched in", "absent", "timeline", "manager", "reminders", "insights"]
  },
  {
    id: "attendance-org-insights",
    category: "Dashboards & reports",
    title: "Read organisation-wide attendance insights",
    roles: ["ADMIN", "SUPER_ADMIN"],
    where: "Sidebar → Attendance → Organisation",
    when: "When you want punch-in and timesheet patterns across the whole workspace.",
    steps: [
      "Open Sidebar → Attendance → Organisation.",
      "Read the rates for the default window (the last 30 days).",
      "Open the suggestions panel: rule-based tips always show; AI suggestions appear when the plan includes them and Attendance & Leave → Analytics & AI allows organisation insights."
    ],
    notes:
      "Aggregates only: small groups are hidden, and no raw location or face data is exposed here. AI suggestions are cached for the frequency chosen in settings.",
    keywords: ["organisation", "organization", "org", "analytics", "attendance insights", "AI suggestions"]
  },
  {
    id: "attendance-setup",
    category: "Workspace settings",
    title: "Switch on and configure Attendance",
    roles: ADMIN,
    where: "Workspace Settings → Attendance & Leave",
    when: "When you want punch-in, holiday calendars and missed-day reasons for the workspace.",
    steps: [
      "Check your plan: attendance is on Team and above; integrations and AI insights are Enterprise (a platform administrator can also grant them per workspace). Without it the tab shows an upgrade note and the server refuses the calls.",
      "Open Workspace Settings → Attendance & Leave and switch Overview on (a super admin makes the changes; admins can read).",
      "Punch-in: choose Off, Optional or Mandatory, and whether location and face verification are off, optional or required.",
      "Reminders: set the hour for the punch-in nudge. It goes to every active person, whatever their role, on a working day with no punch from any source. Choose which roles get the email in Workspace Settings → Email channels, on the Punch-in reminder row (every role is ticked by default).",
      "Working days & holidays: add a calendar (the first is the default), then its holidays; assign another calendar to people who follow a different one.",
      "Missed-day reasons: keep, edit or add reasons and mark which need a note. Deleting asks you to confirm. While the reason rule is on, at least one reason must stay enabled, and the rule cannot be switched on with none.",
      "Privacy & retention: set the location consent wording and how many days raw location evidence is kept."
    ],
    notes:
      "Everything defaults to off for existing workspaces. Working days come from the Planning settings. Leave types, balances and approvals are in the Leave sections and need the leave-management entitlement (Enterprise by default).",
    keywords: ["attendance", "settings", "enable", "holiday", "calendar", "reasons", "punch in mode", "plan", "tier", "retention"]
  },
  {
    id: "attendance-sources",
    category: "Workspace settings",
    title: "Send attendance from devices, HRMS, API or CSV",
    roles: ADMIN,
    where: "Workspace Settings → Attendance & Leave → Sources & integrations",
    when: "When punches come from a biometric device, an HRMS or another system and should count the same as a web punch-in.",
    steps: [
      "Open Sources & integrations (needs the attendance-integrations entitlement, Enterprise by default).",
      "Add a source: name it, choose the person field it matches on (email, employee code or external id) and a priority.",
      "Copy the webhook URL and the secret shown once. Sign each request with HMAC and send an idempotency key; replayed or stale requests are rejected.",
      "Press Send test event to prove signing works. It is logged as a test and records no attendance.",
      "For scripts, issue a Public API key with the attendance:write or attendance:read grant and call POST /attendance/punches. MCP clients get the punch_in, get_my_attendance and list_holidays tools.",
      "For a one-off load, import a CSV: validate first, then commit.",
      "Check the delivery log for unmatched people and replay them after fixing the employee code."
    ],
    notes:
      "When two sources report the same day the higher priority wins and the other punch is kept for audit. Deleting a source stops it immediately; past records and the log stay. Reference: docs/API.md.",
    keywords: ["integration", "webhook", "biometric", "hrms", "api key", "csv import", "mcp", "source", "device", "hmac"]
  },
  {
    id: "leave-apply",
    category: "Timesheets",
    title: "Apply for leave and track your requests",
    where: "Sidebar → Attendance → Leave (shown once your workspace turns leave on)",
    when: "When you need time off, or want to see where a request stands or what your balance is.",
    steps: [
      "Open Sidebar → Attendance → Leave. Apply is the first view.",
      "Pick the leave type (for example Privilege, Casual or Sick). Your balance for it is shown.",
      "Choose the first and last day. For half a day, set the part of the day on the first or last date.",
      "Add a reason if you wish. If the type needs a supporting document beyond a number of days, attach it.",
      "Check the summary and submit. Your approver is named on the form.",
      "My requests lists every request with its state. Cancel one that is still open from there; Holidays shows your calendar."
    ],
    notes:
      "Your Profile shows your leave balance, who approves your leave and a link to your attendance history. On a day you are on leave or on a holiday the timesheet entry screen says so (for example \"You're on leave today (PL)\"), and on the Home dashboard's logging grid a leave or holiday cell links to your request or the holiday calendar. Ask AI can answer \"what's my leave balance?\" and \"is my leave approved?\"; it never repeats a reason. Approved leave and holidays reduce your expected hours and never ask for a missed-day reason. Leave sent in from an HRMS may arrive already approved or wait for a re-approve, depending on how your admin set the integration.",
    keywords: ["leave", "time off", "vacation", "sick", "casual", "balance", "half day", "holiday", "apply", "request"]
  },
  {
    id: "leave-approve",
    category: "Timesheets",
    title: "Approve leave requests",
    roles: ["MANAGER", "TEAM_LEAD", "ADMIN", "SUPER_ADMIN"],
    where: "Sidebar → Attendance → Team → Approvals",
    when: "When a person who reports to you has asked for leave.",
    steps: [
      "Open Sidebar → Attendance → Team. Approvals lists the requests waiting on you (on a wide screen it sits beside the board).",
      "Open a request to see the dates, type, balance and any document, then Approve or Reject. A rejection can carry a reason.",
      "To clear several, switch on bulk mode, tick the requests and approve them together after the confirmation.",
      "The Leave calendar tab shows who is away and when.",
      "The Attendance item in the sidebar shows a count of the requests waiting on you; it refreshes every couple of minutes."
    ],
    notes:
      "If a person has no manager, an admin approves; a super admin can override. Comp-off requests appear in their own list beside the leave inbox and are decided the same way. Going away? Set Approval cover so someone decides for you. A decision cannot be undone from this screen. Reasons are visible to approvers only. Ask AI's \"who's off this week?\" (and the MCP tool who_is_off) answers for your reports only, with names, types and dates, never a reason.",
    keywords: ["approve leave", "reject leave", "bulk approve", "leave calendar", "approvals", "manager", "team"]
  },
  {
    id: "leave-cancel-admin",
    category: "Timesheets",
    title: "Cancel someone's approved leave (admins)",
    roles: ADMIN,
    where: "Sidebar → Attendance → Team → Leave calendar → Cancel someone's approved leave",
    when: "When approved leave has to be withdrawn, for example a booking made in error, including leave that has already started.",
    steps: [
      "Open Sidebar → Attendance → Team and choose the Leave calendar tab.",
      "Under Cancel someone's approved leave, find the person and press Cancel leave….",
      "Write a reason saying why (5 to 500 characters). It is required: the person is told it and it is kept in the audit log. The confirm button stays off until the reason is long enough.",
      "Press Cancel leave. The days go back to the person's balance."
    ],
    notes:
      "Changed in 7.0.0: admins and super admins both see this card, and both need a comment to cancel someone else's leave (the API answers 422 LEAVE_CANCEL_COMMENT_REQUIRED without one). Since the next release the admin's reason follows the same 5 to 500 character rule as the super admin's. Cancelling your own leave needs no comment.",
    keywords: ["cancel leave", "withdraw leave", "revoke leave", "admin", "super admin", "comment", "credit reversal"]
  },
  {
    id: "attendance-revoke-super-admin",
    category: "Timesheets",
    title: "Revoke someone's attendance (super admins)",
    roles: ["SUPER_ADMIN"],
    where: "Sidebar → Attendance → Team → Who's in → a person",
    when: "When a punch or an approved attendance correction should not stand, for example a shared badge or a correction approved by mistake.",
    steps: [
      "Open Sidebar → Attendance → Team and click the person on Who's in.",
      "Under Revoke attendance (super admin), press the day you want to revoke.",
      "Write a reason of at least 5 characters. It is required: the person sees it and it is kept in the audit log.",
      "Press Revoke attendance."
    ],
    notes:
      "The punch is kept on record but no longer counts: the day shows as not punched, the person is told in-app with your reason, and they can punch in again (today) or ask for a correction (a past day). An approved correction for that day is revoked with it and stops counting against the monthly limit. The person's day history shows who revoked it, when and why. Only super admins see this; admins and managers do not. Super admins cancelling approved leave also give a reason of 5 to 500 characters, which the person sees in My requests.",
    keywords: ["revoke attendance", "void punch", "cancel attendance", "revoke correction", "regularization", "super admin", "reason", "punch again"]
  },
  {
    id: "attendance-revoke-correction-super-admin",
    category: "Timesheets",
    title: "Revoke an approved attendance correction (super admins)",
    roles: ["SUPER_ADMIN"],
    where: "Sidebar → Attendance → Team → Approvals → Approved corrections",
    when: "When an attendance correction was approved by mistake and should not stand.",
    steps: [
      "Open Sidebar → Attendance → Team. On a wide screen the Approvals rail is beside Who's in; on a phone choose the Approvals tab.",
      "Under Approved corrections, find the person and day and press Revoke correction….",
      "Write a reason of 5 to 500 characters. The Revoke correction button stays off until it is long enough.",
      "Press Revoke correction."
    ],
    notes:
      "The correction is cancelled and the punch it wrote is voided but kept on record. It stops counting against the monthly correction limit, the person is told in-app with your reason, and they can ask for a new correction for that day. The list covers corrections approved for the last 90 days. Each revoke is kept in the audit log. Only super admins see this card.",
    keywords: ["revoke correction", "undo correction", "regularization", "approved correction", "super admin", "reason"]
  },
  {
    id: "comp-off",
    category: "Timesheets",
    title: "Request comp-off for working a weekend or holiday",
    where: "Sidebar → Attendance → My attendance → Comp-off",
    when: "When you logged time on a weekend or a holiday and your workspace has comp-off switched on.",
    steps: [
      "Log the hours you worked on that day in your timesheet first: comp-off is judged on them.",
      "Open Sidebar → Attendance → My attendance. In the Comp-off card pick the day you worked, or tap the day on the calendar and press Request comp-off for this day.",
      "The card says what the day earns: half a day from 4 hours, a full day from 8 (your admin may set other thresholds), or why it does not qualify.",
      "Add a note for your approver if you like and press Request comp-off. Your approver is told.",
      "Once approved, the days are added to your Compensatory off (CO) balance; apply for leave of that type as usual. A pending request can be cancelled from the same card.",
      "You get an email, as well as the bell notice, when your request is approved or rejected. Under Balance history on My attendance the credit reads Comp-off credit, and an unused one that lapsed reads Comp-off expired."
    ],
    notes:
      "Only weekends and holidays in your own calendar count (an optional holiday only if you took it). One open request per day, up to 60 days after it. If your admin set an expiry, an unused credit lapses that many days after approval; whatever you have already taken is never taken back.",
    keywords: ["comp-off", "comp off", "compensatory off", "weekend work", "holiday work", "time in lieu", "toil", "CO"]
  },
  {
    id: "attendance-shifts",
    category: "Timesheets",
    title: "Set up shifts and rosters",
    roles: ["SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Shifts",
    when: "When some people do not work the workspace day, for example a night shift or a Sunday-to-Thursday week.",
    steps: [
      "Open Workspace Settings → Attendance & Leave and choose Shifts.",
      "Add a shift: a name, when it starts and ends, the break in minutes and its working days. A shift that ends before it starts runs past midnight.",
      "Under Who works which shift, pick the shift, then a person or a manager (their whole team), and the date it starts from. Press Assign.",
      "From that date the person's punch-in, lateness and the point a day counts as missed follow the shift. They see Your shift on My attendance."
    ],
    notes:
      "A night shift counts on the day it starts: punching in at 02:00 on a 22:00-06:00 shift belongs to the previous evening's shift, and the day is only marked missed after the shift has ended. A person's own assignment beats their team's; the newest start date wins. People without a shift keep the workspace day.",
    keywords: ["shift", "roster", "night shift", "rota", "working hours", "schedule", "lateness"]
  },
  {
    id: "attendance-corrections",
    category: "Timesheets",
    title: "Ask to correct a missed or wrong punch",
    roles: ["EMPLOYEE", "TEAM_LEAD", "MANAGER", "ADMIN", "SUPER_ADMIN"],
    where: "Attendance → My attendance → open a past day",
    when: "When you forgot to punch in or out, or the recorded time is wrong, and your workspace has turned corrections on.",
    steps: [
      "Open Attendance → My attendance and tap the day in the calendar.",
      "Press Request correction. Enter the punch-in time and, if you have it, the punch-out time.",
      "Write a short reason and press Send request. Your manager is told.",
      "Once approved, the day shows the corrected times. You can cancel a request while it is still waiting."
    ],
    notes:
      "Corrections are off unless an admin turns them on (Workspace Settings → Attendance & Leave → Corrections), with a limit on how many days back and how many a month. Only past days can be corrected. Your reason is seen only by you and the person who decides. Managers decide from the Attendance team view; an active approval delegate can decide on their behalf. The original punch is kept in the history. Deciders are emailed when a request arrives and you are emailed the decision, under the same Email channels switches as leave requests (Leave and attendance requests, Leave and attendance decisions); the reason is never in the email.",
    keywords: ["regularisation", "regularization", "correction", "missed punch", "forgot to punch", "punch out", "attendance correction", "fix attendance"]
  },
  {
    id: "attendance-work-sites",
    category: "Timesheets",
    title: "Set up work sites",
    roles: ["SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Work sites",
    when: "When you want punches to say where they happened (At Head office, Outside work sites) without anyone seeing a location.",
    steps: [
      "Open Workspace Settings → Attendance & Leave and choose Work sites.",
      "Add a site: a name, its latitude and longitude (or press Use my current location while you are there), and a radius in metres.",
      "Optionally choose what happens when someone punches in from the web outside every site: Label only, Allow and flag, or Block. This needs location turned on.",
      "Punches now show At <site> or Outside work sites, and the organisation breakdown can be grouped by Location label."
    ],
    notes:
      "Nobody, including managers, sees a coordinate: only the site label. A punch is matched to the nearest site whose circle contains it. Punches without a location, or with no sites defined, keep their usual label. Pausing a site stops new punches matching it; labels already recorded stay. The rule also covers punching in through an AI assistant (MCP), which cannot share a location: Block refuses it and Allow and flag records it flagged. Badge devices, the kiosk, the attendance API, webhooks and CSV imports are trusted integrations and are not held to the rule.",
    keywords: ["work site", "geofence", "office location", "location label", "site", "outside work sites", "radius"]
  },
  {
    id: "attendance-overtime",
    category: "Timesheets",
    title: "See and claim your overtime",
    roles: ["EMPLOYEE", "TEAM_LEAD", "MANAGER", "ADMIN", "SUPER_ADMIN"],
    where: "Attendance → My attendance → Overtime",
    when: "When your workspace counts overtime and you want to see it, or claim a week when claims need approval.",
    steps: [
      "Log your hours in your timesheet as usual: overtime is worked out from them.",
      "Open Attendance → My attendance. The Overtime card lists the last eight weeks: hours logged, hours expected, and the overtime.",
      "If your workspace asks for approval, press Claim beside a finished week. Your manager (or their active delegate) decides it from the Team view, and it counts in the Attendance badge.",
      "A claim can be cancelled while it is still waiting."
    ],
    notes:
      "Expected hours are your shift's on its working days, else the workspace day; nothing is expected on a weekend, a holiday or full-day leave, and half on a half day. A night shift counts on the day it starts. A day's overtime is what you logged above the expected day (beyond the daily threshold); a week's is the larger of its days' total and its excess over the expected week (beyond the weekly threshold), never both. Team and organisation views show only totals for groups at or above the smallest group size, never a ranking of people.",
    keywords: ["overtime", "OT", "extra hours", "claim overtime", "hours above", "payroll overtime"]
  },
  {
    id: "attendance-overtime-setup",
    category: "Timesheets",
    title: "Turn on overtime",
    roles: ["SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Overtime",
    when: "When payroll or managers need hours above the expected day and week.",
    steps: [
      "Open Workspace Settings → Attendance & Leave and choose Overtime.",
      "Switch on Count overtime and set the daily and weekly thresholds (0 counts any excess).",
      "Optionally switch on Overtime needs approval: people then claim each finished week and their approver decides.",
      "Save. The payroll export gains an overtime column: approved hours when approval is on, otherwise the computed hours. A week counts in the month its Monday falls in."
    ],
    notes:
      "Off by default and needs Attendance on. With it off, the payroll export and analytics are exactly as before.",
    keywords: ["overtime settings", "overtime threshold", "overtime approval", "payroll overtime"]
  },
  {
    id: "leave-policy-scopes",
    category: "Timesheets",
    title: "Limit leave types and holiday calendars by employment type or site",
    roles: ["SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Leave types / Working days & holidays; People → Edit",
    when: "When contractors, interns or a particular office get different leave or public holidays.",
    steps: [
      "On People, edit each person and set their Employment type and, if you use work sites, their Work site.",
      "Under Leave types, edit a type and tick who it applies to: employment types and/or work sites. Nothing ticked means everyone.",
      "Under Working days & holidays, tick the sites or employment types a calendar is for, and press Save scope.",
      "People now see, apply for and accrue only the leave types in their scope, and get their site's calendar unless they are assigned one of their own."
    ],
    notes:
      "Calendar order: a person's own calendar, then a scoped calendar that matches them (a site match first), then the default. Someone whose employment type is not set is outside a type-scoped policy. Existing balances are kept; an out-of-scope type simply stops accruing and is refused on apply.",
    keywords: ["employment type", "contractor leave", "intern leave", "part time", "location", "site holidays", "leave policy", "scope", "eligibility"]
  },
  {
    id: "leave-gender-eligibility",
    category: "Timesheets",
    title: "Give maternity leave to women and paternity leave to men",
    roles: ["SUPER_ADMIN", "ADMIN"],
    where: "People → Edit (Gender); Workspace Settings → Attendance & Leave → Leave types",
    when: "When a leave type applies to one gender only, such as maternity or paternity leave.",
    steps: [
      "On People, edit each person and set their Gender. You can also fill the Gender column in the user import (FEMALE, MALE or OTHER; F and M work too).",
      "Under Leave types, edit Maternity leave and choose Women only under Who can take it. Edit Paternity leave and choose Men only. Tick Granted per event on both so they never show as lapsing in the leave liability.",
      "Each person now sees, applies for and accrues only the types for their gender. Everyone else is refused with \"That leave type does not apply to you.\""
    ],
    notes:
      "Someone whose gender is not recorded cannot take a gender-restricted type, so record gender before you restrict a type. Gender is visible only to people who can manage users; it is never shown on team views. Leave already taken stays in the history.",
    keywords: ["maternity", "paternity", "gender", "female", "male", "women", "men", "parental leave", "eligibility", "who can take leave"]
  },
  {
    id: "leave-sandwich-rule",
    category: "Timesheets",
    title: "Count weekends and holidays inside a leave (sandwich rule)",
    roles: ["SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Leave types → Edit",
    when: "When your leave policy counts the weekend or holiday sandwiched between leave days.",
    steps: [
      "Open Leave types, edit the type and switch on Sandwich rule. Save.",
      "From then on a request of that type counts every weekend and holiday fully between its leave days: Friday to Monday costs 4 days, not 2.",
      "The Apply screen says how many enclosed days it counted."
    ],
    notes:
      "Off by default. Days at the start or end of a request are never counted (Saturday to Monday costs 1). A half day at either end still encloses the gap. Requests made before you switched it on keep their days; cancelling one gives back exactly what it took.",
    keywords: ["sandwich", "sandwich leave", "weekend in leave", "holiday in leave", "intervening holidays"]
  },
  {
    id: "attendance-kiosk-setup",
    category: "Timesheets",
    title: "Set up a punch-in kiosk (QR code)",
    roles: ["SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Kiosk / QR punch",
    when: "When people should punch in at the office door by scanning a code with their own phone.",
    steps: [
      "Open Workspace Settings → Attendance & Leave and choose Kiosk / QR punch.",
      "Switch on Let people punch in by scanning a kiosk's QR code, and save.",
      "Add a kiosk: give it a name and, optionally, the work site it stands at. Copy the device token shown: it is shown only once.",
      "On the kiosk device (a tablet or a screen), open /kiosk on your workspace's address and paste the token. It shows a QR code that changes every 30 seconds, and straight after each scan.",
      "Lost a device? Revoke it. Rotate gives a new token and stops the old one at once."
    ],
    notes:
      "Off by default and needs Attendance on. A kiosk punch counts as being at the kiosk's site, so the work-site rule never blocks or flags it; it records no location. When the face check is required for punch-in, people do it on their own phone after scanning, exactly as for a web punch. Codes are signed, last about a minute and work once, for one person: a photographed or forwarded code is refused; a code from one workspace never works in another.",
    keywords: ["kiosk", "QR code", "qr punch", "scan to punch in", "front door", "tablet punch", "device token"]
  },
  {
    id: "attendance-kiosk-punch",
    category: "Timesheets",
    title: "Punch in by scanning the kiosk",
    roles: ["EMPLOYEE", "TEAM_LEAD", "MANAGER", "ADMIN", "SUPER_ADMIN"],
    where: "The kiosk screen at your office → your phone's camera",
    when: "When your office has a punch-in kiosk.",
    steps: [
      "Point your phone's camera at the QR code on the kiosk and open the link.",
      "Sign in if asked, then press Punch in. If your workspace requires a face check, it runs on your phone first.",
      "You see Punched in and the time. Scanning again the same day just says you are already in."
    ],
    notes: "Use your own phone and your own account. The code changes every 30 seconds; if it has expired, scan again.",
    keywords: ["kiosk", "scan", "QR", "punch in at office", "qr code punch"]
  },
  {
    id: "celebrations",
    category: "Timesheets",
    title: "Birthdays and work anniversaries this week",
    roles: ["EMPLOYEE", "TEAM_LEAD", "MANAGER", "ADMIN", "SUPER_ADMIN"],
    where: "Dashboard; Attendance → Team → Leave calendar; Profile → Birthday and work anniversary",
    when: "When your workspace shows birthdays and work anniversaries, and you want to add yours or stay out of it.",
    steps: [
      "A super admin switches it on under Workspace Settings → Attendance & Leave → Birthdays & anniversaries. Admins set each person's join date on People → Edit.",
      "On your Profile, add your birthday under Birthday and work anniversary and press Save birthday.",
      "To stay out of the strip, switch off Show me in Celebrations and the This week strip.",
      "The Dashboard and the Team leave calendar show a This week strip with everyone in your workspace who has a day this week."
    ],
    notes:
      "Off by default. Only the day and month are shown, never the year or an age. Anniversaries show years of service from the first year. Only you and super admins can see your birth year.",
    keywords: ["birthday", "work anniversary", "celebrations", "join date", "this week", "opt out"]
  },
  {
    id: "celebrations-page",
    category: "Timesheets",
    title: "The Celebrations page and sending wishes",
    roles: ["EMPLOYEE", "TEAM_LEAD", "MANAGER", "ADMIN", "SUPER_ADMIN"],
    where: "Sidebar → Team → Celebrations (or See all on the This week strip)",
    when: "When you want to see whose birthday or work anniversary is today, this week or in the next 30 days, read their message, or send them a wish.",
    steps: [
      "Open Celebrations under Team in the sidebar, or press See all on the Dashboard's This week strip.",
      "Today shows anyone celebrating today with their message. If nobody is, Next up says who is next and in how many days.",
      "This week shows a card per person. Press Message & send a wish to turn the card over and read the full message and the wishes.",
      "Type a wish of up to 280 characters and press Send wish. You can send one wish per celebration and delete your own with the bin button.",
      "Coming up lists the next 30 days, grouped by week. Use the All, Birthdays and Work anniversaries tabs to filter. Switch between Cards, Table and Calendar; on a busy calendar day a stack of avatars opens the full list of people, and a person there shows their job title and a Send wishes button."
    ],
    notes:
      "Everyone in the workspace sees everyone, whatever their role or team; people who opted out are not shown. Wishes are open during the week of the celebration and you cannot wish yourself. Cards show a profile card on hover. Each message is written once (by AI when it is on, labelled Written by AI, otherwise from hand-written templates) so everyone sees the same words; it never mentions an age. The person celebrating gets one notification in the bell, not an email, and can remove any wish on their own wall. Admins can delete any wish, and deletions are recorded in the audit log.",
    keywords: ["celebrations", "birthday", "work anniversary", "wishes", "wish", "coming up", "message", "next up"],
    screenshot: "celebrations.png"
  },
  {
    id: "people-search",
    category: "People & roles",
    title: "Find anyone in the company and see where they sit in the org chart",
    where: "Sidebar → My team (Org chart) → Search everyone in the company",
    when: "You need a colleague's work email, job title or manager, or want to see where they sit in the reporting lines.",
    steps: [
      "Open My team (called Org chart if you approve no one's work). Everyone signed in has the search box.",
      "Type at least 2 letters of a name, work email, job title or department. Up to 20 people are shown.",
      "Each result shows the person's photo, name, job title, department, work email and reporting line, from the top of the company down to them.",
      "Press View in org chart to open the chart at that person: their managers are expanded and their box is highlighted. Everyone signed in sees the whole company's org chart, showing only name, work email, photo, designation and role."
    ],
    notes: "Only work details are shown: never a personal email, phone number, HR record, pay or documents. Deactivated accounts, AI agents and system accounts are never listed. Searches are limited to 60 a minute per person.",
    keywords: ["people search", "find colleague", "directory", "work email", "org chart", "reporting line", "manager", "who is", "search everyone"]
  },
  {
    id: "profile-cards-and-people-csv",
    category: "People & roles",
    title: "Edit a person's profile, and import or export people as CSV",
    roles: ADMIN,
    where: "Sidebar → People (User Management) → a person's name; Export CSV and Import CSV above the table",
    when: "When you need to fill in or correct a person's details, or load or download many people at once.",
    steps: [
      "Open People and press a person's name. The profile dialog has sections for identity, work (job title, department, employee ID, manager, work site), contact (phone, GitHub username) and dates (join date; date of birth for super admins).",
      "Change what you need and press Save. The table and the person's other screens update as soon as the dialog closes. Inviting someone uses the same dialog.",
      "While People (HR) is on, the birthday is shown read-only here because it is part of the person's HR profile: press Open their HR profile and change it through an HR request.",
      "To download everyone, press Export CSV. The file carries every field above, so you can edit it and upload it again.",
      "To load people, press Import CSV and choose a file. Headers are matched loosely (Designation or Job title, Employee ID, DOB); a column the import does not know is ignored. Every row is checked on its own: one bad date does not block the other rows, and the result lists what was skipped and why."
    ],
    notes:
      "Department is a new field; the Team page can filter and group by it. Only a super admin can export or import a date of birth: for anyone else the column is left out and a value in an uploaded file is dropped with a warning on that row. A workspace-wide profile card (photo, name, job title, department) now appears on Celebrations and the Team map.",
    keywords: ["profile", "user management", "import users", "export users", "csv", "department", "employee id", "phone", "github", "bulk users", "job title", "profile card"]
  },
  {
    id: "attendance-team-filters",
    category: "People & roles",
    title: "Filter, sort and group the Team page",
    roles: APPROVERS,
    where: "Sidebar → Attendance → Team",
    when: "When the team is large and you want one department, manager or site, or want to find someone fast.",
    steps: [
      "Open Sidebar → Attendance → Team. Above the views is the filter bar: search by name, and pick one or more Departments, Managers and Locations (work sites).",
      "Sort by name, department, manager or site, and choose Group by to get a headed section for each.",
      "Large teams are paged; use the page controls under the list.",
      "The same filters apply to Who's in (cards, table and map), the Team calendar and Insights, so the figures always describe the people you are looking at.",
      "Export CSV honours the filters too."
    ],
    notes:
      "You only ever see the people you could already see: managers their direct reports, admins everyone. Insights for a filtered group smaller than the workspace minimum are hidden, so a filter cannot be used to single someone out.",
    keywords: ["filter", "team filter", "department", "group by", "sort", "location", "site", "manager filter", "paging", "large team"]
  },
  {
    id: "attendance-punch-map",
    category: "People & roles",
    title: "See where people punched in on the map",
    roles: APPROVERS,
    where: "Sidebar → Attendance → Team → Who's in → Map",
    when: "When you want to see whether punches came from the office or somewhere else.",
    steps: [
      "Open Sidebar → Attendance → Team and switch Who's in from Cards or Table to Map.",
      "Each work site is drawn as a circle of its allowed radius. Each person is a pin coloured inside, near or outside the site.",
      "Press a name in the side list to fly to its pin; press a pin for the person, job title, status and distance.",
      "Super admins can switch on a real street map under Workspace Settings → Attendance & Leave → Work sites → Show punch locations on a street map. It loads map images from OpenStreetMap (or the Tile URL you set)."
    ],
    notes:
      "By default the map is an offline drawing and the browser makes no outside request. Managers, leads and admins see status and one coarse distance from the site, never a coordinate. Only a super admin sees the real coordinates and the street map. Self-hosting: if your web server sets a Content-Security-Policy, add the tile host with the CSP_IMG_SRC setting (docs/DEPLOYMENT.md).",
    keywords: ["map", "punch location", "street map", "openstreetmap", "geofence", "radius", "where did they punch", "csp_img_src", "tiles"],
    screenshot: "attendance-map.png"
  },
  {
    id: "attendance-guards",
    category: "Timesheets",
    title: "Punch and leave warnings, and cancelling leave that starts today",
    where: "Punch-in prompt; Attendance → Leave → Apply; Attendance → Team → Insights",
    when: "When the app warns you about a punch on a leave day, a leave request over days you worked, or an unexplained day.",
    steps: [
      "Applying for leave over a day you already punched in shows a warning with the time you punched, so you can fix the dates before sending. Your approver sees a note too.",
      "Punching in on a day of approved leave asks what you want to do. If the leave starts today you can Cancel my leave there: give a reason of 5 to 500 characters and the days go back to your balance.",
      "The next working day after a day with no punch, no leave and no reason, you get a nudge to explain it. Managers see the list under Team → Insights, with a period of 7, 14, 30 or 90 days.",
      "Leaving early on a short day offers to make it a half day."
    ],
    notes:
      "You can cancel your own leave only when it starts today. Leave that started earlier can still only be cancelled by an admin, with a reason. Each guard is a setting under Workspace Settings → Attendance & Leave → Reminders; the unexplained-day nudge and the weekly unexplained-days digest for managers are on by default, the rest follow the module. Every cancel is audit-logged.",
    keywords: ["guard", "warning", "leave today", "cancel my leave", "punch on leave", "unexplained day", "nudge", "half day", "short day", "self cancel"]
  },
  {
    id: "attendance-team-insights",
    category: "Dashboards & reports",
    title: "Read Team Insights and the weekly summary",
    roles: APPROVERS,
    where: "Sidebar → Attendance → Team → Insights",
    when: "When you want a quick read on how the team is doing and who needs a conversation.",
    steps: [
      "Open Sidebar → Attendance → Team → Insights and choose the period.",
      "The top row shows the key figures. Needs attention lists people to look at; press Details to open the person.",
      "Read the trend chart, the breakdown by department, manager or site, and the patterns card. More detail holds the full tables.",
      "When Weekly team summary for managers is on, a summary of last week sits at the top, labelled as AI-written. Press Regenerate to refresh it."
    ],
    notes:
      "Absent figures for people on a shift now follow their shift and approved corrections, so they can differ from older reports. Groups smaller than the workspace minimum are hidden. The summary uses counts only and never sends names or absence scores to the AI model; it follows your AI budget and capability settings.",
    keywords: ["insights", "needs attention", "weekly summary", "ai summary", "trend", "unexplained", "absent", "team analytics", "regenerate"]
  },
  {
    id: "attendance-punch-out",
    category: "Timesheets",
    title: "Punch-out reminders and automatic punch-out",
    roles: SA,
    where: "Workspace Settings → Attendance & Leave → Punch-out",
    when: "When people forget to punch out and their hours come out wrong.",
    steps: [
      "Open Workspace Settings → Attendance & Leave → Punch-out.",
      "Switch on Remind people who are still punched in after their shift and set Minutes after the shift end. They get a bell notice, and an email if Punch-out reminder is on under Email channels.",
      "Switch on Close forgotten punch-outs automatically and set its Minutes after the shift end. The punch is closed at the shift end and flagged Auto-closed.",
      "A person can ask for a correction from the flagged day the next day, through the normal Corrections flow."
    ],
    notes:
      "Both switches are off by default. Auto-closed days show a badge in My attendance, Who's in and the person dialog so nobody mistakes them for a real punch-out. The sweep runs every ten minutes.",
    keywords: ["punch out", "forgot to punch out", "auto close", "auto punch out", "reminder", "auto-closed", "still punched in"]
  },
  {
    id: "attendance-work-hours",
    category: "Timesheets",
    title: "Worked hours, overtime and short days",
    roles: SA,
    where: "Workspace Settings → Attendance & Leave → Overtime and Shifts",
    when: "When you want hours worked from punches, with overtime and short days called out.",
    steps: [
      "Open Workspace Settings → Attendance & Leave → Overtime and switch on Show worked hours from punches.",
      "Set Overtime after (minutes over the expected day) and Short day after (minutes under the expected day). Tick Count work on a day off as overtime if you want it.",
      "Under Shifts, each shift has a Grace (min) before it counts as late. Edit a shift with its row, and give an assignment an Until date to end it.",
      "People see the figures in My attendance; managers see them in Who's in, the person dialog, Insights and the CSV."
    ],
    notes:
      "Off by default. One working-window rule now serves lateness, overtime and short days alike, so a person on a shift is judged against their shift everywhere. Weeks start on Monday.",
    keywords: ["worked hours", "overtime", "short day", "shift", "grace", "late", "working window", "hours from punches"]
  },
  {
    id: "attendance-late-marks",
    category: "Timesheets",
    title: "Late marks: propose and confirm a leave deduction",
    roles: SA,
    where: "Workspace Settings → Attendance & Leave → Late marks; Attendance → Team → Approvals",
    when: "When repeated late punch-ins should cost a part of a leave day, decided by a person and not automatically.",
    steps: [
      "Open Workspace Settings → Attendance & Leave → Late marks and switch on Propose a leave deduction for repeated late punch-ins.",
      "Set Late punch-ins per proposal (in one calendar month), Days proposed each time, Repeat within the month and Deduct from (a leave type).",
      "When someone reaches the number, a proposal appears in the Late marks card under Team → Approvals. A super admin presses Confirm, Waive or Keep as is, and can Reverse a confirmed one.",
      "A confirmed deduction is written to the leave ledger and the person is told."
    ],
    notes:
      "Off by default and never automatic: nothing touches a balance until a super admin confirms. Only super admins decide. People get an email when one more late punch-in would trigger a proposal (Email channels → One late punch-in from a deduction).",
    keywords: ["late mark", "late marks", "deduction", "half day", "late punch", "confirm", "waive", "reverse", "propose"]
  },
  {
    id: "payroll-ready-export",
    category: "Dashboards & reports",
    title: "Payroll-ready summary, daily register and month lock",
    roles: ADMIN,
    where: "Sidebar → Attendance → Organisation → Payroll export; Workspace Settings → Attendance & Leave → Payroll",
    when: "At month end, when you want the figures payroll needs and want the month to stay as exported.",
    steps: [
      "Open Sidebar → Attendance → Organisation → Payroll export and pick the month.",
      "Download the Summary (one row per person with totals and notes) or the Daily register (one row per person per day). The card shows whether the totals reconcile.",
      "Tick Count absent days as unpaid in the payroll export under Workspace Settings → Attendance & Leave → Payroll if you want absence treated as loss of pay.",
      "To freeze a finished month, switch on Lock payroll months, then press Lock on the card. Unlock needs a reason of 5 to 500 characters and the old snapshot is kept."
    ],
    notes:
      "While a month is locked, its export answers from the saved snapshot and changes to that month (leave, corrections, comp-off, overtime claims, timesheet edits, approvals and rejections, missed-day reasons) are refused with Payroll month locked. A half day of leave with a punch now counts 0.5 present. Lock and unlock are audit-logged and emailed to the admins who run payroll.",
    keywords: ["payroll", "register", "month lock", "lock month", "unlock", "summary", "daily register", "loss of pay", "snapshot", "locked month"]
  },
  {
    id: "attendance-absence-score",
    category: "Dashboards & reports",
    title: "Absence score (Bradford factor) and absence patterns",
    roles: APPROVERS,
    where: "Sidebar → Attendance → Team → Insights; settings under Attendance & Leave → Absence insights",
    when: "When you want to spot repeated short absences or a habit of absences next to weekends and holidays.",
    steps: [
      "A super admin switches on Absence score (Bradford factor) under Workspace Settings → Attendance & Leave → Absence insights, and sets the three band names and thresholds (review, concern, serious).",
      "Choose whether Count unapproved absences and Let people see their own score.",
      "Switch on Absence pattern around weekends and holidays and set Look back (days), the share of absences (%) and the minimum number of such days.",
      "Managers and admins read scores and pattern flags under Team → Insights; both also feed Needs attention. Mark a leave type Counts toward absence score under Leave types."
    ],
    notes:
      "Off by default. The score is over a rolling 52 weeks. Managers see their direct reports, admins everyone; peers never see it, and a person sees their own only when you allow it. It is never sent to AI. The manager and admins get an email when someone newly crosses a band (once per band per 52 weeks).",
    keywords: ["bradford", "bradford factor", "absence score", "absence pattern", "monday friday", "short absences", "absenteeism"]
  },
  {
    id: "leave-coverage-warning",
    category: "Timesheets",
    title: "Coverage warning when too many people are off",
    roles: APPROVERS,
    where: "Attendance → Leave (when you open a request); Attendance → Team → Leave calendar",
    when: "When approving leave and you want to know whether the team will be short that day.",
    steps: [
      "A super admin switches on Coverage warning for leave requests under Workspace Settings → Attendance & Leave → Absence insights.",
      "Choose Group people by, then Warn above a share of the group and/or Warn above a number of people, and the Smallest group to warn about.",
      "When you decide a request, a line says how many in the group are already off on those days. The Team calendar marks days over the threshold."
    ],
    notes:
      "A warning only: it never blocks an approval. It shows counts, not who else is off. Off by default.",
    keywords: ["coverage", "too many off", "team short", "leave overlap", "capacity", "warning", "approve leave"]
  },
  {
    id: "leave-liability",
    category: "Dashboards & reports",
    title: "Leave liability, carry-forward and lapse forecast",
    roles: APPROVERS,
    where: "Sidebar → Attendance → Team → Insights (managers and admins); My attendance (your own forecast)",
    when: "When you need the value of unused leave, or want to avoid people losing days at the year end.",
    steps: [
      "A super admin switches on Leave liability and lapse forecast under Workspace Settings → Attendance & Leave → Leave settings, and sets the First reminder (and optionally a second) in days before the year end.",
      "Everyone sees their own forecast on their leave balance: by the year end, how many days carry forward and how many lapse.",
      "Managers see the leave liability section on Team → Insights for their direct reports; admins see everyone and can export CSV. Pick an As of date to look back or ahead.",
      "People get an email at each reminder when days would lapse; managers get one digest for their team and admins one summary of totals."
    ],
    notes:
      "Types marked Granted per event (maternity, paternity, bereavement) are left out: they are not a yearly allowance, so they never lapse, count as liability or trigger a reminder. Read-only: nothing here changes a balance. Leave accrual now counts from a person's join date (or account creation date when there is none), for leave years with nothing posted yet; existing balances are not changed. Off by default.",
    keywords: ["liability", "lapse", "carry forward", "forecast", "year end", "unused leave", "expire", "accrual", "join date"]
  },
  {
    id: "attendance-alerts-anomaly",
    category: "Workspace settings",
    title: "Attendance alert emails and anomaly alerts",
    roles: SA,
    where: "Workspace Settings → Email channels; Attendance & Leave → Absence insights",
    when: "When you want attendance alerts by email as well as in the bell, or want to be told about sudden changes.",
    steps: [
      "Open Workspace Settings → Email channels and find the attendance rows: Punch-out reminder, Punch-out closed automatically, Unexplained-day nudge, Weekly unexplained-days digest, the three late-mark rows, the two payroll rows, Absence score crossed a band, the three leave-lapse rows, Weekly team attendance summary and Attendance anomaly.",
      "Each row has its own role gating, as for other emails. Switch a row off to stop that email; the in-app notification stays.",
      "Switch on Anomaly alerts under Absence insights and set Distance from the usual place (km) and Punch-in time change (minutes). The person's manager and the admins are told when a punch is far from the usual place or the usual time changes sharply."
    ],
    notes:
      "The email toggles are on by default, but each only sends once its own feature is switched on, which stay off. The weekly unexplained-days digest was already on and now also goes to managers by email on Monday. These emails do not copy the super admin.",
    keywords: ["email", "alert", "notification", "anomaly", "digest", "attendance email", "weekly digest", "toggle"]
  },
  {
    id: "email-templates",
    category: "Workspace settings",
    title: "Email templates: find, edit and test an email",
    roles: SA,
    where: "Configuration → Email templates → Templates",
    when: "When you want to change the wording of an email the workspace sends, or check what a template says before it goes out.",
    steps: [
      "Templates are grouped by area: Account & access, Billing, Timesheets & approvals, Attendance, Leave & HR, Tickets, Face verification, Digests & reports, and Workflows & changes. Click a group's heading to fold it away.",
      "Type in the search box to find a template by its name, description, variable or area. The list narrows as you type and the matching words are highlighted. Press / to jump to the search box and Esc to clear it.",
      "Click an area chip to show only that area. The number on each chip is how many templates it holds.",
      "Use the status filter to show only Customized, Using defaults, Disabled, Has sends, Never sent or Has failures templates. Use the sort menu to list by name, most sends or most failures instead of by area.",
      "Each card shows whether the template is customized, how many emails it has sent, how many failed, and the change since yesterday.",
      "Click a card to open the editor. Change the subject and body, check the preview, then save. Revert to defaults goes back to the shipped version.",
      "Once the template is saved, Send test mails it to your own address, or to the address you type above the button."
    ],
    notes:
      "Variables in {{double_braces}} are filled in when the email is sent, and test sends use sample values. Test sends go only to the address you give, are counted as tests and never as real deliveries. Send all templates as test (top right) mails every template to the one address you enter.",
    screenshot: "email-templates.png",
    keywords: ["email templates", "email", "template", "search", "filter", "category", "area", "customize", "edit email", "test email", "revert"]
  },
  {
    id: "email-analytics",
    category: "Workspace settings",
    title: "Email analytics: volume, failures and a day hour by hour",
    roles: SA,
    where: "Configuration → Email templates → Analytics",
    when: "When you want to know how many emails went out, which ones failed, or what was sent on a particular day.",
    steps: [
      "The cards at the top show emails logged, delivered, failed and sent today.",
      "Send volume & outcome charts every send by month, week or day. On Daily, click a day to open it hour by hour.",
      "In the day view, the chart shows sends per hour and the table lists each template with its sends, failures and a 24-hour strip. Click an hour on the chart or the strip to see only that hour. Use the arrows to move to the previous or next day.",
      "On Monthly or Weekly, click a bar to filter the per-template breakdown to that month or week.",
      "Delivery outcome shows the share delivered, in flight and failed. Today vs. yesterday compares each outcome, with today so far on the top bar and yesterday on the bottom bar.",
      "In the per-template breakdown, choose dates in the date picker to count only that period. Use the search, area, status and sort controls to narrow the table, and All time to clear the dates.",
      "Below that, failure reasons are grouped with the people affected, and delivery is broken down by recipient domain."
    ],
    notes:
      "The Today column in the breakdown is always today, whatever dates you choose. Rows marked shared are one log entry that covers two templates, so don't add those two rows together.",
    screenshot: "email-analytics-hourly.png",
    keywords: ["email analytics", "email", "delivery", "failed email", "bounce", "hourly", "per hour", "date range", "breakdown", "volume", "today vs yesterday"]
  },
  {
    id: "approval-cover",
    category: "Timesheets",
    title: "Let someone cover your leave approvals",
    roles: ["MANAGER", "TEAM_LEAD", "ADMIN", "SUPER_ADMIN"],
    where: "Sidebar → Attendance → Team → Approvals → Approval cover",
    when: "Before you go on leave, so requests from your team do not wait for you.",
    steps: [
      "Open Sidebar → Attendance → Team. Approval cover sits under the approvals inbox (on a phone, choose Approvals first).",
      "Choose who covers: a manager, team lead or admin. Admins can also pick whose approvals are covered.",
      "Set the From and To dates and press Set cover.",
      "While the dates cover today, that person sees the leave and comp-off requests waiting on you, gets the notifications and decides them on your behalf. You can still decide them too.",
      "Back early? Press End beside the cover."
    ],
    notes:
      "The audit log records every such decision as made on your behalf. Cover is one step only: if your cover is away too and hands their own approvals on, yours are not passed along. Nobody decides their own request, and you cannot hand approvals to yourself or set up a loop.",
    keywords: ["delegate", "delegation", "approval cover", "out of office", "away", "on behalf of", "covering manager"]
  },
  {
    id: "calendar-sync",
    category: "Timesheets",
    title: "See your leave and holidays in your own calendar",
    where: "Sidebar → Profile → Calendar sync",
    when: "When you want approved leave and holidays to show in Google, Outlook or Apple Calendar.",
    steps: [
      "Open your Profile and find Calendar sync (shown while Attendance or Leave is on).",
      "Press Create link and copy the URL straight away: it is shown only once.",
      "In your calendar app add a calendar From URL (Google: Other calendars → From URL; Outlook: Add calendar → Subscribe from web) and paste it.",
      "Managers, team leads and admins also get a team link with the approved leave of the people they can see, by name and leave type.",
      "Lost the link or shared it by mistake? Press Rotate link (the old one stops working) or Turn off."
    ],
    notes:
      "Anyone who has the link can read that calendar, so treat it like a password. It never contains a leave reason, note or document. Calendar apps refresh subscribed calendars on their own schedule, often every few hours.",
    keywords: ["ical", "ics", "calendar feed", "google calendar", "outlook", "apple calendar", "subscribe", "sync"]
  },
  {
    id: "payroll-export",
    category: "Dashboards & reports",
    title: "Export the monthly payroll report",
    roles: ADMIN,
    where: "Sidebar → Attendance → Organisation → Payroll export",
    when: "At month end, to hand attendance and leave to payroll.",
    steps: [
      "Open Sidebar → Attendance → Organisation and scroll to More detail → Payroll export.",
      "Pick the month (last month is preselected). The card previews the number of people, paid and unpaid leave days and logged hours.",
      "Press Download CSV. Each row is one person: working days, holidays, present, absent, leave days by type, paid leave, unpaid leave (LOP), comp-off taken and earned, and logged hours."
    ],
    notes:
      "A month whose leave year has ended or been closed by the year-end rollover is marked closed: treat that export as final. Integrations can fetch the same report from the public API (GET /attendance/payroll, with the attendance:read grant). Reference: docs/API.md. For the summary, the daily register and locking a month, see Payroll-ready summary, daily register and month lock.",
    keywords: ["payroll", "export", "csv", "lop", "loss of pay", "unpaid leave", "month end", "working days", "present", "absent"],
    screenshot: "payroll-export.png"
  },
  {
    id: "optional-holidays",
    category: "Timesheets",
    title: "Take an optional holiday",
    where: "Sidebar → Attendance → Leave → Holidays",
    when: "When your calendar has optional holidays (festivals you choose from) and you want one off.",
    steps: [
      "Open Sidebar → Attendance → Leave → Holidays and use the List view.",
      "The line above the list shows how many optional holidays you have taken this year and the limit, if there is one.",
      "Press Take this day on an optional holiday. It becomes a day off for you: your expected hours drop and no missed-day reason is asked.",
      "Changed your mind? Press Taken · Drop before the day."
    ],
    notes:
      "Since 7.0.0 an optional holiday counts only for people who opted in; everyone else works it as a normal day. When a choice is disabled the reason is shown beside it: the day has passed, or you have taken all the optional holidays your calendar allows this year.",
    keywords: ["optional holiday", "restricted holiday", "floating holiday", "opt in", "festival", "holiday limit"]
  },
  {
    id: "leave-setup",
    category: "Workspace settings",
    title: "Set up leave types, balances and holiday calendars",
    roles: ADMIN,
    where: "Workspace Settings → Attendance & Leave",
    when: "Before you switch leave on for the workspace.",
    steps: [
      "Confirm the plan includes leave management (Enterprise by default; a platform administrator can grant it per workspace).",
      "Add leave types such as PL, CL and SL, each with its yearly allowance, accrual (monthly or all at once), carry-forward, whether half days are allowed and when a document is required.",
      "Add holiday calendars and their holidays; assign a calendar to people who follow a different one.",
      "Mark a holiday Optional if people choose it, and set \"Optional holidays per person per year\" on the calendar (empty = no limit). An optional holiday is a day off only for the people who opt in on their Holidays screen.",
      "Choose who approves when there is no manager (any admin, or super admins only).",
      "If an HRMS sends leave in on the signed webhook, choose whether its approvals are trusted (recorded as approved) or re-approved here (queued for your approvers).",
      "Switch leave on. Balances start from the allowance and follow a ledger you can read.",
      "Optional: to offer comp-off, enable the Compensatory off (CO) leave type, then under Leave settings switch on Comp-off and set the hours for half and full days and an expiry if you want one."
    ],
    notes:
      "API keys can be granted leave:read and leave:write. Reference: docs/API.md.",
    keywords: ["leave types", "accrual", "carry forward", "balance", "ledger", "holiday calendar", "hrms", "leave settings", "PL", "CL", "SL"]
  },
  {
    id: "approve-timesheets",
    category: "Timesheets",
    title: "Approving or rejecting timesheets",
    roles: APPROVERS,
    where: "Sidebar → Approvals",
    when: "The queue opens on what is waiting for your decision.",
    steps: [
      "Open Approvals — it lists the entries you can decide, a page at a time, with the total awaiting you at the top. Your own entries are not listed, and nor are those of anyone above you in your reporting line: nobody approves their own hours or their manager's, admins included. Two exceptions keep everyone's hours decidable: someone with no manager can be decided by any other approver, and in a workspace with only one approver, that person decides their own (the audit log says so).",
      "Open an entry for the full detail: task text, attachments, the day's other entries.",
      "Approve, or reject with a note the person can act on. A bulk rejection emails every submitter, one by one. If someone else decided the entry a moment before you, you're told it was already decided.",
      "Approved by mistake? Open the entry and Reopen it with a reason — it returns to the queue and its author is told.",
      "Export one entry's full detail when you need it outside the app."
    ],
    notes: "Approval snapshots the billing rate — a rate change next quarter cannot rewrite what was approved today. Identity-verified approvals feed the attestation PDF.",
    keywords: ["approve", "reject", "approvals", "queue", "manager", "review", "pending", "timesheet", "timesheets"]
  },

  /* ── Tickets ─────────────────────────────────────────────────────────────────────────────── */
  {
    id: "raise-ticket",
    category: "Tickets",
    title: "Raising a ticket",
    where: "Sidebar → Tickets → New ticket",
    when: "Bugs, tasks and requests — anything that should be tracked, assigned and closed.",
    steps: [
      "Choose the project, a type and a priority; add a clear title and description (Refine with AI is available on both).",
      "If AI triage is enabled, a suggested priority/assignee appears — it is a suggestion you accept or ignore.",
      "Duplicate detection warns when an existing ticket looks like the same issue — check it before filing a twin.",
      "Attach screenshots or files (scanned first when scanning is on) and create."
    ],
    notes: "Tickets can also arrive without this form: email intake, Slack/Teams/Google Chat/Telegram, and public request forms all land as routed tickets when configured. An email reply to the confirmation (or with the ticket key like [WEB-12] in its subject) is added to that ticket as a comment instead of opening a new one, and automatic replies and bulk mail are ignored. A ticket that needs review can be triaged by the managers and team leads of its project; Mark reviewed (AI Activity Log), assigning it or moving it clears the flag. The CHANGE type isn't offered here — raise a change from Change Management.",
    screenshot: "tickets.png",
    keywords: ["ticket", "raise", "create", "bug", "task", "issue", "priority", "duplicate", "triage"]
  },
  {
    id: "tickets-workspace",
    category: "Tickets",
    title: "The tickets workspace: views, groups and the two-column ticket",
    where: "Tickets in the sidebar. The Views Bar (List · Board · Timeline · Calendar) sits under the page title; Group by and Columns are on the list.",
    when: "Whenever you read or shape a backlog — by status, by project, by sprint — and want the list to do the sorting for you.",
    steps: [
      "Switch views from the Views Bar under the title: List, Board, and — with planning on — Timeline and Calendar. Save view keeps the filters, grouping and columns you chose.",
      "Group by Status, Priority, Type, Project, Assignee or Sprint. Each group has a heading (status and priority groups carry their colour dot; project groups their mark) and an Add ticket row at the bottom that opens the dialog pre-filled to land in that group. Filters pre-fill the header's New ticket the same way.",
      "Change a status from the list: the status pill on a row (or phone card) is a menu of the other statuses. The server decides what is legal; a refusal shows its reason. A change's own ticket moves only from its change. Reopening a ticket restarts its SLA clock from now, and so does changing its priority.",
      "On a phone the list is cards rather than a table, twenty at a time — Show more at the bottom adds another twenty and tells you how many are left.",
      "Tick Columns to show or hide columns, including one per custom field and Sprint; a saved view remembers the set.",
      "Open a ticket: drag its sheet wider than 960px or press Maximize, and the fields sit beside Comments and Activity in two columns. Hide activity keeps the details in focus; the choice is remembered in this browser.",
      "In the Calendar view choose Month or Week. If you can plan, drag a chip onto another day: a scheduled item keeps its length, an unscheduled one becomes scheduled on that day.",
      "In a comment, type @ and pick a project member to mention them: they get an inbox item that opens the ticket. Only people on the project are offered.",
      "To make a comment an action item, pick a member under Assign to before posting. They get an inbox item and see it under Comments assigned to you on My work; anyone who can see the ticket can tick Resolve, and the person who assigned it hears.",
      "On the Linked tab, Related documents lets you attach a requirements document from the Studio; the document's page lists its related tickets, where you can also add one by key.",
      "Tickets you accept from a requirements document are related to it automatically — you only relate one by hand when it was not created that way.",
      "In the Requirements Studio, search by title or use Show (All, Created by me, Archived), the type filter and the sort; your Show, type and sort choices are remembered in this browser."
    ],
    notes:
      "Every project has a colour mark — chosen under Administration → Projects (Edit project), or derived from its id until someone chooses. Keyboard: arrows move between views, Enter toggles a group, a row opens on Enter, and the shortcuts dialog (press ?) lists the rest.",
    keywords: ["tickets", "views", "views bar", "board", "list", "group by", "grouping", "columns", "status", "calendar", "week", "drag", "two-column", "sheet", "add ticket", "project colour", "project color"]
  },
  {
    id: "work-ticket",
    category: "Tickets",
    title: "Working a ticket: statuses, comments, GitHub",
    where: "Tickets → open any ticket",
    when: "The ticket panel is the working surface — status, conversation and code in one place.",
    steps: [
      "Move status with Transition: OPEN → IN PROGRESS → IN REVIEW → RESOLVED → CLOSED. Reopening a closed ticket needs an admin or manager.",
      "Comment to keep the discussion on the record; watch a ticket to be notified of every change.",
      "Use the checklist for sub-steps, and link related tickets so the relationship survives.",
      "On the Dev tab, pick the GitHub repo/branch/PR — or create a branch named for the ticket — when your admin has connected GitHub."
    ],
    keywords: ["ticket", "status", "transition", "comment", "watcher", "checklist", "github", "branch", "pr", "reopen", "resolve", "close"]
  },
  {
    id: "verification-badges",
    category: "Tickets",
    title: "What the verification badge on a security finding means",
    where: "Tickets → open a ticket carrying findings → the Security tab",
    when: "You resolved a ticket with security findings on it and want to know whether the fix has actually been confirmed.",
    steps: [
      "Open the ticket and go to its Security tab. Each finding shows a badge for what a scanner has observed, which is separate from the status you set.",
      "“Awaiting proof” — you marked it fixed and no qualifying scan has run yet. It still counts as open until one does.",
      "“Verified fixed” — a later scan by the same tool, on the same repository and branch, no longer reports it. The box names the scan and the commit that proved it.",
      "“Reopened by scan” — that scan still reports it, so the fix did not hold. If auto-reopen is on for your workspace the ticket was reopened and the SLA clock restarted.",
      "“Unverified” — nothing has run in the grace window. Nothing has been proven either way, and no ticket was reopened because of it: this usually means the scan job itself stopped running."
    ],
    notes:
      "The footer under each finding shows when it was first seen, how many scans have reported it and the run it came from. A repeat scan raises that count rather than adding another copy of the same finding.",
    keywords: ["verified", "verification", "awaiting proof", "unverified", "reopened", "badge", "finding", "security", "fix", "proof", "scan"]
  },
  {
    id: "reopen-digest",
    category: "Tickets",
    title: "The “a fix did not hold” email, and why you got it",
    where: "Your inbox, and the ticket it links to under Tickets",
    when: "A scan found a security finding still present after the ticket claiming to fix it was resolved or closed.",
    steps: [
      "The mail names which scan, which commit, which findings survived and how long they have been open — enough to act without opening anything first.",
      "Follow the link to the ticket. If auto-reopen is on it is already back in progress with the SLA clock restarted; if it is off it is exactly where it was and somebody has to move it by hand.",
      "The ticket also carries a system comment with the same evidence, so the record survives the email.",
      "Not sure why you were included? It goes to whoever closed the ticket, its current assignee and everyone who logged time against it, copying the closer's manager and the routed module's owner."
    ],
    notes:
      "It is called “A fix did not hold” in Workspace settings → Email channels, where a super admin can mute it like any other message under the same category-by-role grid. Muting the mail does not switch off the verification itself, and the in-app bell still fires.",
    keywords: ["reopen", "reopened", "digest", "email", "regression", "fix", "did not hold", "security", "scan", "sla"]
  },

  /* ── Change management ───────────────────────────────────────────────────────────────────── */
  {
    id: "raise-change",
    category: "Change management",
    title: "Raising a change request",
    where: "Sidebar → Change Management → New change",
    when: "Any production-affecting work that needs assessment, approval and a scheduled window.",
    steps: [
      "Pick the type: Standard (routine, low-risk — still approved like any change), Normal, Emergency (urgent — the same approver, so say why it can't wait), or Major (Normal escalated — forces a backout plan and a post-implementation review).",
      "Fill the risk assessment COMPLETELY — every parameter. A half-filled form under-reports risk, so submission requires all of it.",
      "The score bands the change (Low/Medium/High); the band decides whether a backout plan is mandatory.",
      "Write the implementation, test and communication plans — Draft with AI can propose text you accept per section.",
      "Schedule it against the calendar; blackout windows are shown so you can dodge them. Scheduling or starting it inside a blackout or an overlapping window needs a written override reason. Then submit for approval.",
      "Once submitted, the plans, risk answers, window and type are locked — what the approver decides on can't move underneath them. To change them, Withdraw to draft (the round is recorded as withdrawn) and submit again. Moving the window or environment clears an old override reason — write a new one if it still collides."
    ],
    notes: "A change IS a ticket underneath — comments, attachments, watchers and audit come with it. Keys look like HICS-TS-20260819-0001.",
    screenshot: "changes.png",
    keywords: ["change", "raise", "cab", "risk", "assessment", "backout", "emergency", "standard", "major", "schedule", "blackout"]
  },
  {
    id: "approve-change",
    category: "Change management",
    title: "Approving a change",
    roles: APPROVERS,
    where: "Change Management → the change → Approvals",
    when: "Approval is the requester's manager, or a super admin. Nobody is asked to approve their own change — except that a super admin may approve any change, including one they raised.",
    steps: [
      "Open the change and review the risk band, the plans and the schedule.",
      "Approve, or reject with the objection written down — a rejection opens a NEW round rather than overwriting, so the objection survives the rework.",
      "Approving re-checks that the change still has everything submission requires; if not, reject it so the requester can complete it.",
      "After approval the runbook stays workable by the requester, the implementer and change managers: recording that step 4 failed is work that happens during implementation.",
      "A change manager can still edit an approved or scheduled change, but changing its plans, risk, window or type sends it back for approval as a new round."
    ],
    notes: "A change cannot move to Implementing while a predecessor is open — the refusal names the blocker.",
    keywords: ["change", "approve", "reject", "approval", "cab", "review", "implementing"]
  },

  /* ── Dashboards & reports ────────────────────────────────────────────────────────────────── */
  {
    id: "home-dashboard",
    category: "Dashboards & reports",
    title: "Reading your home dashboard",
    where: "Sidebar → Home",
    when: "Everyone opens to what's theirs: an engineer sees today's timeline and unlogged time, a manager sees the queue and SLA timers.",
    steps: [
      "The date filter at the top drives EVERY card — change it once and hours, tickets and comparisons all follow.",
      "Comparisons are like for like — “vs the same days last week” (or the same days some whole weeks earlier) — and the label says so. A figure that describes right now, such as pending approvals, has no comparison. A rise from nothing reads “new”.",
      "Your personal cards are only your own hours, counting submitted and approved time (drafts and rejected hours are not logged hours). The target meter counts the working days so far. “Project hours” is hours per project — not utilisation. Numbers use the Indian format, and a card that couldn't load shows a dash and Retry rather than zero.",
      "The day timeline shows one lane per person you are entitled to see; the setup checklist retires itself as you finish it. Required face enrollment appears first and cannot be dismissed while incomplete. Super admins also see workspace goals, AI teammates and workflow milestones when available; completed milestones remain in the progress total."
    ],
    screenshot: "dashboard.png",
    keywords: ["dashboard", "home", "date filter", "cards", "timeline", "week", "overview"]
  },
  {
    id: "daily-logging-status",
    category: "Dashboards & reports",
    title: "Seeing who has logged their time",
    where: "Sidebar → Home, the Daily logging status card just below the Day timeline",
    when: "You want to know, day by day, who has filled their timesheet and who hasn't — for yourself, your team, or the whole workspace.",
    steps: [
      "The card follows the date range at the top of the page, so it opens on this week and changes when you pick another range. The expand button opens a larger version that has its own copy of the same date picker.",
      "Each row is a person and each cell is a day. Green with a number means something was logged that day — the number is how many entries, and one entry is enough. Red means a working day has passed with nothing logged. Grey means a day off in your workspace's working week, or a day that hasn't happened yet.",
      "Hover, tap or tab to a cell to list that person's activities for the day: project, activity, time range and duration, with the number of entries and the total hours underneath.",
      "The last column reads days filled out of working days so far, hours logged out of planned hours (8 hours for each working day so far), and the percentage. It can pass 100% when someone works extra or on a day off.",
      "You only see the people you are entitled to: employees see themselves, managers see themselves and their direct reports, and admins see everyone.",
      "When Attendance or Leave is switched on for your workspace, the grid also shows days off. A blue cell with a plane and a code such as PL is a day of approved leave; a violet cell with a star is a holiday, and its popover names it. A small ½ marks a half day of leave, and a small A on a red cell means the person did not punch in that day. Leave and holiday days are not gaps: they are left out of the days-filled ratio, the people-with-gaps count and Plan hours (a half day plans 4 hours). If someone logged time on a day off, the cell is still green and the popover says it was a leave day or a holiday. The popover links on: a holiday to the holiday calendar, your own leave to your leave requests, and a report's leave to the team leave calendar (managers and admins only; nobody else's leave links anywhere, and no link ever shows a reason). The Day timeline labels a person's lane On leave, Holiday or Not punched in, and Reports → Attendance & leave totals it all per person, with a CSV export.",
      "Admins in a workspace with several managers also get a strip of team chips above the grid — people, hours against plan and how many have gaps. Click a chip, or use the manager picker in the expanded view, to narrow the grid to one team. Each team has a roll-up row showing how many of the team logged on each day; click it to collapse or expand the team. Large workspaces start with the teams collapsed, and Show more loads further people.",
      "The Monday weekly digest email carries the same grid for the week just finished — one cell per day, green for logged and red for a working day with nothing — with days filled, hours against plan and the percentage. Employees get their own week, managers get themselves and their team, and admins get everyone, with a by-team table and the people who missed the most days listed first (up to 40 rows). Hours in that grid include drafts and pending entries, so they can be higher than the approved hours elsewhere in the email. With Attendance or Leave on, the digest also states your expected hours for the week after holidays and approved leave, next to what you logged."
    ],
    keywords: ["logging status", "who has logged", "missing timesheet", "unfilled", "gaps", "manager", "team", "compliance", "daily", "planned hours", "home", "weekly digest", "monday email", "digest", "leave", "holiday", "absent", "punch in", "attendance"]
  },
  {
    id: "insights-reports",
    category: "Dashboards & reports",
    title: "Insights, exports and scheduled reports",
    roles: APPROVERS,
    where: "Sidebar → Insights; exports from the report screens",
    when: "Velocity, SLA compliance, cycle-time distribution and workload — computed from the same rows the approvals ran against.",
    steps: [
      "Open Insights and set the range; every chart follows it. Weeks start Monday in India's time; resolution and first response are medians, with how many tickets they cover; SLA breaches are counted from each ticket's due date; cost is shown per currency, never added across currencies.",
      "Export a 22-column CSV, a real Excel workbook or a PDF from the report screens. Each names every filter it was cut to (project, person, module, ticket, dates), the PDF follows the on-screen grouping, and if a report hits the row cap the screen and every export keep the same newest rows.",
      "Schedule a dashboard to email daily/weekly/monthly — recipients need no account, and the report is built with YOUR access (the same projects the live dashboard shows you). It pauses, with the reason shown, if you leave or lose report access, and it skips the addresses of colleagues who have left. You can always see, pause, resume and delete your own schedules; resuming needs report access.",
      "Charts name only people who are still active; a footnote says how many were left out. Downloads and scheduled emails still cover everybody, so a period you invoice or audit against stays complete."
    ],
    screenshot: "insights.png",
    keywords: [
      "insights", "report", "export", "csv", "excel", "schedule", "velocity", "sla", "analytics",
      "inactive", "deactivated", "leaver", "missing person", "hidden"
    ]
  },
  {
    id: "sprints",
    category: "Getting started",
    title: "Sprints and story points",
    where: "Sprints in the sidebar (under Plan), and the Sprint and Story points fields in a ticket's detail sheet. A super admin turns sprints on under Workspace Settings → Planning; they need the planning layer on too, and a plan that includes timelines (Team or Enterprise).",
    when: "Your team works in fixed iterations and wants to know, day by day, whether the iteration is on track.",
    steps: [
      "Pick a project and press New sprint: a name, an optional goal, and start and end dates (two weeks is usual). One sprint can be active per project at a time.",
      "Open a ticket and choose its sprint in the Sprint field; give it story points (whole or half numbers). Filter or group the Tickets list by sprint — a ticket created from a sprint-filtered or sprint-grouped list lands in that sprint, and the New ticket dialog offers a Sprint field.",
      "Press Start sprint when work begins and Complete sprint when it ends. Deleting a sprint un-plans its tickets — nothing is deleted.",
      "Read the burndown: remaining points per day against the ideal line. It is replayed from the ticket status history, so it is exact for the days that have happened and blank for the days that have not."
    ],
    notes:
      "If nobody has estimated, the chart reads open tickets instead of points and says so. A ticket can only join a sprint of its own project.",
    keywords: ["sprint", "sprints", "iteration", "story points", "points", "burndown", "velocity", "scrum", "agile"]
  },
  {
    id: "goals",
    category: "Dashboards & reports",
    title: "Goals that measure themselves",
    where: "Sidebar → Goals",
    when: "OKRs whose progress is computed from six wired sources — closed tickets, approved hours and friends — rather than typed in.",
    steps: [
      "Create a goal, pick what it targets (project, portfolio or tickets) and the measure.",
      "Progress updates itself as the underlying work moves; a goal with no wired source says so instead of pretending.",
      "Review the trend on the goal — the history is kept, not just the current number."
    ],
    screenshot: "goals.png",
    keywords: ["goals", "okr", "target", "progress", "objectives"]
  },

  /* ── People & roles ──────────────────────────────────────────────────────────────────────── */
  {
    id: "create-users",
    category: "People & roles",
    title: "Creating and managing users",
    roles: ADMIN,
    where: "Sidebar → User management (admin section)",
    when: "Adding people, changing roles, deactivating leavers.",
    steps: [
      "Add a user with name, email and role — they receive a one-time password and must choose their own the first time they sign in with it; nothing else opens until they do. A password you type yourself can't be a common one or built from their email address.",
      "Only a super admin can change, reset, sign out, deactivate or delete a super admin, or make anyone a super admin. Nobody can deactivate, delete or demote their own account here, and the workspace's last active super admin can't be removed.",
      "Reactivating someone takes a seat, just as adding them does — at your plan's limit, free a seat first. A manager must be an active person, and reporting lines can't go round in a loop. AI agent identities are not people: they aren't counted on charts, the team page or the org chart, and don't get timesheet reminders.",
      "Bulk-add via CSV upload when onboarding a team.",
      "Deactivate instead of delete: history is preserved, sign-in is blocked. Force-logout ends someone's sessions immediately.",
      "A deactivated person drops out of every on-screen per-person breakdown — the leaderboard, the workload heatmap, utilisation, and their old manager's team page — so charts describe the team you have. Their tickets, hours and audit trail are untouched, still counted in every total, and still in exports.",
      "With SCIM configured, your identity provider creates and deactivates accounts automatically, Microsoft Entra included — see the SSO article. People added any way can find their workspace by email straight away."
    ],
    keywords: ["user", "create", "invite", "deactivate", "reactivate", "csv", "bulk", "password", "force logout", "manage users", "seat", "super admin", "agent"]
  },
  {
    id: "roles",
    category: "People & roles",
    title: "Roles, permissions and switching role",
    where: "Profile menu → Switch role (when you hold more than one)",
    when: "Five roles — SUPER ADMIN, ADMIN, MANAGER, TEAM LEAD, EMPLOYEE — each a fixed permission set the pages enforce.",
    steps: [
      "Employees log time and raise tickets; team leads and managers also approve and see their people's work.",
      "Admins manage users, projects and most settings; the super admin holds workspace-wide settings, billing and AI controls.",
      "Hold more than one role? The profile menu gains Switch role — the app re-scopes instantly, no sign-out needed.",
      "Only a super admin can grant the super admin role. Someone who holds it while switched into another role still counts as a super admin, and a workspace always keeps at least one active."
    ],
    keywords: ["roles", "permissions", "rbac", "switch role", "admin", "manager", "employee", "access"]
  },
  {
    id: "join-requests",
    category: "People & roles",
    title: "Approving people who ask to join",
    roles: ADMIN,
    where: "Sidebar → User management → Requests",
    when: "Someone at your company tried to sign up for TimeSphere and was offered a request to join this workspace instead of opening a second one.",
    steps: [
      "Super admins — or, in a workspace without one, its admins — get a bell notification and an email when a request arrives. Open User management → Requests — the tab shows how many are waiting.",
      "Each request shows the person's name, the address they proved they own, their message, when they asked and how long it has left.",
      "Approve: choose a role — Employee, unless you are a super admin and pick another. The line under the role says how many seats approving uses; at your plan's limit, free a seat or upgrade first.",
      "They are emailed a link to choose their own password. It works once and expires after 72 hours; after that, Forgot password on the sign-in page still works. In a workspace that signs in through SSO only, the email is a link to sign in with their company account instead.",
      "Decline: optionally leave a note. It is emailed to them with the decision.",
      "Decided requests — approved, declined and expired — stay listed below with who decided and when."
    ],
    notes:
      "Requests expire after 14 days unless the TimeSphere team set a different length, and are only taken while the workspace is active. Someone who already has an account is never given a second one: approving them links the existing account and uses no seat. Super admins can see which email domains send people here under Workspace settings → Single sign-on → Company domains; ask the TimeSphere team to change one.",
    keywords: ["join", "request", "approve", "domain", "decline"]
  },

  /* ── AI ──────────────────────────────────────────────────────────────────────────────────── */
  {
    id: "ask-ai",
    category: "AI",
    title: "Ask AI: your workspace, questioned",
    where: "Sidebar → Ask AI",
    when: "Questions about YOUR tickets, hours, changes, projects and people — it reads the workspace as you, with your permissions.",
    steps: [
      "Ask in plain language: “where did my hours go last week?”, “break my tickets down by status, with a chart”.",
      "Type / in the box to open the capability menu — everything your role allows, filter by typing, Enter to pick.",
      "“What can it do?” (top right) lists every capability and which ones your role locks.",
      "Rate answers with the thumbs — ratings feed the workspace's quality datasets.",
      "Expand Tool evidence to inspect the recorded calls. Scoped ticket searches include links to the ticket rows they returned; other arguments are audit context and may be truncated.",
      "Choose an answer style in the header: Default, Concise, Detailed or Checklist. It is saved to your profile, so it follows you to your phone and to any other browser you sign in from; choosing Default deletes it rather than storing it, on the server as well as here. It affects ordinary Ask AI answers, not report or workflow generation, and never changes permissions.",
      "The one thing it writes is a DRAFT timesheet entry, which you review and submit yourself.",
      "With leave on, ask \"who's off this week?\", \"who is on leave on Friday?\", \"what's my leave balance?\" or \"is my leave approved?\". Who's off is scoped like the Team view (your reports if you manage people, everyone for an admin, otherwise just you), and no answer ever contains a leave reason.",
      "With attendance on, ask \"how was my attendance this week?\" (this week means Monday to today; say \"last 7 days\" for a rolling week — the answer states the dates it used) — your days, first in, last out, hours and attendance % — or, if you manage people, \"who is absent today?\". Locations show only as a coarse label such as \"Location shared\" — never coordinates or an IP.",
      "Ask \"what is waiting for me to approve?\" for your timesheet queue, leave inbox, attendance corrections and overtime claims; \"how is my team doing?\" for your direct reports' status today, pending entries and hours this week.",
      "Ask \"when is the next holiday?\" for your own holiday calendar, and \"any unread notifications?\" for your bell (titles and dates only, never the message body).",
      "Planning questions follow the screens' own access: \"how is the current sprint going?\" (anyone who can see tickets, sprints on — goal, committed vs done, carry-over and the burndown), \"which projects are over budget?\" (the reports permission — the Portfolio page's budget, burn and forecast, never a rate or salary), \"who is overloaded next week?\" (resource managers — the Workload board) and \"how has this goal progressed?\" (goals on — its recorded check-ins).",
      "For charts, ask for a trend: \"tickets per month as a chart\", \"change requests raised vs closed by month\", \"my hours per month\", or (with the reports permission) \"hours by project this month as a chart\". Every figure in a chart comes from a lookup made for that question — a chart is never drawn from an earlier answer.",
      "Follow-ups work: after \"how many hours did Ravi log this week?\" you can ask \"what about last week?\", \"and for Asha?\" or \"show his tickets\". It remembers what your last few questions looked up (who, which project, which dates), never their numbers, so every figure is fetched again.",
      "If a name matches more than one person, project, ticket or sprint you can see, it asks which one and offers the choices as buttons. It only finds what your own list screens show you.",
      "Opened from the sparkle button on a ticket, the question carries an \"Asking about: This ticket\" chip, so \"is this blocked?\" means that ticket. A selected sprint, an open project or an opened person works the same way. Remove the chip with its × to ask without it. The page is checked against your access first; if you could not open it, it is ignored."
    ],
    notes: "It answers only about this product and workspace — no web search, no outside knowledge. Off-topic questions get a polite fixed refusal.",
    screenshot: "ask-ai.png",
    keywords: ["ask ai", "assistant", "chat", "question", "slash", "capabilities", "chart", "attendance", "approvals", "my team", "trend", "holidays", "notifications", "sprint", "budget", "workload", "goal", "follow-up", "context", "which one"]
  },
  {
    id: "ask-ai-document-search",
    category: "AI",
    title: "Ask AI document search",
    where: "Sidebar → Ask AI (switched on in Workspace settings → AI → Features → Ask AI document search)",
    when: "You want to know what was written about something: an earlier fix, a decision in a comment thread, or where the manual explains a screen.",
    steps: [
      "A super admin opens Workspace settings → AI, makes sure the AI master switch is on, and switches on Ask AI document search under Features. It is off by default.",
      "Ask in plain language, such as “has anyone hit the SSO redirect loop before?” or “what did we decide about the export format?”.",
      "The answer quotes short passages from ticket descriptions, ticket comments and this manual. The “Based on” line under the answer links to each ticket or article it used.",
      "You only get passages from tickets in projects you can already open. Help articles are available to everyone."
    ],
    notes: "Tickets and comments are indexed in the background, so a brand-new comment can take a few seconds (at most about 15 minutes) to become searchable. With an OpenAI-compatible AI provider configured, passages are also matched by meaning; otherwise they are matched by words. A super admin picks the embeddings model under Workspace settings → AI → Features → Document search embeddings model (text-embedding-3-small by default, or text-embedding-3-large or text-embedding-ada-002). Changing it re-embeds the index in the background; until that finishes, passages not yet re-embedded are matched by words.",
    keywords: ["ask ai", "document search", "embeddings model", "search comments", "search tickets", "knowledge", "rag", "passages", "quote", "past discussion"]
  },
  {
    id: "rich-ask-ai",
    category: "AI",
    title: "Rich Ask AI layouts (beta)",
    roles: ["SUPER_ADMIN"],
    where: "Workspace settings → AI → Features → Rich Ask AI layouts (beta)",
    when: "You want Ask AI answers as KPI tiles, charts, tables and buttons instead of plain markdown.",
    steps: [
      "Open Workspace settings → AI and make sure the AI master switch is on.",
      "Under Features, switch on Rich Ask AI layouts (beta). It is off by default and applies to the whole workspace.",
      "Ask a question that suits it, such as “show my week with a chart”. Ask AI, the page copilot, the report builder preview and the agent run trace now draw cards where the model supplies a layout.",
      "Buttons in an answer can open a page, or approve, reject or submit a timesheet or leave request. Every action that changes something opens a confirm dialog first, showing the record's details as the server reports them; rejecting also asks for a note. If the record cannot be loaded, the dialog will not let you confirm.",
      "Role and scope checks are the same as when you do it by hand: a button can never do more than you can.",
      "To go back, switch the setting off. Answers return to plain markdown straight away."
    ],
    notes: "It adds roughly 2,000 tokens to each Ask AI call. If a layout cannot be read, the answer shows as ordinary markdown. The layout library sends anonymous usage telemetry from the server unless you set OPENUI_TELEMETRY_DISABLED=1 in the API environment; we recommend setting it in production (it is already forwarded by docker-compose and the Helm chart).",
    keywords: ["openui", "rich", "layout", "cards", "charts", "buttons", "confirm", "beta", "ask ai", "telemetry"]
  },
  {
    id: "intelligence-center",
    category: "AI",
    title: "Your intelligence center",
    where: "Sidebar → Intelligence",
    when: "At the start of the day, or when you need one place to decide what deserves attention before opening individual screens.",
    steps: [
      "Choose Build report in the header, enter a date range and grouping, then Generate report. Reports use read-only tools and do not include earlier chat turns. Review the result and tools consulted before exporting it as Markdown.",
      "Read the attention stream: daily brief counts, open work, blockers and delivery risk are calculated from records you may already see.",
      "Choose Build a report, Draft missing time, Explain delivery risk or Design a workflow to open Ask AI with a reviewable prompt already prepared.",
      "Use Daily brief to jump to the source queue, or Recent AI context to continue an earlier question using current workspace data.",
      "Super admins also see AI readiness guidance for the master switch, enabled providers and measured provider-order recommendation."
    ],
    notes: "AI-assisted actions open as questions or drafts. The center never publishes, submits, approves or changes configuration automatically.",
    keywords: ["intelligence", "center", "daily brief", "risk", "report builder", "draft time", "workflow", "ai readiness", "memory"]
  },
  {
    id: "standup",
    category: "AI",
    title: "Write your stand-up",
    where: "Sidebar → My work → Your stand-up",
    when: "Before a stand-up or a weekly check-in, when you want a recap of your own work without writing it from memory.",
    steps: [
      "Pick a period: the last 24 hours, 3 days or 7 days.",
      "Press Write it. The recap uses only your tickets, your comments, your logged hours and the comments assigned to you.",
      "Press Regenerate after more work lands, and Copy to paste it into your team's channel.",
      "If the period held nothing, it says so rather than inventing something — try a longer one.",
      "Managing people? Pick a direct report beside the period to get their stand-up, written about them in the third person from work you can already see."
    ],
    notes: "It is a draft written in your voice, so read it before you send it. The card only appears when a super admin has AI status writing turned on and the workspace's AI budget still has room. You can only pick people whose work you may already read — your direct reports, or everyone if you are an admin — and their week is narrowed to the projects you can open.",
    keywords: ["standup", "stand-up", "summary", "recap", "my work", "ai", "daily"]
  },
  {
    id: "requirements-studio",
    category: "AI",
    title: "Requirements Studio: idea → PRD → tickets",
    where: "Sidebar → Requirements Studio",
    when: "Turning an idea, or a client's existing PRD/BRD document, into a structured spec and then the tickets and goals that build it.",
    steps: [
      "Start a document and answer the AI interview — or upload the PRD the client already wrote and review what it extracted.",
      "Edit any answer; the document is yours, the interview is scaffolding.",
      "Generate the requirements document, then create the proposed tickets and goals from it — each one a suggestion you accept individually."
    ],
    // `requirements.png`, NOT `studio.png` — the latter is a capture of Workflow Studio, a
    // different page reached from a different sidebar entry. Two products in this workspace are
    // called something Studio and the filenames do not disambiguate them, so the article that
    // describes Requirements Studio names the capture that shows it.
    screenshot: "requirements.png",
    keywords: ["requirements", "prd", "brd", "spec", "interview", "studio", "generate tickets"]
  },
  {
    id: "practice-update",
    category: "AI",
    title: "The weekly practice update",
    roles: SA,
    where: "Sidebar → Practice update (super admin)",
    when: "A leadership update nobody fills in: counted from the workspace, drafted around the figures, reviewed before it sends.",
    steps: [
      // Named because the page used to point at a switch that did not exist — the capability had no
      // control of any kind until a customer reported it. The manual now names the real one.
      "Switch \"Weekly practice update\" on under Workspace settings → AI → AI capabilities if you want the written sections drafted; without it the figures still go out, the prose is just yours to write.",
      "Generate the week — figures are counted, prose is drafted; the two are kept apart so a model outage still yields a complete update.",
      "Each initiative's \"This period\" cell names up to three things that actually happened — tickets closed and by whom, tickets raised, and what people logged — pulled from the records, not written by the model.",
      "Key Metrics is the ten-row headline block; every other measure is in the appendix at the end, after Decisions, so the sections asking something of the reader come first.",
      "Edit the written sections in the rich-text editor; Refine with AI keeps formatting.",
      "Your draft survives navigation and refreshes — only Regenerate or Discard clears it.",
      "Send. The exact HTML that went out is archived under History, with preview.",
      "Key Metrics comes in themed blocks — delivery and flow, severity, quality and testing, security, change and release, people and capacity, goals, and the practice's own AI usage. A block whose subsystem you have not connected is left out entirely rather than shown as a column of zeroes.",
      "A rate you have not given the workspace the data to compute reads as \"—\", never as 0%. \"Nothing had a due date\" and \"nothing was delivered on time\" are opposite sentences, and the update will not print the second when it means the first."
    ],
    screenshot: "practice-update.png",
    keywords: [
      "practice update", "weekly", "digest", "leadership", "report", "email",
      "metrics", "closure rate", "utilisation", "on time", "cycle time", "pass rate", "poc"
    ]
  },
  {
    id: "ai-teammates",
    category: "AI",
    title: "AI teammates and workflows",
    roles: ADMIN,
    where: "Sidebar → Agents, and Workflows",
    when: "Named assistants that compose capabilities the workspace already runs — scoped, budgeted, and off by default.",
    steps: [
      "Create a teammate, name it, and scope it to specific capabilities and projects.",
      "Super admins can open Workflows → New flow, enter a Requested outcome and choose Draft with AI. This uses the existing Ask AI setting and budget. Review the proposed sequence, then choose Use draft to load it into an empty editor. Nothing is saved or activated by generation.",
      "AI drafts start with a manual trigger and human approval. They can fill supported priority, source and sender-domain conditions. Choose the approver and complete remaining settings, then save. Switching on always opens a read-only replay first; review its samples and choose I reviewed the replay — switch on to activate. If replay fails, retry it; activation stays unavailable until replay loads. Drafting rejects unsupported steps and never selects people or projects on your behalf.",
      "Everything it proposes lands on the AI suggestions page as reviewable rows — accept or reject each individually; there is deliberately no apply-everything.",
      "Runs are priced on the same ledger as human work, against the same AI budget.",
      "Workspace settings → AI → Agent runs lists every run, grouped by the day it ran. Filter by status (Failed, Held for review, Stopped at a limit…) and by period to find one, then open it for its full step trace.",
      "In the Workflow Studio, \"What they have done\" filters the same way — pick a flow, a status, or both — and a run stopped by a condition is the flow working, not a failure."
    ],
    screenshot: "agents.png",
    keywords: ["agents", "teammates", "workflows", "automation", "propose", "suggestions"]
  },
  {
    id: "agents-office",
    category: "AI",
    title: "The Agents Office: watching your AI teammates work",
    where: "Sidebar → Agents, the 3D office at the top of the page",
    when: "To see at a glance which teammates are working, handing work on, meeting over the same item, or need a look — and to replay the last 24 hours.",
    steps: [
      "Open Agents. Each teammate is a person in the office; the ring under their feet and their name tag use the legend's colours: Working, On duty, Needs a look, Off.",
      "Drag to look around, use + and − to zoom, and the circular arrow to reset the view. Full screen hides the rest of the page; the eye icon hides the office entirely and the page remembers that.",
      "Click a person (or a line in the Activity panel) to follow them. A card shows what they are doing; Details opens their roster card. Super admins also get Power off / Power on there.",
      "What is real: who is working, failed and queued runs, hand-offs (a line between two people when one run's item is picked up by another teammate's run), and meetings (two runs overlapping on the same item). Hand-offs appear in the Activity panel as Run lines.",
      "What is illustrative: the task card's caption and progress bar carry a SIMULATED chip, and coffee breaks, chats and stand-ups are office life, labelled Idle in the Activity panel.",
      "Use the timeline at the bottom right to replay the last 24 hours: press play (choose a speed such as 5 min/s) or drag to a time. The Activity panel then reads Replay with the time shown; Live returns to now.",
      "On a device without hardware 3D graphics the office shows a flat panel of the same teammates instead; with reduced motion requested the camera snaps rather than glides. The roster below always holds the same information."
    ],
    screenshot: "agents-office.png",
    keywords: ["agents office", "office", "3d", "agents", "hand-off", "handoff", "meeting", "replay", "timeline", "activity", "queue"]
  },
  {
    id: "ai-settings",
    category: "AI",
    title: "AI settings: keys, budgets and quality",
    roles: SA,
    where: "Workspace settings → AI",
    when: "Every AI capability is off until you switch it on here, and every call runs on YOUR provider key under YOUR budget.",
    steps: [
      "The board at the top answers the tab's questions before you open anything: is AI on, which provider is first, is a local model running, what this period cost against the budget, how many capabilities are on, how many prompts are customised, how many datasets exist. Each tile opens its section.",
      "Add providers under Providers — Anthropic, or any OpenAI-compatible endpoint (OpenAI, Groq, Mistral, Ollama…), each with its own key and model.",
      "Order them: every call tries the top enabled provider and falls through on failure. Test fires a real tiny request.",
      "Set the monthly budget ceiling — enforced live, per call.",
      "Flip each capability's own switch; nothing calls out until you do.",
      "The quality loop lives here too: captured interactions, golden datasets, prompt versions and eval runs."
    ],
    screenshot: "settings-ai.png",
    keywords: ["ai settings", "byok", "provider", "key", "budget", "ollama", "anthropic", "openai", "quality", "evals", "prompt"]
  },
  {
    id: "ai-native-model",
    category: "AI",
    title: "Run an AI model on your own server",
    roles: SA,
    where: "Workspace settings → AI → Run a model on this server",
    when: "No per-call cost, nothing sent to a vendor, and it works with no internet at all — paid for in memory and speed.",
    steps: [
      "Read \"Your system\" first. It shows the CPU, the RAM this process may actually use, free disk, and how it worked out whether it is on bare metal, in Docker or in Kubernetes. If it warns that the memory figures are the HOST's, set a memory limit on the container before trusting anything below it.",
      "Pick a model from the grid. Each card shows whether it fits — with the arithmetic on its face: weights, plus the KV cache at the chosen context, plus llama.cpp's own working set, against what is left after 1.5 GB is reserved for the database and the API — and its speed figure, estimated or measured. What it is good and weak at, and how the figure was reached, are one click away under the card. Models that will not fit are shown anyway, with the reason.",
      "Move the context steps and the KV precision and watch every model's memory line change. An 8-bit KV cache roughly halves what the context costs, and is the first thing to try when the model you want is one step away from fitting.",
      "Download it (the transfer runs on the server; verification is its own step), then Run it, then Measure it — the benchmark replaces the speed ESTIMATE with a real tokens/sec, a time-to-first-token, and the output-token ceiling this machine can meet inside the 90-second call limit.",
      "Press \"Make it the primary provider\". That adds a llama.cpp row at the TOP of the provider list, carrying the running context and the measured ceiling. Reorder, disable or delete it from the provider list like any other."
    ],
    keywords: ["local model", "llama.cpp", "gguf", "offline ai", "self hosted", "on premise", "cpu", "quantisation", "kv cache", "context window", "benchmark", "download model"]
  },

  /* ── Workspace settings ──────────────────────────────────────────────────────────────────── */
  {
    id: "settings-map",
    category: "Workspace settings",
    title: "Workspace settings: what lives where",
    roles: SA,
    where: "Sidebar → Workspace settings",
    when: "The map, so you open the right tab first time.",
    steps: [
      "The long tabs (AI, Chat integrations, MCP server, Security & DevOps, Face verification, Change management, Ticketing, Single sign-on) open with a BOARD: one tile per area with its state and its one figure. Click a tile to open that section; the rest stay folded, and the tab remembers which you left open.",
      "Branding — name, logo, colours. Reminders & schedule — nudge times and working days.",
      "Email channels / Mail server / Email intake — what sends, how it sends (SMTP), what arrives (IMAP → tickets).",
      "Ticketing / Planning / Change management — types, workflows, rules, matrices.",
      "AI / Chat integrations / Security & DevOps / Face verification — capabilities, chat platforms, git + CI + malware scanning, identity checks.",
      "Single sign-on (with SCIM) / Billing / Public API / MCP server — identity, plan, machine access.",
      "Maintenance / Storage & logs / BCC & forms — operations."
    ],
    keywords: ["settings", "workspace", "tabs", "where", "configure", "admin"]
  },
  {
    id: "sso-setup",
    category: "Workspace settings",
    title: "Single sign-on and SCIM",
    roles: SA,
    where: "Workspace settings → Single sign-on",
    when: "Connecting Google, Microsoft/Entra, any SAML IdP or LDAP — and letting the IdP create and close accounts (SCIM).",
    steps: [
      "The connection board shows all five at a glance: Live, Ready (saved but off), Half configured, or Not set up — the same board and folding sections every long settings tab now uses.",
      "Open a provider's card and enter YOUR OWN app registration — there is no shared client. The card shows the exact redirect URL, SAML ACS URL and entity ID to register, each with a copy button; the SAML metadata URL ends in /api/auth/sso/saml/metadata.",
      "Microsoft: enter your Directory (tenant) ID — new setups require it. An older setup without one accepts any Microsoft organization and personal accounts; its card lists the directories people actually sign in from and offers Restrict to my directory, showing exactly who that would shut out before you confirm.",
      "Accounts created on first sign-in: anyone your provider accepts gets an Employee account unless you switch that off or list the email domains allowed to (Use your company domains fills them in). For Google, an allowed domain other than gmail.com must also be the person's Google Workspace domain. Each new account is in the audit log and super admins get a bell notification.",
      "SAML: a signed response or a signed assertion both work (Entra and Google sign only the assertion by default). To roll a certificate over, paste both certificates into the field.",
      "Use Test connection, then prove it: “Require SSO only” stays locked until a real person has signed in that way — the only check that cannot lock everyone out. While it is on, the last provider anyone signed in through can't be switched off.",
      "SCIM lives on the same tab: generate the bearer token (shown once), give it and the base URL to your IdP. Your IdP can't deprovision the workspace's last active super admin — assign another super admin first."
    ],
    notes:
      "A Microsoft connection test can check the configuration but not the client secret, so it says “configuration looks valid” — a real sign-in proves the rest. If a sign-in fails, the person sees the reason on the sign-in page. LDAP refuses a search filter that matches two people for one address; narrow the filter.",
    keywords: ["sso", "saml", "oidc", "google", "microsoft", "entra", "ldap", "scim", "provisioning", "require sso", "tenant id", "directory id", "jit", "allowed domains", "certificate", "redirect uri", "acs"]
  },
  {
    id: "email-setup",
    category: "Workspace settings",
    title: "Email: sending, templates and intake",
    roles: SA,
    where: "Workspace settings → Mail server / Email channels / Email intake",
    when: "Outbound mail, every editable email template, and the mailbox that turns bug reports into tickets.",
    steps: [
      "Mail server: your SMTP credentials override the install defaults; the connection test sends a real message.",
      "Email channels & templates: per-template enable, preview, test-send, revert and delivery analytics.",
      "Email intake: an IMAP mailbox polled for inbound mail — each message becomes a routed ticket; routing rules decide the project.",
      "A reply to our confirmation (or with the ticket key, like [WEB-12], in its subject) is added to that ticket instead of opening a new one; a reply to a resolved ticket reopens it, and one to a closed ticket opens a linked follow-up. Auto-replies, bounces and bulk mail are skipped so they can't loop — the Mailbox connection card shows how many — while mail arriving through a Google Group or other mailing list is handled normally."
    ],
    keywords: ["email", "smtp", "imap", "templates", "intake", "mail", "delivery", "bounce"]
  },
  {
    id: "security-devops",
    category: "Workspace settings",
    title: "Security & DevOps: GitHub, CI and malware scanning",
    roles: SA,
    where: "Workspace settings → Security & DevOps",
    when: "Connecting code, ingesting scanner findings, and gating uploads.",
    steps: [
      "Git provider: bring your own GitHub OAuth App; tickets then get repo/branch/PR pickers.",
      "CI webhooks: GitHub Actions, GitLab, Jenkins and friends push test runs and security findings. A finding is routed by the file it names — see Route findings by file path below — so it lands on the module that owns the code rather than on whoever happens to be first in the list.",
      "Malware scanning: the switch scans EVERY upload before it is stored. It fails closed — with it on and the scanner down, uploads are refused — so use Test scanner beside it before flipping."
    ],
    // The TAB, not the insights page. This article named `security.png` for a while, which is the
    // "Security & DevOps insights" screen — where findings are READ, not where any of the switches
    // above live — so a reader following the steps was looking at a picture of somewhere they were
    // not. `settings-security-devops.png` is a real capture of this tab, taken by
    // tests/e2e/screenshots.spec.ts alongside every other product shot so it is anonymised and
    // refreshed rather than going stale as a hand-cropped one-off.
    screenshot: "settings-security-devops.png",
    keywords: ["security", "devops", "github", "oauth", "ci", "webhook", "virus", "malware", "scan", "clamav", "findings"]
  },
  {
    id: "sonarqube-eslint",
    category: "Workspace settings",
    title: "Connecting SonarQube and ESLint",
    roles: SA,
    where: "Workspace settings → Security & DevOps → Security & CI ingestion",
    when: "You already run SonarQube or ESLint and want their results tracked, deduplicated, routed and verified like every other finding.",
    steps: [
      "Press Generate token (or Rotate token) on the Security & CI ingestion card and copy it. Every URL below is authenticated with `Authorization: Bearer <token>` — nothing else.",
      "Copy “SonarQube quality-gate webhook” and paste it into SonarQube under Administration → Configuration → Webhooks, adding the same Authorization header there. Sonar's payload is stored exactly as it sends it — there is nothing to translate.",
      "Copy “SonarQube issues webhook” and have your pipeline POST the response from Sonar's /api/issues/search to it, unmodified. A VULNERABILITY becomes a SAST finding; a BUG or CODE_SMELL becomes a code-quality one.",
      "Copy “ESLint findings webhook” and POST `eslint --format json` output to it. Send `rootPath` (your CI workspace directory) alongside it, or two runners will report the same file with different absolute paths and nothing will deduplicate.",
      "Optional: Workspace settings → Ticketing → “Block resolve on failing quality gate”, so a ticket cannot be resolved while the latest gate on its linked branch is failing."
    ],
    notes:
      "Quality and lint results are excluded from every security figure — the risk score, the by-severity chart and the weekly security digest — and that separation is enforced in code, so connecting a linter cannot make your security posture look like it collapsed overnight. They still deduplicate, route to modules and get verified by the next scan exactly as a vulnerability does. ESLint findings are never filed above MEDIUM severity.",
    keywords: ["sonarqube", "sonar", "eslint", "lint", "quality gate", "code smell", "ci", "webhook", "findings", "ingestion", "token"]
  },
  {
    id: "finding-routing",
    category: "Workspace settings",
    title: "Routing findings to the right project, module and submodule",
    roles: SA,
    where: "Workspace settings → Security & DevOps → Route findings by repository / by file path",
    when: "Auto-created security tickets are landing in the wrong project, or on the wrong person.",
    steps: [
      "“Route findings by repository”: add a repository pattern and the project its findings belong in. Rules are evaluated in order, lowest first, and the first match wins; anything unmatched falls back to the project set on the ingestion card.",
      "“Route findings by file path”: add a path pattern with the module — and optionally the submodule — that owns it. Same ordering, same first-match-wins rule. `*` stays inside one path segment, `**` crosses them, and a trailing `/` means that directory and everything under it.",
      "Set a default assignee for that module under Workspace settings → Email intake → “Module auto-assignment” — the same rule email intake already uses is what a matched finding's ticket is assigned through.",
      "Use “Test a path” below the rules: type a repository (e.g. `acme/web-app`) and a file path (e.g. `apps/api/src/services/billing-rate.service.ts`), press Test, and it runs the same resolver the ingestion does — showing the project, module and submodule it would pick and which rule decided it. It changes nothing.",
      "Use the Active switch on a row to take a rule out of the running without deleting it."
    ],
    notes:
      "Configure this after upgrading to 5.0.0. Before it, auto-created security tickets were assigned through whichever module on the fallback project happened to have an assignee rule — arbitrary, and now removed. Without path rules those tickets fall through to CODEOWNERS (where you have enabled it) or arrive unassigned. The repository rules also decide where a ticket auto-created from a failed CI run opens, matched against the repository named in that run's pull-request URL; such a ticket carries no module (a failed run names no file) and is never auto-assigned.",
    keywords: ["routing", "route", "findings", "repository", "module", "submodule", "path", "glob", "pattern", "assignee", "project", "test a path"]
  },
  {
    id: "verified-remediation",
    category: "Workspace settings",
    title: "Verified remediation: making a scan confirm a fix",
    roles: SA,
    where: "Workspace settings → Security & DevOps → Verified remediation",
    when: "You want “resolved” on a security ticket to mean a scanner agreed, not that somebody said so.",
    steps: [
      "Turn on “Require a scan to confirm a fix”. Findings on a ticket that is resolved or closed then become a claim awaiting proof, and keep counting as unresolved until a scan settles them.",
      "Set the “Grace window” — 7, 14, 30 or 60 days — for how long a claim waits for a qualifying scan before it is marked unverified. Fourteen days is the default.",
      "Decide separately whether to turn on “Reopen tickets on CI regression”. Verification on with auto-reopen off is a supported setup: you are told what happened and your tickets are left where they are.",
      "Check that the tool you rely on actually runs on that repository and branch — proof only counts from the same tool, the same repository and branch, and the same kind of finding.",
      "Watch the “Awaiting proof” tile on Security insights: findings sitting there are claimed fixes nobody has confirmed."
    ],
    notes:
      "A missing scan is never treated as a failure. If nothing qualifying runs inside the window the finding is marked unverified and the assignee is nudged in their bell — no ticket is reopened, because absence of proof is not proof that the fix failed.",
    keywords: ["verified", "verification", "remediation", "reopen", "regression", "proof", "grace window", "scan", "security", "fix", "auto-reopen"]
  },
  {
    id: "billing-plans",
    category: "Workspace settings",
    title: "Billing, plans and seat limits",
    roles: SA,
    where: "Workspace settings → Billing",
    when: "Your tier, seats and upgrades. Limits are enforced live on every request, not at renewal.",
    steps: [
      "The card shows your plan and seat usage; Starter is free to ten users.",
      "Upgrade to Team ($8/seat/month) or Enterprise through the buttons — payment is handled by Stripe Checkout the first time.",
      "Already subscribed? The buttons read “Switch to …” instead, and the change is applied to your existing subscription with proration rather than starting a second one.",
      "AI usage is never billed by us: you pay your model provider directly, under the budget you set on the AI tab."
    ],
    notes:
      "A tier change emails your workspace's super admins a receipt. A seat count changing on its own does not — that is not a plan change. If a trial ends or a renewal payment fails, the workspace pauses: everyone sees who can renew it, and a super admin can choose a plan, update the card or export timesheets straight from that page. Paying restores it — even after a suspension for non-payment.",
    keywords: ["billing", "plan", "tier", "seats", "upgrade", "stripe", "payment", "enterprise", "starter", "team", "lapsed", "paused", "grace", "suspended", "renew"]
  },
  {
    id: "billing-portal-invoices",
    category: "Workspace settings",
    title: "Changing your card, cancelling, and finding an invoice",
    roles: SA,
    where: "Workspace settings → Billing",
    when: "A card expired, finance wants a copy of last month's invoice, or you are cancelling.",
    steps: [
      "Press “Manage billing” at the top of the Plan & billing card. It hands you to Stripe's own customer portal, signed in as your workspace.",
      "In the portal: update the payment method, change the billing address and tax details, download past invoices, or cancel the subscription.",
      "Stripe's return link brings you back to Workspace settings when you are done.",
      "For a quick look without leaving the app, scroll to “Recent invoices” on the same card: the last twelve, each with a “View” link that opens Stripe's hosted invoice page in a new tab.",
      "The button only appears once your workspace has a Stripe customer — a Starter workspace that has never subscribed has nothing to manage. It stays available after a subscription ends, so you can still reach your invoice history."
    ],
    notes:
      "Invoices are rendered and stored by Stripe, not by us, so what your finance team downloads is the document of record. If you land back here from a checkout, the page shows a confirmation and refreshes twice — the second refresh covers the few seconds Stripe's webhook can lag behind the redirect.",
    keywords: ["invoice", "invoices", "receipt", "card", "payment method", "cancel", "cancellation", "portal", "stripe", "billing", "refund", "vat", "tax"]
  },

  /* ── Platform & operations ───────────────────────────────────────────────────────────────── */
  {
    id: "install-sop",
    category: "Platform & operations",
    title: "SOP: installing and updating TimeSphere",
    roles: SA,
    where: "The repository — README and the install/update scripts",
    when: "Standing up a new instance, or upgrading a running one.",
    steps: [
      "Prereqs: Node 24, MySQL 8+. One command: the installer script sets up dependencies, database, migrations and seed.",
      "Or containers: Docker Compose (overlays for an external DB and HTTPS) or the Helm chart with autoscaling for Kubernetes.",
      "Configure apps/api/.env — database URL, JWT secrets, SMTP defaults; optional STORAGE_ROOT moves uploads.",
      "Update: run the update script — it migrates the database, rebuilds, and verifies the server reports the new version before finishing.",
      "Every release ships its notes in the bundle: What's new works air-gapped, and the upgrade announcement lands in every bell."
    ],
    notes: "The same codebase runs single-org on-premise and multi-org SaaS — the tenant count is configuration, not a fork.",
    keywords: ["install", "installation", "setup", "sop", "update", "upgrade", "docker", "helm", "kubernetes", "env", "database", "migration", "deploy"]
  },
  {
    id: "platform-admin",
    category: "Platform & operations",
    title: "The platform admin console",
    roles: SA,
    where: "/platform-admin — its own sign-in, separate from the workspace",
    when: "Running the SaaS side: organizations, plan tiers, domains and cross-org analytics.",
    steps: [
      "Organizations: create, suspend and archive tenants — each gets a physically separate database.",
      "Plan tiers: edit every entitlement live — seats, AI budget ceilings, allowed SSO providers and chat platforms per tier.",
      "Domains: add a customer's custom domain and verify it by DNS TXT record.",
      "Analytics: aggregate numbers only — outbound mail health, adoption, never row-level tenant content."
    ],
    keywords: ["platform admin", "console", "organizations", "tenants", "plan tiers", "domains", "multi-tenant", "saas"]
  },
  {
    id: "platform-admin-provision",
    category: "Platform & operations",
    title: "Bring a new customer workspace online",
    roles: SA,
    where: "/platform-admin → Organizations → New organization, then Provision",
    when: "A customer has signed a contract (self-serve trials provision themselves at /signup).",
    steps: [
      "New organization: name, slug and plan tier. This is only a registry row — nothing exists yet.",
      "Provision: enter the customer's first administrator — email, name and an initial password. This creates their physically separate database, migrates it and seeds that one super-admin account.",
      "The confirmation shows their sign-in address (https://<slug>.<your root domain>) and whether the welcome email carrying it was sent.",
      "Hand over the initial password out-of-band — it is never emailed. They are asked to replace it at first sign-in.",
      "Tell them to create a second super admin on day one (Admin → Users) — you cannot add one for them later."
    ],
    notes: "If the confirmation says the welcome email could not be sent, outbound mail is not configured yet — pass the link on yourself. Subdomains only resolve when ROOT_DOMAIN is set on the deployment; without it every address serves the default workspace.",
    keywords: ["provision", "new customer", "tenant", "workspace", "onboarding", "welcome email", "super admin", "sign-in url", "root domain"]
  },
  {
    id: "platform-admin-rescue",
    category: "Platform & operations",
    title: "Rescue a locked-out workspace administrator",
    roles: SA,
    where: "/platform-admin → Organizations → Rescue admin (on an active workspace)",
    when: "A customer's only administrator cannot sign in and Forgot password is no use — their outbound mail is broken, or the mailbox is what they lost.",
    steps: [
      "Confirm who is asking through a channel you trust — you are about to hand out access to their entire workspace.",
      "Rescue admin: enter the administrator's email. Only an existing super admin of that workspace can be reset from here; everyone else is reset by their own admins.",
      "Read the one-time password to them. It is shown once, stored only as a hash, and never emailed or logged.",
      "They sign in with it and are prompted to choose their own password. Every previous session of that account is already signed out.",
      "If the lockout is an SSO misconfiguration instead, use Restore password login — it turns password sign-in back on without touching anyone's password."
    ],
    notes: "The reset is written to the customer's own audit log, attributed to your platform-admin account, and every super admin of that workspace is emailed with your reason — they can see it happened. An account the customer deactivated can't be rescued; Restore password login is recorded in their audit log too.",
    keywords: ["locked out", "rescue", "reset password", "super admin", "forgot password", "sso lockout", "restore password login", "one-time password"]
  },
  {
    id: "platform-admin-own-password",
    category: "Platform & operations",
    title: "Change the platform admin password (and why the console nags you)",
    roles: SA,
    where: "/platform-admin → Change password (sidebar), or the amber banner across the top",
    when: "Immediately after a fresh install, and whenever an operator leaves.",
    steps: [
      "A new installation prints a generated password for the first sign-in, once. An account on a generated or temporary password must change it before any other console page opens. (Development installs use a known password, and an older install still on it keeps an amber banner.)",
      "Change password: enter the current one and a new one of at least 12 characters.",
      "In production, owners and operators must also set up a second factor (an authenticator app) before the console opens; turning it off later needs a current code.",
      "Every other console session is signed out at that moment; yours stays.",
      "The banner disappears as soon as the change is accepted."
    ],
    keywords: ["platform admin password", "seeded password", "bootstrap", "rotate", "change password", "banner", "hardening"]
  },
  {
    id: "platform-admin-retention",
    category: "Platform & operations",
    title: "The trial retention programme",
    roles: SA,
    where: "/platform-admin → Trial retention",
    when: "Running the commercial side of the SaaS: who is lapsing, what we say to them, and what happens to their data.",
    steps: [
      "The policy sets the sequence: a check-in on day 10 of the trial, 'your trial has ended' the day it ends, then reminders 30, 60, 80 and 90 days later. The last reminder is the final notice.",
      "After the retention window (90 days by default) the workspace and its database are deleted permanently — unless the customer converted to a paid plan, restored it themselves, or you put it on hold.",
      "Auto-delete after the window is a kill switch. Turn it off and the reminders still go while nothing is ever dropped automatically.",
      "Changing the policy needs a reason. A change that makes deletion sooner or more likely — a shorter window, a reminder or final notice moved closer to deletion, auto-delete switched on, or no snapshot directory — waits for a second owner's approval.",
      "The queue shows every workspace that ever started as a trial, its six-dot sequence (filled = sent, hollow = skipped as stale, pulsing = due on the next pass), the deletion date, and the reason a deletion is or is not going to happen.",
      "Dry run now shows what the daily 09:30 pass would do. A simulated date is always a dry run — it can never send or delete.",
      "Per workspace you can send any stage now, hold the deletion while a conversation is in progress, or delete under the policy immediately — which asks you to type the slug."
    ],
    notes: "A paying customer is never deleted by this programme, whatever the clock says: converting nulls the trial and the schedule stops. Every send, hold, restore and deletion is written to the control-plane audit trail under Settings.",
    keywords: ["retention", "trial", "lapsed", "churn", "delete", "90 days", "reminders", "we miss you", "hold", "dry run", "policy", "data deletion"]
  },
  {
    id: "platform-admin-emails",
    category: "Platform & operations",
    title: "Platform emails: edit, preview, test and track",
    roles: SA,
    where: "/platform-admin → Platform emails",
    when: "Changing what the platform says to customers, or working out why a message did not arrive.",
    steps: [
      "Templates: pick one, edit the subject and body, and watch the preview — it is rendered by the server with sample values, so it is exactly what a customer receives.",
      "Send test mails the template to any address with the sample values. It is filed as a test and never counted as a delivery.",
      "Revert puts a template back to the shipped version. A warning appears if your edited version stopped using a variable the shipped one uses.",
      "Analytics: sent against failed per day over 90 days, per-template totals, and the grouped reasons deliveries failed.",
      "Delivery log: every message, with the body as it went out, and a Resend button that sends that exact message again."
    ],
    notes: "These are the emails the DEPLOYMENT sends (retention, the signup code, the relay test), not the ones a workspace sends — those are in each workspace's own Settings → Email templates. Configure the relay under Platform → Settings → Mail server; without one, every platform email is recorded as skipped.",
    keywords: ["platform emails", "email templates", "preview", "test send", "resend", "delivery log", "email analytics", "smtp", "relay", "bounce"]
  },
  {
    id: "platform-admin-settings",
    category: "Platform & operations",
    title: "Platform settings: mail, admins, sessions and the audit trail",
    roles: SA,
    where: "/platform-admin → Settings",
    when: "Setting up the deployment, adding a colleague to the console, or answering \"who did that?\".",
    steps: [
      "Mail server: the SMTP account the platform sends from. Falls back to the SMTP_* variables in apps/api/.env when left empty. Send test proves the relay, the From address and the reply-to.",
      "Platform admins: add a colleague (they get a generated one-time password, shown once) or deactivate one. The last active admin cannot be deactivated, and you cannot deactivate yourself.",
      "My sessions: everywhere your own account is signed in, with an End session for each.",
      "Audit trail: every action taken on a tenant from outside it — provisioning, rescues, retention decisions, settings changes — plus what customers did through the retention emails."
    ],
    keywords: ["platform settings", "smtp", "mail server", "platform admins", "sessions", "audit trail", "control plane", "who did that"]
  },
  {
    id: "workspace-storage-limit",
    category: "Workspace settings",
    title: "File storage: how much your workspace uses, and what happens when it is full",
    roles: SA,
    where: "Workspace Settings → Storage & logs → Workspace storage",
    when: "Checking how close the workspace is to its plan's file storage, or working out why an upload was refused.",
    steps: [
      "Open Workspace Settings → Storage & logs. The Workspace storage card shows what is used against your plan's limit (Starter 1 GB, Team 25 GB, Enterprise 250 GB, unless your provider set another), split into attachments, HR documents, profile pictures and the logo.",
      "Everything counts together: ticket, timesheet and email attachments, HR documents and policies, profile pictures and the logo. Face verification images do not count. HR documents also keep their own, smaller HR document limit inside the total.",
      "Super admins get an in-app notification and an email when the workspace passes 80% and again at 95%, once per crossing.",
      "At 100% new uploads are refused with “This workspace has used all of its file storage”. Reading, downloading and deleting files keep working, and so do face punches and replacing the logo.",
      "A ticket that arrives by email is always created. An attachment that does not fit is left off it and the rest of the message is kept.",
      "Only files the workspace can still reach count. Deleting an attachment, a ticket or a timesheet entry gives its space back within a minute. Anything else leaves the total at the next count, which runs every six hours; press Recount now to count straight away."
    ],
    notes: "The figure is kept up to date as files are uploaded, so the page never has to scan the disk. Need more room? Delete files you no longer need, or ask your provider about a larger plan or a storage override.",
    screenshot: "settings-storage.png",
    keywords: ["storage", "storage limit", "disk space", "quota", "full", "upload refused", "storage_limit_reached", "attachments", "file size", "80%", "95%", "recount", "gb"]
  },
  {
    id: "platform-admin-storage-limits",
    category: "Platform & operations",
    title: "Workspace file storage limits",
    roles: SA,
    where: "/platform-admin → Organizations (Storage column), Plan tiers, and a workspace's Feature overrides",
    when: "Seeing which workspaces are close to their file storage, or giving one more room.",
    steps: [
      "The Organizations table has a Storage column: each workspace's counted use against its effective limit, amber from 80% and red when full. The CSV export carries both figures in bytes.",
      "The limit per plan is “File storage, all uploads (MB)” under Plan tiers → Entitlements by tier. Change it there for every workspace on that tier.",
      "To give one workspace a different limit, open it from Organizations and set storageLimitMb under Feature overrides. Trials use the limit of the tier they are trialling.",
      "A workspace that has never been counted shows “Not counted” until its first upload or the six-hourly count."
    ],
    notes: "There is no overage billing: a full workspace simply cannot upload until files are deleted or its limit is raised.",
    keywords: ["storage", "storage limit", "quota", "override", "plan limits", "organizations", "disk", "usage", "gb"]
  },
  {
    id: "platform-admin-backups",
    category: "Platform & operations",
    title: "Backups: what is kept, and how to restore one",
    roles: SA,
    where: "/platform-admin → Backups",
    when: "A workspace was deleted under the retention policy and the customer wants it back, or you need to hand somebody their data.",
    steps: [
      "A snapshot is taken automatically, immediately before the retention programme drops a workspace — only if a Snapshot directory is set under Trial retention → The policy.",
      "The page lists every snapshot with its size, its workspace and whether it can be restored. It also probes the host for mysqldump and mysql: if either is missing, that is why a directory is empty or a Restore is disabled.",
      "Download hands you the .sql file. Restore recreates the database, imports the dump, and reopens the workspace in its grace state with the deletion held — it never signs anyone in or takes a payment.",
      "A restore is refused if the workspace still has a database, and a snapshot only ever restores into the workspace it was taken from. Restores and deletions wait for a second owner and show as “Queued for approval” until then.",
      "The snapshot directory must sit inside the deployment's SNAPSHOT_ROOT, and only snapshot files are listed or downloadable.",
      "Delete removes a snapshot from disk. If its workspace is already gone, that is the last copy — there is no undo."
    ],
    notes: "These are retention snapshots, not platform backups: they only ever cover customers who lapsed and were deleted. Backing up live workspaces is your database's job — see docs/NEW_ORGANIZATION_SETUP.md § 7. After a restore, run npm run db:migrate:tenants if the platform has moved on since the dump was taken.",
    keywords: ["backup", "backups", "snapshot", "mysqldump", "restore", "recover", "deleted workspace", "download", "sql dump", "data recovery"]
  },
  {
    id: "platform-admin-scheduled-backups",
    category: "Platform & operations",
    title: "Scheduled backups: cadence, destinations and retention",
    roles: SA,
    where: "/platform-admin \u2192 Backups \u2192 Scheduled backups",
    when: "Setting up automatic backups for a customer, or working out why one did not run.",
    steps: [
      "What each plan allows is a CEILING, not a setting: Starter has no automatic backups, Team weekly with one destination, Enterprise daily with several plus test restores. A workspace picks its own cadence and the scheduler clamps it to the tier on every tick, so a downgrade takes effect without anyone editing a policy.",
      "Destinations: add an S3-compatible bucket (Amazon, R2, Backblaze, Wasabi, Spaces, MinIO), Azure Blob container, Google Drive folder, OneDrive/SharePoint folder, SFTP server or a local directory. Credentials are encrypted at rest and never sent back to the screen \u2014 leaving a field blank on an edit keeps what is stored.",
      "Press Test on a destination before relying on it. The result is recorded, never enforced: a bucket unreachable from your laptop can be perfectly reachable from the API host.",
      "Configure gives one workspace its schedule, its destination, its retention rules and who is alerted. Retention is Keep-newest-N, Keep-by-age, or Grandfather-Father-Son \u2014 GFS keeps ONE object per slot and tags it, rather than storing four copies.",
      "Dry run the pass shows what the 09:05 hourly scheduler would do right now, including any policy that has drifted above its tier.",
      "Back up now runs one immediately. Test restore (Enterprise) downloads a backup, checks its SHA-256 against what was written, imports it into a scratch database, counts the tables and drops it.",
      "Each backup also writes the workspace's files beside the dump, as <dump>.files.tar.gz: attachments, HR documents (still encrypted; the HR keys are never in it), profile pictures and the logo. Face images are never included. If the archive fails or is larger than BACKUP_FILES_MAX_MB, the run still succeeds with the database, its badge in Recent runs says “files failed” or “files too large”, and the failure alert reports it as PARTIAL. Test restore also unpacks the archive into a scratch folder and checks every file against its manifest.",
      "The Disk space card on the Backups page shows free space for the temp folder and each storage folder, one meter per disk: amber under 15% free and red under 5%. Building a files archive needs about its own size free in the temp folder."
    ],
    notes: "Nothing is ever deleted before a newer backup has succeeded, and the newest backup is never pruned however old it is. Set BACKUP_INCLUDE_FILES=false to write the database dump only, as before 8.1.0; restoring files by hand is in docs/DEPLOYMENT.md § Restoring a managed backup by hand. Alerts go through the PLATFORM relay rather than the workspace's own mail \u2014 the workspace's SMTP may be the thing that is broken. mysqldump and mysql must exist on the API host; the Backups page probes for them and says so.",
    keywords: ["scheduled backups", "s3", "azure", "google drive", "onedrive", "sftp", "retention", "gfs", "grandfather father son", "cadence", "daily", "weekly", "alerts", "slack", "test restore", "pitr", "destination", "files archive", "tar.gz", "hr documents", "attachments", "disk space", "free space", "too_large"]
  },
  {
    id: "platform-admin-maintenance",
    category: "Platform & operations",
    title: "Put every workspace into maintenance at once",
    roles: SA,
    where: "/platform-admin → Maintenance",
    when: "A database migration, a host move, or anything that takes the whole deployment down for a while.",
    steps: [
      "Arm a window: pick when it starts and ends, write what people will read, and choose the workspaces. Leaving every box clear reaches every workspace that can be signed into.",
      "This is not a separate lockout: it writes each workspace’s OWN maintenance setting, so customers get exactly what their own administrator’s window produces — everyone below super admin signed out, the maintenance page, and open tabs redirected within about fifteen seconds by the app’s heartbeat.",
      "Notify people in-app writes the notification everyone currently online already receives. Email each workspace’s super admins sends the notice from the PLATFORM relay, because a workspace going offline may take its own mail with it.",
      "Every workspace lists the live state read from each tenant database — in maintenance, scheduled, open, or unreachable with the reason.",
      "Lift on N clears the window everywhere it is armed, in one action. A single workspace can also be armed or lifted from its own row.",
      "Broadcast history records who armed what, over how many workspaces, and which ones did not take it. Open a row for the per-workspace outcome.",
      "While a platform window holds, the workspace's OWN maintenance controls are read-only: their administrators can see the schedule and who set it, but cannot move or cancel it. The server refuses the write as well as the screen, and it releases itself the moment you clear it."
    ],
    notes: "A workspace whose database is unreachable never stops the rest of the fleet — it is reported by name with its error instead of being counted as a success. Super admins are not locked out of their own workspace during a window, so a customer can still work while their people cannot. The read-only lock exists because a deployment-wide window any one tenant could switch off is not a window: the tenant that clears it takes a live database into the migration the window was protecting.",
    keywords: ["maintenance", "maintenance window", "downtime", "lockout", "outage", "broadcast", "fleet", "redirect", "heartbeat", "notify", "planned maintenance", "all organizations"]
  },
  {
    id: "platform-admin-monitoring",
    category: "Platform & operations",
    title: "Monitor one customer’s instance",
    roles: SA,
    where: "/platform-admin → Monitoring",
    when: "A customer reports it is slow, or you want to know which workspace is growing fastest.",
    steps: [
      "The fleet table reads every workspace database through its own connection string: size, tables, estimated rows, how long the probe took, and any alerts its numbers imply. Filter by Alerting, Maintenance or Unreachable.",
      "Inspect opens one workspace. Overview lists what needs attention — alerts are derived from the numbers on the page, and each one states the threshold it crossed.",
      "Database: schema size split into data and indexes, the largest tables, and the MySQL server’s own counters. Anything labelled server-wide belongs to the box, which other workspaces may share — do not read it as this customer’s fault.",
      "Server health, Service status, Past incidents and API performance are the SAME figures the customer sees in their own Maintenance tab, so a support call has one set of numbers rather than two.",
      "The window control (7 / 30 / 90 days) applies to the status page, its incidents and the API charts together.",
      "Schema: every table with its size, rows, fragmentation and index count, the widest composite indexes, and the statements running right now — as shapes, with every literal stripped before it left the API. Two operations live here: Refresh statistics (ANALYZE) is online and safe at any time; Reclaim space (OPTIMIZE) rebuilds a table and is refused unless that workspace is inside an ACTIVE maintenance window, because a rebuild blocks writes to it while it runs.",
      "Growth: hourly samples kept for a bit over a year — data and index size, rows, and how long the probe took — with a rate, a percentage change and a projection. Sample now takes a reading immediately, which is what to press on a fresh install where an empty chart looks exactly like a broken one."
    ],
    notes: "Row counts are InnoDB estimates, not exact counts — an exact count needs a full table scan, which is not worth doing to draw a chart. The fleet is read one workspace at a time on purpose: opening forty database connections at once is a self-inflicted outage on the server the whole platform runs on.",
    keywords: ["monitoring", "grafana", "database performance", "slow", "metrics", "alerts", "server health", "status page", "incidents", "api performance", "p95", "error rate", "buffer pool", "connections", "tenant health", "fragmentation", "optimize", "analyze", "growth", "capacity"]
  },
  {
    id: "platform-admin-advisor",
    category: "Platform & operations",
    title: "The AI advisor, and what it is allowed to do",
    roles: SA,
    where: "/platform-admin → Settings → AI advisor to set it up; → Monitoring → a workspace → Advisor to use it",
    when: "You have forty workspaces of numbers and want the reading rather than the readings.",
    steps: [
      "Set it up with the PLATFORM's own provider and key — never a workspace's. Borrowing a customer's would spend their money on somebody else's problem and route one tenant's operational detail through another tenant's vendor. A self-hosted OpenAI-compatible endpoint (Ollama, LM Studio) is a first-class choice if fleet metrics must not leave your network.",
      "The key is write-only: the console is told whether one is set, never what it is, and leaving the field blank on an edit keeps the stored one.",
      "Ask the advisor from a workspace's Advisor tab. It is never triggered on a timer — an advisor that runs on its own produces a queue nobody reads and a bill somebody pays. There is a daily ceiling, shown next to the number used today.",
      "What it is shown: sizes, counts, rates, growth, the thresholds already crossed, and statement SHAPES with every literal stripped. What it is never shown: a row, a column value, a person, an address, or anything a workspace's administrator typed.",
      "What it may propose: actions from a fixed list. Two of them run something — Refresh statistics and Reclaim space — and both go through the same guarded endpoint you would use by hand, including its refusal to rebuild a table outside a maintenance window. Anything else it invents is dropped rather than shown.",
      "Close every advisory: Acted on it, or Dismiss with a reason. The reason is required, and it is the point."
    ],
    notes: "Dismissals are kept alongside the ones that were right, because the value of an advisor is not the sentence it produced today but whether its sentences were right — which is only answerable if the wrong ones are still sitting next to them. A malformed or refusing answer produces no advice rather than an error: \"nothing worth flagging\" is a legitimate result.",
    keywords: ["ai advisor", "advisor", "suggestions", "recommendations", "guardrails", "human in the loop", "ollama", "byok", "platform ai", "dismiss", "findings"]
  },
  /* ── People (HR) ─────────────────────────────────────────────────────────────────────────── */
  // Written for the people who click, not the people who built it. Every article describes clicks and
  // rules, never data. Ask AI reads these same words; it has no HR data tools (spec 3.12).
  {
    id: "hr-my-profile",
    category: "People (HR)",
    title: "Keep your HR profile up to date",
    where: "My HR profile: profile menu (top-right avatar) → Profile",
    when: "If your workspace uses People (HR), this is your own HR record: contact details, emergency contact, address and the sensitive details HR needs.",
    steps: [
      "Open the profile menu and choose Profile. While your workspace has People (HR), My profile is laid out like the HR record: your photo, name, work email, role, department and time with the company at the top, then tabs: Personal, Contact, Bank & IDs, Documents, Policies, Team and Account.",
      "The card beside the tabs shows how much of your record is filled in and what is still missing. Under it, Checklists shows your own joining or exit checklist with a progress bar (how many of its steps are done) and its status; the steps themselves stay with HR. With no checklist it says No checklists yet. Your change requests and payroll days are listed below that.",
      "Team shows your manager and the people who report to you. Account holds your photo, phone, time zone, password, two-step sign-in, face verification, signed-in devices and appearance, as before.",
      "Edit an everyday detail such as an address or an emergency contact, then Save. It changes straight away.",
      "Sensitive details (bank account, PAN, legal name and similar) always show hidden, with only the last few characters visible. Click Show to see one. Each time you do, the app records that you looked, never the value.",
      "A locked detail shows its value with Request change. That sends it to HR through the change request described in \"Change your bank details, PAN or legal name\"; what you may edit directly is exactly what it was before.",
      "Documents lets you view and upload your own documents; you cannot delete them or see their version history (HR can). Policies lists the policies waiting for you to read and accept.",
      "Use Download my data in the page header to get a copy of your record (see \"Download a copy of your HR data\")."
    ],
    notes: "Old links to My HR profile (in notifications and emails) open My profile on the same tab. Everyone has an HR record, so My profile needs no special permission. If People (HR) is switched off for your workspace you can still read your record and download it; you just cannot change it. Which parts of People (HR) your workspace has depends on its plan: Team plans include profiles, documents, policies and onboarding; Enterprise adds exits and the payroll hand-off.",
    keywords: ["hr profile", "my profile", "emergency contact", "address", "personal details", "people hr", "hrms", "employee record", "reveal", "masked"]
  },
  {
    id: "hr-sensitive-change",
    category: "People (HR)",
    title: "Change your bank details, PAN or legal name",
    where: "My HR profile → Personal (legal name, date of birth) or Bank & IDs (PAN, Aadhaar, UAN, bank) → the field → Add, or Request change when a value is already saved",
    when: "A sensitive detail is wrong or has changed and you need it updated.",
    steps: [
      "Open My HR profile → Bank & IDs and find the field you want to change.",
      "Click Request change (or Add, when the field is empty), enter the new value and add a short reason if asked, then send it.",
      "The request shows as Pending. You cannot approve your own request. A second person with HR approval rights checks it. You get a notice when it is approved or rejected.",
      "Once it is approved the new value replaces the old one. The request itself shows only hidden values, never the full number.",
      "To take a request back before it is decided, open it and choose Cancel."
    ],
    notes: "Why a second person: bank and ID changes are the usual way payroll fraud starts, so one person never changes them alone. You get a notice that a change was asked for, so you would know if someone else asked on your behalf. A bank change is also refused for 72 hours after your work email changes, with the message that bank changes are paused for a short time; wait it out and ask again. A new request on a field that already has one pending is refused until the first is decided. If no one else in the workspace can check requests, the request cannot be approved: ask your workspace admin to give someone the HR Admin role.",
    keywords: ["bank change", "bank details", "pan", "legal name", "change request", "maker checker", "second person", "approval", "cooling", "72 hours", "sensitive"]
  },
  {
    id: "hr-my-documents",
    category: "People (HR)",
    title: "Upload your HR documents and track their checks",
    where: "My HR profile → Documents",
    when: "HR asked for a document (ID proof, certificate, signed form) or you want to see which ones are checked.",
    steps: [
      "Open My HR profile → Documents. Your uploaded documents are listed with their status.",
      "Choose Upload a document, pick the type and the file, and confirm. PDF, PNG, JPEG and WebP files up to 10 MB are accepted.",
      "The status starts as Pending. Someone in HR, never you and never the person who uploaded it, checks it and marks it Verified or Rejected. You get a notice either way.",
      "Choose View to open a document in a side panel: PDFs show in the browser's PDF viewer and images inline. Download saves a copy.",
      "To replace a file (a renewed passport, a clearer scan, or after a rejection), open the ⋯ menu or the viewer and choose New version. The new version starts a new check; the earlier one is kept for HR's records."
    ],
    notes: "You cannot delete your documents yourself and you only ever see the current version; HR can delete one, see every version and bring an earlier one back. Images are compressed when stored (at most 2000 pixels on the long edge), and the viewer shows how much was saved, such as Compressed 3.4 MB → 556 KB; PDFs are stored as they are. Word files are not accepted: save them as PDF first. Files are stored encrypted and the original file name is never kept, so a name such as an ID number cannot leak. Medical documents are visible to HR only if your workspace allows it, and never to your manager. A type that needs no check shows as On file instead of Verified. Documents are part of the plans that include the documents module; if it is off you can still view and download what you already uploaded.",
    keywords: ["document", "upload", "verify", "verified", "rejected", "id proof", "certificate", "pending", "file", "expiry", "view", "preview", "new version", "replace", "compress"]
  },
  {
    id: "hr-policies-ack",
    category: "People (HR)",
    title: "Read and accept company policies and the HR privacy notice",
    where: "My HR profile → Policies",
    when: "You were asked to accept a policy, or a new version of one, or the HR privacy notice.",
    steps: [
      "Open My HR profile → Policies. The privacy notice is first, then the company policies that apply to you.",
      "Choose Open the policy and read the file. Accept stays off until you have opened it.",
      "Tick the box, then choose Accept. The date and time are recorded against that version.",
      "When HR publishes a new version you are asked again; the earlier acceptance stays on record."
    ],
    notes: "Accepting is your own statement that you have read it. The app records that you opened the file and will not let you accept before that, but it cannot prove you read it. If a reload says Open the policy and read it before you accept it, open the file and try again. Which policies appear depends on your employment type and site. Policies you are not in scope for never show.",
    keywords: ["policy", "accept", "acknowledge", "privacy notice", "terms", "handbook", "new version", "acceptance"]
  },
  {
    id: "hr-my-tasks",
    category: "People (HR)",
    title: "Do the onboarding, exit or payroll tasks given to you",
    where: "My work → Checklist tasks",
    when: "You were assigned a task on a joining, exit or payroll checklist: for example IT setting up a laptop, or a manager signing off a handover.",
    steps: [
      "Open My work. The Checklist tasks card shows only when you have open tasks.",
      "Open a task to see what to do and by when.",
      "When it is finished, choose Mark done. Add a short note if the task asks for one.",
      "A task that needs a document stays blocked until that document is on file and verified. The task tells you why."
    ],
    notes: "You see only the tasks assigned to you, with no personal records attached beyond what the task needs. You also get an in-app notice when a task is assigned and a reminder when one is overdue.",
    keywords: ["task", "checklist", "onboarding task", "exit task", "assigned", "my work", "mark done", "overdue"]
  },
  {
    id: "hr-resign",
    category: "People (HR)",
    title: "Resign, and follow your notice period and last day",
    where: "My HR profile → Resignation card → Resign (the card is called Your exit once an exit exists)",
    when: "You want to resign, or you want to see the state of your notice period and last working day.",
    steps: [
      "Open My HR profile and find the Resignation card and choose Resign. Once an exit exists the card is called Your exit.",
      "Pick your proposed last working day. It defaults to the day your notice period ends. You may propose an earlier one, and you may add a reason.",
      "Send it. Your manager accepts first, then HR accepts and confirms the last day.",
      "The card shows the type, status and dates while it moves along. You can withdraw the resignation yourself while it is still Submitted.",
      "After the end of your last working day, in your own time zone, your account is switched off and you are signed out. This is checked every hour."
    ],
    notes: "A last day earlier than your notice period allows is not refused outright: HR needs a second person to approve a waiver of the notice, so it can take longer to be accepted. You never see HR's notes, the exit interview or whether you would be rehired. If HR started an exit for you, the card shows its type and dates once it is approved. Exits are part of Enterprise plans.",
    keywords: ["resign", "resignation", "notice period", "last working day", "last day", "exit", "withdraw", "leaving", "quit"]
  },
  {
    id: "hr-download-my-data",
    category: "People (HR)",
    title: "Download a copy of your HR data",
    where: "My HR profile → Download my data",
    when: "You want a copy of the HR information held about you.",
    steps: [
      "Open My HR profile and choose Download my data in the page header.",
      "Choose Download as JSON (for a program) or Download as PDF (for reading).",
      "The file downloads to your device. It can take a few seconds."
    ],
    notes: "The copy holds your account, HR profile, document list, policy acceptances, your own requests, your exit if there is one, probation status and payroll days. Sensitive values show hidden (last four characters) even here. The files themselves are not inside it: download those from Documents. You can download up to five times an hour. It works even when People (HR) is switched off.",
    keywords: ["download my data", "export", "my data", "copy of data", "subject access", "privacy", "dpdp", "gdpr", "json", "pdf"]
  },
  {
    id: "hr-my-payroll-days",
    category: "People (HR)",
    title: "See the days sent to payroll for you",
    where: "My HR profile → My payroll days",
    when: "You want to check the days your workspace sent to payroll for a past month.",
    steps: [
      "Open My HR profile and find My payroll days (it shows only when the payroll hand-off is on).",
      "Each locked month lists calendar, working, paid and loss-of-pay days, leave by type, half days, work-from-home days, late marks and overtime hours.",
      "If a figure looks wrong, ask your manager or HR to look at your attendance and leave for that month."
    ],
    notes: "TimeSphere sends days, not pay: it never calculates salary or shows a payslip. Only months that HR has locked appear, newest first. You never see another person's row, and bank details are never shown here.",
    keywords: ["payroll days", "payslip", "loss of pay", "lop", "paid days", "attendance days", "salary", "locked month"]
  },
  {
    id: "hr-probation-review",
    category: "People (HR)",
    title: "Review someone on probation",
    roles: ["MANAGER", "TEAM_LEAD", "HR", "HR_ADMIN", "ADMIN", "SUPER_ADMIN"],
    where: "My team → Probation reviews",
    when: "Someone on your team is on probation and a review is due.",
    steps: [
      "Open My team. The Probation reviews card lists reviews that are open or overdue.",
      "Open a review and give a rating from 1 to 5.",
      "Pick a recommendation: Confirm, Extend or End employment. Add what went well. If you recommend Extend or End employment, you must say what needs to improve.",
      "Submit. HR is told and decides what happens next."
    ],
    notes: "A review opens a week before it is due, and the last review falls on the day probation ends. Interim reviews that would land within a week of the end are folded into the final one. A review that is more than 30 days late drops off your card and stops reminding, but can still be written from the person's page. Once submitted a review cannot be edited or deleted. Your recommendation is advice: only HR confirms, extends or ends. You cannot review yourself. If a person has no manager, someone in HR writes it.",
    keywords: ["probation", "review", "confirm", "extend", "rating", "recommendation", "manager", "my team", "interim review", "final review"]
  },
  {
    id: "hr-team-resignations",
    category: "People (HR)",
    title: "Accept a resignation from your team",
    roles: ["MANAGER", "TEAM_LEAD", "HR", "HR_ADMIN", "ADMIN", "SUPER_ADMIN"],
    where: "My team → Resignations to accept",
    when: "Someone who reports to you has resigned and is waiting for your acceptance.",
    steps: [
      "Open My team. A Resignations to accept card shows each submitted resignation with the person's name, proposed last day and status.",
      "Choose Accept to record Accepted by the manager.",
      "HR then confirms the last working day. You do not set the date."
    ],
    notes: "You see the name, type, status and dates, never the reason or any HR notes. If you do not respond, HR can accept without you after they are warned, so a manager who is away never stalls an exit. You cannot accept your own resignation: someone else handles it.",
    keywords: ["resignation", "accept", "manager", "my team", "notice", "exit", "reports", "direct report"]
  },
  {
    id: "hr-directory",
    category: "People (HR)",
    title: "Find a person's HR record and reveal a masked field",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > People directory",
    when: "You need to look up someone's HR record, or see a sensitive value HR is allowed to see.",
    steps: [
      "Open People > People directory. Search by name or employee code, and filter by status, department or other filters on the page.",
      "Open a person to see their profile, documents, policies, checklists and exit.",
      "Sensitive fields (bank account, PAN, legal name) are hidden. If you hold the permission to view sensitive data, a Show button appears; click it to see one value for a short time.",
      "Every Show is recorded: who looked, at whose data and when, never the value."
    ],
    notes: "Without the sensitive-view permission, the fields stay hidden and there is no Show button. Your own row opens My HR profile instead: nobody uses the People pages on their own record. Revealing is rate-limited, so a burst of Show clicks is slowed down. When People (HR) is switched off, you can still read the directory; changes are paused.",
    keywords: ["directory", "people", "find person", "reveal", "show", "masked", "hr record", "search", "employee code", "sensitive view"]
  },
  {
    id: "hr-approvals",
    category: "People (HR)",
    title: "Approve or reject HR requests (a second person checks every sensitive change)",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > HR approvals",
    when: "A request is waiting for your decision, or you want to ask for a change on someone's behalf.",
    steps: [
      "Open People > HR approvals. Requests are listed with their kind, the person and how long they have waited.",
      "Open one. Sensitive values show hidden. If you may reveal them and need to compare, use Show; it is recorded.",
      "Choose Approve or Reject. A rejection needs a reason that the requester can read.",
      "To make a request yourself, use the person's page. Probation requests are made from the Probation view."
    ],
    notes: "The person who asked can never approve it, and neither can the person it is about. If nobody else can approve, only a super admin may, and only if the workspace allowed that fallback and no other approver exists. Approval is checked again at the moment it is applied: a request that no longer matches the record (for example the person's details changed since) is refused with a message to ask again. Requests about you, such as your own exit or probation, never appear in your inbox. A request expires after 14 days.",
    keywords: ["approve", "reject", "approvals", "request", "maker checker", "second person", "decision", "pending", "inbox", "expire"]
  },
  {
    id: "hr-documents-verify",
    category: "People (HR)",
    title: "Verify HR documents and follow expiry dates",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > HR documents",
    when: "People have uploaded documents that need checking, or you want to see what is about to expire.",
    steps: [
      "Open People > HR documents. The list shows each document's person, type and status.",
      "Open a Pending document, check it, then choose Verify or Don't accept. A rejection needs a reason; the person is told.",
      "Use the Waiting to be checked and Expiring tabs; Expiring shows documents whose expiry date is coming up. Reminders go out by email without naming the document type or date.",
      "On a person's Documents tab, choose View to open a document in a side panel. The panel shows its status, how much the upload was compressed, and Download, New version and Delete.",
      "The panel's Version history lists every version with who uploaded it and when, its status, who checked it and the reason. Choose View to open an older one, or Restore to make it the current version again.",
      "Delete is in the ⋯ menu. A deleted document leaves the list but is kept: tick Show deleted and choose Restore from the ⋯ menu to bring it back. To remove it for good, choose Request purge.",
      "To set up what people must upload, see \"Edit checklist templates and document types\"."
    ],
    notes: "Only HR with HR manage access and super admins can delete documents, see version history and restore versions; employees can view, download and upload new versions of their own documents but cannot delete them or see older versions. Restricted and medical types keep their extra permission. You cannot check a document you uploaded or one about yourself, and a decision is final: the person uploads a new version instead. You can upload on someone's behalf from their own page, but not on your own record: use My HR profile for that. Medical documents need an extra permission. Files stay encrypted, and the original file name is never kept. The workspace has a storage quota; if an upload is refused for size, free space by purging deleted files or ask your admin.",
    keywords: ["verify document", "reject document", "expiry", "expiring", "document check", "upload for", "storage", "quota", "medical", "view document", "version history", "restore version", "delete document", "compression"]
  },
  {
    id: "hr-onboarding",
    category: "People (HR)",
    title: "Add a new joiner and turn them into an employee",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Onboarding",
    when: "Someone has been offered a job and you want to prepare their joining before they have an account.",
    steps: [
      "Open People > Onboarding and choose Add joiner and enter name, personal email, phone and planned join date. Status starts as Offered.",
      "Choose Mark offer accepted when they accept. This needs a free seat on your plan; if none is free the app tells you.",
      "Optionally start their joining checklist, and upload their documents from the joiner's page.",
      "When they join, choose Convert to employee. Enter their work email, employee code and join date, and pick a checklist template if you want one.",
      "The joiner becomes an employee, receives a one-time password and must choose their own on first sign-in. Their joiner documents and checklist carry over.",
      "If they do not join, choose Withdraw."
    ],
    notes: "A joiner is not yet a user, so their personal contact details are personal data of someone outside the workspace. Only people with HR view access can see them. Converting happens once: a joiner already converted cannot be converted again. Starting this needs HR manage and view permissions. To answer a candidate who asks for their data, choose Download candidate data on the joiner's page (JSON or PDF; needs HR view and manage, and not for someone who has already joined). HR hands the file over: TimeSphere never sends it to the candidate, and each download is recorded in the data access log. If it says We couldn't check your allowance just now, try again in a moment. The onboarding module is part of Team and Enterprise plans.",
    keywords: ["pre-joiner", "joiner", "offer", "onboarding", "convert", "new hire", "employee code", "join date", "seat", "candidate"]
  },
  {
    id: "hr-checklists",
    category: "People (HR)",
    title: "Run joining, exit and payroll checklists",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Checklists",
    when: "You want to see, start or follow a checklist for a person or a payroll month.",
    steps: [
      "Open People > Checklists. Runs are listed with progress and what is overdue.",
      "To start one for an employee, open the person and choose Start joining checklist, then Start checklist in the dialog and pick the template. Joiners start theirs from their own page. An exit checklist starts by itself when an exit is accepted, or from the exit page with Start a checklist, and a payroll checklist when a month is sent for lock.",
      "Open a run to see its tasks, each with an owner (HR, IT, Manager, Employee, Finance or Admin), due date and status.",
      "Mark tasks done on behalf of their owners if needed, or reopen one. When every task is done the run completes by itself.",
      "A task that needs a document stays blocked until it is verified; the task says so."
    ],
    notes: "The task owners are labels, not permissions: a task goes to the people the template names. Overdue tasks appear in a daily digest to HR. If a task is blocked because a document is missing, send the person to My HR profile → Documents. Only one open run per person for each kind is allowed. Notes on tasks are HR data: keep them to what the task needs.",
    keywords: ["checklist", "onboarding checklist", "exit checklist", "payroll checklist", "task", "run", "template", "overdue", "progress"]
  },
  {
    id: "hr-probation-hr",
    category: "People (HR)",
    title: "Confirm, extend or end someone's probation",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "Attendance > Organisation > Probation (also linked from People > People directory)",
    when: "A probation review has come in, or a probation end date is close.",
    steps: [
      "Open Attendance > Organisation > Probation (the Organisation tab shows for HR when probation tracking is on in Workspace Settings > Attendance & Leave) and read the manager's reviews. Reviews are advice; you decide.",
      "To confirm, choose Confirm probation. The person is told.",
      "To extend, choose Request extension and pick the new end date (it must be later than the current one and within a year of today). A second person with approval rights has to approve it, like any sensitive request.",
      "To end employment during probation, choose End employment. It becomes an exit of type Ended during probation, after a second person approves it.",
      "Once an extension is approved the end date and the final review move with it."
    ],
    notes: "You can confirm or request an extension without any review submitted; the app warns you but does not stop you. The exception: once an extension is approved and its new end has not passed, confirming needs the extended final review to be submitted. Otherwise you see \"This probation was extended, so the final review is needed before confirming\", and an HR approver can choose Confirm anyway with a reason (3 to 500 characters), which is recorded. An already confirmed person cannot be extended. A probation request about you never appears in your inbox, and you cannot make or approve one about yourself. Changing the workspace probation months later does not move existing people's end dates: the current end date is kept for everyone still on probation.",
    keywords: ["probation", "confirm", "extend", "terminate", "end probation", "extension", "hr", "end date", "probation review"]
  },
  {
    id: "hr-exits",
    category: "People (HR)",
    title: "Record and accept exits, waive notice, hold the exit interview, hand off full and final",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Exits",
    when: "Someone is leaving: they resigned, you are ending their contract, or you need to finish the paperwork.",
    steps: [
      "Open People > Exits. Open exits are listed with type, status, last day and notice.",
      "To record a resignation for someone, choose Record an exit, pick Resignation and enter the date their letter was handed in (up to 30 days back). You can pick any active person, including managers, admins and other HR people. Usually the person submits their own resignation from My HR profile.",
      "To accept one, open it and choose Accept, with the last working day. If their manager has not accepted yet, the app asks \"Accept without the manager?\" and you confirm.",
      "If the last day is earlier than the notice period allows, choose Ask for a notice waiver. A second person approves it.",
      "To change the last day later, choose Change last day on the exit. To end a contract or start a termination, choose Record an exit and pick the kind; both need a second person's approval.",
      "Choose Record interview for the exit interview (five fixed questions) and whether they are eligible for rehire. Only HR can see these.",
      "When the last day is near, choose Mark inputs handed off, then Ask for sign-off, for the full and final settlement. A second person signs off.",
      "Once the last working day is over in the person's own time zone (checked every hour, not at a fixed time), the account is deactivated and their sessions end."
    ],
    notes: "You cannot act on your own exit, and your own exit never appears in the list for you. The workspace's only active super admin cannot have an exit recorded: make someone else a super admin first. An exit that is no longer open is refused with \"already decided or withdrawn\". After acceptance you can rescind it before the last day: a resignation by any HR manager, an HR-started exit by an approver who did not ask for it. Rescinding clears the last day. Once a person's records are erased under retention, exit changes for them are refused. Exits are part of Enterprise plans.",
    keywords: ["exit", "resignation", "termination", "notice period", "waiver", "last day", "exit interview", "full and final", "f&f", "rehire", "offboarding", "deactivate"]
  },
  {
    id: "hr-payroll",
    category: "People (HR)",
    title: "Send a payroll month for lock, export it to your provider, and re-open it",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Payroll",
    when: "A month is over and you need to send attendance and leave days to your payroll provider.",
    steps: [
      "Open People > Payroll and choose the month. A month that is not over everywhere shows Not over yet and cannot be sent.",
      "Review the figures. Resolve anything pending, or choose to send anyway with a note (up to 500 characters) for the checker.",
      "Choose Send for lock approval. The state becomes Waiting for lock approval.",
      "A second person with approval rights opens the month. They see who joined and who left in the month (their own row is highlighted if they are in it), then approve or send it back with a reason. You can cancel your own request.",
      "On approval the month becomes Locked, with a version number. The figures are saved and cannot change.",
      "Choose Export, pick your provider's format, and download the file. Bank and PAN columns appear only if the workspace allows them and you have permission; every such download is recorded and the other approvers are told.",
      "If a locked month must change, choose Ask to re-open on the locked month. A second person approves it, the month goes back to Open, and the next lock is a new version. Changes after a lock are shown as corrections, and the full and final inputs file covers leavers."
    ],
    notes: "TimeSphere sends days, not pay: it never calculates salary or produces a payslip. You can never approve the lock you asked for, even as super admin. If you lock or re-open a month you are in yourself and your own figures changed since the last lock, someone else must approve. If no approver is left, the month shows No one can approve this: turn on Let a super admin approve in HR settings or give the approver role to someone else; with that setting on it shows Only a super admin can approve this (fallback). If the figures changed after you sent them, the approval is refused with \"figures changed\" and you send again. A request older than 14 days shows as Expired. The provider formats are starting points: check the first file against your provider. Payroll is part of Enterprise plans. Exports are recorded in the data access log.",
    keywords: ["payroll", "lock month", "re-open", "export", "provider", "payslip", "loss of pay", "f&f", "leavers", "bank", "pan", "hand-off", "two person"]
  },
  {
    id: "hr-policy-library",
    category: "People (HR)",
    title: "Publish a policy and see who still has to accept it",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Policy library",
    when: "You want to publish or update a company policy or the HR privacy notice and follow who has accepted.",
    steps: [
      "Open People > Policy library and choose New policy. Step 1: upload a PDF or Word (.docx) file, pick a starter template (leave, code of conduct, POSH, remote and hybrid work, IT and acceptable use, travel and expenses), or start blank.",
      "With a file, choose Draft with AI to have the workspace AI lay it out in the standard sections (purpose, scope, policy, procedure and approvals, responsibilities, exceptions, review and effective date), or Use my file as-is to publish the PDF unchanged (PDF only; a Word file must be drafted or saved as PDF first).",
      "Step 2: review and edit the title, description and every section. Sections your file did not cover are marked Not found in your file: write them or leave them empty. Starter templates are starting points to adapt, not legal advice.",
      "Step 3: choose who it applies to (employment types and sites; empty means everyone) and Save. Saving creates the policy and publishes the reviewed draft as its first version (as a PDF).",
      "Publish a version by uploading the file (PDF, PNG, JPEG or WebP, up to 10 MB). Everyone in scope is asked to accept it.",
      "For the privacy notice, edit the text and publish. Each new version asks everyone again.",
      "Open a policy to see who has accepted and who is still pending, by name.",
      "To stop asking, archive the policy. Past versions and acceptances stay on record."
    ],
    notes: "The AI never publishes: nothing is asked of anyone until you save. Your uploaded file is read for its text and not kept, unless you use it as-is. If AI is off or out of budget for your workspace, use the file as-is or start from a template or blank. Changing a title, description or scope does not make a new version; only publishing a file does. Counts follow today's people: a joiner, a site move or a leaver shows on the next read. Publishing needs the HR configure permission, and viewing the acceptances needs HR view; HR people without configure can read but not publish. Acceptance records hold the date and the IP address kept as evidence. The screen does not show the IP address, but the matching Audit log row does, to people with HR view. The policy library is part of the documents module.",
    keywords: ["policy", "publish", "acceptance", "privacy notice", "version", "scope", "archive", "pending", "acknowledge", "library", "template", "ai draft", "posh", "word", "upload"]
  },
  {
    id: "hr-settings",
    category: "People (HR)",
    title: "Switch on People (HR) and set notice, probation, retention and payroll rules",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "People > HR settings",
    when: "You are setting up People (HR) for the first time or changing a workspace rule.",
    steps: [
      "Open People > HR settings (a super admin can also reach it from Workspace Settings > People (HR)).",
      "Switch on the modules your plan includes: core, documents, onboarding, offboarding and payroll. A module your plan does not include shows as not included.",
      "Set the notice period by employment type, and probation: whether it is on, the number of months and the review checkpoints in days.",
      "Set how many years HR records are kept after someone leaves, and whether payroll exports may include bank and PAN.",
      "Choose whether a super admin may stand in as the second person when no one else can approve.",
      "Save. Changes apply to future requests, not to ones already pending."
    ],
    notes: "Plans: Team includes core, documents and onboarding; Enterprise adds probation reviews (they need the HR policies plan feature), offboarding and payroll. Switching a module off pauses changes; reads and Download my data keep working. The default retention period is a placeholder: confirm it with your counsel before relying on it. An exit's notice end is stored when it is submitted, so a later change does not move a pending exit. In the same way, changing the number of probation months only applies to people who start probation afterwards: everyone already on probation keeps the end date they had.",
    keywords: ["settings", "switch on", "enable", "modules", "notice period", "probation months", "retention", "payroll format", "bank in export", "hrms setup"]
  },
  {
    id: "hr-templates",
    category: "People (HR)",
    title: "Edit checklist templates and document types",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "People > HR templates; People > Document types",
    when: "You want to change what a joining or exit checklist contains, or what documents people must upload.",
    steps: [
      "Open People > HR templates. Templates are listed by checklist kind.",
      "Choose a template and edit its tasks: title, owner (HR, IT, Manager, Employee, Finance or Admin), due offset and, if needed, a document type that must be verified first.",
      "Save. A new version is created; checklists already running keep the version they started with. Templates are never deleted.",
      "For document types, open People > Document types. Add a type, say whether it needs verification, whether it expires and how long it is kept after someone leaves."
    ],
    notes: "A task cannot require a medical document. Templates and document types are audited but need no second person. Document types and their tasks follow the documents and onboarding modules.",
    keywords: ["template", "checklist template", "document type", "task owner", "version", "retention years", "requires verification", "edit"]
  },
  {
    id: "hr-retention",
    category: "People (HR)",
    title: "Review records past retention: hold or erase them",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Retention",
    when: "Records of former employees have passed the keep-until date and need a decision.",
    steps: [
      "Open People > Retention. The queue lists former employees whose records are due, with what is due.",
      "Open a case. Check what would be erased: only the due categories, never anything still within retention.",
      "Choose Hold to keep it for now with a reason, or open the preview and Erase.",
      "An erase needs a second person with approval rights. After approval it runs and is final.",
      "Below the queue, Needs an exit date lists former employees with no last working day. Choose Set exit date, pick the day (not in the future, not before they joined) and save; the change is recorded and they then follow the normal clock."
    ],
    notes: "Erasing replaces personal details with anonymised placeholders and removes files; it cannot be undone. The clock starts at the person's exit day. People with no exit date are listed under Needs an exit date (up to 500 are shown) and are not reviewed until HR sets one. Other records follow the record retention period in HR settings; documents follow their own type's period. Confirm periods with your counsel. You never see a case about yourself.",
    keywords: ["retention", "erase", "delete", "anonymise", "hold", "former employee", "dpdp", "gdpr", "right to erasure", "records"]
  },
  {
    id: "hr-access-log",
    category: "People (HR)",
    title: "See who opened people's personal data",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Data access log",
    when: "You need to know who revealed, opened or downloaded someone's personal data, and when.",
    steps: [
      "Open People > Data access log. It lists the last 30 days, newest first.",
      "Use Dates, Who, Whose data and Kind to narrow it. Kind can be All kinds, Revealed fields, Opened records, Opened documents, Downloads and exports, Payroll files or This log. On a phone, these are under the Filters button.",
      "People looking at their own data are hidden by default; turn on Include people's own data to see them.",
      "Choose Load more for older rows.",
      "Choose Download CSV to save what the filters match (up to 10,000 rows, and ten downloads an hour; narrow the filters if it is more)."
    ],
    notes: "The log shows what was accessed, never the value. Each row shows the time, who, what, whose data, a detail such as a field name or document type, the device (for example Chrome on Windows) and the IP address, each shown as Not recorded when unknown. Opening a person's HR profile, a candidate or an exit record is logged as Opened a person's HR profile, Opened a candidate's details or Opened an exit record, once an hour for each person you open; the People list itself is not logged. Rows about your own personal data are hidden from you; other HR admins, if there are any, can see them. Payroll files that include bank and PAN carry a Bank and PAN mark. Only HR admins can read it, and every visit and download of the log is itself recorded in the log. Ask AI can never read it. Rows are deleted after the number of years set in HR settings under Keep data access log rows for this many years (default 7, from 1 to 50); other audit records are not affected. If a download or reveal says We couldn't check your allowance just now, wait a moment and try again.",
    keywords: ["access log", "audit", "who opened", "reveal", "export log", "pii", "personal data", "data access", "report", "csv"]
  },
  {
    id: "hr-roles-setup",
    category: "People (HR)",
    title: "Give someone the HR or HR Admin role, and what each can do",
    roles: ["SUPER_ADMIN"],
    where: "Users → edit a user → Role",
    when: "You are choosing who runs People (HR) in your workspace.",
    steps: [
      "Open Users and edit the person. Choose HR or HR Admin as their role (or add it as a held role).",
      "HR can view people and records, verify documents, manage onboarding, checklists, exits, probation and payroll, and read the policy library.",
      "HR Admin can do everything HR can, and also approve sensitive requests, edit templates and settings, publish policies, review retention and read the data access log.",
      "Make sure at least two people hold an approval-capable role, so no change waits for someone who is away.",
      "Check People > HR settings afterwards to switch on the modules you want."
    ],
    notes: "HR and HR Admin people also keep everything an employee has. Managers see only their own team's probation reviews and resignations. A plain Admin role has no People (HR) access by default. Nobody can approve a change they asked for. If your workspace is small, you can allow the super admin to be the second person in HR settings.",
    keywords: ["hr role", "hr admin", "assign role", "permissions", "who can", "approver", "second person", "roles", "set up"]
  }
];

/** True when this article is visible to the given role. Absent `roles` means everyone.
 *  HR and HR_ADMIN also see every EMPLOYEE article: HR staff carry the EMPLOYEE baseline (they log
 *  time and raise tickets like anyone else, spec S8). The two names are inlined rather than taken
 *  from `HR_ROLES`: `index.ts` re-exports this file, so a VALUE import from it would be an ESM cycle. */
export function helpArticleVisible(article: HelpArticle, role: RoleName): boolean {
  return (
    !article.roles ||
    article.roles.includes(role) ||
    ((role === "HR" || role === "HR_ADMIN") && article.roles.includes("EMPLOYEE"))
  );
}

export function visibleHelpArticles(role: RoleName): HelpArticle[] {
  return HELP_ARTICLES.filter((a) => helpArticleVisible(a, role));
}

/**
 * The one search both surfaces use. Deliberately boring: lower-cased substring scoring with the
 * title worth most, then keywords, then body text. No stemming, no fuzz — an FAQ search that
 * returns something surprising is worse than one that misses a typo, and every term here was
 * chosen to be typed exactly ("SCIM", "SOP", "approve").
 */
export function searchHelpArticles(query: string, role: RoleName): HelpArticle[] {
  const visible = visibleHelpArticles(role);
  const q = query.trim().toLowerCase();
  if (!q) return visible;

  const terms = q.split(/\s+/).filter((t) => t.length > 1);
  const scored = visible
    .map((a) => {
      const title = a.title.toLowerCase();
      const body = `${a.when} ${a.where} ${a.steps.join(" ")} ${a.notes ?? ""}`.toLowerCase();
      let score = 0;
      for (const t of terms.length ? terms : [q]) {
        if (title.includes(t)) score += 5;
        if (a.keywords.some((k) => k.includes(t))) score += 3;
        if (a.category.toLowerCase().includes(t)) score += 2;
        if (body.includes(t)) score += 1;
      }
      return { a, score };
    })
    .filter((x) => x.score > 0);

  return scored.sort((x, y) => y.score - x.score).map((x) => x.a);
}
