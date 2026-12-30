/**
 * WHAT: builds the product tour's itinerary for the person actually taking it.
 *
 * WHY IT'S DERIVED, NOT WRITTEN OUT: the steps come from the SAME `nav` array and the SAME
 * `isVisible` rule the sidebar renders from. A hand-maintained list would eventually offer an
 * EMPLOYEE a walkthrough of "Workspace settings" — a page that 403s for them — which is the one
 * failure a role-aware tour cannot have. Deriving it means adding a nav item automatically adds a
 * tour stop, correctly gated, with no second place to remember.
 *
 * The per-destination copy lives in `DESTINATION_COPY` below. A destination with no entry still
 * gets a stop, using its nav label — a missing description is a dull step, not a broken tour.
 */
import { nav, isVisible, type NavItem } from "../components/Sidebar";
import type { PlanningEffective } from "../services/api";

export interface TourStep {
  id: string;
  title: string;
  body: string;
  /** Route to be on before this step can be shown. The engine navigates if needed. */
  route: string;
  /**
   * CSS selector for the element to spotlight. Resolved AFTER navigation, with a retry window —
   * pages fetch their data before rendering, so the target frequently doesn't exist yet at the
   * moment the route changes.
   */
  selector: string;
  /** Falls back to this when `selector` never resolves, so a slow or empty page still gets a
   *  readable step instead of a stuck tour. */
  fallbackSelector?: string;
  /** Tab to activate on arrival, matched by its visible name. */
  tab?: string;
  /** Where the card sits relative to the target when there's room. */
  placement?: "top" | "bottom" | "left" | "right";
}

/** What each destination is FOR, in the second person. Written to be useful to someone who has
 *  never seen the app, not to restate the page title. */
/**
 * `selector` points at THE FEATURE each page exists for — the entry form, the board, the export
 * tiles — not the page heading. Direct product feedback drove this: spotlighting the <h1> told
 * people where they were, never what to look at. `main h1` remains the universal fallback for
 * viewports/roles where the feature target is hidden (e.g. desktop tables below `sm`).
 */
