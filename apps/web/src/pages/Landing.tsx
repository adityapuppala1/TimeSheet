/**
 * WHAT: the public marketing page — hero, why, the "one record" argument, a day in the product,
 * modules, differentiators, a product tour with real screenshots, connectors, the SaaS model, the
 * AI-trust story, security, a capability grid, pricing (a seat slider, three cards with short lists, a
 * full comparison modal), an FAQ and a closing call to action. The section components live in
 * components/marketing/landing/; this file holds the data arrays they render. The only request it
 * makes is the signup-status check that decides whether trial buttons lead anywhere.
 *
 * WHY IT MUST STAY HONEST: this is the one page most likely to drift into overpromising. It has
 * done exactly that before — the Enterprise tier once advertised "SCIM provisioning" and
 * "per-department AI limits" that were never built. Treat every claim here as something to check
 * against the real feature set before merging, not against what "sounds right" for a SaaS page.
 * The same rule governs components/marketing/PricingDialog.tsx. There are deliberately no customer
 * logos, testimonials or usage statistics anywhere on this page: there are none to cite.
 *
 * WHY THE TIER BADGES ARE DERIVED: a card that says "Enterprise" while `PLAN_TIER_LIMITS` grants
 * the capability to Team (or the reverse) is the exact failure PricingDialog.tsx was rewritten to
 * prevent — those gates FAIL CLOSED, so an over-generous badge means a customer is refused at the
 * moment they try to use what they bought. `lowestTierFor` reads the same constant the control
 * plane seeds, so the two cannot disagree.
 *
 * WHY THE SCREENSHOTS ARE GENERATED, NOT PASTED: /product/*.png come from
 * tests/e2e/screenshots.spec.ts, which re-shoots them from the running app. Hand-taken marketing
 * images go stale silently and keep selling a screen that has since been redesigned.
 *
 * ANIMATION BUDGET: CSS transitions and one IntersectionObserver per section (see
 * components/marketing/Reveal.tsx). No animation library — the previous version imported
 * framer-motion to translate two elements by 14px on mount.
 *
 * WHO renders this: `App.tsx`'s `/` (public, unauthenticated) route.
 */
import { planTierPriceLabel, SELF_SERVE_TRIAL_DAYS, SELF_SERVE_TRIAL_TIER } from "@timesheet/shared";
import {
  BookOpen,
  Calculator,
  Brain,
  Activity,
  BarChart3,
  Bell,
  Bot,
  Building2,
  CalendarCheck,
  CloudSun,
  Images,
  CalendarRange,
  ClipboardCheck,
  Clock,
  Coins,
  Cpu,
  CreditCard,
  Eye,
  FileCheck2,
  FileSearch,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  FolderTree,
  GanttChartSquare,
  Gauge,
  GitBranch,
  GitPullRequest,
  HardDrive,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  Lock,
  LogIn,
  Mail,
  MapPin,
  MessageCircle,
  MessagesSquare,
  Presentation,
  Scale,
  ScanFace,
  Smartphone,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Target,
  Ticket,
  Timer,
  TrendingUp,
  UsersRound,
  Wallet,
  WifiOff,
  Workflow,
  HeartPulse
} from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { useSignupStatus } from "../hooks/use-signup-status";
import { DeploymentDialog } from "../components/marketing/DeploymentDialog";
import { PricingDialog } from "../components/marketing/PricingDialog";
import { Reveal } from "../components/marketing/Reveal";
import { FeatureExplorer } from "../components/marketing/FeatureExplorer";
import { firstSentence } from "../components/marketing/moats";
import { ClosingSection } from "../components/marketing/landing/ClosingSection";
import { FaqSection } from "../components/marketing/landing/FaqSection";
import { SectionHead } from "../components/marketing/landing/SectionHead";
import { LandingFooter } from "../components/marketing/landing/LandingFooter";
import { PricingSection } from "../components/marketing/landing/PricingSection";
import { AiModulesSection } from "../components/marketing/landing/AiModulesSection";
import { AutomationSection } from "../components/marketing/landing/AutomationSection";
import { IntakeSection } from "../components/marketing/landing/IntakeSection";
import { AiSection } from "../components/marketing/landing/AiSection";
import { ConnectSection } from "../components/marketing/landing/ConnectSection";
import { DifferentiatorsSection } from "../components/marketing/landing/DifferentiatorsSection";
import { FeatureMarquee } from "../components/marketing/landing/FeatureMarquee";
import { HeroShot } from "../components/marketing/landing/HeroShot";
import { HeroSection } from "../components/marketing/landing/HeroSection";
import { DayInTimeSphere, type DayStepId } from "../components/marketing/landing/DayInTimeSphere";
import { LandingNav } from "../components/marketing/landing/LandingNav";
import { ModulesSection, type ModuleCopy, type ModuleId } from "../components/marketing/landing/ModulesSection";
import { OneRecord, type RecordNode } from "../components/marketing/landing/OneRecord";
import { SaasSection } from "../components/marketing/landing/SaasSection";
import { SecuritySection } from "../components/marketing/landing/SecuritySection";
import { ProofStrip } from "../components/marketing/landing/ProofStrip";
import { TourSection } from "../components/marketing/landing/TourSection";
import { WhySection } from "../components/marketing/landing/WhySection";
import { lowestTierFor, TIER_LABEL, type CapabilityGate } from "../components/marketing/landing/tier-gates";

/** Any lucide glyph. Typed off a concrete one so the icon fields stay checked without importing
 *  lucide's internal component type. */
type Icon = typeof Clock;

/* ------------------------------------------------------------------ *
 * Content lives as data at the top so a claim can be audited without
 * reading JSX, and so nothing gets buried mid-markup where a review
 * would miss it.
 * ------------------------------------------------------------------ */

