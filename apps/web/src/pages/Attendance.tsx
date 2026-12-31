/**
 * Attendance (V17 UI v2): the shell for My attendance, Team, Organisation and Leave.
 *
 * Routes: /app/attendance (mine), /team, /org, and /leave (+ /requests, /holidays) when leave is on.
 * Probation is a People page (/app/people/probation); /org?view=probation redirects there.
 * The screens themselves live in components/attendance/*; this file only decides which one to show.
 *
 * VISIBILITY: Team shows only for the roles the server's teamScopeFor accepts, Organisation only for
 * admins; the server still decides per request (a manager sees direct reports, an admin everyone), so
 * a tab is a convenience, not the control. Locations arrive as coarse labels, never coordinates.
 *
 * MOTION: opacity/transform only, behind `motion-safe:`.
 */
import { CalendarCheck, CalendarDays, ChartNoAxesColumn, Fingerprint, Home, Plane, Users2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Navigate, NavLink, useLocation, useNavigate } from "react-router";
import { teamViewFromSearch } from "../lib/ai-summary";
import { runInBackground } from "../lib/run-in-background";
import { PageHeader } from "../components/PageHeader";
import { MyAnalyticsSection } from "../components/attendance/AttendanceAnalytics";
import { TeamInsightsView } from "../components/attendance/insights/TeamInsightsView";
import { AdminCancelLeave } from "../components/attendance/AdminCancelLeave";
import { CompOffInbox } from "../components/attendance/CompOff";
import { OvertimeInbox, useOvertimeToDecide } from "../components/attendance/Overtime";
import { LateMarksInbox, useLateMarksOn } from "../components/attendance/LateMarks";
import { RegularizationInbox, useCorrectionsToDecide } from "../components/attendance/Regularization";
import { ApprovedCorrections } from "../components/attendance/ApprovedCorrections";
import { ApprovalDelegations } from "../components/attendance/ApprovalDelegations";
import { ApprovalsInbox } from "../components/attendance/ApprovalsInbox";
import { ApplyLeave, HolidayCalendarView, LeaveNav, MyLeaveRequests } from "../components/attendance/LeaveScreens";
import { MyAttendanceView } from "../components/attendance/MyAttendanceView";
import { OrgAnalyticsView } from "../components/attendance/OrgView";
import { Segmented } from "../components/attendance/attendance-ui";
import { TeamAttendanceCalendar } from "../components/attendance/TeamAttendanceCalendar";
import { WhosInBoard } from "../components/attendance/TeamViews";
import { useLeaveBalances, useLeaveEnabled } from "../components/attendance/use-leave";
import { MyWfh, NotAnEmployeeNotice, WfhInbox, WfhReportView, useIsEmployee, useProbationEnabled, useWfhEnabled } from "../components/attendance/WorkFromHome";
import { useMyToday } from "../components/PunchIn";
import { EmptyState } from "../components/ui/empty-state";
import { ORG_VIEW_ROLES, canManageProbation } from "../lib/attendance-analytics";
import { TEAM_VIEW_ROLES } from "../lib/attendance-team";
import { useMediaQuery } from "../lib/use-media-query";
import { ROSTER_HEADERS, RosterTab, rosterView } from "../components/attendance/roster/RosterTab";
import { rosterShown, useRosterStatus } from "../lib/roster-api";
import { useTeamFilters } from "../lib/team-filters";
import { cn } from "../lib/utils";
import { useAuthStore } from "../store/auth";
import { IfModule } from "../components/access/IfModule";
import { pageAllowed, useModuleAllowed } from "../lib/module-access";
import { usePhoneFrame } from "../lib/phone-look";
import { PhoneHead, PhoneItem, PhoneList } from "../components/phone/kit";
import { PhoneTabs } from "../components/phone/time/PhoneTabs";
import { LeaveHome } from "../components/phone/time/LeaveHome";

const LEAVE_HEADER = { title: "Leave", description: "Request time off, track your requests and see your holidays.", icon: Plane };
// Leave off but work from home on: the same route shows the work-from-home screen, so it is named and iconed for that.
const WFH_HEADER = { title: "Work from home", description: "Request days to work from home and track your quota.", icon: Home };
const ATTENDANCE_HEADER = { title: "Attendance", description: "Punch-ins, day status and timesheet activity.", icon: Fingerprint };

function headerFor(onLeave: boolean, leaveOn: boolean) {
  if (!onLeave) return ATTENDANCE_HEADER;
  return leaveOn ? LEAVE_HEADER : WFH_HEADER;
}

