/**
 * WHAT: the app's left navigation — exports `Sidebar` (persistent, desktop/laptop/4K) and
 * `MobileNav`/`MobileDrawerNav` (the phone/tablet equivalents, a bottom bar + slide-out drawer).
 * WHY three variants of the same nav: the responsive-layout requirement (phone through 4K,
 * verified by the Playwright suite) means the persistent sidebar pattern doesn't work below a
 * certain width — rather than one component with a lot of conditional CSS, each viewport class
 * gets its own small component sharing the same permission-filtered link list.
 * WHO renders this: `layouts/AppLayout.tsx` (`Sidebar` + `MobileNav`), `components/Topbar.tsx`
 * (`MobileDrawerNav`, opened by the hamburger button).
 */
import { PhoneNav } from "./phone/PhoneFrame";
import { areaOf } from "../lib/phone-area";
import { usePhoneFrame } from "../lib/phone-look";
import { useOvertimeInboxCount } from "./attendance/Overtime";
import { useChangesOn } from "../lib/use-changes-on";
import { useCorrectionsToDecide } from "./attendance/Regularization";
import {
  BookOpen,
  Calculator,
  SlidersHorizontal,
  BarChart3,
  BrainCircuit,
  Bot,
  Briefcase,
  CalendarDays,
  ChevronRight,
  ClipboardList,
  GraduationCap,
  FileClock,
  Fingerprint,
  Plane,
  FileStack,
  FileCog,
  FileText,
  FolderKanban,
  GanttChartSquare,
  Gauge,
  Home,
  Inbox,
  LayoutDashboard,
  ListTodo,
  Mail,
  Mailbox,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Settings,
  Shield,
  ShieldAlert,
  Sparkles,
  Star,
  Target,
  Ticket,
  Timer,
  TrendingUp,
  Users,
  Users2,
  Workflow,
  PartyPopper,
  ClipboardCheck,
  FileCheck2,
  FileDown,
  Contact,
  UserCheck,
  ListChecks,
  UserPlus,
  Laptop,
  Megaphone,
  MessageSquareText,
  DoorOpen,
  IndianRupee,
  Archive,
  Banknote,
  ShieldCheck,
  CheckCheck,
  Network,
  BriefcaseBusiness,
  HeartHandshake,
  CalendarClock,
  FileSignature,
  LifeBuoy,
  FileBarChart,
  Receipt,
  Percent,
  ReceiptText,
  Scale,
  HeartPulse,
  LayoutGrid,
  ListCollapse,
  ListTree
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { probationHidden } from "../lib/attendance-analytics";
import { TEAM_VIEW_ROLES } from "../lib/attendance-team";
import { useProbationEnabled } from "./attendance/WorkFromHome";
import { servesApprovals } from "../lib/my-approvals";
import { WaitingBadge } from "./WaitingBadge";
import { useWaitingCount } from "./useWaitingCount";
import { useState } from "react";
import { useHrmsStatus } from "../lib/use-hrms";
import { hiringMenus } from "../lib/hr-hiring";
import { interviewMenus } from "../lib/hr-interviews";
import { useHiringAccess } from "../lib/use-hiring";
import { useSupportMenus } from "../lib/use-support";
import { useInsightsLibrary, useInsightsThere } from "../lib/hr-insights-api";
import { perfMenus } from "../lib/hr-perf";
import { usePerfAccess } from "../lib/use-perf";
import { useExitPayMenus, type ExitPayMenus } from "../lib/use-hr-exit-pay-menus";
import { Link, NavLink, useLocation } from "react-router";
import { permissions, type HrmsViewer, type Permission } from "@timesheet/shared";
import { canOpenWorkspaceSettings } from "../utils/settings-tabs";
import { readProjectSelection, ticketsHref } from "../lib/project-tree";
import { ProjectMark } from "./ProjectMark";
import { cn } from "../lib/utils";
import { usePlanningFeatures } from "../lib/use-planning";
import type { PlanningEffective } from "../services/api";
import { useAuthStore } from "../store/auth";
import { AccountMenuContent, initialsFor } from "./AccountMenu";
import { Avatar, AvatarFallback, AvatarImage } from "./ui/avatar";
import { DropdownMenu, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "./ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { brandingApi, brandingLogoUrl, fileUrl, projectApi } from "../services/api";
import { useMediaQuery } from "../lib/use-media-query";
import { attendanceApi, MY_TODAY_QUERY_KEY, regularizationApi } from "../services/attendance-api";
import { LEAVE_STATUS_KEY, leaveApi } from "../services/leave-api";
import { CELEBRATIONS_WEEK_KEY, celebrationsApi } from "./attendance/Celebrations";
import { moduleAllowed, pageAllowed } from "../lib/module-access";
import { useBuddyOn } from "../lib/buddy-shell";
import { pageAt, shortMenu } from "../lib/daily-nav";
import { useMenuChoice } from "../lib/use-menu-choice";
import { AllPagesDialog } from "./AllPagesDialog";
import { BuddyNavMark } from "./buddy/BuddyShell";

/**
 * Section headings group the nav so 15 items don't read as one undifferentiated list.
 *
 * WHY these are STATIC headings and not collapsible sections: `tests/e2e/responsive.spec.ts`'s
 * "full navigation is reachable at every viewport size" asserts the "Workspace settings" link is
 * visible at >=1024px with no interaction at all. Anything collapsed by default fails that, and
 * more importantly it would be a real usability regression — hiding admin nav behind a disclosure
 * costs a click on every visit to save vertical space that the sidebar already has.
 *
 * `null` = the ungrouped lead item(s), rendered with no heading above them.
 */
type NavSection = "Work" | "Plan" | "My space" | "Team" | "People" | "Hiring" | "HR admin" | "Analytics" | "Administration" | "Configuration";

/** A manager who can't punch in here still opens their team's attendance. */
function teamWithoutPunch(user: HrmsViewer): boolean {
  const viewer = user as { role?: string; deniedModules?: string[] } | undefined;
  return Boolean(viewer?.role && TEAM_VIEW_ROLES.has(viewer.role)) && !moduleAllowed(viewer, "attendance.punch");
}

/** Render order. A section with no visible items after permission filtering is omitted entirely,
 *  heading included — an EMPLOYEE must never see an empty "Administration" label. The same rule
 *  is what makes the planning layer invisible to a workspace that never enabled it: every item in
 *  "Plan" carries a `feature`, so with planning off the section has no visible items and the
 *  heading disappears with them. */
export const SECTION_ORDER: NavSection[] = ["Work", "Plan", "My space", "Team", "People", "Hiring", "HR admin", "Analytics", "Administration", "Configuration"];

export interface NavItem {
  to: string;
  label: string;
  icon: any;
  end?: boolean;
  permission?: string;
  /** Visible only with EVERY one of these (in addition to `permission`). */
  allPermissions?: string[];
  /** Visible with ANY one of these (instead of `permission`): a custom role may hold hr:config without hr:view. */
  anyPermission?: string[];
  /** An alternative label for viewers who LACK this permission — used where one route serves two
   *  audiences and calling it the same thing for both would misdescribe what they actually get.
   *  Typed as `Permission` to match `user.permissions`, so a typo is a compile error. */
  labelWithout?: { permission: Permission; label: string };
  role?: "SUPER_ADMIN";
  /** A rule of its own, instead of `role` or `permission`. */
  allowed?: (user: HrmsViewer) => boolean;
  /** Omit for the ungrouped lead item (Dashboard). */
  section?: NavSection;
  /** Gate on a planning capability being both switched on AND included in the plan. The value is
   *  a key of the server-computed `effective` object — see lib/use-planning.ts. Omit for items
   *  that are always available. */
  feature?: keyof PlanningEffective;
  /** V17 A5: shown only while Attendance is on for the workspace (toggle AND plan) — read from the
   *  same /attendance/me/today answer the punch-in pop-up already fetches, so it costs no request. */
  attendance?: boolean;
  /** V17 UI v2: shown only while leave is on (toggle AND plan) — GET /api/leave/status. */
  leave?: boolean;
  /** Shown only while GET /api/buddy/status says Buddy Chat is on, or this person has old chats to read. */
  buddy?: boolean;
  /** V28: shown only while birthdays & anniversaries are on — the strip's own GET /attendance/celebrations. */
  celebrations?: boolean;
  /** People (HR): "enabled" = core entitled AND switched on; "entitled" = core in the plan (so HR
   *  settings can switch it on). Always combined with the item's hr:* permission. */
  hrms?: "enabled" | "entitled" | "inbox" | "documents" | "onboarding" | "offboarding" | "payroll" | "hiring" | "hiring-dashboard" | "hiring-jobs" | "hiring-refer" | "my-interviews" | "hiring-offers" | "hr-help" | "hr-cases" | "hr-committee" | "expenses" | "assets" | "insights" | "reports" | "hiring-reports" | "salary-runs" | "salary-setup" | "salary-own" | "salary-tax" | "salary-proofs" | "salary-files" | "pay-people" | "pay-own" | "pay-team" | "leavers" | "announcements" | "surveys" | "training" | "benefits" | "learning";
  /** Performance entries follow /performance/access (lib/hr-perf perfMenus), not the plan flags. */
  perf?: "mine" | "reviews" | "cycles";
  /** Shown while probation tracking is on, to those who manage it (canManageProbation). */
  probation?: boolean;
  /** Waiting for me: shown to the people the existing inboxes serve (lib/my-approvals.ts). */
  approver?: boolean;
  /** Also shown to a named asset keeper (/api/hr/status `assetKeeper`), who holds no hr:* permission. */
  assetKeeper?: boolean;
}

/** What /api/hr/status says about core. The default (both false) hides every People entry. */
export interface HrmsNavState extends Partial<ExitPayMenus> {
  /** Buddy Chat is on, or readable. */
  buddy?: boolean;
  /** Change management is known to be off for the workspace. */
  changesOff?: boolean;
  entitled: boolean;
  enabled: boolean;
  /** The workspace holds any HR change request, so the inbox stays reachable after a switch-off. Default false. */
  hasChangeRequests?: boolean;
  /** HR documents is in the plan. The pages stay reachable (read-only) when it is switched off. Default false. */
  documents?: boolean;
  /** Company assets are in the plan (My assets, and People > Assets). Default false. */
  assets?: boolean;
  /** This person is a named asset keeper without HR view, and assets is on. */
  assetKeeper?: boolean;
  /** Onboarding checklists are in the plan. The pages stay reachable (read-only) when it is switched off. Default false. */
  onboarding?: boolean;
  /** Offboarding (exits) is in the plan. The page stays reachable (read-only) when it is switched off. Default false. */
  offboarding?: boolean;
  /** Payroll is in the plan. The page stays reachable (read-only) when it is switched off. Default false. */
  payroll?: boolean;
  /** The four below come from /requisitions/access (lib/hr-hiring hiringMenus). `hiringMenu` is Requisitions. */
  hiringMenu?: boolean;
  hiringDashboard?: boolean;
  hiringJobs?: boolean;
  hiringRefer?: boolean;
  /** From the same answer (lib/hr-interviews interviewMenus). */
  myInterviews?: boolean;
  offers?: boolean;
  perfMine?: boolean;
  perfReviews?: boolean;
  perfCycles?: boolean;
  /** Approval requests wait for this person, whatever their role. */
  approvalsWaiting?: boolean;
  /** Something is on Waiting for me (or a part of it failed), whoever the person is. */
  somethingWaits?: boolean;
  /** Switched on: news, surveys and courses are for everybody in the workspace. */
  announcements?: boolean;
  surveys?: boolean;
  training?: boolean;
  benefits?: boolean;
  learning?: boolean;
  /** Courses are for employees. Unknown counts as one. */
  learner?: boolean;
  /** Probation tracking is switched on (attendance HR status, not the People (HR) module). */
  probation?: boolean;
  /** From the HR help and expense access answers (lib/hr-support supportMenus). */
  helpMenu?: boolean;
  deskMenu?: boolean;
  committeeMenu?: boolean;
  expensesMenu?: boolean;
  /** Phase 9. The insights routes answered; the library has something; the same for somebody without HR view. */
  insights?: boolean;
  reports?: boolean;
  hiringReports?: boolean;
}

/** Exported so the product tour builds its itinerary from the SAME list and the SAME visibility
 *  rule the sidebar renders from. Duplicating either would let the tour offer someone a page their
 *  role can't open — the one failure a role-aware tour must not have. */
export const nav: NavItem[] = [
  { to: "/app", label: "Home", icon: Home, end: true },

  { to: "/app/timesheet", label: "Log timesheet", icon: CalendarDays, permission: permissions.TIMESHEETS_WRITE, section: "Work" },
  { to: "/app/tickets", label: "Tickets", icon: Ticket, permission: permissions.TICKETS_VIEW, section: "Work" },
  { to: "/app/history", label: "History", icon: FileClock, section: "Work" },
  // First in Work and deliberately ungated: it is where the day starts, and its brief reads
  // definitions that exist whether or not any optional feature is on.
  { to: "/app/inbox", label: "Inbox", icon: Mailbox, section: "Work" },
  { to: "/app/chat", label: "Buddy Chat", icon: MessageSquareText, section: "Work", buddy: true },
  { to: "/app/intelligence", label: "Intelligence", icon: BrainCircuit, section: "Work" },
  { to: "/app/ask-ai", label: "Ask AI", icon: MessagesSquare, permission: permissions.TICKETS_VIEW, section: "Work" },
  { to: "/app/requests", label: "Requests", icon: Inbox, permission: permissions.TICKETS_VIEW, section: "Work", feature: "requestForms" },
  // Carries no `feature` and no permission, for the same reason the Agents roster does not: its
  // gate is a workspace toggle AND a plan entitlement, neither of which the planning `effective`
  // object models, and the page renders its own "switched off" / "not in your plan" state. Hiding
  // the item instead would leave no surface on which to explain what change management is. Reading
  // changes needs no permission at all — a change about to take a service down is not a secret
  // from the people who depend on it.
  { to: "/app/changes", label: "Change Management", icon: ClipboardList, section: "Work" },

  // Planning layer (V6). "My work" is deliberately FIRST and deliberately ungated: it is a
  // personal queue that reads dates every workspace already has, so it is useful before anything
  // is switched on — and for an EMPLOYEE it is the fifth visible item, which fills the phone
  // bottom bar with an everyday destination rather than leaving a gap. The other three carry a
  // `feature`, so they simply do not exist until planning is on.
  { to: "/app/my-work", label: "My work", icon: ListTodo, section: "Plan" },
  // Goals carry their own `goals` feature rather than "planning": they are gated on their own
  // toggle and entitlement, so a workspace can align on outcomes without turning the Gantt on.
  { to: "/app/goals", label: "Goals", icon: Target, section: "Plan", feature: "goals" },
  // Sprints (V12): appears only when the workspace toggle AND planning are on (`effective.sprints`).
  { to: "/app/sprints", label: "Sprints", icon: Timer, permission: permissions.TICKETS_VIEW, section: "Plan", feature: "sprints" },
  { to: "/app/timeline", label: "Timeline", icon: GanttChartSquare, permission: permissions.TICKETS_VIEW, section: "Plan", feature: "timeline" },
  { to: "/app/portfolio", label: "Portfolio", icon: Briefcase, permission: permissions.REPORTS_VIEW, section: "Plan", feature: "planning" },
  { to: "/app/workload", label: "Workload", icon: Gauge, permission: permissions.RESOURCES_MANAGE, section: "Plan", feature: "resourceManagement" },
  { to: "/app/blueprints", label: "Blueprints", icon: FileStack, permission: permissions.TICKETS_VIEW, section: "Plan", feature: "planning" },
  { to: "/app/requirements", label: "Requirements Studio", icon: FileText, permission: permissions.TICKETS_VIEW, section: "Plan", feature: "planning" },
  { to: "/app/proposals", label: "AI suggestions", icon: Sparkles, permission: permissions.TICKETS_VIEW, section: "Plan", feature: "planning" },
  // The roster carries no `feature`: its gate is the AI copilot ENTITLEMENT, which the planning
  // `effective` object does not model, and the page renders its own upgrade state on a 403. Hiding
  // the nav item instead would leave no surface on which to explain what agents are.
  { to: "/app/agents", label: "Agents", icon: Bot, permission: permissions.TICKETS_VIEW, section: "Plan" },
  { to: "/app/studio", label: "Workflows", icon: Workflow, permission: permissions.TICKETS_VIEW, section: "Plan" },
  // Last of the AI group and SUPER_ADMIN, because it is the map of the four above rather than a fifth
  // surface — and because it reports spend. Sits beside them rather than in Configuration so the person
  // who has just met Agents and Workflows can find the thing that explains how they relate.
  { to: "/app/ai", label: "AI overview", icon: Sparkles, role: "SUPER_ADMIN", section: "Plan" },

  { to: "/app/attendance", label: "Attendance", icon: Fingerprint, section: "Team", attendance: true },
  // Team attendance has its own entry only when the person's own punch-in, which leads there, is gone.
  { to: "/app/attendance/team", label: "Team attendance", icon: Fingerprint, section: "Team", allowed: (user) => teamWithoutPunch(user) },
  { to: "/app/attendance/leave", label: "Leave", icon: Plane, section: "Team", leave: true },
  { to: "/app/my-approvals", label: "Waiting for me", icon: CheckCheck, section: "Team", approver: true },
  { to: "/app/team/training", label: "Team training", icon: GraduationCap, section: "Team", approver: true, hrms: "training" },
  { to: "/app/approvals", label: "Approvals", icon: Shield, permission: permissions.TIMESHEETS_APPROVE, section: "Team" },
  // ONE entry, no permission gate — the page adapts instead of there being two of it. An approver
  // gets the queue, SLA metrics and reports roll-up; everybody else gets the org chart alone, which
  // is why the label follows the permission rather than the route.
  {
    to: "/app/team",
    label: "My team",
    labelWithout: { permission: permissions.TIMESHEETS_APPROVE, label: "Org chart" },
    icon: Users2,
    section: "Team"
  },
  { to: "/app/team/reviews", label: "Team reviews", icon: Star, section: "Team", perf: "reviews" },
  { to: "/app/team-pay", label: "Team pay review", icon: IndianRupee, section: "Team", hrms: "pay-team" },
  { to: "/app/exit-work", label: "Leavers", icon: DoorOpen, section: "Team", hrms: "leavers" },

  { to: "/app/my-goals", label: "My goals", icon: Target, section: "My space", perf: "mine" },
  { to: "/app/my-reviews", label: "My reviews", icon: Star, section: "My space", perf: "mine" },

  { to: "/app/announcements", label: "Announcements", icon: Megaphone, section: "My space", hrms: "announcements" },
  { to: "/app/surveys", label: "Surveys", icon: ClipboardList, section: "My space", hrms: "surveys" },
  { to: "/app/training", label: "My training", icon: GraduationCap, section: "My space", hrms: "training" },
  { to: "/app/learning", label: "Learn", icon: BookOpen, section: "My space", hrms: "learning" },
  { to: "/app/benefits", label: "My benefits", icon: HeartPulse, section: "My space", hrms: "benefits" },
  { to: "/app/hr-help", label: "HR help", icon: LifeBuoy, section: "My space", hrms: "hr-help" },
  { to: "/app/my-assets", label: "My assets", icon: Laptop, section: "My space", hrms: "assets" },
  { to: "/app/expenses", label: "My expenses", icon: Receipt, section: "My space", hrms: "expenses" },
  { to: "/app/my-pay", label: "My pay", icon: IndianRupee, section: "My space", hrms: "pay-own" },
  { to: "/app/my-salary", label: "My salary", icon: ReceiptText, section: "My space", hrms: "salary-own" },
  { to: "/app/my-tax", label: "My tax", icon: Percent, section: "My space", hrms: "salary-tax" },

  // People (HR). The HR records entries need an hr:* key AND the plan including HRMS core; ADMIN holds
  // no hr:* key, so it never sees them. Probation and Celebrations have their own switches and work with
  // People (HR) off. HR settings are in Workspace settings only, so they have no entry here. The labels
  // avoid a second bare "Approvals" link next to the timesheet one.
  // "People" is the daily work; "HR admin" is how HR is set up and kept.
  { to: "/app/people/dashboard", label: "HR dashboard", icon: LayoutDashboard, permission: permissions.HR_VIEW, section: "People", hrms: "insights" },
  { to: "/app/people/reports", label: "Reports", icon: FileBarChart, permission: permissions.HR_VIEW, section: "People", hrms: "reports" },
  { to: "/app/people", label: "People directory", icon: Contact, end: true, permission: permissions.HR_VIEW, section: "People", hrms: "enabled" },
  { to: "/app/people/organisation", label: "Organisation", icon: Network, permission: permissions.HR_VIEW, section: "People", hrms: "entitled" },
  { to: "/app/people/approvals", label: "HR approvals", icon: ClipboardCheck, permission: permissions.HR_VIEW, section: "People", hrms: "inbox" },
  { to: "/app/people/documents", label: "HR documents", icon: FileText, permission: permissions.HR_VIEW, section: "People", hrms: "documents" },
  { to: "/app/people/onboarding", label: "Onboarding", icon: UserPlus, permission: permissions.HR_VIEW, section: "People", hrms: "onboarding" },
  { to: "/app/people/exits", label: "Exits", icon: DoorOpen, permission: permissions.HR_VIEW, section: "People", hrms: "offboarding" },
  { to: "/app/people/pay", label: "Pay records", icon: IndianRupee, section: "People", hrms: "pay-people" },
  { to: "/app/people/assets", label: "Assets", icon: Laptop, permission: permissions.HR_VIEW, section: "People", hrms: "assets", assetKeeper: true },
  { to: "/app/people/payroll", label: "Payroll", icon: Banknote, permission: permissions.HR_PAYROLL, section: "People", hrms: "payroll" },
  { to: "/app/people/salary", label: "Salary runs", icon: Calculator, end: true, section: "People", hrms: "salary-runs" },
  { to: "/app/people/salary/setup", label: "Salary set-up", icon: SlidersHorizontal, section: "People", hrms: "salary-setup" },
  { to: "/app/people/salary/declarations", label: "Tax declarations", icon: FileCheck2, section: "People", hrms: "salary-proofs" },
  { to: "/app/people/salary/files", label: "Salary files", icon: FileDown, section: "People", hrms: "salary-files" },
  { to: "/app/people/checklists", label: "Checklists", icon: ListChecks, permission: permissions.HR_VIEW, section: "People", hrms: "onboarding" },

  { to: "/app/people/performance", label: "Performance", icon: TrendingUp, section: "People", perf: "cycles" },
  { to: "/app/people/probation", label: "Probation", icon: UserCheck, section: "People", probation: true },
  { to: "/app/celebrations", label: "Celebrations", icon: PartyPopper, section: "People", celebrations: true },
  { to: "/app/people/announcements", label: "HR announcements", icon: Megaphone, permission: permissions.HR_VIEW, allPermissions: [permissions.HR_MANAGE], section: "People", hrms: "announcements" },
  { to: "/app/people/surveys", label: "HR surveys", icon: ClipboardList, permission: permissions.HR_VIEW, allPermissions: [permissions.HR_MANAGE], section: "People", hrms: "surveys" },
  { to: "/app/people/training", label: "Training register", icon: GraduationCap, permission: permissions.HR_VIEW, allPermissions: [permissions.HR_MANAGE], section: "People", hrms: "training" },
  { to: "/app/people/learning", label: "Learning courses", icon: BookOpen, permission: permissions.HR_VIEW, allPermissions: [permissions.HR_MANAGE], section: "People", hrms: "learning" },
  { to: "/app/people/benefits", label: "Benefits", icon: HeartPulse, permission: permissions.HR_BENEFITS, section: "People", hrms: "benefits" },

  // Phase 7: no hr:* key. An owner of a case category (IT, say) holds none, and the committee is appointed by name.
  { to: "/app/people/cases", label: "HR cases", icon: Inbox, section: "People", hrms: "hr-cases" },
  { to: "/app/hr-help/private", label: "Committee", icon: Scale, end: true, section: "People", hrms: "hr-committee" },

  { to: "/app/hiring", label: "Dashboard", icon: Gauge, end: true, section: "Hiring", hrms: "hiring-dashboard" },
  { to: "/app/hiring/requisitions", label: "Requisitions", icon: ClipboardList, section: "Hiring", hrms: "hiring" },
  { to: "/app/hiring/jobs", label: "Jobs", icon: BriefcaseBusiness, section: "Hiring", hrms: "hiring-jobs" },
  { to: "/app/hiring/candidates", label: "Candidates", icon: Contact, section: "Hiring", hrms: "hiring-jobs" },
  { to: "/app/hiring/interviews", label: "Interviews", icon: CalendarClock, section: "Hiring", hrms: "hiring-jobs" },
  { to: "/app/my-interviews", label: "My interviews", icon: ClipboardCheck, section: "Hiring", hrms: "my-interviews" },
  { to: "/app/hiring/offers", label: "Offers", icon: FileSignature, section: "Hiring", hrms: "hiring-offers" },
  { to: "/app/people/reports", label: "Reports", icon: FileBarChart, section: "Hiring", hrms: "hiring-reports" },
  { to: "/app/referrals", label: "Refer someone", icon: HeartHandshake, section: "Hiring", hrms: "hiring-refer" },

  { to: "/app/people/document-types", label: "Document types", icon: FileCog, permission: permissions.HR_VIEW, section: "HR admin", hrms: "documents" },
  { to: "/app/people/policies", label: "Policy library", icon: ScrollText, anyPermission: [permissions.HR_VIEW, permissions.HR_CONFIG], section: "HR admin", hrms: "enabled" },
  { to: "/app/people/templates", label: "HR templates", icon: FileCheck2, permission: permissions.HR_CONFIG, section: "HR admin", hrms: "onboarding" },
  { to: "/app/people/retention", label: "Retention", icon: Archive, permission: permissions.HR_CONFIG, section: "HR admin", hrms: "enabled" },
  { to: "/app/people/access-log", label: "Data access log", icon: ShieldCheck, permission: permissions.HR_CONFIG, allPermissions: [permissions.HR_VIEW], section: "HR admin", hrms: "entitled" },

  { to: "/app/dashboards", label: "Custom Dashboards", icon: LayoutDashboard, section: "Analytics", feature: "planning" },
  { to: "/app/reports", label: "Reports", icon: BarChart3, permission: permissions.REPORTS_VIEW, section: "Analytics" },
  // Insights and security insights are open to everyone (team leads and employees included) — the
  // matching server endpoints were broadened to match. "Reports" above keeps its reports:view gate.
  { to: "/app/insights", label: "Insights", icon: TrendingUp, section: "Analytics" },
  { to: "/app/security-insights", label: "Security insights", icon: ShieldAlert, section: "Analytics" },

  { to: "/app/users", label: "Users", icon: Users, permission: permissions.USERS_MANAGE, section: "Administration" },
  { to: "/app/projects", label: "Projects", icon: FolderKanban, permission: permissions.PROJECTS_MANAGE, section: "Administration" },
  { to: "/app/audit", label: "Audit log", icon: ScrollText, permission: permissions.AUDIT_VIEW, section: "Administration" },
  { to: "/app/ai-activity", label: "AI activity log", icon: Sparkles, permission: permissions.TICKETS_ASSIGN, section: "Administration" },

  { to: "/app/email-templates", label: "Email templates", icon: Mail, role: "SUPER_ADMIN", section: "Configuration" },
  { to: "/app/practice-update", label: "Practice update", icon: Mail, role: "SUPER_ADMIN", section: "Configuration" },
  // A super admin, or an HR Admin for the Attendance & Leave and People (HR) tabs. The route in App.tsx
  // and the same entry in command-palette.tsx ask the same rule.
  { to: "/app/settings", label: "Workspace settings", icon: Settings, allowed: canOpenWorkspaceSettings, section: "Configuration" }
];

/**
 * NOTE for MobileNav's bottom tab bar below: it slices the first 5 VISIBLE items. Reordering the
 * array above therefore changes which 5 appear on a phone. The current order keeps
 * Dashboard/Log timesheet/Tickets/History at the front deliberately — those are the
 * everyday-employee destinations. It also keeps "Workspace settings" out of the bottom bar, which
 * matters beyond taste: the Playwright nav test does `getByRole("link", { name: /workspace
 * settings/i })`, and having it visible in both the bottom bar and an open drawer at the same
 * viewport would break strict-mode with a duplicate match.
 */

/** The Hiring entries follow the hiring access answer (hiringMenus), not the plan flags. */
const HIRING_GATES: Partial<Record<NonNullable<NavItem["hrms"]>, "hiringMenu" | "hiringDashboard" | "hiringJobs" | "hiringRefer" | "myInterviews" | "offers">> = {
  hiring: "hiringMenu",
  "hiring-dashboard": "hiringDashboard",
  "hiring-jobs": "hiringJobs",
  "hiring-refer": "hiringRefer",
  "my-interviews": "myInterviews",
  "hiring-offers": "offers"
};

/** The phase 7 entries follow what the server says this person may do. */
const SUPPORT_GATES: Partial<Record<NonNullable<NavItem["hrms"]>, "helpMenu" | "deskMenu" | "committeeMenu" | "expensesMenu">> = { "hr-help": "helpMenu", "hr-cases": "deskMenu", "hr-committee": "committeeMenu", expenses: "expensesMenu" };

/** Phase 8 entries (lib/use-hr-exit-pay-menus). */
const EXIT_PAY_GATES = { "pay-people": "payPeople", "pay-own": "payOwn", "pay-team": "payTeam", leavers: "leavers", "salary-runs": "salaryRuns", "salary-setup": "salarySetup", "salary-own": "salaryOwn", "salary-tax": "salaryTax", "salary-proofs": "salaryProofs", "salary-files": "salaryFiles" } as const;

/** Entries that show while their module is switched on. */
const ON_GATES = { announcements: "announcements", surveys: "surveys", training: "training", benefits: "benefits", learning: "learning" } as const;

const ANSWERED_GATES = { ...HIRING_GATES, ...SUPPORT_GATES, ...EXIT_PAY_GATES, ...ON_GATES };

/** Phase 9 entries follow what GET /api/hr/insights/reports answered. */
const INSIGHT_GATES = { insights: "insights", reports: "reports", "hiring-reports": "hiringReports" } as const;

/** Entries that show while their module is in the plan, switched on or not (the pages hide writing). */
const PLANNED_GATES = { documents: "documents", onboarding: "onboarding", offboarding: "offboarding", payroll: "payroll", assets: "assets" } as const;

/** The performance entries follow GET /api/hr/performance/access. */
function perfHidden(item: NavItem, hrms: HrmsNavState): boolean {
  return Boolean(item.perf) && !{ mine: hrms.perfMine, reviews: hrms.perfReviews, cycles: hrms.perfCycles }[item.perf!];
}

/** An HR nav item needs the plan ("entitled") and, for most, the module switched on ("enabled"). */
function hrmsHidden(item: NavItem, hrms: HrmsNavState): boolean {
  if (item.hrms === "enabled") return !(hrms.entitled && hrms.enabled);
  if (item.hrms === "inbox") return !((hrms.entitled && hrms.enabled) || hrms.hasChangeRequests === true);
  if (item.hrms === "entitled") return !hrms.entitled;
  const planned = PLANNED_GATES[item.hrms as keyof typeof PLANNED_GATES];
  if (planned) return !(hrms.entitled && hrms[planned] === true);
  const insight = INSIGHT_GATES[item.hrms as keyof typeof INSIGHT_GATES];
  if (insight) return hrms[insight] !== true;
  if (item.to === "/app/learning" && hrms.learner === false) return true;
  const answered = ANSWERED_GATES[item.hrms as keyof typeof ANSWERED_GATES];
  if (answered) return hrms[answered] !== true;
  return perfHidden(item, hrms);
}

/** `permission` (one), `allPermissions` (every one) and `anyPermission` (at least one) all have to pass. */
function holdsRequiredPermissions(item: NavItem, held: string[]): boolean {
  if (item.permission && !held.includes(item.permission)) return false;
  if (item.allPermissions && !item.allPermissions.every((k) => held.includes(k))) return false;
  return !item.anyPermission || item.anyPermission.some((k) => held.includes(k));
}

/** The permission rules, or the one entry a named asset keeper has without any. */
function permitted(item: NavItem, held: string[], hrms: HrmsNavState): boolean {
  return holdsRequiredPermissions(item, held) || Boolean(item.assetKeeper && hrms.assetKeeper);
}

/** In the menu: the role's module is still there, and the entry's own rules allow it. */
export function isVisible(...args: Parameters<typeof isOffered>): boolean {
  const [item, user] = args;
  return pageAllowed(user, item.to) && isOffered(...args);
}

/** The entry belongs to a module the workspace has not switched on. */
function switchedOff(item: NavItem, attendanceOn: boolean, leaveOn: boolean, celebrationsOn: boolean, changesOff?: boolean): boolean {
  return Boolean((item.to === "/app/changes" && changesOff) || (item.attendance && !attendanceOn) || (item.leave && !leaveOn) || (item.celebrations && !celebrationsOn));
}

function isOffered(
  item: NavItem,
  user?: { role: string; permissions: string[]; deniedModules?: string[] },
  features?: PlanningEffective,
  attendanceOn = false,
  leaveOn = false,
  celebrationsOn = false,
  hrms: HrmsNavState = { entitled: false, enabled: false }
): boolean {
  if (hrmsHidden(item, hrms)) return false;
  if (switchedOff(item, attendanceOn, leaveOn, celebrationsOn, hrms.changesOff)) return false;
  if (probationHidden(item, hrms.probation, user)) return false;
  if (item.buddy && !hrms.buddy) return false;
  if (item.role && user?.role !== item.role) return false;
  if (item.allowed && !item.allowed(user)) return false;
  if (item.approver && !servesApprovals(user) && !hrms.approvalsWaiting && !(item.to === "/app/my-approvals" && hrms.somethingWaits)) return false;
  if (!permitted(item, user?.permissions ?? [], hrms)) return false;
  // A feature-gated item is hidden when `features` hasn't loaded yet, not shown. Flashing a link
  // that then vanishes is worse than a beat of absence, and it matches the layer's default: off
  // until something says otherwise.
  if (item.feature && !features?.[item.feature]) return false;
  return true;
}

/** People (HR) core, from /api/hr/status (any signed-in user may read it; it carries booleans only). */
function useHrmsNav(): HrmsNavState {
  const own = useSupportMenus();
  const status = useHrmsStatus();
  const probation = useProbationEnabled();
  const library = useInsightsLibrary().data;
  const insightsThere = useInsightsThere();
  const changesOff = useChangesOn() === false;
  const buddy = useBuddyOn();
  const hrViewer = useAuthStore((s) => Boolean(s.user?.permissions.includes(permissions.HR_VIEW)));
  const hasReports = (library?.items.length ?? 0) > 0;
  const access = useHiringAccess().data;
  const menus = hiringMenus(access);
  const performance = usePerfAccess().data;
  const perf = perfMenus(performance);
  const exitPay = useExitPayMenus();
  const waiting = useWaitingCount();
  return { ...exitPay, somethingWaits: waiting.count > 0 || waiting.failed, buddy, changesOff, probation, insights: insightsThere, reports: hasReports, hiringReports: hasReports && !hrViewer, helpMenu: own.help, deskMenu: own.desk, committeeMenu: own.committee, expensesMenu: own.expenses, hiringMenu: menus.requisitions, hiringDashboard: menus.dashboard, hiringJobs: menus.jobs, hiringRefer: menus.refer, myInterviews: interviewMenus(access).mine, offers: interviewMenus(access).offers, perfMine: perf.mine, perfReviews: perf.reviews, perfCycles: perf.cycles, approvalsWaiting: (access?.waiting ?? 0) + (performance?.waiting ?? 0) > 0, announcements: status?.enabled.announcements, surveys: status?.enabled.surveys, training: status?.enabled.training, benefits: status?.enabled.benefits, learning: status?.enabled.learning, learner: status?.learner, entitled: status?.entitled.core ?? false, enabled: status?.enabled.core ?? false, hasChangeRequests: status?.hasChangeRequests ?? false, documents: status?.entitled.documents ?? false, onboarding: status?.entitled.onboarding ?? false, offboarding: status?.entitled.offboarding ?? false, payroll: status?.entitled.payroll ?? false, assets: status?.entitled.assets ?? false, assetKeeper: status?.assetKeeper === true };
}

/** Whether Attendance is on for this workspace. Shares the punch-in pop-up's cache entry. */
function useAttendanceOn(): boolean {
  const user = useAuthStore((s) => s.user);
  const punch = moduleAllowed(user, "attendance.punch");
  const today = useQuery({
    queryKey: MY_TODAY_QUERY_KEY,
    queryFn: attendanceApi.myToday,
    enabled: Boolean(user) && punch,
    staleTime: 60_000,
    retry: false
  });
  return Boolean(today.data?.enabled);
}

/** V28: whether birthdays & anniversaries are on. Shares the Dashboard strip's cache entry, and asks
 *  only while attendance or leave is on (the feature needs one of them). Never 403s. */
function useCelebrationsOn(attendanceOn: boolean, leaveOn: boolean): boolean {
  const user = useAuthStore((s) => s.user);
  const week = useQuery({ queryKey: CELEBRATIONS_WEEK_KEY, queryFn: celebrationsApi.week, enabled: Boolean(user) && (attendanceOn || leaveOn) && moduleAllowed(user, "celebrations"), staleTime: 10 * 60_000, retry: false });
  return (attendanceOn || leaveOn) && Boolean(week.data?.enabled);
}

/** Whether leave is on for this workspace (toggle AND plan). Never 403s, so it is safe on every load. */
function useLeaveOn(): boolean {
  const user = useAuthStore((s) => s.user);
  const status = useQuery({ queryKey: LEAVE_STATUS_KEY, queryFn: leaveApi.status, enabled: Boolean(user), staleTime: 60_000, retry: false });
  return Boolean(status.data?.enabled);
}

/**
 * 7.0.0 — leave requests waiting on this approver, for the Attendance nav badge. Shares the
 * approvals inbox's cache entry (["leave","inbox","PENDING"]), so opening the inbox costs nothing
 * extra, and polls gently (every 2 minutes, only while the tab is visible). Only roles that can open
 * the Team view ask; leave off means no request at all.
 */
function usePendingApprovals(enabled: boolean): number {
  const role = useAuthStore((s) => s.user?.role ?? "");
  const leaveOn = useLeaveOn();
  const user = useAuthStore((s) => s.user);
  const q = useQuery({
    queryKey: ["leave", "inbox", "PENDING"],
    queryFn: () => leaveApi.inbox("PENDING"),
    enabled: enabled && leaveOn && moduleAllowed(user, "leave.approvals") && TEAM_VIEW_ROLES.has(role),
    staleTime: 60_000,
    refetchInterval: 120_000,
    refetchIntervalInBackground: false,
    retry: false
  });
  // 7.0.0: attendance corrections waiting on me. Its own query: corrections need attendance, not leave.
  const regOn = useCorrectionsToDecide();
  const reg = useQuery({
    queryKey: ["attendance", "regularizations", "inbox"],
    queryFn: regularizationApi.inbox,
    enabled: enabled && regOn && TEAM_VIEW_ROLES.has(role),
    staleTime: 60_000,
    refetchInterval: 120_000,
    refetchIntervalInBackground: false,
    retry: false
  });
  // 7.0.0: overtime claims waiting on me (only while claims need approval).
  const overtime = useOvertimeInboxCount(enabled, TEAM_VIEW_ROLES.has(role));
  // The cache entry is shared, so a row that did not ask must not read it either.
  if (!enabled) return 0;
  const corrections = regOn ? (reg.data?.total ?? 0) : 0;
  // 7.0.0: comp-off requests waiting on me count too (the field is absent while comp-off is off).
  return (leaveOn ? (q.data?.total ?? 0) + (q.data?.compOffPending ?? 0) : 0) + corrections + overtime;
}

/** Every entry the signed-in person may open, in the menu's order. The sidebar, the drawer and the phone's menus all ask here. */
export function useVisibleNav(): NavItem[] {
  const user = useAuthStore((s) => s.user);
  const { features } = usePlanningFeatures();
  const attendanceOn = useAttendanceOn();
  const leaveOn = useLeaveOn();
  const celebrationsOn = useCelebrationsOn(attendanceOn, leaveOn);
  const hrms = useHrmsNav();
  return nav.filter((item) => isVisible(item, user, features, attendanceOn, leaveOn, celebrationsOn, hrms));
}

/** One route, two audiences: /app/team is "My team" to an approver and "Org chart" to everybody else, because that is what each of
 *  them actually gets when they open it. */
export function navLabel(item: NavItem, user: { permissions: string[] } | null | undefined): string {
  return item.labelWithout && !user?.permissions.includes(item.labelWithout.permission) ? item.labelWithout.label : item.label;
}

export function NavLinkRow({ item, onNavigate, slim = false }: { item: NavItem; onNavigate?: () => void; slim?: boolean }) {
  const user = useAuthStore((s) => s.user);
  const leave = usePendingApprovals(Boolean(item.attendance));
  // Feedback forms this person still owes, on "My interviews".
  const owed = interviewMenus(useHiringAccess().data).feedbackDue;
  const feedback = item.to === "/app/my-interviews" ? owed : 0;
  const pending = feedback || leave;
  const waitingNoun = feedback ? "feedback form" : "leave request";
  const badgeText = pending > 99 ? "99+" : String(pending);
  const label = navLabel(item, user);

  const link = (
    <NavLink
      to={item.to}
      end={item.end ?? false}
      data-area={areaOf(item.to)}
      onClick={onNavigate}
      className={({ isActive }) =>
        cn(
          "group relative flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground",
          slim && "justify-center px-0",
          isActive && "bg-primary/10 text-primary hover:bg-primary/15"
        )
      }
    >
      {({ isActive }) => (
        <>
          <span className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground transition", isActive && "bg-primary/15 text-primary")}>
            <item.icon className="h-4 w-4" />
          </span>
          {/* The label leaves the layout in slim mode rather than being clipped — a truncated
              "Wor…" next to an icon reads as broken, an icon with a tooltip reads as designed. */}
          {!slim && label}
          {item.buddy && <BuddyNavMark slim={slim} />}
          {item.to === "/app/my-approvals" && <WaitingBadge slim={slim} />}
          {pending > 0 && (
            <span
              className={cn(
                "rounded-full bg-primary px-1.5 text-[10px] font-bold leading-4 text-primary-foreground tabular-nums",
                slim ? "absolute right-1 top-1" : "ml-auto"
              )}
              aria-label={`${pending} ${waitingNoun}${pending === 1 ? "" : "s"} waiting for you`}
              data-testid={feedback ? "nav-pending-feedback" : "nav-pending-approvals"}
            >
              {badgeText}
            </span>
          )}
        </>
      )}
    </NavLink>
  );

  if (!slim) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Which projects a person has expanded, per browser — like the collapse control, a remembered
 *  preference rather than a nag. */
const NAV_FOLDED_KEY = "ts.sidebar.sections.folded";

function readFoldedSections(): Set<string> {
  try {
    const raw = localStorage.getItem(NAV_FOLDED_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

const PROJECT_TREE_OPEN_KEY = "ts.sidebar.projects.open";
const PROJECT_TREE_SHOW_ALL_KEY = "ts.sidebar.projects.showAll";
/** How many projects the rail shows before it offers the rest. Chosen so the sections BELOW the
 *  tree stay on screen at a laptop height — which is the whole point of capping it. */
const PROJECT_TREE_VISIBLE = 6;

/** "Show 3 more projects" / "Show 1 more project" — its own function so the plural does not have to
 *  be a ternary nested inside another one. */
function moreProjectsLabel(hidden: number): string {
  return `Show ${hidden} more project${hidden === 1 ? "" : "s"}`;
}

function readOpenProjects(): Set<string> {
  try {
    const raw = localStorage.getItem(PROJECT_TREE_OPEN_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

interface TreeProject {
  id: string;
  name: string;
  color?: string | null;
  modules?: Array<{ id: string; name: string }>;
}

/**
 * Project → Module, under the Work section. The V12 shell asks for a hierarchy in the sidebar,
 * and this app already HAS one — `Project` → `ProjectModule` in Prisma, read by every ticket and
 * timesheet — so the tree navigates that rather than inventing Spaces or Folders over it.
 *
 * WHAT A ROW LEADS TO: the Tickets page, filtered (`lib/project-tree.ts` owns the URL keys).
 * There is no third tier: `Ticket` has no submodule column (only `Timesheet` does), so a
 * submodule row would lead nowhere and is deliberately not drawn.
 *
 * WHO SEES IT: the same projects the API already scopes for this person (own assignments, plus
 * reports' for a manager, everything for an admin) — the tree adds no visibility of its own —
 * and only people who can open Tickets at all. It shares the `["projects"]` cache key with the
 * Timesheet dialog and the Tickets filter, so it costs no extra request on most sessions.
 *
 * COLLAPSED BY DEFAULT, and the expanded set is remembered per browser. Static headings stay
 * static (see the comment on `NavSection`); only the tree's own nodes fold, and every top-level
 * page link remains visible with no interaction, which is what the responsive suite asserts.
 *
 * NOT DRAWN IN SLIM MODE: a 68px rail has room for an icon per page, not for names of projects.
 */
function ProjectTree({ onNavigate }: { onNavigate?: () => void }) {
  const user = useAuthStore((s) => s.user);
  // Every row leads to the Tickets page, so the tree goes with it.
  const canSeeTickets = Boolean(user?.permissions.includes(permissions.TICKETS_VIEW) && pageAllowed(user, "/app/tickets"));
  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: () => projectApi.list() as Promise<TreeProject[]>,
    enabled: canSeeTickets,
    staleTime: 5 * 60_000
  });
  const location = useLocation();
  const selection = location.pathname === "/app/tickets" ? readProjectSelection(location.search) : {};
  const [open, setOpen] = useState<Set<string>>(readOpenProjects);
  const [showAllProjects, setShowAllProjects] = useState(() => {
    try {
      return localStorage.getItem(PROJECT_TREE_SHOW_ALL_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(PROJECT_TREE_OPEN_KEY, JSON.stringify([...next]));
      } catch {
        /* private mode — the fold state just does not persist */
      }
      return next;
    });

  if (!canSeeTickets || !projects.data?.length) return null;

  // WHY A CAP: this tree is the only part of the nav that grows with the workspace, and with every
  // project listed the rail was 1,750px of content in a 765px viewport — a permanent scrollbar, and
  // the sections BELOW projects (Plan, Analytics, Administration) pushed off screen on every visit.
  // Nothing is hidden: the count is on the heading and one click shows the rest.
  const shownProjects = showAllProjects ? projects.data : projects.data.slice(0, PROJECT_TREE_VISIBLE);
  const hiddenCount = projects.data.length - shownProjects.length;

  const rowClass = (active: boolean) =>
    cn(
      "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 text-sm font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground",
      active && "bg-primary/10 text-primary hover:bg-primary/15"
    );

  return (
    <div className="grid gap-0.5" data-tour="project-tree">
      <p className="flex items-center gap-1.5 px-3 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">
        Projects
        <span className="rounded bg-muted px-1 text-[10px] font-bold text-muted-foreground">{projects.data.length}</span>
      </p>
      <ul className="grid gap-0.5">
        {shownProjects.map((project) => {
          const modules = [...(project.modules ?? [])].sort((a, b) => a.name.localeCompare(b.name));
          const expanded = open.has(project.id);
          const projectActive = selection.projectId === project.id && !selection.moduleId;
          return (
            <li key={project.id} className="grid gap-0.5">
              <div className="flex items-center">
                {modules.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => toggle(project.id)}
                    aria-expanded={expanded}
                    aria-label={`${expanded ? "Collapse" : "Expand"} ${project.name}`}
                    className="focus-ring grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground transition hover:bg-muted hover:text-foreground"
                  >
                    <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", expanded && "rotate-90")} aria-hidden="true" />
                  </button>
                ) : (
                  // Same width as the chevron so project names align whether or not they fold.
                  <span aria-hidden className="h-7 w-7 shrink-0" />
                )}
                <Link to={ticketsHref(project.id)} onClick={onNavigate} className={rowClass(projectActive)} aria-current={projectActive ? "page" : undefined}>
                  {/* Identity colour + initials (lib/identity-colors.ts): the tree scans by colour before it reads. */}
                  <ProjectMark id={project.id} name={project.name} color={project.color} size="sm" />
                  <span className="truncate">{project.name}</span>
                </Link>
              </div>
              {expanded && modules.length > 0 && (
                <ul className="grid gap-0.5 pl-7">
                  {modules.map((module) => {
                    const active = selection.projectId === project.id && selection.moduleId === module.id;
                    return (
                      <li key={module.id} className="flex">
                        <Link to={ticketsHref(project.id, module.id)} onClick={onNavigate} className={rowClass(active)} aria-current={active ? "page" : undefined}>
                          <span className="ml-2 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-60" aria-hidden="true" />
                          <span className="truncate">{module.name}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {(hiddenCount > 0 || showAllProjects) && (
        <button
          type="button"
          data-projects-show-all
          onClick={() => {
            const next = !showAllProjects;
            setShowAllProjects(next);
            try {
              localStorage.setItem(PROJECT_TREE_SHOW_ALL_KEY, next ? "1" : "0");
            } catch {
              /* private mode — the choice just does not persist */
            }
          }}
          className="focus-ring mx-1 rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground"
        >
          {showAllProjects ? "Show fewer projects" : moreProjectsLabel(hiddenCount)}
        </button>
      )}
    </div>
  );
}

/**
 * Shared between the desktop sidebar and the mobile drawer so the two never drift apart — that
 * sharing is also what makes "auto-close the drawer on navigate" work: the drawer passes
 * `onNavigate`, the desktop sidebar doesn't.
 *
 * Groups by `section`, omitting any section (heading included) whose items are all filtered out by
 * permission, so nobody sees an empty heading for a group they can't access.
 */
function NavList({ items, onNavigate, slim = false }: { items: NavItem[]; onNavigate?: () => void; slim?: boolean }) {
  const ungrouped = items.filter((item) => !item.section);
  const location = useLocation();
  // Folded sections, remembered. A super admin's rail holds roughly twenty-five destinations plus
  // the project tree — more than twice a laptop's height — so the sections a given person never
  // opens were pushing the ones they use below the fold on every single visit. Everything starts
  // open (nothing moves for somebody who liked it as it was) and a fold survives a reload.
  const [folded, setFolded] = useState<Set<string>>(readFoldedSections);
  const toggleSection = (section: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(section)) next.delete(section);
      else next.add(section);
      try {
        localStorage.setItem(NAV_FOLDED_KEY, JSON.stringify([...next]));
      } catch {
        /* private mode — the fold state just does not persist */
      }
      return next;
    });

  return (
    <nav className="grid gap-0.5">
      {ungrouped.map((item) => (
        <NavLinkRow key={item.to} item={item} onNavigate={onNavigate} slim={slim} />
      ))}

      {SECTION_ORDER.map((section) => {
        const sectionItems = items.filter((item) => item.section === section);
        if (sectionItems.length === 0) return null;
        // A folded section still opens itself when the page you are on lives inside it — otherwise
        // the nav would be unable to show you where you are.
        const holdsCurrent = sectionItems.some((item) => location.pathname.startsWith(item.to));
        const isFolded = !slim && folded.has(section) && !holdsCurrent;
        return (
          <div key={section} className="grid gap-0.5">
            {slim ? (
              // Headings have no room at 68px; a hairline keeps the grouping legible without text.
              <div aria-hidden className="mx-2 mb-1 mt-3 border-t border-border" />
            ) : (
              <button
                type="button"
                onClick={() => toggleSection(section)}
                aria-expanded={!isFolded}
                data-nav-section={section}
                className="focus-ring flex items-center gap-1 rounded-md px-3 pb-1 pt-4 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70 transition hover:text-foreground"
              >
                <ChevronRight
                  aria-hidden="true"
                  className={cn("h-3 w-3 transition-transform", !isFolded && "rotate-90")}
                />
                {section}
                {isFolded && <span className="ml-1 normal-case tracking-normal opacity-70">({sectionItems.length})</span>}
              </button>
            )}
            {!isFolded &&
              sectionItems.map((item) => (
                <NavLinkRow key={item.to} item={item} onNavigate={onNavigate} slim={slim} />
              ))}
            {/* The hierarchy sits directly under the Work pages it filters. */}
            {section === "Work" && !slim && !isFolded && <ProjectTree onNavigate={onNavigate} />}
          </div>
        );
      })}
    </nav>
  );
}

/** A button under the menu that is not a page: "All pages" and the choice between the short and the full menu. */
function MenuButton({ icon: Icon, label, slim, onClick, quiet = false }: Readonly<{ icon: typeof Home; label: string; slim: boolean; onClick: () => void; quiet?: boolean }>) {
  const button = (
    <button
      type="button"
      onClick={onClick}
      aria-label={slim ? label : undefined}
      className={cn(
        "focus-ring flex items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground",
        slim && "justify-center px-0",
        quiet && "py-2 text-xs"
      )}
    >
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md">
        <Icon aria-hidden="true" className="h-4 w-4" />
      </span>
      {!slim && label}
    </button>
  );
  if (!slim) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>{label}</TooltipContent>
    </Tooltip>
  );
}

function MenuHeading({ title, slim }: Readonly<{ title: string; slim: boolean }>) {
  if (slim) return <div aria-hidden className="mx-2 mb-1 mt-3 border-t border-border" />;
  return <p className="px-3 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">{title}</p>;
}

/**
 * The menu of the sidebar and the drawer. Short by default: the role's daily pages (lib/daily-nav.ts), the pinned ones, the page the
 * person is on, and "All pages". "Show the full menu" gives the list with every section, and is remembered.
 */
function Menu({ items, onNavigate, slim = false }: Readonly<{ items: NavItem[]; onNavigate?: () => void; slim?: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const { pathname } = useLocation();
  const { pins, pin, full, setFull } = useMenuChoice();
  const [all, setAll] = useState(false);
  if (full) {
    return (
      <div className="grid gap-0.5">
        <NavList items={items} onNavigate={onNavigate} slim={slim} />
        <div className="mt-3 grid border-t border-border pt-2">
          <MenuButton icon={ListCollapse} label="Show the short menu" slim={slim} quiet onClick={() => setFull(false)} />
        </div>
      </div>
    );
  }
  const { daily, pinned, here } = shortMenu(user?.role, items, pins, pathname);
  const row = (item: NavItem) => <NavLinkRow key={item.to} item={item} onNavigate={onNavigate} slim={slim} />;
  return (
    <>
      <nav className="grid gap-0.5">
        {daily.map(row)}
        {/* The project tree filters the Tickets page, so the short menu has it while the person is there. */}
        {!slim && pageAt(pathname, [{ to: "/app/tickets" }]) && <ProjectTree onNavigate={onNavigate} />}
        {pinned.length > 0 && <MenuHeading title="Pinned" slim={slim} />}
        {pinned.map(row)}
        {here && <MenuHeading title="You are here" slim={slim} />}
        {here && row(here)}
        <div className="mt-3 grid gap-0.5 border-t border-border pt-2">
          <MenuButton icon={LayoutGrid} label="All pages" slim={slim} onClick={() => setAll(true)} />
          <MenuButton icon={ListTree} label="Show the full menu" slim={slim} quiet onClick={() => setFull(true)} />
        </div>
      </nav>
      <AllPagesDialog
        open={all}
        onOpenChange={setAll}
        items={items}
        sections={SECTION_ORDER}
        labelOf={(item) => navLabel(item, user)}
        daily={new Set(daily.map((item) => item.to))}
        pins={pins}
        onPin={pin}
        row={(item, close) => (
          <NavLinkRow
            item={item}
            onNavigate={() => {
              close();
              onNavigate?.();
            }}
          />
        )}
      />
    </>
  );
}

/**
 * The workspace's logo and name when one is set, the product mark otherwise.
 *
 * `staleTime: Infinity` deliberately: branding changes when a super admin uploads a file, and that
 * mutation invalidates this exact key — polling for it on every nav would be a request per page
 * view forever to catch something that happens once a year.
 */
export function BrandMark({ slim = false, className = "mb-8" }: { slim?: boolean; className?: string }) {
  const branding = useQuery({ queryKey: ["branding"], queryFn: brandingApi.get, staleTime: Infinity });
  const logoSrc = brandingLogoUrl(branding.data);
  const name = branding.data?.displayName?.trim() || "TimeSphere";

  return (
    <div className={cn("flex items-center gap-3", slim && "justify-center", className)}>
      {logoSrc ? (
        // object-contain + a fixed box: an uploaded mark is any aspect ratio, and letting it set
        // its own width would push the collapse control off the header row.
        <img src={logoSrc} alt={name} className="h-10 w-10 shrink-0 rounded-lg object-contain" />
      ) : (
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary text-lg font-black text-primary-foreground shadow-glow">T</div>
      )}
      {!slim && (
        <div className="min-w-0">
          <p className="truncate text-base font-bold tracking-tight">{name}</p>
          {branding.data?.workspaceName ? (
            <p className="truncate text-xs text-muted-foreground" title={branding.data.workspaceName} data-testid="sidebar-workspace-name">
              {branding.data.workspaceName}
            </p>
          ) : (
            <p className="truncate text-xs text-muted-foreground">Enterprise Timesheets</p>
          )}
        </div>
      )}
    </div>
  );
}

/** Persisted per browser: a person who works slim works slim every day, and re-choosing daily
 *  would make the control a nag rather than a preference. */
const SIDEBAR_COLLAPSED_KEY = "ts.sidebar.collapsed";

export function Sidebar() {
  const user = useAuthStore((s) => s.user);
  // The rail is `hidden lg:flex`, which stops the browser PAINTING it and not React building it:
  // 323 elements on every page a phone ever opens, 28% of the dashboard's DOM there, for a rail
  // that width will never show. The <aside> itself stays — the product tour anchors to it, and
  // an empty hidden box costs one element — but its contents are built only where they show.
  const wide = useMediaQuery("(min-width: 1024px)");
  const visible = useVisibleNav();
  const avatarSrc = fileUrl(user?.avatarUrl);
  // Defaults to expanded — the responsive e2e suite (and first-time users) must find every link
  // visible with no interaction; slim is an opt-in the browser remembers.
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setCollapsed((current) => {
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, current ? "0" : "1");
      } catch {
        /* private mode — the preference just doesn't persist */
      }
      return !current;
    });
  };

  return (
    // `sticky top-0 h-screen` keeps the sidebar pinned while the page scrolls; the nav area gets
    // its own overflow so section headings can't push the user card off-screen on a short viewport.
    // The width is the ONLY layout change slim mode makes: the main content is this aside's flex
    // sibling, so it reflows to the freed width on its own — every page adapts with zero page code.
    <aside
      data-tour="sidebar"
      className={cn(
        "sticky top-0 hidden h-screen shrink-0 border-r border-border bg-card/60 backdrop-blur-xl transition-[width] duration-200 lg:flex lg:flex-col",
        collapsed ? "w-[68px] p-2.5" : "w-72 p-4"
      )}
    >
      {wide && (
        <>
          {/* The collapse control lives in the header row, where slim-sidebar patterns put it —
              a toggle at the bottom is off-screen muscle memory; up here it is the first thing the
              eye meets, next to the brand it is shrinking. Slim mode stacks it under the logo. */}
          <div className={cn("mb-6 flex shrink-0 items-center", collapsed ? "flex-col gap-2" : "justify-between gap-2")}>
            <BrandMark slim={collapsed} className="mb-0" />
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={toggle}
                  aria-label={collapsed ? "Expand the sidebar" : "Collapse the sidebar"}
                  aria-expanded={!collapsed}
                  className="focus-ring grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted-foreground transition hover:bg-muted hover:text-foreground"
                >
                  {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={8}>
                {collapsed ? "Expand the sidebar" : "Collapse the sidebar"}
              </TooltipContent>
            </Tooltip>
          </div>
          {/* overflow-x HIDDEN, not auto: every row in here truncates by design, so a horizontal bar in a
              207px rail can only ever be a rendering artefact somebody has to scroll past. */}
          <div className="-mx-1 min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-1">
            <Menu items={visible} slim={collapsed} />
          </div>

          {/* An account CARD, not a read-out: it opens the same menu the top bar's avatar does — one
              shared definition in AccountMenu.tsx, so the two can never drift. modal={false} for the
              same reason Topbar's does: a menu shouldn't freeze page scroll. */}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Account menu"
                className={cn(
                  "focus-ring mt-2 w-full shrink-0 rounded-lg border border-border bg-background text-left transition hover:bg-muted",
                  collapsed ? "p-1.5" : "p-3"
                )}
              >
                {collapsed ? (
                  <div className="flex justify-center">
                    <Avatar>
                      {avatarSrc ? <AvatarImage src={avatarSrc} alt={user?.name ?? "Profile photo"} /> : null}
                      <AvatarFallback>{initialsFor(user?.name)}</AvatarFallback>
                    </Avatar>
                  </div>
                ) : (
                  <div className="flex items-center gap-3">
                    <Avatar>
                      {avatarSrc ? <AvatarImage src={avatarSrc} alt={user?.name ?? "Profile photo"} /> : null}
                      <AvatarFallback>{initialsFor(user?.name)}</AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{user?.name ?? "Guest"}</p>
                      <p className="truncate text-xs text-muted-foreground">{user?.role?.replace("_", " ")}</p>
                    </div>
                  </div>
                )}
              </button>
            </DropdownMenuTrigger>
            <AccountMenuContent />
          </DropdownMenu>
        </>
      )}
    </aside>
  );
}

/**
 * Off-canvas drawer nav for <lg screens — the desktop sidebar above is `hidden` below
 * that breakpoint, and the bottom `MobileNav` tab bar only surfaces 5 of the full item
 * list, so this is the only way to reach Users/Projects/Reports/Insights/Audit Log/etc.
 * on a phone or tablet. Triggered by the hamburger button in Topbar.tsx.
 */
export function MobileDrawerNav({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const visible = useVisibleNav();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" className="flex w-72 max-w-[85vw] flex-col overflow-y-auto">
        <SheetTitle className="sr-only">Navigation menu</SheetTitle>
        {/* Both are sr-only: sighted users read the drawer directly, but Radix wires
            aria-describedby from this and warns (correctly) when it's absent — a screen-reader
            user otherwise hears a title with no explanation of what the panel contains. */}
        <SheetDescription className="sr-only">Links to every section of the app available to your role.</SheetDescription>
        <BrandMark />
        <Menu items={visible} onNavigate={() => onOpenChange(false)} />
      </SheetContent>
    </Sheet>
  );
}

/** The bottom menu: the phone design's when that is on, the first five entries otherwise. */
export function MobileNav() {
  const phone = usePhoneFrame();
  const rail = useMediaQuery("(min-width: 640px)");
  return phone ? <PhoneNav rail={rail} /> : <FirstFiveNav />;
}

function FirstFiveNav() {
  const visible = useVisibleNav().slice(0, 5);
  return (
    <nav data-mobile-nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-background/95 px-1 py-1.5 shadow-soft backdrop-blur-xl lg:hidden">
      {visible.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end ?? false}
          /* min-h-[44px]: this is the navigation every phone user touches most, and it measured
             41px — three short of the 44px minimum the rest of the app's controls were raised to
             in the V12 touch pass, which never reached this bar. The padding alone cannot be
             trusted to get there, because the label is 10px type and the icon 16px. */
          className={({ isActive }) => cn("grid min-h-[44px] content-center justify-items-center gap-0.5 rounded-md px-1 py-1.5 text-[10px] font-semibold text-muted-foreground transition", isActive && "bg-primary/10 text-primary")}
        >
          <item.icon className="h-4 w-4" />
          <span className="max-w-full truncate">{item.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