/** The product tour. Each entry points at a real captured screen. */
const TOUR = [
  {
    id: "dashboard",
    label: "Dashboard",
    icon: LayoutDashboard,
    title: "Everyone opens to what's theirs",
    body: "An engineer sees today's timeline and what's still unlogged. A manager sees the queue waiting on them and which SLA timers are running down. Same page, different job — nobody hunts through menus for their own work. My work will also write your stand-up: a short recap of your own tickets, comments and hours over the last day or week, from those records and nothing else.",
    image: "/product/dashboard.png"
  },
  {
    id: "tickets",
    label: "Tickets",
    icon: LayoutGrid,
    title: "Tickets that arrive already sorted",
    body: "List, Board, Timeline and Calendar in one Views Bar; group by status, project or sprint and add a ticket straight into the group; change a status from the row; open a ticket into two columns with the thread beside the fields. Checklists, cross-ticket links, and a Dev tab wired to your real repositories. Items that came in by email or chat carry an intake badge, and AI-classified ones show a Review badge until a human agrees.",
    image: "/product/tickets.png"
  },
  {
    id: "insights",
    label: "Insights",
    icon: TrendingUp,
    title: "The numbers a standup actually needs",
    body: "Velocity, cycle-time distribution, SLA compliance, workload heatmaps, estimate-versus-actual. Computed from the same rows the approvals ran against, so the dashboard and the invoice can't disagree.",
    image: "/product/insights.png"
  },
  {
    id: "timesheet",
    label: "Timesheet",
    icon: CalendarCheck,
    title: "Logging time that fights back",
    body: "Project, module and submodule pickers, overlap detection, daily-cap warnings, and a rich task editor with attachments — plus a running total, so the entry is right before it's submitted rather than after a manager sends it back.",
    image: "/product/timesheet.png"
  },
  {
    id: "security",
    label: "Security",
    icon: ShieldCheck,
    title: "A fix isn't fixed until a scan says so",
    body: "Your CI posts SAST, DAST, secrets, supply-chain, SonarQube and lint results to your own webhook. They route to the module that owns the file, and resolving one is a claim: the next scan by that same tool either proves it or reopens the ticket with the evidence. This product never runs a scanner itself, so nothing new gets access to your code.",
    image: "/product/security.png"
  },
  {
    id: "settings-ai",
    label: "AI controls",
    icon: SlidersHorizontal,
    title: "One screen that governs every model call",
    body: "Your key, your provider, your budget ceiling, and a separate switch for each AI capability. Plus the quality loop: what the AI actually said, what a human said it should have said, and whether the last prompt change helped.",
    image: "/product/settings-ai.png"
  },
  {
    id: "goals",
    label: "Goals",
    icon: Target,
    title: "Progress that measures itself",
    body: "Wire an objective to something the workspace already records — approved hours, billed spend, tickets closed, on-time rate, SLA escalations, project risk — and it reports its own progress. An override keeps the receipt: who, when, why, and what the measurement said at that moment.",
    image: "/product/goals.png"
  },
  {
    id: "agents",
    label: "AI teammates",
    icon: Bot,
    title: "A roster, not a black box",
    body: "Six ready teammates — Triage, Planner, Risk watch, Security desk, Reporter, Load balancer — each named, scoped to capabilities this workspace already runs, and off until you switch it on. Its work lands on the same ledger as everyone else's: what it did, what it cost, what human time it displaced.",
    image: "/product/agents.png"
  },
  {
    id: "agents-office",
    label: "Agents Office",
    icon: Building2,
    title: "Watch the teammates work",
    body: "The roster as a small 3D office: each teammate is a person whose ring shows whether it is working, idle, off or needs a look. Hand-offs between runs draw a line from one desk to the next, two runs on the same item meet in the meeting room, queues stack up at a desk — and a timeline replays the last 24 hours. Illustrative touches are labelled as such; the work they sit on is real.",
    image: "/product/agents-office.png"
  },
  {
    id: "studio",
    label: "Workflow Studio",
    icon: Workflow,
    title: "Automation you can read",
    body: "A trigger, then steps, written as a list you can review — with a canvas beside it that can never disagree. Every flow states the authority it actually resolves to, you can replay it against your own recent triggers before it goes live, and a flow with a problem cannot be switched on: the reason is quoted on the card.",
    image: "/product/studio.png"
  },
  {
    id: "practice-update",
    label: "Weekly update",
    icon: Presentation,
    title: "The Monday email nobody has to write",
    body: "Products, POCs, bug work, security and training — each initiative with an owner, a status colour and what actually moved, over figures counted from this workspace rather than typed into a form. The prose is drafted around those figures and every field is yours to edit before it sends; with AI off, the whole document still renders from the facts alone.",
    image: "/product/practice-update.png"
  },
  {
    id: "requirements",
    label: "Requirements",
    icon: FileText,
    title: "A spec, then the tickets that build it",
    body: "An AI interview turns an idea — or a PRD you already have — into a structured document: scope, features, architecture, timeline. It asks about what is missing rather than inventing it, exports as a client-grade PDF or Word file, and turns into real tickets and goals in the same workspace. Documents and tickets relate in both directions, each side listing only what the reader is allowed to open.",
    image: "/product/requirements.png"
  },
  {
    id: "changes",
    label: "Changes",
    icon: ClipboardCheck,
    title: "Changes reviewed before they ship",
    body: "Request, assess, approve and review. Risk is derived from impact × likelihood rather than typed by whoever raised it, the approval chain is the workspace's own, and the register reports its own change-failure rate, emergency rate and approval turnaround.",
    image: "/product/changes.png"
  },
  {
    id: "buddy-chat",
    label: "Buddy Chat",
    icon: MessageCircle,
    title: "Chat next to the work",
    body: "Groups and one to one chats beside tickets and timesheets, with replies, reactions and checklists. A pasted ticket link shows as a card once an admin switches cards on. Off until a super admin switches Buddy Chat on, for the Team and Enterprise plans.",
    image: "/product/buddy-chat.png"
  },
  {
    id: "attendance-team",
    label: "Attendance",
    icon: CalendarCheck,
    title: "Who was in, who was off, day by day",
    body: "The Team calendar draws every person's day as present with hours, late, half day, absent, on leave, holiday or weekend, with a legend and a summary of attendance, late arrivals, leave days and absent days. A weekend, a holiday or approved leave is never counted as an absence. Off until an admin switches attendance on.",
    image: "/product/attendance-team.png"
  },
  {
    id: "attendance-person",
    label: "Person view",
    icon: UsersRound,
    title: "One person's week, and a way to undo a mistake",
    body: "Open anyone you can see for their attendance, average in-time, hours and late days, a seven-day strip and their activity by day. A super admin can revoke a punched day or an approved correction made in error; the reason is required, the person sees it, and it is kept in the audit log.",
    image: "/product/attendance-person.png"
  },
  {
    id: "ask-ai",
    label: "Ask AI",
    icon: MessagesSquare,
    title: "Answers as layouts, not walls of text",
    body: "Ask a question and the answer can come back as figures, a table or a chart, with a Based on line naming the screens it read and follow-up questions you can tap. Open it from a ticket, sprint or person and an Asking about chip says what it has in mind, and you can remove it. It reads as you, and only what you may open.",
    image: "/product/ask-ai.png"
  }
];

/** The five lenses the capability grid filters by. Order is the order of the chips. */
const FEATURE_GROUPS = ["Plan & forecast", "Track the work", "Report & prove", "AI, governed", "Platform & security"] as const;

/**
 * Each group's one-line promise and the real screen that shows it. Every `shot` is generated by
 * tests/e2e/screenshots.spec.ts from the running application — docs/MARKETING_PAGES.md forbids a
 * mock-up here, and a screenshot of a screen that does not exist is the most expensive kind.
 */
const FEATURE_GROUP_SHOTS = [
  {
    name: "Plan & forecast",
    blurb: "Timelines, capacity and budgets that answer to logged hours.",
    shot: { src: "/product/goals.png", alt: "Goals: each objective with its progress bar, the source each figure is computed from, and the owner." }
  },
  {
    name: "Track the work",
    blurb: "Tickets, sprints and the intake that fills them.",
    shot: { src: "/product/tickets.png", alt: "The tickets board: grouped rows with status pills, assignees, SLA timers and the view switcher." }
  },
  {
    name: "Report & prove",
    blurb: "Exports, attestations and evidence a client can check.",
    shot: { src: "/product/insights.png", alt: "Insights: utilisation and velocity charts over a chosen range, with the per-project breakdown beneath." }
  },
  {
    name: "AI, governed",
    blurb: "Capabilities you switch on one at a time, on your own key.",
    shot: { src: "/product/settings-ai.png", alt: "Workspace settings, AI tab: the board of providers, spend against budget, capabilities and their autonomy levels." }
  },
  {
    name: "Platform & security",
    blurb: "A database per organisation, SSO, and a real audit trail.",
    shot: { src: "/product/security.png", alt: "Security insights: findings by severity and source, the risk score trend, and the tickets they are attached to." }
  }
] as const;

type FeatureGroup = (typeof FEATURE_GROUPS)[number];

interface Feature {
  icon: Icon;
  title: string;
  body: string;
  group: FeatureGroup;
  /** Present only when the capability is genuinely plan-gated in `PLAN_TIER_LIMITS`. */
  gate?: CapabilityGate;
}

