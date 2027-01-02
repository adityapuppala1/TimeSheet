/**
 * WHAT: the Cmd/Ctrl-K command palette — permission-filtered route search/navigation, quick
 * actions, a deterministic record search over tickets and projects (by key, code, title or name,
 * under the caller's scope — see api/services/search.service.ts), and an "Ask AI"
 * natural-language search dialog over the ticket backlog. Also exports
 * `useCommandPaletteHotkey`, the keyboard-shortcut listener that opens it.
 *
 * WHY TWO SEARCHES: "WEB-123" wants the record, now, with no model in the loop; "that ticket
 * about the login loop" wants the model. Record hits appear as you type; Ask AI stays a choice.
 * WHY permission-filtered: the same palette renders for every role, but a route/action a user
 * can't actually use (e.g. Admin Pages for an EMPLOYEE) is filtered out entirely rather than
 * shown-disabled — a command palette listing things you can't do isn't useful.
 * WHO renders this: `components/Topbar.tsx`.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Calculator, SlidersHorizontal,
  BarChart3,
  Bot,
  BrainCircuit,
  Briefcase,
  CalendarDays,
  CalendarPlus2,
  FileClock,
  FolderKanban,
  GanttChartSquare,
  Gauge,
  Inbox,
  Mailbox,
  CheckCheck,
  Network,
  LayoutDashboard,
  ListTodo,
  LogOut,
  Mail,
  Moon,
  ScrollText,
  Settings,
  Shield,
  ShieldAlert,
  Sparkles,
  Star,
  Target,
  Sun,
  Ticket,
  Workflow,
  TicketPlus,
  TrendingUp,
  UserRound,
  Users,
  Users2,
  CircleHelp,
  ClipboardList,
  GraduationCap,
  Keyboard,
  BookOpen,
  BriefcaseBusiness,
  Contact,
  HeartHandshake,
  CalendarClock,
  ClipboardCheck,
  FileSignature,
  LifeBuoy,
  Receipt,
  Laptop,
  Megaphone,
  DoorOpen,
  IndianRupee,
  FileCheck2,
  FileDown,
  Percent,
  ReceiptText,
  UserCheck,
  HeartPulse
} from "lucide-react";
import { ticketsHref } from "../lib/project-tree";
import { comboForRoute, formatCombo, SHORTCUTS } from "../lib/shortcuts";
import { permissions, type HrmsViewer } from "@timesheet/shared";
import { canOpenWorkspaceSettings } from "../utils/settings-tabs";
import { useHrmsStatus } from "../lib/use-hrms";
import { useSupportMenus } from "../lib/use-support";
import { useExitPayMenus, type ExitPayMenus } from "../lib/use-hr-exit-pay-menus";
import { servesApprovals } from "../lib/my-approvals";
import { useWaitingCount } from "./useWaitingCount";
import { probationHidden } from "../lib/attendance-analytics";
import { useProbationEnabled } from "./attendance/WorkFromHome";
import { hiringMenus, type HiringMenus } from "../lib/hr-hiring";
import { interviewMenus } from "../lib/hr-interviews";
import { useHiringAccess } from "../lib/use-hiring";
import { useInsightsLibrary, useInsightsThere } from "../lib/hr-insights-api";
import { perfMenus, type PerfMenus } from "../lib/hr-perf";
import { usePerfAccess } from "../lib/use-perf";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut
} from "./ui/command";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { ScrollArea } from "./ui/scroll-area";
import { AiStrands } from "./ui/ai-strands";
import { BorderGlow } from "./ui/border-glow";
import { useAuthStore } from "../store/auth";
import { usePlanningFeatures } from "../lib/use-planning";
import { askAiApi, authApi, searchApi, type PlanningEffective } from "../services/api";
import { toast } from "./ui/toaster";
import { toggleTheme as switchTheme } from "../lib/theme";
import { rememberTheme } from "../lib/remember-theme";
import { SIGN_OUT_UNCONFIRMED, signOut } from "../lib/sign-out";
import { moduleOpen, pageAllowed } from "../lib/module-access";
import { navLabel, useVisibleNav } from "./Sidebar";
import { pagesBeside } from "../lib/daily-nav";

function serverMessage(err: any, fallback: string) {
  return err?.response?.data?.message ?? fallback;
}

interface NavRoute {
  label: string;
  to: string;
  icon: React.ComponentType<{ className?: string }>;
  permission?: string;
  role?: "SUPER_ADMIN";
  /** A rule of its own, instead of `role` or `permission`. */
  allowed?: (user: HrmsViewer) => boolean;
  hint?: string;
  /** Planning capability this route needs, matching the sidebar's  key. Kept in sync
   *  with Sidebar.tsx by hand — gating only the sidebar would leave the page reachable here,
   *  which is the same bug the Workspace settings comment below warns about. */
  feature?: keyof PlanningEffective;
  /** Matches the sidebar: shown to the people the approval inboxes serve. */
  approver?: boolean;
  /** Matches the sidebar: probation tracking is on and this person manages it. */
  probation?: boolean;
  /** People (HR) pages also need the plan to include HRMS core, as in the sidebar. */
  hrms?: boolean;
  /** Needs company assets in the plan. */
  /** Needs this module switched on. */
  on?: "announcements" | "surveys" | "training" | "benefits" | "learning";
  assets?: boolean;
  /** Also shown to a named asset keeper, who holds no hr:* permission. */
  assetKeeper?: boolean;
  /** Phase 9: shown once the insights routes answer. */
  insights?: "dashboard" | "reports";
  /** Matches the sidebar's performance entries. */
  perf?: keyof PerfMenus;
  /** Phase 7: matches the sidebar's support entries. The committee page is left out of search on purpose. */
  support?: "help" | "desk" | "expenses";
  /** Phase 8: matches the sidebar's pay and Leavers entries. */
  menu?: keyof ExitPayMenus;
  /** Matches the sidebar's "hiring" gate. */
  gate?: keyof HiringMenus | "mine" | "offers";
}