/** NavLink ignores the query, so the two tabs on /app/attendance are told apart here. */
function isCurrent(to: string, pathname: string, onRoster: boolean): boolean {
  if (to.includes("?tab=roster")) return onRoster;
  if (to === "/app/attendance") return pathname === to && !onRoster;
  return pathname.startsWith(to);
}

function tabsFor({ canSeeTeam, canSeeOrg, leaveOn, wfhOn, rosterOn }: Readonly<Record<"canSeeTeam" | "canSeeOrg" | "leaveOn" | "wfhOn" | "rosterOn", boolean>>) {
  return [
    { to: "/app/attendance", label: "My attendance", end: true },
    ...(canSeeTeam ? [{ to: "/app/attendance/team", label: "Team", end: false }] : []),
    ...(canSeeOrg ? [{ to: "/app/attendance/org", label: "Organisation", end: false }] : []),
    // Work from home has its own screen, so the tab stays when only that is on.
    ...(leaveOn || wfhOn ? [{ to: leaveOn ? "/app/attendance/leave" : "/app/attendance/leave/wfh", label: leaveOn ? "Leave" : "Work from home", end: false }] : []),
    ...(rosterOn ? [{ to: "/app/attendance?tab=roster", label: "Roster", end: true }] : [])
  ];
}

function DeskTabs({ tabs, current }: Readonly<{ tabs: { to: string; label: string; end: boolean }[]; current: (to: string) => boolean }>) {
  return (
    <nav aria-label="Attendance views" className="flex gap-1 overflow-x-auto border-b border-border">
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.end}
          aria-current={current(tab.to) ? "page" : undefined}
          className={cn(
            "focus-ring -mb-px inline-flex min-h-[44px] shrink-0 items-center border-b-2 px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground",
            current(tab.to) ? "border-primary text-foreground" : "border-transparent"
          )}
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}

export function AttendancePage() {
  const role = useAuthStore((s) => s.user?.role ?? "");
  const { pathname, search } = useLocation();
  const leaveOn = useLeaveEnabled();
  const roster = useRosterStatus();
  const wfhOn = useWfhEnabled();
  const phone = usePhoneFrame();
  const canSeeTeam = TEAM_VIEW_ROLES.has(role);
  const probationOn = useProbationEnabled();
  const authUser = useAuthStore((s) => s.user);
  const canSeeOrg = ORG_VIEW_ROLES.has(role);
  const onTeam = pathname.startsWith("/app/attendance/team");
  const onOrg = pathname.startsWith("/app/attendance/org");
  const onLeave = pathname.startsWith("/app/attendance/leave");
  // The roster is a tab of the first page, shown only once the server says there is something to see.
  const rosterOn = rosterShown(roster);
  const onRoster = !onTeam && !onOrg && !onLeave && rosterOn && new URLSearchParams(search).get("tab") === "roster";
  const tabs = tabsFor({ canSeeTeam, canSeeOrg, leaveOn, wfhOn, rosterOn }).filter((tab) => pageAllowed(authUser, tab.to));

  // Probation is a People page now. Old links, and HR people who opened Organisation only for it, go there.
  const probationView = new URLSearchParams(search).get("view") === "probation";
  const hrOnlyOrg = !canSeeOrg && probationOn && canManageProbation({ role, permissions: authUser?.permissions ?? [] });
  if (onOrg && (probationView || hrOnlyOrg)) return <Navigate to="/app/people/probation" replace />;

  const header = onRoster
    ? { ...ROSTER_HEADERS[rosterView(new URLSearchParams(search), Boolean(roster?.plans))], icon: CalendarDays }
    : headerFor(onLeave, leaveOn);

  const myView = !onTeam && !onOrg && !onLeave && !onRoster;
  // On a phone My attendance and the leave screens bring their own head; the views stand under it.
  const ownHead = myView || onLeave;
  const phoneTabs = phone ? <PhoneTabs label="Attendance views" tabs={tabs.map((tab) => ({ to: tab.to, label: tab.label, current: isCurrent(tab.to, pathname, onRoster) }))} /> : null;

  return (
    <div className={phone ? "pt-page" : "grid min-w-0 gap-5"}>
      {!phone && <PageHeader title={header.title} description={header.description} icon={header.icon} crumbLabel={onLeave && !leaveOn ? header.title : undefined} />}
      {phone && !ownHead && (
        <>
          <PhoneHead title={header.title} text={header.description} />
          <div className="mb-4">{phoneTabs}</div>
        </>
      )}
      {!phone && tabs.length > 1 && <DeskTabs tabs={tabs} current={(to) => isCurrent(to, pathname, onRoster)} />}

      {onTeam && canSeeTeam && <TeamPanel leaveOn={leaveOn} />}
      {onTeam && !canSeeTeam && <EmptyState icon={Users2} title="Team attendance is for managers" description="Ask an admin if you need to see your team's attendance." />}
      {onOrg && canSeeOrg && <OrgPanel />}
      {onOrg && !canSeeOrg && <EmptyState icon={Users2} title="Organisation analytics are for admins" description="Ask an admin if you need workspace-wide attendance figures." />}
      {onLeave && <LeavePanel leaveOn={leaveOn} wfhOn={wfhOn} phoneTabs={phoneTabs} />}
      {onRoster && <RosterTab />}
      {myView && <MyPanel phoneTabs={phoneTabs} />}
    </div>
  );
}