const FEATURES: Feature[] = [
  {
    icon: GanttChartSquare,
    group: "Plan & forecast",
    gate: "ganttEnabled",
    title: "Plans, timelines and dependencies",
    body: "A real Gantt: hierarchy, four kinds of scheduling dependency with working-day lag, milestones, baselines and the critical path. Drag a bar to move it. If a date contradicts a dependency it says so and leaves your date alone — nothing is ever rescheduled behind your back, because there is no undo for a plan."
  },
  {
    icon: Gauge,
    group: "Plan & forecast",
    gate: "resourceMgmtEnabled",
    title: "Capacity you can check, not guess",
    body: "The workload board puts planned hours, actually-logged hours and contracted capacity on one axis, with bookings by working day and leave that reduces availability. That middle column is what a pure planning tool cannot show you: everything else in this category compares a plan against another plan, because estimates are all it holds."
  },
  {
    icon: Wallet,
    group: "Plan & forecast",
    title: "Budgets priced from real rates",
    body: "Burn and forecast-at-completion computed from the same approved rate snapshots a client-facing Verified Work Attestation reads, so an internal dashboard and a document a client might dispute can never disagree. The forecast stays blank until there is enough data to mean anything."
  },
  {
    icon: ShieldAlert,
    group: "Plan & forecast",
    title: "Project risk, scored from measured signals",
    body: "A 0–100 score built from schedule slip against baseline, budget forecast, blocked work, over-allocation, SLA breaches and rework — with the weights stated, the breakdown stored, and a snapshot taken nightly so you can see the trend. It works with AI switched off entirely; only the written summary needs a model."
  },
  {
    icon: Inbox,
    group: "Plan & forecast",
    gate: "approvalsEnabled",
    title: "Intake, blueprints and approvals",
    body: "Publish a request form to a link that needs no account; every submission becomes a ticket immediately. Save a project's shape as a blueprint and stamp it out against any start date. Route work items through sequential or parallel approvals, including external reviewers who get a single-use link rather than a half-real account."
  },
  {
    icon: Target,
    group: "Plan & forecast",
    gate: "goalsEnabled",
    title: "Goals whose progress reports itself",
    body: "Objectives and key results wired to something this workspace already records — approved hours, billed spend from rate snapshots, tickets closed, on-time delivery, SLA escalations. The number is computed, not typed into a status meeting. Where nothing comparable exists it says “not measurable yet” rather than showing 0%, and an override keeps the receipt: who set it, when, why, and what the measurement said at that moment."
  },
  {
    icon: Bot,
    group: "Plan & forecast",
    gate: "aiPmCopilotEnabled",
    title: "AI teammates you can name, scope and switch off",
    body: "Named agents assembled from the AI capabilities already running here, each owning its own — one capability, one owner, so two of them can never quietly do the same job. A teammate holds no licensed seat, cannot sign in, and has no mailbox. Every run shows what it was allowed to do, what it did, and what it cost, against a daily spend ceiling you set."
  },
  {
    icon: Building2,
    group: "Plan & forecast",
    gate: "aiPmCopilotEnabled",
    title: "An office you can watch them work in",
    body: "The Agents page opens on a 3D office where each teammate is a person: working, on duty, off, or asking for a look. Real hand-offs, meetings over a shared item and queued runs show as they happen, and a timeline replays the last 24 hours. What is only illustration is labelled SIMULATED or Idle, never passed off as work."
  },
  {
    icon: CalendarCheck,
    group: "Track the work",
    gate: "attendanceEnabled",
    title: "Attendance, holidays and missed-day reasons",
    body: "Off until an admin switches it on. Then a punch-in after login — optional (a banner) or mandatory — with location and a face check as separate, off-by-default options; managers see a map of who punched near which site but only a distance, and only a super admin ever sees coordinates; a street map is a separate opt-in. Holiday calendars adjust expected hours, an 11:00 reminder email can be muted per role, and a past working day with no entries asks for a reason from a dropdown (or Other). Punches arrive from the web, the API, a signed webhook, MCP, CSV or an HRMS/biometric feed, each record keeping its source, with source priority settling conflicts. Shifts (night shifts included) set each person's expected hours, managers can publish a weekly roster and approve shift swaps, and work sites can label, flag or block a punch by place. Employees can request a correction for a missed punch and claim weekly overtime, both approved by their manager, and a rotating single-use QR code on a kiosk screen lets people punch in from their own phone. Worked hours, overtime and short days, late-mark proposals a super admin confirms, forgotten punch-outs reminded or closed, a payroll-ready summary and daily register with a month lock, an absence score and pattern flag for managers, and an AI weekly summary that never sees names. Once it is on, the home dashboard and Reports show leave, holidays and missed punch-ins, and a day off is never counted as a gap."
  },
  {
    icon: UsersRound,
    group: "Track the work",
    gate: "hrmsCoreEnabled",
    title: "People (HR), opt-in and plan-tiered",
    body: "An HR module that stays off until a workspace switches it on. Team plans get an encrypted HR profile where a second person checks every bank, ID or legal-name change, a private document store with one document per type (a person asks HR to replace or remove one), policy acknowledgements, joining checklists, an equipment register, retention reviews with a two-person erase, and a Download my data export. Enterprise adds probation reviews, exits, a payroll hand-off file for your provider and pay records kept as you type them. Ask AI has no tool that reads HR records."
  },
  {
    icon: UsersRound,
    group: "Track the work",
    gate: "hrmsHiringEnabled",
    title: "Hiring, from request to day one",
    body: "A hiring request is approved, becomes a job, and goes on your own careers page or a private link. Candidates move across a board, with referrals and up to 50 résumés uploaded at once for a person to check before anyone is added. Interviewers get calendar invitations and lock in their feedback, an approved offer is accepted on a private link, and the new joiner gets a joining page before day one. AI never scores, ranks or rejects a candidate. Team plans run five open jobs at once; Enterprise has no limit and adds positions and a headcount plan."
  },
  {
    icon: Target,
    group: "Track the work",
    gate: "hrmsPerformanceEnabled",
    title: "Performance reviews with goals the manager agreed",
    body: "Each person writes weighted goals, the manager approves them and check-ins record progress. A review cycle collects the self review and the manager review, publishes results and asks the person to confirm they have read them. Enterprise adds peer feedback, calibration with a logged reason for every change, and improvement plans."
  },
  {
    icon: Inbox,
    group: "Track the work",
    gate: "hrmsHelpdeskEnabled",
    title: "HR help, and a private way to report harassment",
    body: "People raise a request with files, HR assigns it, replies and keeps internal notes, and categories carry target times. A serious concern goes separately to a named committee, and only the people allowed to read it can. Questions about policy can be answered by quoting a policy that applies to the person, when a super admin switches that AI help on."
  },
  {
    icon: Wallet,
    group: "Track the work",
    gate: "hrmsExpensesEnabled",
    title: "Expense claims from receipt to paid",
    body: "Claims with receipts, a second currency and a billable-to-client mark go through your own approval steps. Finance groups approved claims into a batch, downloads a CSV, pays in your bank and records the reference; the product moves no money. Reading an amount from a receipt with AI is optional and a person checks it."
  },
  {
    icon: Calculator,
    group: "Track the work",
    title: "Salary and tax for India, as a trial",
    body: "A trial, off by default and in no plan until a platform admin adds it to Team or Enterprise. A month's salary is worked out from dated rules, prepared by one person and approved by another, with how each figure came about; people choose a tax regime and declare claims with proofs. No payroll professional has checked the rules or the figures. TimeSphere moves no money and files no return."
  },
  {
    icon: FileText,
    group: "Track the work",
    gate: "hrmsOffboardingEnabled",
    title: "Leaving, without loose ends",
    body: "Resignations and notice periods, sign-off by each department, a handover list for open tickets, projects, team members and approvals, a due date for the final settlement, and relieving and experience letters as PDFs. The account is deactivated after the last working day. Attrition and the reasons people left can be downloaded. The settlement amount is worked out by your payroll provider, not here."
  },
  {
    icon: Bell,
    group: "Track the work",
    gate: "hrmsAnnouncementsEnabled",
    title: "News, surveys and training",
    body: "HR announcements to the whole company or chosen people, with a please-confirm and reminders. On Enterprise, short surveys that can be anonymous, with no result shown for fewer than five answers, and a training register with sessions, seats, due dates and certificates that expire."
  },
  {
    icon: BookOpen,
    group: "Track the work",
    gate: "hrmsLearningEnabled",
    title: "Courses with lessons and quizzes",
    body: "Video, documents, text, links, quizzes and SCORM packages, learning paths for new joiners and departments, a certificate at the end, and a register that shows who has done what. AI can write a first draft from a document, which a person checks before anyone sees it. Off until a workspace switches it on."
  },
  {
    icon: HeartPulse,
    group: "Track the work",
    gate: "hrmsBenefitsEnabled",
    title: "Benefits people can choose",
    body: "Health, accident and life cover, savings and allowances: yearly windows, new joiners and life events, family members and nominees, what the employee and the company each pay, and a monthly file of changes for the insurer to download."
  },
  {
    icon: MessageCircle,
    group: "Track the work",
    gate: "buddyChatEnabled",
    title: "Buddy Chat, next to the work",
    body: "Chat between colleagues, one to one and in groups, with threads, reactions, mentions, checklists, stickers and search. Files are checked for viruses before anyone else sees them. Once cards are switched on, a pasted ticket or sprint link shows as a card and a message can become a ticket. AI help can summarise what you missed or translate a message, each part off until switched on. No role opens a chat it is not in, unless a workspace switches on investigations; a reported message goes to reviewers. Encrypted in transit and in storage. Off until a super admin switches it on."
  },
  {
    icon: Smartphone,
    group: "Platform & security",
    title: "An installable app with notifications",
    body: "Put TimeSphere on a phone or a computer from the browser, with your name and logo and no app store. Notifications on a device are off until a super admin allows them and each person switches them on, and they name no content. It needs https and a connection."
  },
  {
    icon: FileSpreadsheet,
    group: "Track the work",
    title: "Payslips, final pay and year-end, in the same trial",
    body: "Part of the Salary and tax trial, off by default: a final settlement for leavers, the yearly statutory bonus after twelve approved months, opening and year-end figures, PDF payslips, My salary once a super admin lets people see their own, and files for the bank, provident fund, State Insurance and professional tax with an accounts journal. No payroll professional has checked it, it moves no money and files nothing, and the files are for checking only until official layouts are entered."
  },
  {
    icon: FileSearch,
    group: "Platform & security",
    gate: "buddyInvestigationsEnabled",
    title: "Investigations, for a serious case",
    body: "Named Buddy Chat conversations can be read for named dates, after two different approvers agree, for 14 days at most, and every opening is logged. One super admin proposes the approvers, a second, independent one confirms them, and three days pass. Asking, deciding and reading need a password sign-in. Off by default, and not every workspace can use it. Get legal advice first."
  },
  {
    icon: KeyRound,
    group: "Platform & security",
    title: "Choose what each role can use",
    body: "One page lists every module against every role. Switch a module or a part of it off for a role, see what depends on it, and view the product as that role before saving. It only takes access away, nothing is deleted, and super admins keep everything. Accounts marked External, such as an auditor or a client, are left out of attendance, leave, payroll and HR."
  },
  {
    icon: ShieldCheck,
    group: "Platform & security",
    title: "Uploads checked for malware",
    body: "Run ClamAV beside the product and switch scanning on: each upload is checked before it is stored. Files with a password and archives too large to check in full are refused, and so is everything while the scanner does not answer. The switch turns on only after a test with harmless samples passes. It is off until you set it up."
  },
  {
    icon: CalendarCheck,
    group: "Track the work",
    gate: "leaveManagementEnabled",
    title: "Leave you can approve, count and audit",
    body: "Leave types such as PL, CL and SL with accrual, carry-forward, half days and document rules, over a balance ledger. Requests go to the manager with an admin fallback and a super-admin override, with bulk approve; an HRMS can send leave in, either trusted or re-approved here. Leave reduces expected hours, managers get a team activity view, and Me, Team and Organisation analytics carry AI suggestions built only from k-anonymous aggregates. Comp-off for weekend and holiday work, approval cover while a manager is away, a private calendar feed and a monthly payroll CSV. Public API grants and leave webhooks included. A coverage warning when too many people are off the same day, a leave liability and lapse forecast, and employees can cancel their own leave on the day it starts."
  },
  {
    icon: CalendarCheck,
    group: "Track the work",
    title: "Birthdays, work anniversaries and a wishes wall",
    body: "A Celebrations page for the whole workspace: today's card, this week's cards that turn over to the message and the wishes, a calendar view that stacks busy days, and a table. One message per celebration, written once for everyone: by AI from a first name, the occasion and years of service only, or from hand-written templates, and any message that mentions an age is discarded. Anyone can leave a short wish; the person gets one notification, never an email. Day and month only; people who opt out are never shown. Off until an admin switches it on."
  },
  {
    icon: CloudSun,
    group: "Track the work",
    title: "A Home that knows your day",
    body: "Home opens under the sky of the hour, with the sun or moon on its arc and, once an admin allows it, the weather of where you are: city, feels like, wind, rain and the next hours. In the phone design, which a super admin switches on, it also greets people on their birthday or work anniversary and on the holidays of their own calendar, each with its own drawing. Admins can choose, edit or switch off the holiday ones."
  },
  {
    icon: Images,
    group: "Track the work",
    title: "Announcements, surveys and lessons with pictures and video",
    body: "Add up to six pictures, GIFs, videos and YouTube videos, each with a description for people who can't see it. Hashtags find what belongs together, and a mention tells a colleague once, in the app, if they may see the text. A YouTube video loads only after a tap, and only people who can see the text can open its files."
  },
  {
    icon: Workflow,
    group: "Plan & forecast",
    gate: "aiPmCopilotEnabled",
    title: "Workflows that state what they are allowed to do",
    body: "A trigger, then steps: an AI capability, a deterministic action, a condition, or a point where a named person must approve. A flow can never do more than its most restricted step, and the moment one step reads text from outside your workspace every later change becomes a suggestion instead of an action. Replay it against your own recent history before switching it on — the replay calls no model and writes nothing."
  },
  {
    icon: Scale,
    group: "Plan & forecast",
    gate: "aiPmCopilotEnabled",
    title: "What the AI cost, on the same books as human work",
    body: "Every agent run is recorded the way a timesheet is: attributed to a project, timed, and priced from real usage rather than estimated. Where your own approved hours give a baseline for comparable work, the human time it stood in for is measured too — and where they do not, it says so instead of guessing. Spend is broken out per teammate and per workflow, beside the total."
  },
  {
    icon: Target,
    group: "Plan & forecast",
    gate: "goalsEnabled",
    title: "Goals that measure themselves",
    body: "Objectives and key results wired to numbers the workspace already records — approved hours, billed spend from rate snapshots, tickets closed, on-time rate, SLA escalations, average project risk. \u201cNo data yet\u201d reads as words, never as 0%, and an override keeps the receipt: who, when, why, and what the measurement said at that moment."
  },
  {
    icon: LayoutDashboard,
    group: "Plan & forecast",
    title: "Dashboards you assemble, delivered by email",
    body: "Build a view from a fixed catalogue of tiles and schedule it daily, weekly or monthly to people who have no account. A shared dashboard stores a layout, never data — so each viewer still sees only what their own access allows, and delivery stops on its own if the sender leaves."
  },

  {
    icon: CalendarCheck,
    group: "Track the work",
    title: "Smart timesheets",
    body: "Hierarchical project / module / submodule picker, a searchable ticket picker, overlap detection, daily cap warnings, and a rich task editor with attachments. Mistaken drafts can be deleted; approved hours can't, because they're part of the billing record."
  },
  {
    icon: LayoutGrid,
    group: "Track the work",
    title: "Jira-style ticketing",
    body: "Kanban with drag-and-drop and manager swimlanes, labels, cross-ticket links, sub-task checklists, saved views, custom fields, and SLA due-dates that escalate on their own. Comments take @mentions of project members, and a comment can be assigned as an action item that shows on the assignee's My work until somebody ticks it resolved. Admin-defined statuses each declare which built-in state they behave like, so reports and exports never drift."
  },
  {
    icon: GitPullRequest,
    group: "Track the work",
    title: "Tickets that know about your repository",
    body: "Pick a repo, branch or pull request live from a connected GitHub account, or let a webhook match a branch named WEB-123-fix-login back to its ticket — GitLab, Bitbucket, Gitea, Forgejo and Azure DevOps post to the same receiver. An optional gate refuses to let a ticket reach Resolved while its latest CI run is failing."
  },
  {
    icon: MessagesSquare,
    group: "Track the work",
    title: "Report it where it was noticed",
    body: "Forward an email, or raise it from Slack, Microsoft Teams, Google Chat or Telegram — each becomes a properly routed, prioritized ticket and the bot answers in the thread it came from. Attached screenshots are read too. External content is explicitly framed as data, never as instructions."
  },
  {
    icon: Clock,
    group: "Track the work",
    title: "SLA + escalations",
    body: "Configurable approval and resolution SLAs for both timesheets and tickets. Breaches escalate up the reporting line automatically — nobody has to notice one manually."
  },
  {
    icon: Inbox,
    group: "Track the work",
    title: "An inbox, not just a bell",
    body: "Notifications become a queue you work through: mark done, snooze until later today, tomorrow or next week — a snoozed item comes back on its own. Today's brief counts what actually needs you — due, blocked, awaiting sign-off — from the same definitions the pages behind them use. Nothing in it is generated."
  },
  {
    icon: WifiOff,
    group: "Track the work",
    title: "It tells you when it's down",
    body: "The app polls its own backend. One dropped request shows a quiet warning; a real outage pauses the interface rather than letting you type into a void. It resumes on its own, keeping what you had entered."
  },

  {
    icon: FileCheck2,
    group: "Report & prove",
    title: "Verified Work Attestations",
    body: "A signed, page-numbered PDF of approved, identity-verified work for a project and period — hours, contributors, approvers and the rate that applied at approval — that you can hand a client, or share as a link they open without an account."
  },
  {
    icon: TrendingUp,
    group: "Report & prove",
    title: "Insights dashboard",
    body: "Velocity, SLA compliance, cycle-time distribution, bug hotspots by module, workload heatmaps, reopen rate and estimate-vs-actual, with cost analytics built on the rate that applied when each entry was approved."
  },
  {
    icon: FileSpreadsheet,
    group: "Report & prove",
    title: "Exports that survive an audit",
    body: "One query behind a 22-column CSV, a PDF, and a real Excel workbook with a summary sheet, frozen headers and typed cells — plus nine ways to group the same rows on screen. Every export states its row cap rather than truncating quietly, and a figure with nothing on file reads as a dash, never as zero."
  },
  {
    icon: ScanFace,
    group: "Report & prove",
    gate: "faceVerificationEnabled",
    title: "Optional identity verification",
    body: "Face checks at clock-in, ticket progression and approval, with a guided four-pose enrollment and a head-movement challenge the server chooses at random. The browser only detects and frames; matching, liveness and anti-spoof scoring stay server-side, templates are encrypted, retention is configurable, and no image ever leaves your server."
  },
  {
    icon: ShieldCheck,
    group: "Report & prove",
    title: "RBAC + audit trail",
    body: "Role-specific dashboards, permission-aware menus, and an audit log across every administrative and AI action — the same log a ticket's Activity tab reads. Workspace settings are Super Admin only."
  },
  {
    icon: GitBranch,
    group: "Report & prove",
    title: "Security & DevOps ingestion",
    body: "Your CI POSTs SAST/DAST/secrets/supply-chain findings to a per-organization webhook. SonarQube's quality gate and issue search, and eslint --format json, are accepted verbatim — code smells and lint results are tracked and verified like anything else, and deliberately never counted in your security risk score. VAPT reports upload as structured JSON. Every ticket gets a Security tab with a verdict and a PDF export. Nothing here runs a scanner — this product is the inbox, not the tool."
  },
  {
    icon: ShieldCheck,
    group: "Report & prove",
    title: "A fix isn't fixed because somebody said so",
    body: "Resolving a ticket that carries security findings records a claim, not a conclusion. The next scan by the same tool, on the same repository and branch, decides: the finding gone means fixed, stamped with the run and the commit that proved it; still there means the fix didn't hold, and the ticket reopens with that evidence attached and its SLA clock restarted. No scan inside the window marks it unverified and never reopens anything — absence of proof isn't proof of failure. Verification without auto-reopen is a supported setting, because \"tell me, don't move my tickets\" is a real answer."
  },
  {
    icon: FolderTree,
    group: "Report & prove",
    title: "Findings that land on the team that owns the code",
    body: "Repository patterns map to projects and path globs map to modules — ordered, first match wins — so a finding under your billing services opens its ticket in the billing project, with that project's key prefix, on that module's owner. A \"Test a path\" box runs the real resolver before a scanner does. And every finding carries a fingerprint, so a nightly scan reporting the same two hundred issues raises an occurrence count instead of inserting two hundred more rows, which is what \"how long has this been open\" needs to be answerable at all."
  },

  {
    icon: Bot,
    group: "AI, governed",
    title: "AI, bring your own key",
    body: "Auto-triage, duplicate detection, a writing assistant, comment summaries, drafted status reports, permission-aware \"Ask AI\" search, and an Intelligence Center that combines the daily brief, personal work, measured delivery risk and reviewable AI actions — on Anthropic, OpenAI, Groq, Mistral, DeepSeek, OpenRouter, Gemini, Qwen, Kimi, Nvidia NIM, your own local Ollama, any OpenAI-compatible endpoint you point it at, or a model this server runs itself with no key and no third party at all."
  },
  {
    icon: Cpu,
    group: "AI, governed",
    title: "A model on your own server, no key and no GPU",
    body: "Pick a model from a curated list and this server downloads it, runs it and measures it — on the CPUs you already have. It reads the machine first (physical cores, the memory this process may actually use, the disk under the model directory, and whether a container limit is capping any of it), then says whether a given model fits before you download a gigabyte, and shows the arithmetic behind the answer. It benchmarks what it downloaded rather than quoting a spec sheet, and slots in as one more provider in the same ranked list, with the same fallback, so a machine that is too busy simply falls through to the next one."
  },
  {
    icon: FlaskConical,
    group: "AI, governed",
    title: "An AI you can actually improve",
    body: "Capture what the model was asked and what it answered, correct real failures into a golden set, edit prompts without a deploy, then replay the set and score the change. \"Is the new prompt better?\" becomes a number."
  },
  {
    icon: Bot,
    group: "AI, governed",
    title: "AI teammates with names, budgets and no seat",
    body: "Assemble a teammate from capabilities this workspace already runs — or take one of six ready ones. It has its own identity in the audit trail, holds no paid seat, cannot sign in, has no mailbox, and arrives switched off. Its card shows exactly what it may do, what it has run, and what today cost."
  },
  {
    icon: Workflow,
    group: "AI, governed",
    title: "A Workflow Studio you can review",
    body: "A trigger, then steps, as a list you read top to bottom — with a drag-and-drop canvas beside it that can never disagree with the rule. A flow states the authority it really resolves to, replay shows what would have happened against your own recent triggers, and a flow with a problem cannot be switched on — the reason is quoted."
  },
  {
    icon: Sparkles,
    group: "AI, governed",
    gate: "aiPmCopilotEnabled",
    title: "A copilot that proposes, never applies",
    body: "The planning assistant returns reviewable rows you accept or reject one at a time. There is no apply-everything button, and a proposal whose underlying value changed since it was generated is refused rather than quietly overwriting whoever edited it."
  },

  {
    icon: KeyRound,
    group: "Platform & security",
    title: "Public API & webhooks",
    body: "Named, revocable bearer keys scoped read or write, over listing and creating tickets, moving their status, commenting, and listing timesheets — a status change obeys exactly the transition rules the UI does. Outbound webhooks are HMAC-SHA256 signed with automatic retry."
  },
  {
    icon: Activity,
    group: "Platform & security",
    title: "A status page with a memory",
    body: "Every feature is probed every five minutes — sign-in, timesheets, tickets, reports, email, AI, planning — with a day-by-day history and a recorded incident log. It answers the question a CPU graph structurally cannot: was it down on Tuesday, when I could not submit? A day is coloured by its worst check, because averaging is how a two-hour outage becomes a 96%-green day."
  },
  {
    icon: Bell,
    group: "Platform & security",
    title: "Notifications you can actually tune",
    body: "Every event hits an in-app toast and a branded HTML email, governed by a category-by-role matrix rather than one global switch. Muting a category removes only the email — the in-app bell always fires — and welcome, password-reset and intake replies are marked as always sent, because silencing those breaks sign-in."
  },
  {
    icon: Lock,
    group: "Platform & security",
    title: "Session security",
    body: "Rotating httpOnly sessions with reuse detection, an active-devices list you control, sign-out-everywhere, per-account lockout on top of per-IP limits, and AES-256 encrypted secrets at rest. File reads need a signed, expiring, organization-bound grant."
  },
  {
    icon: Presentation,
    group: "Report & prove",
    gate: "practiceUpdateEnabled",
    title: "A weekly update leadership actually reads",
    body: "One consolidated view of the week: an executive summary, then products, POCs, bug work, security and training — each initiative with an owner, a 🟢/🟡/🔴 status and what actually moved. Nobody fills in a form; initiatives are your own active projects, sorted by what their people logged against them. The status colour is arithmetic, never a model's opinion, so a red is reproducible in the meeting where somebody asks why. The figures are counted and the prose is drafted around them — with AI off, every section still renders from the facts it would have been written from. You review and edit before it sends, and only a super admin sets who receives it."
  },
  {
    icon: CalendarRange,
    group: "Report & prove",
    title: "One date filter, the whole home page",
    body: "Pick today, a week, a month or any range: the hero cards, the daily rhythm, progress, the workforce snapshot, productivity, project utilisation and the day timeline all answer for that period, each naming the period it is showing. Comparisons are against the previous equal-length window, because a fortnight measured against yesterday reads as a collapse every time. Filtered server-side rather than in the browser — the entry list truncates, so a client-side range quietly under-reports anything older than the newest page."
  },
  {
    icon: FileText,
    group: "Report & prove",
    title: "Documents you would hand to a client",
    body: "The timesheet report, the requirements document, the verified work attestation and the security assessment all render through one house style: a watermark, a running header, tables that repeat their header across a page break and measure their own row heights, and colour-coded status pills. Markdown a model wrote inside a spec renders as headings, lists and real tables rather than printing its own syntax, and a chart in a document draws as a chart."
  },
  {
    icon: SlidersHorizontal,
    group: "Platform & security",
    title: "Run it where you want",
    body: "One codebase, two shapes: a single-organization on-premise install or the multi-organization SaaS path. A one-command installer, Docker Compose overlays for an external database and HTTPS, and a Helm chart with autoscaling. The What's-new page falls back to the bundled changelog, so an air-gapped install still knows what it's running."
  },
  {
    icon: HardDrive,
    group: "Platform & security",
    title: "Backups that bring the files back too",
    body: "A scheduled backup writes each workspace's files beside its database dump: attachments, HR documents still encrypted (the key is never in the archive), profile pictures and the logo, with a manifest a test restore checks file by file. Face images are left out on purpose. Each workspace also has a file storage limit from its plan, counted as files arrive rather than by scanning the disk: super admins are warned at 80% and 95%, and at 100% new uploads stop while reading, downloading and deleting keep working. The console shows free disk space per volume, amber under 15% and red under 5%."
  },
  {
    icon: Activity,
    group: "Platform & security",
    title: "A control plane for whoever runs it",
    body: "One maintenance window armed across every workspace at once — it writes each workspace's own maintenance row, so people get the lockout, the notice and the heartbeat redirect their own administrator would have produced, and the workspace cannot switch it off while it holds. Alongside it, every tenant database at a glance: size, fragmentation, index count, the statements running right now as shapes with the literals stripped, a year of hourly growth history, and two operations you can run — where reclaiming space is refused outside a maintenance window, because rebuilding a table blocks writes to it."
  },
  {
    icon: Brain,
    group: "AI, governed",
    title: "An advisor that proposes, never executes",
    body: "The operator's console can ask a model to read one workspace's metrics and rank what is worth doing. It is shown sizes, rates, growth and statement shapes — never a row, a name or an address, and a test plants identifying strings in the input and fails if any reach the model. Findings may only name actions from a fixed list, the two that run anything go through the same guarded endpoint you would use by hand, and every advisory is closed by a person with a note. The dismissals are kept too: an advisor whose failures are not written down cannot be evaluated, only believed."
  },
  {
    icon: UsersRound,
    group: "Platform & security",
    title: "Operator access with roles, not one master key",
    body: "Five console roles over a capability matrix where support and billing are siblings rather than rungs — a ladder would hand finance the break-glass that resets a customer's admin password. The role is read from the database on every request, never from a token, so a demotion binds immediately. Optional TOTP checked against RFC 6238's own published vectors, with the challenge before any session exists. The five irreversible actions — delete a workspace, restore or delete a snapshot, create an admin, change an admin's role — need a second person, and the countersignature replays through the same handler so every guard re-runs against live data. Sensitive routes ask why, and the answer is on the audit row beside the before, the after and the IP."
  },
  {
    icon: TrendingUp,
    group: "Platform & security",
    title: "The business, without a connection per page load",
    body: "A nightly per-workspace snapshot is what makes a trend, a cohort or a churn rate answerable at all — and it replaced an analytics page that opened a connection to every tenant database every time somebody looked at it. MRR, ARR, ARPA, revenue by tier, trial conversion, logo and revenue churn, NRR/GRR and signup cohorts, every figure labelled list price rather than billed revenue, with unpriced tiers excluded from the total and the exclusion counted beside it. Account health names the signal that produced it, and a clean workspace says what was checked instead of showing a bare score."
  },
  {
    icon: CreditCard,
    group: "Platform & security",
    title: "Billing a customer can run themselves",
    body: "Stripe's own customer portal for card, invoices and cancellation, the last twelve invoices listed in settings linking to Stripe's hosted pages, and a plan-change receipt that fires on a real tier change and stays quiet when a seat count syncs. An upgrade modifies the subscription you already have, with proration, rather than opening a second one beside it — and a stored subscription id Stripe no longer recognises falls back to checkout and clears itself rather than staying broken."
  }
];

