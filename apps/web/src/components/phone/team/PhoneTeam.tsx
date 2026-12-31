/**
 * My team on a phone: who is in, away or late now, what waits, and the people as rows that open one person. The manager's
 * other cards of the page stand under them.
 */
import { CheckCheck, Clock, Network } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { permissions } from "@timesheet/shared";
import { TEAM_VIEW_ROLES } from "../../../lib/attendance-team";
import { clockText } from "../../../lib/attendance-status";
import { formatHours, formatNumber } from "../../../lib/format";
import { moduleAllowed } from "../../../lib/module-access";
import { attendanceTeamApi, type TeamDayRow } from "../../../services/attendance-api";
import type { TeamReport } from "../../../services/api";
import { useAuthStore } from "../../../store/auth";
import { teamLeftOut } from "../../../utils/inactive-people";
import { PersonAvatar } from "../../attendance/attendance-ui";
import { useMyToday } from "../../PunchIn";
import { useApprovalSources } from "../../useApprovalSources";
import { EmptyState } from "../../ui/empty-state";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { Figures, Note, PhoneHero, PhoneItem, PhoneList, PhoneSection, Pill } from "../kit";
import { PersonSheet } from "./PersonSheet";
import "./team.css";

export interface TeamSummary {
  submitted: number;
  breached: number;
  approvedThisWeek: number;
  openEscalations: number;
  notEmployees?: number;
}