const focusHere = (el: HTMLElement | null) => el?.focus({ preventScroll: true });

function MyPanel({ phoneTabs }: Readonly<{ phoneTabs: ReactNode }>) {
  const phone = usePhoneFrame();
  const [figures, setFigures] = useState(false);
  if (!useIsEmployee()) {
    return phone ? (
      <>
        <PhoneHead title="Attendance" />
        {phoneTabs}
        <NotAnEmployeeNotice />
      </>
    ) : (
      <NotAnEmployeeNotice />
    );
  }
  return (
    <div className="grid min-w-0 gap-6">
      <MyAttendanceView phoneTabs={phoneTabs} />
      {!phone && <MyAnalyticsSection />}
      {phone && !figures && (
        <PhoneList>
          <PhoneItem icon={ChartNoAxesColumn} title="Figures and suggestions" text="Punch-in times, presence and hours for 7 to 90 days" onClick={() => setFigures(true)} />
        </PhoneList>
      )}
      {phone && figures && (
        // The row that opened them is gone, so the focus goes to what took its place.
        <div ref={focusHere} tabIndex={-1} className="min-w-0 outline-none">
          <MyAnalyticsSection />
        </div>
      )}
    </div>
  );
}

/** The head of each leave screen on a phone. */
function leaveTitle(pathname: string, onForm: boolean, year: number | undefined): { title: string; text?: string } {
  if (pathname.startsWith("/app/attendance/leave/requests")) return { title: "My requests" };
  if (pathname.startsWith("/app/attendance/leave/holidays")) return { title: "Holidays" };
  if (pathname.startsWith("/app/attendance/leave/wfh")) return { title: "Work from home", text: WFH_HEADER.description };
  if (onForm) return { title: "Request leave" };
  return { title: "Leave", text: year ? `Leave year ${year}` : undefined };
}

function LeavePanel({ leaveOn, wfhOn, phoneTabs }: Readonly<{ leaveOn: boolean; wfhOn: boolean; phoneTabs: ReactNode }>) {
  const { pathname, search } = useLocation();
  const phone = usePhoneFrame();
  const employee = useIsEmployee();
  const balances = useLeaveBalances(phone && leaveOn && employee);
  const requests = pathname.startsWith("/app/attendance/leave/requests");
  const holidays = pathname.startsWith("/app/attendance/leave/holidays");
  const wfh = pathname.startsWith("/app/attendance/leave/wfh");
  const apply = !requests && !holidays && !wfh;
  const asked = new URLSearchParams(search);
  // A form that was open on a wide screen stays when the screen is turned, so nothing typed is lost.
  const wasWide = useRef(!phone);
  const navigate = useNavigate();
  if (!phone) wasWide.current = true;
  else if (!apply) wasWide.current = false;
  // After sending: the Leave home, with nothing left of the form.
  const closeForm = () => {
    wasWide.current = false;
    runInBackground(Promise.resolve(navigate("/app/attendance/leave")));
  };
  const onForm = apply && (asked.has("new") || asked.has("start") || wasWide.current);
  const withHead = (title: string, body: ReactNode, text?: string) =>
    phone ? (
      <>
        <PhoneHead title={title} text={text} />
        {phoneTabs}
        <div className="mt-3">{body}</div>
      </>
    ) : (
      body
    );
  if (!employee && (leaveOn || wfhOn)) return withHead("Leave", <NotAnEmployeeNotice />);
  // Leave off but work from home on: the work-from-home screen stands alone, leave-only screens stay hidden.
  if (!leaveOn && wfhOn) return withHead("Work from home", <MyWfh />, WFH_HEADER.description);
  if (!leaveOn) {
    return withHead("Leave", <EmptyState icon={CalendarCheck} title="Leave is not switched on" description="Your workspace has not turned leave on. Ask an admin if you expected to see it." />);
  }
  const head = leaveTitle(pathname, onForm, balances.data?.leaveYear);
  return (
    <div className={phone ? "pt-page" : "grid min-w-0 gap-4"}>
      {!phone && <LeaveNav />}
      {phone && (
        <>
          <PhoneHead title={head.title} text={head.text} />
          {apply && !onForm && <div className="mb-3">{phoneTabs}</div>}
        </>
      )}
      {requests && <MyLeaveRequests />}
      {holidays && <HolidayCalendarView />}
      {wfh && <MyWfh />}
      {apply && (phone && !onForm ? <LeaveHome /> : <ApplyLeave onClose={closeForm} />)}
    </div>
  );
}