/**
 * The seven module tiles on the landing page, each tied to the FEATURES entry it restates: the
 * entry's title and the first sentence of its body, plus a tier badge when the entry is plan-gated
 * (read from PLAN_TIER_LIMITS by `lowestTierFor`). Only "Payroll hand-off" has no entry of its own:
 * it restates the payroll sentence of "People (HR), opt-in and plan-tiered" and is gated by
 * `hrmsPayrollEnabled`. A renamed title falls back to showing the title alone rather than crashing
 * the page; apps/web/tests/unit/landing-module-copy.test.ts keeps the titles honest.
 */
const MODULE_FEATURE_TITLES: Record<Exclude<ModuleId, "payroll">, string> = {
  timesheets: "Smart timesheets",
  attendance: "Attendance, holidays and missed-day reasons",
  people: "People (HR), opt-in and plan-tiered",
  tickets: "Jira-style ticketing",
  ai: "AI teammates you can name, scope and switch off",
  insights: "Insights dashboard"
};

function moduleCopyFor(title: string): ModuleCopy {
  const feature = FEATURES.find((f) => f.title === title);
  if (!feature) return { title, body: "" };
  return { title: feature.title, body: firstSentence(feature.body), tier: feature.gate ? `${lowestTierFor(feature.gate)} plan and up` : undefined };
}