interface Props {
  title: string;
  canApprove: boolean;
  showReports: boolean;
  reports: TeamReport[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  summary: TeamSummary | undefined;
  onHours: (person: TeamReport) => void;
  onViewInOrgChart: (id: string) => void;
  /** The page's own cards, drawn above the people. */
  first: ReactNode;
  /** And under them. */
  rest: ReactNode;
  orgChart: ReactNode;
  /** True once something on the page asked for the org chart. */
  chartAsked: boolean;
}

const roleName = (role: string) => role.replaceAll("_", " ").toLowerCase();

function line(row: TeamDayRow | undefined, person: TeamReport): string {
  if (!row) return roleName(person.role);
  if (row.punch) {
    const out = row.punch.punchOutAt ? `, out ${clockText(row.punch.punchOutAt)}` : "";
    return `In at ${clockText(row.punch.punchInAt)}${out}`;
  }
  if (row.status === "LEAVE") return row.leave ? `On leave (${row.leave.type})` : "On leave";
  if (row.status === "HOLIDAY") return row.holidayName ?? "Holiday";
  if (row.status === "WEEKEND") return "Weekend";
  return "No punch yet";
}

export function groupOf(row: TeamDayRow | undefined): "late" | "working" | "done" | "away" | "rest" {
  if (!row) return "rest";
  if (row.late) return "late";
  if (row.punch?.punchOutAt) return "done";
  if (row.status === "PRESENT") return "working";
  return row.status === "LEAVE" ? "away" : "rest";
}

const GROUPS = [
  { key: "late", title: "Late" },
  { key: "working", title: "Working" },
  { key: "done", title: "Done for today" },
  { key: "away", title: "On leave" },
  { key: "rest", title: "Others" }
] as const;

export function PhoneTeam(p: Readonly<Props>) {
  const user = useAuthStore((s) => s.user);
  const myToday = useMyToday();
  // As on Home: with attendance off or not in the plan the team's day is refused, which is no error to show.
  const attendance = Boolean(myToday.data?.enabled) && moduleAllowed(user, "attendance.team") && TEAM_VIEW_ROLES.has(user?.role ?? "") && p.showReports;
  // Named, because an administrator would otherwise get the whole company's day beside their own reports.
  const asked = { managerId: user?.id, pageSize: 100 };
  const team = useQuery({ queryKey: ["attendance", "team", asked], queryFn: () => attendanceTeamApi.teamDay(asked), enabled: attendance, staleTime: 60_000, retry: false });
  const [open, setOpen] = useState<TeamReport | null>(null);
  const [chart, setChart] = useState(false);
  const today = new Map((team.data?.rows ?? []).map((r) => [r.user.id, r]));
  const s = team.data?.summary;
  const people = `${p.reports.length} ${p.reports.length === 1 ? "person" : "people"}`;

  return (
    <div className="tm-page">
      <PhoneHero title={p.title} text={p.showReports && !p.loading ? people : "Reporting lines"} />
      {s && team.data && (
        <Figures
          of={[
            { value: formatNumber(s.PRESENT), label: "punched in", to: "/app/attendance/team" },
            { value: formatNumber(s.LEAVE), label: "on leave" },
            { value: formatNumber(s.PENDING), label: "not in yet" },
            ...(team.data.late == null ? [] : [{ value: formatNumber(team.data.late), label: "late" }])
          ]}
        />
      )}
      {team.isError && <Note tone="bad" action={<button type="button" className="focus-ring" onClick={() => team.refetch()}>Retry</button>}>Today's attendance could not be loaded.</Note>}
      {p.canApprove && moduleAllowed(user, "timesheets.approvals") && <Waiting />}
      {p.first}
      {p.showReports && <People {...p} today={today} onOpen={setOpen} />}
      {attendance && (
        <PhoneList>
          <PhoneItem icon={Clock} title="Attendance of the team" text="Who is in, leave calendar and figures" to="/app/attendance/team" />
        </PhoneList>
      )}
      {p.canApprove && <ApprovalFigures summary={p.summary} />}
      {p.rest}
      {chart || p.chartAsked ? (
        p.orgChart
      ) : (
        <PhoneList>
          <PhoneItem icon={Network} title="Org chart" text="Who reports to whom" onClick={() => setChart(true)} />
        </PhoneList>
      )}
      <PersonSheet
        person={open}
        today={open ? today.get(open.id) : undefined}
        attendance={attendance}
        onClose={() => setOpen(null)}
        onHours={p.onHours}
        onViewInOrgChart={(id) => {
          setChart(true);
          p.onViewInOrgChart(id);
        }}
      />
    </div>
  );
}

const NOTHING = () => {};
const NO_ACTIONS = () => ({ approve: NOTHING, reject: NOTHING });
const NO_TIMESHEETS = { requestApprove: NOTHING, requestReject: NOTHING };

/** The same total My approvals shows; not shown while any part of it is loading or failed. */
function Waiting() {
  const user = useAuthStore((s) => s.user);
  const { sources } = useApprovalSources(NO_ACTIONS, NO_TIMESHEETS);
  if (!user?.permissions.includes(permissions.TIMESHEETS_APPROVE) || sources.some((x) => x.loading || x.error)) return null;
  const n = sources.reduce((sum, x) => sum + x.total, 0);
  if (n === 0) return null;
  return (
    <Note icon={CheckCheck} action={<Link to="/app/my-approvals" className="focus-ring">Decide</Link>}>
      {n === 1 ? "1 request waits for you" : `${n} requests wait for you`}
    </Note>
  );
}

function ApprovalFigures({ summary }: Readonly<{ summary: TeamSummary | undefined }>) {
  return (
    <PhoneSection title="Timesheet approvals">
      <Figures
        of={[
          { value: formatNumber(summary?.submitted), label: "awaiting now", to: "/app/approvals" },
          { value: formatNumber(summary?.breached), label: "SLA breaches today" },
          { value: summary ? formatHours(summary.approvedThisWeek) : "-", label: "approved this week" },
          { value: formatNumber(summary?.openEscalations), label: "escalated to you" }
        ]}
      />
    </PhoneSection>
  );
}

function People({ reports, loading, failed, onRetry, summary, today, onOpen }: Readonly<Props & { today: Map<string, TeamDayRow>; onOpen: (p: TeamReport) => void }>) {
  if (loading) return <div className="grid gap-2" aria-busy="true" aria-label="Loading your team"><Skeleton className="h-16" /><Skeleton className="h-16" /></div>;
  if (failed) return <EmptyState title="Your team could not be loaded" action={<Button variant="outline" onClick={onRetry}>Retry</Button>} />;
  if (reports.length === 0) return <EmptyState title="No direct reports yet" description="An admin sets who reports to you under Users, then Edit, then Reports to." />;
  const left = teamLeftOut(summary?.notEmployees);
  return (
    <>
      {GROUPS.map(({ key, title }) => {
        const of = reports.filter((r) => groupOf(today.get(r.id)) === key);
        if (of.length === 0) return null;
        return (
          <PhoneSection key={key} title={today.size === 0 ? "People" : title}>
            <PhoneList>
              {of.map((person) => (
                <PhoneItem
                  key={person.id}
                  mark={<PersonAvatar name={person.name} avatarUrl={person.avatarUrl} className="h-10 w-10" />}
                  title={person.name}
                  text={line(today.get(person.id), person)}
                  end={person.stats?.pending ? <Pill tone="warn">{person.stats.pending} pending</Pill> : undefined}
                  onClick={() => onOpen(person)}
                />
              ))}
            </PhoneList>
          </PhoneSection>
        );
      })}
      {left && <p className="text-sm text-muted-foreground">{left}</p>}
    </>
  );
}