const DESTINATION_COPY: Record<string, { title: string; body: string; selector?: string }> = {
  "/app/people/salary": {
    title: "Salary runs",
    body: "One month at a time: calculate, compare with last month, send, and somebody else approves. Until a payroll professional has checked the rules, every run is a trial. No money is moved and nothing is filed.",
    selector: "main h1"
  },
  "/app/people/salary/files": {
    title: "Salary files",
    body: "Files of approved months for a person to check and upload, and the accounting journal. TimeSphere sends none of them, and no official layout is included.",
    selector: "main h1"
  },
  "/app/people/salary/setup": {
    title: "Salary set-up",
    body: "The company's rules, the class of each pay line, work-site states and each person's facts. One person enters, another approves.",
    selector: "main h1"
  },
  "/app/people/salary/declarations": {
    title: "Tax declarations",
    body: "What people declare for income tax, beside their proofs. Accept, accept in part or refuse with a reason. No pay is shown here.",
    selector: "main h1"
  },
  "/app/my-tax": {
    title: "My tax",
    body: "Choose your regime, declare your claims and upload the proofs. Nothing here is advice.",
    selector: "main h1"
  },
  "/app/my-salary": {
    title: "My salary",
    body: "Your own approved salary, month by month, with how each amount was worked out. It is not a payslip.",
    selector: "main h1"
  },
  "/app": {
    title: "Your dashboard",
    body: "Everything waiting on you, in one place — hours still to log, approvals in your queue, and how the week is tracking. It changes shape by role, so you only ever see your own work.",
    selector: '[data-tour="dashboard-overview"]'
  },
  "/app/timesheet": {
    title: "Log your time",
    body: "Pick the project, module and activity, set the hours, and describe what you did. Overlaps and daily caps are checked as you type, so an entry is right before you submit it rather than after a manager sends it back.",
    selector: '[data-tour="timesheet-form"]'
  },
  "/app/tickets": {
    title: "Tickets",
    body: "Bugs, tasks and improvements as a list or a Kanban board. Drag to change status, open one for its full history, and link the branch or pull request where the work actually happened.",
    selector: '[data-tour="tickets-workspace"]'
  },
  "/app/history": {
    title: "Your history",
    body: "Every entry you've logged, filterable by date, project and status. Drafts and rejected entries can be deleted here; approved ones can't, because they're part of the billing record.",
    selector: 'main table'
  },
  "/app/approvals": {
    title: "Approvals",
    body: "Submissions from your reports, each with an SLA timer counting down. Approve or reject with a reason — rejections come back to the author with your note attached.",
    selector: 'main table'
  },
  "/app/team": {
    title: "Your team",
    body: "Who reports to you, their logged hours, and an org chart built from the same reporting lines the approvals queue uses.",
    selector: 'main table'
  },
  "/app/my-work": {
    title: "Your queue",
    body: "Everything assigned to you across every project, sorted by when it is actually needed. Anything waiting on somebody else is listed separately, so it never sits at the top pretending you could start it.",
    selector: "main h1"
  },
  "/app/timeline": {
    title: "The timeline",
    body: "Your plan as a Gantt chart — hierarchy, dependencies, milestones and the critical path. Drag a bar to move it. If a date contradicts a dependency it says so and leaves your date alone; nothing is ever rescheduled behind your back.",
    selector: "main h1"
  },
  "/app/portfolio": {
    title: "Portfolio",
    body: "Delivery health across projects: schedule against the planned end date, effort-weighted progress, budget versus burn, and a risk score. Every figure is derived from the plan and the hours you already approve.",
    selector: "main table"
  },
  "/app/workload": {
    title: "Workload",
    body: "Who is booked, how hard, week by week — against real capacity. Each cell shows the hours planned and the hours actually logged, so a forecast can be checked against what happened rather than against another forecast.",
    selector: "main table"
  },
  "/app/requests": {
    title: "Requests",
    body: "Intake forms and what people sent through them. Publish a form to a link anyone can use without an account; every submission becomes a ticket straight away and lands here for a second look.",
    selector: "main h1"
  },
  "/app/goals": {
    title: "Goals",
    body: "What the work is FOR, with the number computed rather than typed. Wire a goal to something this workspace already records — approved hours, billed spend, tickets closed, on-time delivery — and its progress reports itself. Where nothing comparable exists it says so instead of showing 0%.",
    selector: '[data-tour="goals-list"]'
  },
  "/app/inbox": {
    title: "Your inbox",
    body: "Notifications you can actually work: snooze one until it matters, mark it handled, and it leaves the bell too. The brief at the top counts what is waiting rather than guessing at it.",
    selector: '[data-tour="inbox-brief"]'
  },
  "/app/agents": {
    title: "AI teammates",
    body: "Named agents built from the AI this workspace already has. Each owns its capabilities — one capability, one owner — and shows what it may do, what it has done, and what it cost. None of them holds a seat, can sign in, or has a mailbox.",
    selector: '[data-tour="agent-roster"]'
  },
  "/app/studio": {
    title: "Workflows",
    body: "A trigger, then steps: an AI capability, a deterministic action, a point where a person is asked. Every flow states the authority it really has, and can be replayed against your own recent history before you switch it on.",
    selector: '[data-tour="flow-list"]'
  },
  "/app/ai": {
    title: "AI, end to end",
    body: "The map of the four AI screens and how they relate: what the AI may do, who does it, when it happens, and what you accept. Start here if you are deciding how much rope to give it.",
    selector: '[data-tour="ai-surfaces"]'
  },
  "/app/proposals": {
    title: "AI suggestions",
    body: "When the assistant proposes work, nothing is written. Every change lands here, you tick the ones you want and see exactly what each would alter. There is no apply-everything button, on purpose.",
    selector: "main h1"
  },
  "/app/dashboards": {
    title: "Dashboards",
    body: "Build your own view from a fixed set of tiles, so the same tile means the same thing everywhere. Share one and each person still sees only their own projects — and email it on a schedule to people with no account.",
    selector: "main h1"
  },
  "/app/reports": {
    title: "Reports",
    body: "Export hours by person, project or period as CSV or PDF — the artefact you hand to finance or a client.",
    selector: '[data-tour="reports-exports"]'
  },
  "/app/insights": {
    title: "Insights",
    body: "Velocity, cycle time, SLA compliance and workload, computed from the same rows the approvals ran against — so this and your invoice can't disagree.",
    selector: 'main .recharts-wrapper'
  },
  "/app/security-insights": {
    title: "Security insights",
    body: "Findings your CI posted in, rolled up by severity and repository. This product never runs a scanner itself; it turns what yours reports into tickets with owners.",
    selector: '[data-tour="security-overview"]'
  },
  "/app/learning": {
    title: "Learn",
    body: "Your courses, the ones you may join yourself, learning paths and your certificates.",
    selector: "main h1"
  },
  "/app/people/learning": {
    title: "Learning courses",
    body: "Write lessons and quizzes, put courses into paths, and see how people are getting on.",
    selector: "main h1"
  },
  "/app/benefits": {
    title: "My benefits",
    body: "The plans you have, what you and the company pay a month, whom they cover, and how to claim. When a window is open you choose here.",
    selector: "main h1"
  },
  "/app/people/benefits": {
    title: "Benefits",
    body: "Plans and their costs, yearly windows, the choices waiting for a decision and the monthly insurer file.",
    selector: "main h1"
  },
  "/app/users": {
    title: "Users",
    body: "Add people, set roles and reporting lines, and deactivate leavers. Role decides what each person can see — including which of these very pages they get.",
    selector: '[data-tour="invite-user"]'
  },
  "/app/projects": {
    title: "Projects",
    body: "Projects, their modules and submodules, plus the SLA windows and billing rates that everything downstream reads from.",
    selector: 'main table'
  },
  "/app/audit": {
    title: "Audit log",
    body: "Every administrative action, who took it and when. Append-only — the record an auditor asks for.",
    selector: 'main table'
  },
  "/app/ai-activity": {
    title: "AI activity log",
    body: "Every AI-touched ticket, what the model decided, and how confident it was. Rate a decision up or down and that feedback becomes training data for the quality loop.",
    selector: 'main table'
  },
  "/app/email-templates": {
    title: "Email templates",
    body: "The wording of every notification the system sends, editable without a deploy.",
    selector: '[data-tour="templates-list"]'
  },
  "/app/settings": {
    title: "Workspace settings",
    body: "The workspace-wide switches. A super admin sees all of them: reminders, AI and its budget, identity verification, integrations and billing. An HR Admin sees Attendance & Leave and People (HR).",
    selector: '[data-tour="settings-tabs"]'
  }
};