const MODULE_COPY: Record<ModuleId, ModuleCopy> = {
  timesheets: moduleCopyFor(MODULE_FEATURE_TITLES.timesheets),
  attendance: moduleCopyFor(MODULE_FEATURE_TITLES.attendance),
  people: moduleCopyFor(MODULE_FEATURE_TITLES.people),
  tickets: moduleCopyFor(MODULE_FEATURE_TITLES.tickets),
  ai: moduleCopyFor(MODULE_FEATURE_TITLES.ai),
  insights: moduleCopyFor(MODULE_FEATURE_TITLES.insights),
  payroll: {
    title: "Clean numbers for payroll.",
    body: "A payroll hand-off file for your provider, with a lock on closed months. No money is moved.",
    tier: `${lowestTierFor("hrmsPayrollEnabled")} plan and up`
  }
};


/** The AI-trust story. This is the section that closes security reviews, so it stays specific. */
const AI_GUARDRAILS = [
  {
    icon: KeyRound,
    title: "Bring your own key, any provider",
    body: "Point AI features at Anthropic, OpenAI, Groq, Mistral, DeepSeek, OpenRouter, Gemini, Qwen, Kimi, Nvidia NIM, or a self-hosted Ollama/LM Studio — or at a model this server runs itself, where there is no key to protect and no request leaves the building. Your key is encrypted at rest and never sent back to the browser once saved; switch providers without touching code."
  },
  {
    icon: Sparkles,
    title: "Nothing runs until you say so",
    body: "A master switch plus a separate toggle for each AI capability, all off by default. Flip nothing on and the app never calls out to any model, on any plan."
  },
  {
    icon: Eye,
    title: "Low-confidence work waits for a human",
    body: "Every classification carries a confidence score. Below your threshold it's flagged \"needs review\" rather than silently auto-assigned — and email- and chat-sourced suggestions are held to a stricter bar, because that content comes from outside your organization."
  },
  {
    icon: ShieldCheck,
    title: "Untrusted input can't hijack the model",
    body: "Content from email, chat, CI logs and pull requests is explicitly delimited and framed as data before it reaches a model, so a crafted \"ignore previous instructions\" message can't talk your triage pipeline past review."
  },
  {
    icon: Coins,
    title: "A budget cap that actually stops spend",
    body: "Every call is cost-estimated and logged against a monthly budget, with a hard platform ceiling on top of whatever you set. At the cap, AI features pause gracefully instead of running up a surprise bill — including the evaluation runner, which is refused up front if it wouldn't fit."
  },
  {
    icon: FlaskConical,
    title: "Prompt changes are measured, not guessed",
    body: "Correct real failures into a golden set, change a prompt without shipping a release, then replay the set and score it. A broken prompt can't break a feature: the runtime falls back to the built-in one and records that it did."
  },
  {
    icon: Scale,
    title: "An authority ladder, not a free hand",
    body: "Every capability resolves to observe, propose or apply — and a run that reads text from outside the workspace drops to proposing for the rest of its life, however it was configured. A flow can never do more than its most restricted step, and the card names that step."
  },
  {
    icon: ShieldAlert,
    title: "One capability, one owner",
    body: "Switching a teammate on is refused if another already covers something in its bundle — and the refusal names it, so \u201cwhich teammate does this?\u201d always has exactly one answer. The roster and the settings screen point at the same single place authority is set."
  },
  {
    icon: Activity,
    title: "On the record, end to end",
    body: "Every run is followable: the trigger, each step, what the model was asked, what changed, and what it cost — on the same audit ledger as human work, under the teammate's own name. Retiring one keeps its history, because past runs point at it."
  }
];