/** The Hiring pages follow the hiring access answer. */
function gateOpen(gate: NonNullable<NavRoute["gate"]>, access: ReturnType<typeof useHiringAccess>["data"]): boolean {
  return gate === "mine" || gate === "offers" ? interviewMenus(access)[gate] : hiringMenus(access)[gate];
}

const navRoutes: NavRoute[] = [
  { label: "Dashboard", to: "/app", icon: LayoutDashboard, hint: "Home" },
  { label: "Help & how-to", to: "/app/help", icon: CircleHelp, hint: "The manual, searchable" },
  { label: "Log Timesheet", to: "/app/timesheet", icon: CalendarDays, permission: permissions.TIMESHEETS_WRITE, hint: "New entry" },
  { label: "Tickets", to: "/app/tickets", icon: Ticket, permission: permissions.TICKETS_VIEW, hint: "Bugs & tasks" },
  { label: "History", to: "/app/history", icon: FileClock },
  { label: "Inbox", to: "/app/inbox", icon: Mailbox, hint: "Today's brief & notifications" },
  { label: "Intelligence", to: "/app/intelligence", icon: BrainCircuit, hint: "Attention, AI actions, risks and readiness" },
  { label: "My work", to: "/app/my-work", icon: ListTodo, hint: "Your queue, all projects" },
  { label: "Goals", to: "/app/goals", icon: Target, feature: "goals", hint: "Objectives with measured progress" },
  { label: "Requests", to: "/app/requests", icon: Inbox, permission: permissions.TICKETS_VIEW, feature: "requestForms", hint: "Intake forms & inbox" },
  { label: "Timeline", to: "/app/timeline", icon: GanttChartSquare, permission: permissions.TICKETS_VIEW, feature: "timeline", hint: "Gantt & dependencies" },
  { label: "Portfolio", to: "/app/portfolio", icon: Briefcase, permission: permissions.REPORTS_VIEW, feature: "planning", hint: "Budget, burn, health" },
  { label: "Workload", to: "/app/workload", icon: Gauge, permission: permissions.RESOURCES_MANAGE, feature: "resourceManagement", hint: "Capacity & bookings" },
  { label: "Agents", to: "/app/agents", icon: Bot, permission: permissions.TICKETS_VIEW, hint: "Your AI teammates" },
  { label: "Workflows", to: "/app/studio", icon: Workflow, permission: permissions.TICKETS_VIEW, hint: "Triggers, steps, and what they may do" },
  { label: "AI overview", to: "/app/ai", icon: Sparkles, hint: "How the AI surfaces relate, and what they cost" },
  { label: "AI suggestions", to: "/app/proposals", icon: Sparkles, permission: permissions.TICKETS_VIEW, feature: "planning", hint: "Review before anything applies" },
  { label: "Waiting for me", to: "/app/my-approvals", icon: CheckCheck, approver: true, hint: "Everything waiting for you" },
  { label: "Salary runs", to: "/app/people/salary", icon: Calculator, menu: "salaryRuns", hint: "Monthly salary, checked and approved" },
  { label: "Salary set-up", to: "/app/people/salary/setup", icon: SlidersHorizontal, menu: "salarySetup", hint: "Company rules, pay lines and each person's facts" },
  { label: "Tax declarations", to: "/app/people/salary/declarations", icon: FileCheck2, menu: "salaryProofs", hint: "Check tax claims and their proofs" },
  { label: "Salary files", to: "/app/people/salary/files", icon: FileDown, menu: "salaryFiles", hint: "Files of approved months and the journal" },
  { label: "Pay records", to: "/app/people/pay", icon: IndianRupee, menu: "payPeople", hint: "Pay history and pay reviews" },
  { label: "My pay", to: "/app/my-pay", icon: IndianRupee, menu: "payOwn", hint: "Your pay records" },
  { label: "My salary", to: "/app/my-salary", icon: ReceiptText, menu: "salaryOwn", hint: "Your approved monthly results" },
  { label: "My tax", to: "/app/my-tax", icon: Percent, menu: "salaryTax", hint: "Regime, claims and proofs" },
  { label: "Team pay review", to: "/app/team-pay", icon: IndianRupee, menu: "payTeam", hint: "Propose raises for your team" },
  { label: "Leavers", to: "/app/exit-work", icon: DoorOpen, menu: "leavers", hint: "Clearance and handover waiting for you" },
  { label: "Announcements", to: "/app/announcements", icon: Megaphone, on: "announcements", hint: "News from HR" },
  { label: "HR announcements", to: "/app/people/announcements", icon: Megaphone, permission: permissions.HR_MANAGE, on: "announcements", hint: "Write news and see who has read it" },
  { label: "Surveys", to: "/app/surveys", icon: ClipboardList, on: "surveys", hint: "Answer what HR asks" },
  { label: "HR surveys", to: "/app/people/surveys", icon: ClipboardList, permission: permissions.HR_MANAGE, on: "surveys", hint: "Ask people something and read the results" },
  { label: "My training", to: "/app/training", icon: GraduationCap, on: "training", hint: "Your courses and certificates" },
  { label: "Team training", to: "/app/team/training", icon: GraduationCap, approver: true, on: "training", hint: "Who is late with a course" },
  { label: "Training register", to: "/app/people/training", icon: GraduationCap, permission: permissions.HR_MANAGE, on: "training", hint: "Courses, sessions and certificates" },
  { label: "Learn", to: "/app/learning", icon: BookOpen, on: "learning", hint: "Your courses, the catalogue and certificates" },
  { label: "Learning courses", to: "/app/people/learning", icon: BookOpen, permission: permissions.HR_MANAGE, on: "learning", hint: "Lessons, quizzes, paths and results" },
  { label: "My benefits", to: "/app/benefits", icon: HeartPulse, on: "benefits", hint: "Your plans, family cover and card" },
  { label: "Benefits", to: "/app/people/benefits", icon: HeartPulse, permission: permissions.HR_BENEFITS, on: "benefits", hint: "Choices, plans and insurer files" },
  { label: "My assets", to: "/app/my-assets", icon: Laptop, assets: true, hint: "Company equipment you have" },
  { label: "Assets", to: "/app/people/assets", icon: Laptop, permission: permissions.HR_VIEW, assets: true, assetKeeper: true, hint: "Equipment register" },
  { label: "Probation", to: "/app/people/probation", icon: UserCheck, probation: true, hint: "Who is on probation and when it ends" },
  { label: "Organisation", to: "/app/people/organisation", icon: Network, permission: permissions.HR_VIEW, hrms: true, hint: "Departments, designations and grades" },
  { label: "HR dashboard", to: "/app/people/dashboard", icon: LayoutDashboard, permission: permissions.HR_VIEW, hrms: true, insights: "dashboard", hint: "What needs HR today" },
  { label: "HR reports", to: "/app/people/reports", icon: BarChart3, hrms: true, insights: "reports", hint: "Counts from HR records" },
  { label: "Hiring dashboard", to: "/app/hiring", icon: Gauge, gate: "dashboard", hint: "Open jobs and who is waiting" },
  { label: "Requisitions", to: "/app/hiring/requisitions", icon: ClipboardList, gate: "requisitions", hint: "Hiring requests" },
  { label: "Jobs", to: "/app/hiring/jobs", icon: BriefcaseBusiness, gate: "jobs", hint: "Jobs and their boards" },
  { label: "Candidates", to: "/app/hiring/candidates", icon: Contact, gate: "jobs", hint: "Applications and the talent pool" },
  { label: "Interviews", to: "/app/hiring/interviews", icon: CalendarClock, gate: "jobs", hint: "Coming up and missing feedback" },
  { label: "My interviews", to: "/app/my-interviews", icon: ClipboardCheck, gate: "mine", hint: "Interviews you are on" },
  { label: "Offers", to: "/app/hiring/offers", icon: FileSignature, gate: "offers", hint: "Offers and their answers" },
  { label: "HR help", to: "/app/hr-help", icon: LifeBuoy, support: "help", hint: "Ask a question or raise a request" },
  { label: "My expenses", to: "/app/expenses", icon: Receipt, support: "expenses", hint: "Claims and receipts" },
  { label: "HR cases", to: "/app/people/cases", icon: Inbox, support: "desk", hint: "Requests you work on" },
  { label: "Refer someone", to: "/app/referrals", icon: HeartHandshake, gate: "refer", hint: "Refer a person for an open job" },
  { label: "My goals", to: "/app/my-goals", icon: Target, perf: "mine", hint: "Your goal sheet" },
  { label: "My reviews", to: "/app/my-reviews", icon: Star, perf: "mine", hint: "Results and feedback asked of you" },
  { label: "Team reviews", to: "/app/team/reviews", icon: Star, perf: "reviews", hint: "Goal sheets and reviews of your team" },
  { label: "Performance", to: "/app/people/performance", icon: TrendingUp, perf: "cycles", hint: "Review cycles" },
  { label: "Approvals", to: "/app/approvals", icon: Shield, permission: permissions.TIMESHEETS_APPROVE },
  { label: "My team", to: "/app/team", icon: Users2, permission: permissions.TIMESHEETS_APPROVE, hint: "SLA & reports" },
  { label: "Users", to: "/app/users", icon: Users, permission: permissions.USERS_MANAGE },
  { label: "Projects", to: "/app/projects", icon: FolderKanban, permission: permissions.PROJECTS_MANAGE },
  { label: "Dashboards", to: "/app/dashboards", icon: LayoutDashboard, feature: "planning", hint: "Build your own view" },
  { label: "Reports & Analytics", to: "/app/reports", icon: BarChart3, permission: permissions.REPORTS_VIEW },
  { label: "Insights", to: "/app/insights", icon: TrendingUp, permission: permissions.REPORTS_VIEW, hint: "Velocity, SLA, workload" },
  { label: "Security insights", to: "/app/security-insights", icon: ShieldAlert, permission: permissions.REPORTS_VIEW, hint: "Findings, risk score, MTTR" },
  { label: "Audit Log", to: "/app/audit", icon: ScrollText, permission: permissions.AUDIT_VIEW },
  { label: "AI Activity Log", to: "/app/ai-activity", icon: Sparkles, permission: permissions.TICKETS_ASSIGN, hint: "AI-created tickets" },
  { label: "Email templates", to: "/app/email-templates", icon: Mail, role: "SUPER_ADMIN", hint: "Edit & test" },
  { label: "Practice update", to: "/app/practice-update", icon: Mail, role: "SUPER_ADMIN", hint: "Weekly AI/ML leadership digest" },
  // The same rule as the entry in Sidebar.tsx and the route in App.tsx.
  { label: "Workspace settings", to: "/app/settings", icon: Settings, allowed: canOpenWorkspaceSettings }
];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens the "?" shortcuts dialog Topbar owns. */
  onOpenShortcuts?: () => void;
}

