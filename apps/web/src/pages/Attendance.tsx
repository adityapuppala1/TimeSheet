/**
 * Attendance (V17 UI v2): the shell for My attendance, Team, Organisation and Leave.
 *
 * Routes: /app/attendance (mine), /team, /org, and /leave (+ /requests, /holidays) when leave is on.
 * The screens themselves live in components/attendance/*; this file only decides which one to show.
 *
 * VISIBILITY: Team shows only for the roles the server's teamScopeFor accepts, Organisation only for
 * admins; the server still decides per request (a manager sees direct reports, an admin everyone), so
 * a tab is a convenience, not the control. Locations arrive as coarse labels, never coordinates.
 *
 * MOTION: opacity/transform only, behind `motion-safe:`.
 */
import { CalendarCheck, Fingerprint, Home, Plane, Users2 } from "lucide-react";
import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router";
import { teamViewFromSearch } from "../lib/ai-summary";
import { PageHeader } from "../components/PageHeader";
import { MyAnalyticsSection } from "../components/attendance/AttendanceAnalytics";
import { TeamInsightsView } from "../components/attendance/insights/TeamInsightsView";
import { AdminCancelLeave } from "../components/attendance/AdminCancelLeave";
import { CompOffInbox } from "../components/attendance/CompOff";
import { OvertimeInbox, useOvertime } from "../components/attendance/Overtime";
import { LateMarksInbox, useLateMarksOn } from "../components/attendance/LateMarks";
import { RegularizationInbox, useRegularization } from "../components/attendance/Regularization";
import { ApprovedCorrections } from "../components/attendance/ApprovedCorrections";
import { ApprovalDelegations } from "../components/attendance/ApprovalDelegations";
import { ApprovalsInbox } from "../components/attendance/ApprovalsInbox";
import { ApplyLeave, HolidayCalendarView, LeaveNav, MyLeaveRequests } from "../components/attendance/LeaveScreens";
import { MyAttendanceView } from "../components/attendance/MyAttendanceView";
import { OrgAnalyticsView } from "../components/attendance/OrgView";
import { Segmented } from "../components/attendance/attendance-ui";
import { TeamAttendanceCalendar } from "../components/attendance/TeamAttendanceCalendar";
import { WhosInBoard } from "../components/attendance/TeamViews";
import { useLeaveEnabled } from "../components/attendance/use-leave";
import { ProbationAdminView } from "../components/attendance/Probation";
import { MyWfh, WfhInbox, WfhReportView, useProbationEnabled, useWfhEnabled } from "../components/attendance/WorkFromHome";
import { useMyToday } from "../components/PunchIn";
import { EmptyState } from "../components/ui/empty-state";
import { ORG_VIEW_ROLES, canManageProbation } from "../lib/attendance-analytics";
import { TEAM_VIEW_ROLES } from "../lib/attendance-team";
import { useMediaQuery } from "../lib/use-media-query";
import { useTeamFilters } from "../lib/team-filters";
import { cn } from "../lib/utils";
import { useAuthStore } from "../store/auth";

const LEAVE_HEADER = { title: "Leave", description: "Request time off, track your requests and see your holidays.", icon: Plane };
// Leave off but work from home on: the same route shows the work-from-home screen, so it is named and iconed for that.
const WFH_HEADER = { title: "Work from home", description: "Request days to work from home and track your quota.", icon: Home };
const ATTENDANCE_HEADER = { title: "Attendance", description: "Punch-ins, day status and timesheet activity.", icon: Fingerprint };

function headerFor(onLeave: boolean, leaveOn: boolean) {
  if (!onLeave) return ATTENDANCE_HEADER;
  return leaveOn ? LEAVE_HEADER : WFH_HEADER;
}