const PLATFORM = [
  {
    icon: Building2,
    title: "A database of your own",
    body: "Every organization's tickets, timesheets and AI history live in a dedicated database — not a shared table filtered by a tenant ID. There's no query to get wrong, because there's no shared connection for one to cross."
  },
  {
    icon: LogIn,
    title: "Sign in your way",
    body: "Password, Google, Microsoft, SAML or a direct LDAP bind — each organization's own admin enables exactly the methods their team uses, independent of every other organization, down to requiring SSO-only. Inbound SCIM 2.0 provisioning keeps the directory in charge of who exists."
  },
  {
    icon: SlidersHorizontal,
    title: "Plan limits with real teeth",
    body: "Seat limits and AI budget ceilings are enforced live on every request, not just described in a pricing table — and can be raised for one organization without waiting on a deploy."
  }
];

const WORKFLOW = [
  { icon: FileText, title: "Report", body: "Work arrives four ways: someone logs time, someone opens a ticket, an email lands in the intake mailbox, or a message is raised from chat." },
  { icon: Bot, title: "Triage", body: "AI proposes type, priority and module. Confident items move on; uncertain ones wait for a person." },
  { icon: ShieldCheck, title: "Approve", body: "Managers see only their reports' submissions, each with a per-project SLA timer counting down." },
  { icon: Sparkles, title: "Escalate", body: "Missed SLAs raise to the next manager up automatically." },
  { icon: BarChart3, title: "Analyze", body: "Velocity, cycle time, hotspots and workload roll into one dashboard for planning and reviews." },
  { icon: FileCheck2, title: "Prove", body: "Approved, identity-verified work becomes an attestation PDF a client can check." }
];