/** Steps that aren't a nav destination — the shell itself, which people otherwise never notice. */
function shellSteps(): TourStep[] {
  return [
    {
      id: "welcome",
      title: "Let's take two minutes",
      body: "A quick walk through the parts of the app you can use. You can leave at any point with Skip tour, and restart it later from your profile menu.",
      route: "/app",
      // The sidebar on desktop; on a phone it's hidden, so the header is the fallback.
      selector: '[data-tour="sidebar"]',
      fallbackSelector: "h1",
      placement: "right"
    },
    {
      id: "search",
      title: "Jump anywhere",
      body: "Search people, projects and actions from here — or press Ctrl/⌘ K from any page. It's usually faster than the menu.",
      route: "/app",
      selector: '[data-tour="command-search"]',
      fallbackSelector: "h1",
      placement: "bottom"
    },
    {
      id: "notifications",
      title: "What needs you",
      body: "Approvals, SLA breaches and mentions land here, and as email if you've opted in. Per-category preferences live in your profile.",
      route: "/app",
      selector: '[data-tour="notifications"]',
      fallbackSelector: "h1",
      placement: "bottom"
    }
  ];
}

const CLOSING_STEP: TourStep = {
  id: "finish",
  title: "That's the tour",
  body: "Your profile menu has it again whenever you want — plus your notification preferences and personal details.",
  route: "/app",
  selector: '[data-tour="user-menu"]',
  fallbackSelector: "h1",
  placement: "bottom"
};

/**
 * Builds the itinerary for one user.
 *
 * Each visible destination becomes a stop that navigates there and spotlights the page's own
 * heading — so the person sees the real screen with their real data, not a description of it.
 */
export function buildTourSteps(
  user?: { role: string; permissions: string[] },
  /** The server-computed `effective` planning flags. Omitting it hides every feature-gated
   *  destination — which is correct for a workspace that has none of them on, and wrong for one
   *  that does, so the caller passes what it already fetched for the sidebar. */
  features?: PlanningEffective
): TourStep[] {
  const destinations = nav
    .filter((item: NavItem) => isVisible(item, user, features))
    .map<TourStep>((item) => {
      const copy = DESTINATION_COPY[item.to];
      return {
        id: `nav:${item.to}`,
        title: copy?.title ?? item.label,
        body: copy?.body ?? `The ${item.label.toLowerCase()} area.`,
        route: item.to,
        // The page's FEATURE when one is mapped (see DESTINATION_COPY); the heading — the one
        // element every page reliably has — only as the fallback, because spotlighting the
        // title told people where they were, never what to look at.
        selector: copy?.selector ?? "main h1",
        fallbackSelector: "main h1",
        placement: "bottom"
      };
    });

  return [...shellSteps(), ...destinations, CLOSING_STEP];
}