export function AttendancePage() {
  const role = useAuthStore((s) => s.user?.role ?? "");
  const { pathname } = useLocation();
  const leaveOn = useLeaveEnabled();
  const wfhOn = useWfhEnabled();
  const canSeeTeam = TEAM_VIEW_ROLES.has(role);
  const probationOn = useProbationEnabled();
  // HR roles reach Organisation only for the Probation view, so the tab shows once that is on.
  const authUser = useAuthStore((s) => s.user);
  const canSeeOrg = ORG_VIEW_ROLES.has(role) || (Boolean(authUser) && canManageProbation({ role, permissions: authUser?.permissions ?? [] }) && probationOn);
  const onTeam = pathname.startsWith("/app/attendance/team");
  const onOrg = pathname.startsWith("/app/attendance/org");
  const onLeave = pathname.startsWith("/app/attendance/leave");
  const tabs = [
    { to: "/app/attendance", label: "My attendance", end: true },
    ...(canSeeTeam ? [{ to: "/app/attendance/team", label: "Team", end: false }] : []),
    ...(canSeeOrg ? [{ to: "/app/attendance/org", label: "Organisation", end: false }] : []),
    // Work from home has its own screen, so the tab stays when only that is on.
    ...(leaveOn || wfhOn ? [{ to: leaveOn ? "/app/attendance/leave" : "/app/attendance/leave/wfh", label: leaveOn ? "Leave" : "Work from home", end: false }] : [])
  ];

  const header = headerFor(onLeave, leaveOn);

  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title={header.title} description={header.description} icon={header.icon} crumbLabel={onLeave && !leaveOn ? header.title : undefined} />
      {tabs.length > 1 && (
        <nav aria-label="Attendance views" className="flex gap-1 overflow-x-auto border-b border-border">
          {tabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.end}
              className={({ isActive }) =>
                cn(
                  "focus-ring -mb-px inline-flex min-h-[44px] shrink-0 items-center border-b-2 px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground",
                  isActive ? "border-primary text-foreground" : "border-transparent"
                )
              }
            >
              {tab.label}
            </NavLink>
          ))}
        </nav>
      )}

      {onTeam && canSeeTeam && <TeamPanel leaveOn={leaveOn} />}
      {onTeam && !canSeeTeam && <EmptyState icon={Users2} title="Team attendance is for managers" description="Ask an admin if you need to see your team's attendance." />}
      {onOrg && canSeeOrg && <OrgPanel />}
      {onOrg && !canSeeOrg && <EmptyState icon={Users2} title="Organisation analytics are for admins" description="Ask an admin if you need workspace-wide attendance figures." />}
      {onLeave && <LeavePanel leaveOn={leaveOn} wfhOn={wfhOn} />}
      {!onTeam && !onOrg && !onLeave && (
        <div className="grid min-w-0 gap-6">
          <MyAttendanceView />
          <MyAnalyticsSection />
        </div>
      )}
    </div>
  );
}

function LeavePanel({ leaveOn, wfhOn }: Readonly<{ leaveOn: boolean; wfhOn: boolean }>) {
  const { pathname } = useLocation();
  // Leave off but work from home on: the work-from-home screen stands alone, leave-only screens stay hidden.
  if (!leaveOn && wfhOn) return <MyWfh />;
  if (!leaveOn) {
    return <EmptyState icon={CalendarCheck} title="Leave is not switched on" description="Your workspace has not turned leave on. Ask an admin if you expected to see it." />;
  }
  return (
    <div className="grid min-w-0 gap-4">
      <LeaveNav />
      {pathname.startsWith("/app/attendance/leave/requests") && <MyLeaveRequests />}
      {pathname.startsWith("/app/attendance/leave/holidays") && <HolidayCalendarView />}
      {pathname.startsWith("/app/attendance/leave/wfh") && <MyWfh />}
      {!pathname.startsWith("/app/attendance/leave/requests") && !pathname.startsWith("/app/attendance/leave/holidays") && !pathname.startsWith("/app/attendance/leave/wfh") && <ApplyLeave />}
    </div>
  );
}

type OrgTab = "analytics" | "wfh" | "probation";

/** Organisation: analytics, plus the HR policy views when those are on. ?view=wfh|probation opens one directly. */
function defaultOrgTab(isAdmin: boolean): OrgTab {
  return isAdmin ? "analytics" : "probation";
}

function OrgPanel() {
  const wfhOn = useWfhEnabled();
  const probationOn = useProbationEnabled();
  const isAdmin = ORG_VIEW_ROLES.has(useAuthStore((s) => s.user?.role ?? ""));
  const { search } = useLocation();
  const viewParam = new URLSearchParams(search).get("view");
  const [tab, setTab] = useState<OrgTab>(viewParam === "wfh" || viewParam === "probation" ? viewParam : defaultOrgTab(isAdmin));
  const options = [
    ...(isAdmin ? [{ value: "analytics" as const, label: "Analytics" }] : []),
    ...(isAdmin && wfhOn ? [{ value: "wfh" as const, label: "Work from home" }] : []),
    ...(probationOn ? [{ value: "probation" as const, label: "Probation" }] : [])
  ];
  const active: OrgTab = options.some((o) => o.value === tab) ? tab : (options[0]?.value ?? "analytics");
  return (
    <div className="grid min-w-0 gap-4">
      {options.length > 1 && <Segmented label="Organisation view" value={active} onChange={setTab} options={options} className="w-full sm:w-fit" />}
      {isAdmin && active === "analytics" && <OrgAnalyticsView />}
      {active === "wfh" && <WfhReportView />}
      {active === "probation" && <ProbationAdminView />}
    </div>
  );
}