/** The two things that arrive, and the five things that read them. The argument of the whole page. */
const ONE_RECORD = {
  sources: ["A logged hour", "A ticket", "An email or chat report", "A form submission"],
  readers: ["Manager approval", "The SLA timer", "Cost, budget and forecast", "Insights and exports", "The client's attestation PDF"]
};

/** The one-record diagram's nodes: the labels are ONE_RECORD's, the icons are picked here by position. A
 *  clock-in is added to what arrives because attendance punches write the same record. */
const RECORD_SOURCE_ICONS = [Clock, Ticket, Mail, FileText];
const RECORD_SOURCES: RecordNode[] = [
  ...ONE_RECORD.sources.map((label, index) => ({ label, icon: RECORD_SOURCE_ICONS[index] ?? FileText })),
  { label: "A clock-in", icon: MapPin }
];
const RECORD_READER_ICONS = [ShieldCheck, Timer, Wallet, BarChart3, FileCheck2];
const RECORD_READERS: RecordNode[] = ONE_RECORD.readers.map((label, index) => ({ label, icon: RECORD_READER_ICONS[index] ?? FileText }));

/**
 * The capability behind each step of "A day in TimeSphere", for the plan pill. The tier is READ from
 * PLAN_TIER_LIMITS by `lowestTierFor`, never typed. Steps with no single provable gate are absent on
 * purpose (see DayInTimeSphere.tsx): CI results (no PlanTierLimits entry), the MCP server (an admin
 * switch, not a plan) and the week (timesheets are on every plan, payroll export is attendance's).
 */
const DAY_STEP_GATES: Partial<Record<DayStepId, CapabilityGate>> = {
  face: "faceVerificationEnabled",
  site: "attendanceEnabled",
  studio: "aiPmCopilotEnabled"
};

/*
 * The three cards. `price` is DERIVED, never typed here: `PLAN_TIER_LIST_PRICES` in
 * @timesheet/shared is the same constant the control plane seeds `PlanTierLimit.listPricePerSeat`
 * from and the platform console's revenue screen prices its MRR with, so this page and the
 * operator's own figures cannot say different things about what a seat costs. That was the whole
 * failure mode this file's header describes, applied to money rather than to features.
 *
 * THE LISTS ARE NOT HERE. This array used to hold a hand-written `bullets` list per card, a second
 * copy of what PricingDialog's table says. The cards now print lines computed from that table's rows
 * (components/marketing/landing/plan-lists.ts), so a plan's contents are written in exactly one place.
 */
const PRICING = [
  {
    name: "Starter",
    price: planTierPriceLabel("STARTER"),
    cadence: "per seat / month",
    description: "Small teams getting timesheets and tickets out of spreadsheets and inboxes.",
    cta: "Start free"
  },
  {
    name: "Team",
    price: planTierPriceLabel("TEAM"),
    cadence: "per seat / month",
    description: "The default for growing engineering and consulting teams.",
    highlight: true,
    // Derived: the signup route grants SELF_SERVE_TRIAL_DAYS, and this card promised 14 against its 15.
    cta: `Start ${SELF_SERVE_TRIAL_DAYS}-day trial`
  },
  {
    name: "Enterprise",
    // `planTierPriceLabel` renders an unset list price as "Custom" — the same word, from the same
    // constant, so "Enterprise has no list price" is stated once rather than in two places.
    price: planTierPriceLabel("ENTERPRISE"),
    cadence: "billed annually",
    description: "Compliance-heavy organizations with hundreds of contributors.",
    cta: "Talk to sales"
  }
];

/* The FAQ moved to components/marketing/faq.ts in 5.0.0, when /contact needed to reassure a buyer
   about three of these answers. Copying the three would have left two versions of a promise, and
   the second one to be edited would have been the one nobody remembered. Same array, same order,
   rendered below exactly as before. */

/* ------------------------------------------------------------------ */