type OrgTab = "analytics" | "wfh";

/** Organisation (admins): analytics, plus the work-from-home report when that is on. ?view=wfh opens it directly. */
function OrgPanel() {
  const wfhOn = useWfhEnabled();
  const { search } = useLocation();
  const viewParam = new URLSearchParams(search).get("view");
  const [tab, setTab] = useState<OrgTab>(viewParam === "wfh" ? "wfh" : "analytics");
  const options = [
    { value: "analytics" as const, label: "Analytics" },
    ...(wfhOn ? [{ value: "wfh" as const, label: "Work from home" }] : [])
  ];
  const active: OrgTab = options.some((o) => o.value === tab) ? tab : "analytics";
  return (
    <div className="grid min-w-0 gap-4">
      {options.length > 1 && <Segmented label="Organisation view" value={active} onChange={setTab} options={options} className="w-full sm:w-fit" />}
      {active === "analytics" && <OrgAnalyticsView />}
      {active === "wfh" && <WfhReportView />}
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
  const regOn = useCorrectionsToDecide();
  const otClaims = useOvertimeToDecide();
  // 7.x late marks: proposals from repeated late punch-ins (a super admin decides; others read).
  const lateMarksOn = useLateMarksOn();
  const wfhOn = useWfhEnabled();
  const whoIsOff = useModuleAllowed("leave.who_is_off");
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
    ...(leaveOn && whoIsOff ? [{ value: "calendar" as const, label: wide ? "Team calendar" : "Calendar" }] : []),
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
              <IfModule module="leave.approvals">{leaveOn && <ApprovalsInbox />}</IfModule>
              <IfModule module="leave.comp_off">{leaveOn && <CompOffInbox />}</IfModule>
              <IfModule module="leave.wfh"><WfhInbox /></IfModule>
              <IfModule module="attendance.team"><RegularizationInbox /></IfModule>
              <IfModule module="attendance.team"><ApprovedCorrections /></IfModule>
              <IfModule module="attendance.overtime"><OvertimeInbox /></IfModule>
              <IfModule module="attendance.late_marks"><LateMarksInbox /></IfModule>
              <IfModule module="leave.delegation">{leaveOn && <ApprovalDelegations />}</IfModule>
            </div>
          )}
        </div>
      )}
      <IfModule module="leave.approvals">{tab === "approvals" && leaveOn && <ApprovalsInbox />}</IfModule>
      <IfModule module="leave.comp_off">{tab === "approvals" && leaveOn && <CompOffInbox />}</IfModule>
      {tab === "approvals" && <IfModule module="leave.wfh"><WfhInbox /></IfModule>}
      {tab === "approvals" && <IfModule module="attendance.team"><RegularizationInbox /></IfModule>}
      {tab === "approvals" && <IfModule module="attendance.team"><ApprovedCorrections /></IfModule>}
      {tab === "approvals" && <IfModule module="attendance.overtime"><OvertimeInbox /></IfModule>}
      {tab === "approvals" && <IfModule module="attendance.late_marks"><LateMarksInbox /></IfModule>}
      {tab === "approvals" && leaveOn && <ApprovalDelegations />}
      {tab === "calendar" && leaveOn && <TeamAttendanceCalendar lateness={lateness} filters={filters} />}
      {tab === "calendar" && leaveOn && admin && <AdminCancelLeave />}
      {tab === "insights" && <TeamInsightsView filters={filters} />}
    </div>
  );
}