/** A key to press is no hint on a screen that is touched. */
const KEYS = "pointer-coarse:hidden";
const ROOMY = "min-w-0 line-clamp-2 sm:line-clamp-1";
const BESIDE = "ml-auto shrink-0 text-xs text-muted-foreground max-sm:hidden";

/** An approver's page is for whoever approves by role or is asked; Waiting for me also for whoever has something on it. */
const forApprover = (to: string, approves: boolean, somethingWaits: boolean) => approves || (to === "/app/my-approvals" && somethingWaits);

export function CommandPalette({ open, onOpenChange, onOpenShortcuts }: Props) {
  const navigate = useNavigate();
  const combo = (id: string) => {
    const def = SHORTCUTS.find((d) => d.id === id);
    return def ? formatCombo(def.combo) : undefined;
  };
  const user = useAuthStore((s) => s.user);
  const logoutStore = useAuthStore((s) => s.logout);
  const [, force] = useState(0);
  const [askOpen, setAskOpen] = useState(false);
  const [askSeed, setAskSeed] = useState("");
  const canAskAI = Boolean(user?.permissions.includes(permissions.TICKETS_VIEW)) && moduleOpen(user, "ai.ask");
  const { features } = usePlanningFeatures();
  const hrmsEntitled = Boolean(useHrmsStatus()?.entitled.core);
  const assetsEntitled = Boolean(useHrmsStatus()?.entitled.assets);
  const assetKeeper = useHrmsStatus()?.assetKeeper === true;
  const modulesOn = useHrmsStatus()?.enabled;
  const access = useHiringAccess().data;
  const library = useInsightsLibrary().data;
  const insightsThere = useInsightsThere();
  const own = useSupportMenus();
  const exitPay = useExitPayMenus();
  const probationOn = useProbationEnabled();
  const performance = usePerfAccess().data;
  const waiting = (access?.waiting ?? 0) + (performance?.waiting ?? 0) > 0;
  const onList = useWaitingCount();
  const somethingWaits = onList.count > 0 || onList.failed;

  // Record search. The input is controlled so the query can be read; it is DEBOUNCED so a person
  // typing "PropTech" costs one request, not eight. Below two characters nothing is asked — the
  // server returns nothing for that anyway, and the static commands already fill the list.
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 200);
    return () => clearTimeout(t);
  }, [query]);
  useEffect(() => {
    if (!open) {
      setQuery("");
      setDebounced("");
    }
  }, [open]);
  const records = useQuery({
    queryKey: ["quick-search", debounced],
    queryFn: () => searchApi.quick(debounced),
    enabled: open && debounced.length >= 2,
    staleTime: 30_000,
    // Keep the previous hits on screen while the next keystroke's results load, so the list does
    // not blink empty between letters.
    placeholderData: (prev) => prev
  });
  /** Ticket and project hits both open the Tickets page. */
  const ticketsOpen = pageAllowed(user, "/app/tickets");
  const ticketHits = ticketsOpen ? (records.data?.tickets ?? []) : [];
  const projectHits = ticketsOpen ? (records.data?.projects ?? []) : [];
  const peopleHits = pageAllowed(user, "/app/users") ? (records.data?.people ?? []) : [];
  const changeHits = pageAllowed(user, "/app/changes") ? (records.data?.changes ?? []) : [];
  const docHits = records.data?.docs ?? [];
  const anyHit = ticketHits.length + projectHits.length + peopleHits.length + changeHits.length + docHits.length > 0;

  const visibleRoutes = useMemo(
    () =>
      navRoutes.filter((route) => pageAllowed(user, route.to)).filter((route) => !probationHidden(route, probationOn, user ?? undefined)).filter((route) => {
        if (route.role && user?.role !== route.role) return false;
        if (route.allowed && !route.allowed(user)) return false;
        if (route.permission && !user?.permissions.includes(route.permission as any) && !(route.assetKeeper && assetKeeper)) return false;
        if (route.feature && !features[route.feature]) return false;
        if (route.approver && !forApprover(route.to, servesApprovals(user) || waiting, somethingWaits)) return false;
        if (route.perf && !perfMenus(performance)[route.perf]) return false;
        if (route.gate && !gateOpen(route.gate, access)) return false;
        return !route.hrms || hrmsEntitled;
      }).filter((route) => !route.insights || (route.insights === "dashboard" ? insightsThere : library !== undefined && library.items.length > 0)).filter((route) => !route.support || own[route.support]).filter((route) => !route.assets || assetsEntitled).filter((route) => !route.on || modulesOn?.[route.on] === true).filter((route) => !route.menu || exitPay[route.menu]),
    [user, features, hrmsEntitled, assetsEntitled, modulesOn, assetKeeper, access, waiting, somethingWaits, performance, own, library, exitPay, probationOn, insightsThere]
  );

  /** The menu is short, so every page of the sidebar is found here: whatever the list above does not have is added under the
   *  sidebar's own name and rule. The committee's page stays out of search, as above. */
  const menuPages = pagesBeside([...visibleRoutes.map((route) => route.to), "/app/hr-help/private"], useVisibleNav());

  function jump(to: string) {
    onOpenChange(false);
    void navigate(to);
  }

  /* No origin passed, and that is on purpose: this path is reached from a keyboard-driven palette,
     where there is no click point for the wipe to spread from. `switchTheme` degrades to an instant
     change rather than inventing a centre — see lib/theme.ts. */
  function handleToggleTheme() {
    const next = switchTheme();
    rememberTheme(next);
    force((value) => value + 1);
    onOpenChange(false);
    toast.success(`Switched to ${next} mode`);
  }

  const queryClient = useQueryClient();
  async function logout() {
    onOpenChange(false);
    const outcome = await signOut({
      endSession: authApi.logout,
      clearLocal: () => {
        logoutStore();
        queryClient.clear();
      }
    });
    // Same honesty rule as the account menu — see lib/sign-out.ts.
    if (outcome === "signed-out") toast.success("Signed out. See you again soon.");
    else toast.error(SIGN_OUT_UNCONFIRMED.title, { description: SIGN_OUT_UNCONFIRMED.description });
    void navigate("/login");
  }

  return (
    <>
      <CommandDialog open={open} onOpenChange={onOpenChange}>
        <CommandInput
          value={query}
          onValueChange={setQuery}
          placeholder="Search tickets, projects, pages or actions..."
        />
        <CommandList>
        <CommandEmpty>{records.isFetching ? "Searching…" : "No matching commands or records."}</CommandEmpty>
        {/* Server hits carry the live query as a cmdk keyword: cmdk filters every item against the
            input text, and a ticket found by its title would otherwise be hidden by its own key
            failing that client-side match. The keyword makes a server match a client match. */}
        {ticketHits.length > 0 && (
          <CommandGroup heading="Tickets">
            {ticketHits.map((t) => (
              <CommandItem key={t.id} value={`ticket ${t.key} ${t.title}`} keywords={[debounced]} onSelect={() => jump(`/app/tickets?open=${t.id}`)}>
                <Ticket className="text-muted-foreground" />
                {/* nowrap: a key is one token; "E2EARCH90096-635" split over three lines read as three tickets. */}
                <span className="shrink-0 whitespace-nowrap font-mono text-xs text-muted-foreground">{t.key}</span>
                <span className={ROOMY}>{t.title}</span>
                <span className={BESIDE}>{t.projectName}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {projectHits.length > 0 && (
          <CommandGroup heading="Projects">
            {projectHits.map((p) => (
              <CommandItem key={p.id} value={`project ${p.code} ${p.name}`} keywords={[debounced]} onSelect={() => jump(ticketsHref(p.id))}>
                <FolderKanban className="text-muted-foreground" />
                <span className="truncate">{p.name}</span>
                <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{p.code}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {peopleHits.length > 0 && (
          <CommandGroup heading="People">
            {peopleHits.map((p) => (
              <CommandItem key={p.id} value={`person ${p.name} ${p.email}`} keywords={[debounced]} onSelect={() => jump(`/app/users?search=${encodeURIComponent(p.name)}`)}>
                <UserRound className="text-muted-foreground" />
                <span className="truncate">{p.name}</span>
                <span className="ml-auto shrink-0 truncate text-xs text-muted-foreground">{p.email}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {changeHits.length > 0 && (
          <CommandGroup heading="Changes">
            {changeHits.map((c) => (
              <CommandItem key={c.id} value={`change ${c.key} ${c.title}`} keywords={[debounced]} onSelect={() => jump(`/app/changes/${c.id}`)}>
                <Workflow className="text-muted-foreground" />
                <span className="shrink-0 whitespace-nowrap font-mono text-xs text-muted-foreground">{c.key}</span>
                <span className={ROOMY}>{c.title}</span>
                <span className={BESIDE}>{c.state.replace(/_/g, " ").toLowerCase()}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {docHits.length > 0 && (
          <CommandGroup heading="Documents">
            {docHits.map((d) => (
              <CommandItem key={d.id} value={`doc ${d.title}`} keywords={[debounced]} onSelect={() => jump(`/app/requirements/${d.id}`)}>
                <BookOpen className="text-muted-foreground" />
                <span className={ROOMY}>{d.title}</span>
                <span className={BESIDE}>{d.status.replace(/_/g, " ").toLowerCase()}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {anyHit && <CommandSeparator />}
        {canAskAI && query.trim().length >= 3 && (
          <CommandGroup heading="Ask AI">
            <CommandItem
              value={`ask ai ${query}`}
              keywords={[query]}
              onSelect={() => {
                setAskSeed(query.trim());
                onOpenChange(false);
                setAskOpen(true);
              }}
            >
              <Sparkles className="text-primary" />
              <span className="min-w-0 truncate">Ask “{query.trim()}”</span>
              <CommandShortcut>AI</CommandShortcut>
            </CommandItem>
          </CommandGroup>
        )}
        <CommandGroup heading="Navigate">
          {visibleRoutes.map((route) => (
            <CommandItem key={route.to} value={`${route.label} ${route.hint ?? ""}`} onSelect={() => jump(route.to)}>
              <route.icon className="text-muted-foreground" />
              <span>{route.label}</span>
              {route.hint && <span className="text-xs text-muted-foreground">{route.hint}</span>}
              {/* The same key the "?" dialog shows, from the same table — never typed here. */}
              {comboForRoute(route.to) && <CommandShortcut className={KEYS}>{formatCombo(comboForRoute(route.to)!)}</CommandShortcut>}
            </CommandItem>
          ))}
          {menuPages.map((item) => (
            <CommandItem key={item.to} value={`${navLabel(item, user)} ${item.section ?? ""}`} onSelect={() => jump(item.to)}>
              <item.icon className="text-muted-foreground" />
              <span>{navLabel(item, user)}</span>
              {item.section && <span className="text-xs text-muted-foreground">{item.section}</span>}
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Quick actions">
          {/* "⌘ N" used to be printed here with nothing listening — and Chrome reserves Ctrl/⌘+N
              regardless. The hint now comes from lib/shortcuts.ts, where a listener exists for it. */}
          {pageAllowed(user, "/app/timesheet") && (
          <CommandItem value="new timesheet entry log time" onSelect={() => jump("/app/timesheet")}>
            <CalendarPlus2 className="text-muted-foreground" />
            <span>New timesheet entry</span>
            {combo("new-timesheet") && <CommandShortcut className={KEYS}>{combo("new-timesheet")}</CommandShortcut>}
          </CommandItem>
          )}
          {pageAllowed(user, "/app/tickets") && (
          <CommandItem value="new ticket bug task create" onSelect={() => jump("/app/tickets?new=1")}>
            <TicketPlus className="text-muted-foreground" />
            <span>New ticket</span>
            {combo("new-ticket") && <CommandShortcut className={KEYS}>{combo("new-ticket")}</CommandShortcut>}
          </CommandItem>
          )}
          {canAskAI && (
            <CommandItem
              value="ask ai search tickets question chat"
              onSelect={() => {
                setAskSeed("");
                onOpenChange(false);
                setAskOpen(true);
              }}
            >
              <Sparkles className="text-muted-foreground" />
              <span className="ai-gradient-text">Ask AI</span>
            </CommandItem>
          )}
          <CommandItem
            value="keyboard shortcuts keys hotkeys"
            onSelect={() => {
              onOpenChange(false);
              onOpenShortcuts?.();
            }}
          >
            <Keyboard className="text-muted-foreground" />
            <span>Keyboard shortcuts</span>
            <CommandShortcut className={KEYS}>?</CommandShortcut>
          </CommandItem>
          <CommandItem value="toggle theme dark light" onSelect={handleToggleTheme}>
            <Sun className="text-muted-foreground dark:hidden" />
            <Moon className="hidden text-muted-foreground dark:block" />
            <span>Toggle theme</span>
          </CommandItem>
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Account">
          <CommandItem value="profile settings" onSelect={() => jump("/app/profile")}>
            <UserRound className="text-muted-foreground" />
            <span>My profile</span>
          </CommandItem>
          <CommandItem value="sign out logout" onSelect={logout}>
            <LogOut className="text-muted-foreground" />
            <span>Sign out</span>
          </CommandItem>
        </CommandGroup>
        </CommandList>
      </CommandDialog>
      <AskAIDialog open={askOpen} onOpenChange={setAskOpen} initialQuestion={askSeed} />
    </>
  );
}

function AskAIDialog({ open, onOpenChange, initialQuestion }: { open: boolean; onOpenChange: (open: boolean) => void; initialQuestion?: string }) {
  const [question, setQuestion] = useState("");
  const [history, setHistory] = useState<Array<{ id: string; question: string; answer: string }>>([]);

  const ask = useMutation({
    mutationFn: (q: string) => askAiApi.ask(q),
    onSuccess: (res, q) => {
      setHistory((h) => [...h, { id: `${Date.now()}-${h.length}`, question: q, answer: res.answer ?? res.error ?? "No answer was returned." }]);
      setQuestion("");
    },
    onError: (err: any) => toast.error("Could not get an answer", { description: serverMessage(err, "AI may be disabled for this workspace.") })
  });

  useEffect(() => {
    if (open && initialQuestion) setQuestion(initialQuestion);
  }, [open, initialQuestion]);

  function submit() {
    const q = question.trim();
    if (q.length < 3 || ask.isPending) return;
    ask.mutate(q);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setHistory([]);
          setQuestion("");
        }
      }}
    >
      <DialogContent className="w-[min(95vw,560px)] max-w-none">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Sparkles className="h-5 w-5 text-primary" />Ask AI</DialogTitle>
          <DialogDescription>Ask a question about your accessible tickets — answers cite ticket keys.</DialogDescription>
        </DialogHeader>
        <BorderGlow>
          <ScrollArea className="max-h-80">
            <div className="grid gap-4 p-3">
              {history.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  Try "What's overdue in Payments?" or "Summarize open critical bugs."
                </p>
              )}
              {history.map((turn) => (
                <div key={turn.id} className="grid gap-1.5">
                  <p className="text-sm font-semibold">{turn.question}</p>
                  <p className="whitespace-pre-wrap text-sm text-muted-foreground">{turn.answer}</p>
                </div>
              ))}
              {ask.isPending && <AiStrands label="Searching your tickets…" />}
            </div>
          </ScrollArea>
        </BorderGlow>
        <div className="flex gap-2">
          <Input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about your tickets..."
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
          />
          <Button onClick={submit} disabled={question.trim().length < 3 || ask.isPending}>Ask</Button>
        </div>
        {/* The dialog answers one question and forgets it. The page keeps the history, rates the
            answers, and can consult timesheets and changes too — say so where the question is asked. */}
        <Link
          to="/app/ask-ai"
          onClick={() => onOpenChange(false)}
          className="text-center text-xs font-medium text-primary hover:underline"
        >
          Open the full Ask AI page — history, charts, timesheets and changes →
        </Link>
      </DialogContent>
    </Dialog>
  );
}

// The Ctrl/⌘+K listener that used to live here moved into lib/shortcuts.ts + ShortcutsDialog.tsx's
// `useGlobalShortcuts`, so the palette chord and every other shortcut share one table and one
// listener.