export function Landing() {
  const [pricingOpen, setPricingOpen] = useState(false);
  // The deployment-model comparison. It was the Enterprise tier's primary action while there was
  // nowhere to send a buyer; since 5.0.0 "Talk to sales" goes to /contact and this sits underneath
  // it, because "how would we run this, and where does the data sit?" is a question somebody should
  // be able to answer for themselves without writing to us first.
  const [deploymentOpen, setDeploymentOpen] = useState(false);
  // Whether the trial buttons lead anywhere — see hooks/use-signup-status.ts.
  const { open: signupOpen, trialDays, planGaps } = useSignupStatus();

  return (
    <div className="relative min-h-screen overflow-x-clip bg-background">
      {/* The three.js lattice, standing behind the whole page. z-0 and not a negative index — see
          MarketingBackdrop.tsx for why that distinction has already cost this repo a day. */}
      {/* THE FULL-PAGE three.js LATTICE WAS REMOVED HERE, 2026-09-21, and this note is the reason
          it should not come back. Measured with CDP on an idle landing page: the page burned 32% of
          a CPU doing nothing, and this scene was the largest single contributor — a full-viewport
          WebGL context, `position: fixed`, rendering at the display's refresh rate for the entire
          visit. Every other scene in this folder pauses when it scrolls out of view; a fixed one
          never scrolls out of view, so that safeguard could never fire. What it bought was a
          drifting lattice at ten per cent opacity behind the text. That is not a trade a visitor's
          fan should be making. The page keeps its depth from CSS gradients, the hero's aurora and
          the product deck — see docs/MARKETING_PAGES.md. */}
      <LandingNav />

      <main className="relative z-10">
        {/* ----------------------------------------------------------- Hero */}
        {/* Built in components/marketing/landing/. The hero is a scoped DARK surface (`landing-dark`)
            in both themes; see landing.css for how to make another one. Everything from the Problem
            section down is the previous page, untouched. */}
        <HeroSection signupOpen={signupOpen} />

        {/* The dashboard screenshot rises over the hero's lower edge, then the proof strip and the
            capability marquee. Each of the six facts is derived from code, not typed - see
            ProofStrip for where. The marquee chips are this page's own FEATURES titles. */}
        <div className="relative z-10 mx-auto -mt-36 max-w-6xl px-4 sm:-mt-48 sm:px-5">
          <Reveal>
            <HeroShot
              src="/product/dashboard.png"
              alt="The TimeSphere dashboard: this week's logged hours by state, a daily rhythm chart, week and month progress, and a day timeline of entries."
              url="acme.timesphere.app/dashboard"
            />
            <p className="mt-3 text-center text-xs text-muted-foreground">Real screens, generated from the running app — never a mock-up.</p>
          </Reveal>
          <Reveal delay={80} className="mt-10">
            <ProofStrip
              capabilityCount={FEATURES.length}
              signupOpen={signupOpen}
              trialDays={trialDays}
              trialPlan={TIER_LABEL[SELF_SERVE_TRIAL_TIER]}
            />
          </Reveal>
        </div>
        <div className="mt-10 pb-4">
          <FeatureMarquee items={FEATURES.map(({ title, icon }) => ({ label: title, icon }))} />
        </div>


        {/* ----------------------------------------------------------- Why / one record / a day */}
        <Section id="why">
          <WhySection />
        </Section>

        <Section id="core" className="border-y border-border bg-muted/30">
          <OneRecord sources={RECORD_SOURCES} readers={RECORD_READERS} />
        </Section>

        <Section id="day">
          <DayInTimeSphere
            planTiers={Object.fromEntries(
              Object.entries(DAY_STEP_GATES).map(([step, gate]) => [step, lowestTierFor(gate)])
            )}
          />
        </Section>

        {/* Scheduled jobs on a 24-hour timeline; times come from the workers' own cron strings
            (landing/automation-data.ts). */}
        <Section id="automation" className="border-y border-border bg-muted/30">
          <AutomationSection />
        </Section>

        {/* ----------------------------------------------------------- Modules */}
        {/* Seven tiles + a role switcher. The copy is derived from FEATURES (see MODULE_COPY). */}
        <Section id="modules">
          <ModulesSection copy={MODULE_COPY} />
        </Section>

        {/* ----------------------------------------------------------- Why us */}
        {/* The claims the pitch deck is built on: every MOATS entry, one source
            (components/marketing/moats.ts), so nothing is claimed here that has not been written
            against shipped code for the deck. */}
        <Section id="diff" className="border-y border-border bg-muted/30">
          <DifferentiatorsSection />
        </Section>

        {/* ----------------------------------------------------------- Tour */}
        <Section id="tour">
          <TourSection items={TOUR} />
        </Section>

        {/* ----------------------------------------------------------- Connectors */}
        <Section id="connect" className="border-y border-border bg-muted/30">
          <ConnectSection />
        </Section>

        {/* Report sources -> AI triage -> assignee and SLA clock; every stage checked in IntakeSection's header. */}
        <Section id="intake">
          <IntakeSection />
        </Section>

        {/* ----------------------------------------------------------- Built as SaaS */}
        {/* PLATFORM is the card list; the deployment cards come from DeploymentDialog's own list. */}
        <Section id="saas">
          <SaasSection
            cards={PLATFORM}
            signupOpen={signupOpen}
            trialDays={trialDays}
            trialPlan={TIER_LABEL[SELF_SERVE_TRIAL_TIER]}
            onCompareDeployments={() => setDeploymentOpen(true)}
          />
        </Section>

        {/* ----------------------------------------------------------- AI by module */}
        {/* One line per registry capability, plan pills derived (landing/ai-modules-data.ts). */}
        <Section id="ai-modules" className="border-y border-border bg-muted/30">
          <AiModulesSection />
        </Section>

        {/* ----------------------------------------------------------- AI trust */}
        {/* A scoped dark band (`landing-dark`, see landing.css). AI_GUARDRAILS is rendered whole inside it. */}
        <Section id="ai" className="landing-dark relative isolate overflow-hidden">
          <AiSection guardrails={AI_GUARDRAILS} />
        </Section>

        {/* ----------------------------------------------------------- Security */}
        {/* WORKFLOW (the report-to-receipt strip) lives here with the controls. */}
        <Section id="security" className="border-y border-border bg-muted/30">
          <SecuritySection workflow={WORKFLOW} tierLabel={TIER_LABEL} onCompareDeployments={() => setDeploymentOpen(true)} />
        </Section>

        {/* ----------------------------------------------------------- Features */}
        <Section id="features">
          {/* The count is derived, not written out: a hardcoded "Fifteen" silently becomes a lie the
              first time someone adds a card — on the one page whose header says every claim must be
              audited against the code. */}
          <Reveal>
            <SectionHead
              eyebrow="Everything in the product"
              title="Built for the whole loop, not one slice of it"
              lead={`${FEATURES.length} capabilities that ship today. Nothing here is on a roadmap.`}
            />
          </Reveal>

          <FeatureExplorer
            groups={[...FEATURE_GROUP_SHOTS]}
            features={FEATURES.map(({ icon, title, body, group, gate }) => ({
              icon,
              title,
              body,
              group,
              gateLabel: gate ? `${lowestTierFor(gate)} plan and up` : undefined
            }))}
          />
        </Section>

        {/* ----------------------------------------------------------- Pricing */}
        {/* PRICING carries the prices (derived); the lists on the cards come from PricingDialog's
            rows via landing/plan-lists.ts, and "Compare all features" opens that same dialog. */}
        <Section id="pricing" className="border-y border-border bg-muted/30">
          <PricingSection
            plans={PRICING}
            gaps={planGaps}
            signupOpen={signupOpen}
            trialDays={trialDays}
            trialPlan={TIER_LABEL[SELF_SERVE_TRIAL_TIER]}
            onCompare={() => setPricingOpen(true)}
            onCompareDeployments={() => setDeploymentOpen(true)}
          />
        </Section>

        {/* ----------------------------------------------------------- FAQ */}
        <Section id="faq">
          <FaqSection />
        </Section>

        {/* ----------------------------------------------------------- Closing */}
        <ClosingSection signupOpen={signupOpen} trialDays={trialDays} trialPlan={TIER_LABEL[SELF_SERVE_TRIAL_TIER]} />
      </main>

      <LandingFooter />

      <PricingDialog open={pricingOpen} onOpenChange={setPricingOpen} gaps={planGaps} />
      <DeploymentDialog open={deploymentOpen} onOpenChange={setDeploymentOpen} />
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Layout primitives, local to this page. They exist to keep the section
 * markup above readable, not to be reused elsewhere.
 * ------------------------------------------------------------------ */

function Section({ id, className, children }: { id?: string; className?: string; children: ReactNode }) {
  return (
    // scroll-mt clears the sticky nav, so an anchor link doesn't land with the heading hidden
    // underneath it.
    <section id={id} className={`scroll-mt-20 ${className ?? ""}`}>
      <div className="mx-auto max-w-7xl px-4 py-14 sm:px-5 sm:py-20">{children}</div>
    </section>
  );
}