type TeamTab = "board" | "approvals" | "calendar" | "insights";

/** Wide screens: the board with Approvals as a 320px rail. Phones: a segmented control between panels. */
function TeamPanel({ leaveOn }: Readonly<{ leaveOn: boolean }>) {
  const wide = useMediaQuery("(min-width: 1024px)");
  // ?view=insights|approvals|calendar opens that view directly (the unexplained-days digest and the
  // weekly summary's actions link here). Followed on every navigation, not just the first render.
  // Keyed on the view value alone, so a filter change (also in the URL) never undoes a tab the person picked.
  const { search } = useLocation();
  const viewParam = new URLSearchParams(search).get("view");
  const [tab, setTab] = useState<TeamTab>(() => teamViewFromSearch(search, leaveOn));
  useEffect(() => {
    if (viewParam) setTab(teamViewFromSearch(`?view=${encodeURIComponent(viewParam)}`, leaveOn));
  }, [viewParam, leaveOn]);
  const today = useMyToday();
  const admin = useAuthStore((s) => s.user?.role === "SUPER_ADMIN" || s.user?.role === "ADMIN");
  const lateness = today.data?.latenessEnabled ? { enabled: true, expectedStartMinute: today.data.expectedStartMinute ?? 570 } : null;
  // 7.0.0: attendance corrections are decided here too, and need attendance, not leave.
  const regOn = Boolean(useRegularization());
  const otClaims = Boolean(useOvertime()?.requireApproval);
  // 7.x late marks: proposals from repeated late punch-ins (a super admin decides; others read).
  const lateMarksOn = useLateMarksOn();
  const wfhOn = useWfhEnabled();
  const rail = leaveOn || regOn || otClaims || lateMarksOn || wfhOn;
  // Department / manager / location filters, sort and group live in the URL and follow every tab.
  const filters = useTeamFilters();

  // The Approvals panel only exists as a tab on a phone; widening the window puts it back in the rail.
  useEffect(() => {
    if (wide && tab === "approvals") setTab("board");
  }, [wide, tab]);

  const options = [
    { value: "board" as const, label: "Who's in" },
    ...(rail && !wide ? [{ value: "approvals" as const, label: "Approvals" }] : []),
    ...(leaveOn ? [{ value: "calendar" as const, label: wide ? "Team calendar" : "Calendar" }] : []),
    { value: "insights" as const, label: "Insights" }
  ];

  return (
    <div className="grid min-w-0 gap-4">
      <Segmented label="Team view" value={tab} onChange={setTab} options={options} className="w-full sm:w-fit" />
      {tab === "board" && (
        <div className={cn("grid min-w-0 gap-4", rail && "lg:grid-cols-[minmax(0,1fr)_320px]")}>
          <WhosInBoard leaveOn={leaveOn} lateness={lateness} filters={filters} />
          {rail && wide && (
            <div className="grid min-w-0 content-start gap-4">
              {leaveOn && <ApprovalsInbox />}
              {leaveOn && <CompOffInbox />}
              <WfhInbox />
              <RegularizationInbox />
              <ApprovedCorrections />
              <OvertimeInbox />
              <LateMarksInbox />
              {leaveOn && <ApprovalDelegations />}
            </div>
          )}
        </div>
      )}
      {tab === "approvals" && leaveOn && <ApprovalsInbox />}
      {tab === "approvals" && leaveOn && <CompOffInbox />}
      {tab === "approvals" && <WfhInbox />}
      {tab === "approvals" && <RegularizationInbox />}
      {tab === "approvals" && <ApprovedCorrections />}
      {tab === "approvals" && <OvertimeInbox />}
      {tab === "approvals" && <LateMarksInbox />}
      {tab === "approvals" && leaveOn && <ApprovalDelegations />}
      {tab === "calendar" && leaveOn && <TeamAttendanceCalendar lateness={lateness} filters={filters} />}
      {tab === "calendar" && leaveOn && admin && <AdminCancelLeave />}
      {tab === "insights" && <TeamInsightsView filters={filters} />}
    </div>
  );
}
