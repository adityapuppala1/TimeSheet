/** One person of the team: the week's punched hours, leave to come, the approval figures and the ways to the record. */
import { BarChart3, CalendarDays, Clock, Mail, Network, Plane } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { addDayKeys } from "../../../lib/attendance-calendar";
import { punchHours } from "../../../lib/attendance-rollup";
import { clockText } from "../../../lib/attendance-status";
import { formatHours } from "../../../lib/format";
import { moduleAllowed } from "../../../lib/module-access";
import { MY_TODAY_QUERY_KEY, attendanceApi, type TeamDayRow } from "../../../services/attendance-api";
import { leaveApi, LEAVE_STATUS_KEY } from "../../../services/leave-api";
import type { TeamReport } from "../../../services/api";
import { useAuthStore } from "../../../store/auth";
import { PersonAvatar, todayKey } from "../../attendance/attendance-ui";
import { PersonDialog } from "../../attendance/PersonDialog";
import { ReportPayLink } from "../../pay/PersonPayLink";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Skeleton } from "../../ui/skeleton";
import { Figures, PhoneItem, PhoneList, PhoneSection, Pill } from "../kit";

interface Props {
  person: TeamReport | null;
  today: TeamDayRow | undefined;
  attendance: boolean;
  onClose: () => void;
  onHours: (person: TeamReport) => void;
  onViewInOrgChart: (id: string) => void;
}

const day = (key: string, options: Intl.DateTimeFormatOptions) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });

function StatePill({ row }: Readonly<{ row: TeamDayRow }>) {
  if (row.punch && !row.punch.punchOutAt) return <Pill tone="good">Working since {clockText(row.punch.punchInAt)}</Pill>;
  if (row.punch) return <Pill>Finished at {clockText(row.punch.punchOutAt!)}</Pill>;
  if (row.status === "LEAVE") return <Pill tone="info">On leave</Pill>;
  if (row.status === "HOLIDAY") return <Pill>{row.holidayName ?? "Holiday"}</Pill>;
  if (row.status === "WEEKEND") return <Pill>Weekend</Pill>;
  return <Pill>Not in yet</Pill>;
}

export function PersonSheet(p: Readonly<Props>) {
  const [record, setRecord] = useState<TeamDayRow | null>(null);
  const user = useAuthStore((s) => s.user);
  const lateOn = useQuery({ queryKey: MY_TODAY_QUERY_KEY, queryFn: attendanceApi.myToday, enabled: Boolean(record), retry: false });
  const lateness = lateOn.data?.latenessEnabled ? { enabled: true, expectedStartMinute: lateOn.data.expectedStartMinute ?? 570 } : null;
  const then = (act: () => void) => () => {
    p.onClose();
    act();
  };
  const person = p.person;
  return (
    <>
      <Sheet open={Boolean(person)} onOpenChange={(o) => !o && p.onClose()}>
        <SheetContent side="bottom" className="tm-sheet">
          {person && (
            <>
              <SheetHeader>
                <div className="flex min-w-0 items-center gap-3 pr-10">
                  <PersonAvatar name={person.name} avatarUrl={person.avatarUrl} className="h-14 w-14" />
                  <div className="min-w-0 text-left">
                    <SheetTitle className="break-words">{person.name}</SheetTitle>
                    <SheetDescription className="capitalize">{person.role.replaceAll("_", " ").toLowerCase()}</SheetDescription>
                    {p.today && <StatePill row={p.today} />}
                  </div>
                </div>
              </SheetHeader>
              {person.bio && <p className="text-sm text-muted-foreground">{person.bio}</p>}
              {p.attendance && <Week id={person.id} />}
              <Totals person={person} />
              <PhoneList>
                {p.today && <PhoneItem icon={Clock} title="Attendance, last 7 days" text="Punches, location and activity" onClick={then(() => setRecord(p.today!))} />}
                {moduleAllowed(user, "leave.who_is_off") && <Leave id={person.id} />}
                <PhoneItem icon={BarChart3} title="Hours logged" text="This month and the last 12" onClick={then(() => p.onHours(person))} />
                <PhoneItem icon={Network} title="Show in the org chart" onClick={then(() => p.onViewInOrgChart(person.id))} />
                <li>
                  <a href={`mailto:${person.email}`} className="phone-item focus-ring">
                    <span className="phone-tile"><Mail aria-hidden="true" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="phone-item-title">Email</span>
                      <span className="phone-item-text">{person.email}</span>
                    </span>
                  </a>
                </li>
              </PhoneList>
              <ReportPayLink userId={person.id} name={person.name} />
            </>
          )}
        </SheetContent>
      </Sheet>
      <PersonDialog row={record} date={todayKey()} lateness={lateness} statusKey={record?.status ?? null} onClose={() => setRecord(null)} />
    </>
  );
}

/** Hours between punch in and punch out, Monday to today. Left out when the person is not in the viewer's day grid. */
function Week({ id }: Readonly<{ id: string }>) {
  const today = todayKey();
  const back = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  const from = addDayKeys(today, -back);
  const grid = useQuery({ queryKey: ["attendance", "day-grid", "punches", from, today], queryFn: () => attendanceApi.dayGrid(from, today, true), retry: false });
  if (grid.isLoading) return <Skeleton className="h-32 w-full" />;
  const person = grid.data?.enabled ? grid.data.people.find((x) => x.userId === id) : undefined;
  if (!person) return null;
  const days = Array.from({ length: back + 1 }, (_, i) => addDayKeys(from, i)).map((d) => ({ key: d, hours: punchHours(person.days[d]?.punchInAt, person.days[d]?.punchOutAt) }));
  const most = Math.max(8, ...days.map((d) => d.hours ?? 0));
  return (
    <PhoneSection title="This week">
      <ul className="tm-bars" aria-label="Punched hours per day">
        {days.map((d) => (
          <li key={d.key}>
            <b>{d.hours ? `${d.hours}h` : "-"}</b>
            <i aria-hidden="true" style={{ height: `${Math.max(2, ((d.hours ?? 0) / most) * 72)}px` }} />
            <span>{day(d.key, { weekday: "short" })}</span>
          </li>
        ))}
      </ul>
    </PhoneSection>
  );
}

function Leave({ id }: Readonly<{ id: string }>) {
  const status = useQuery({ queryKey: LEAVE_STATUS_KEY, queryFn: leaveApi.status, staleTime: 30_000, retry: false });
  const from = todayKey();
  const to = addDayKeys(from, 92);
  const team = useQuery({ queryKey: ["leave", "team", from, to], queryFn: () => leaveApi.team(from, to), enabled: Boolean(status.data?.enabled), retry: false });
  const next = (team.data ?? [])
    .filter((t) => t.user.id === id && t.status !== "REJECTED" && t.status !== "CANCELLED")
    .sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  if (!next) return null;
  const short = { day: "numeric", month: "short" } as const;
  const range = next.startDate === next.endDate ? day(next.startDate, short) : `${day(next.startDate, short)} to ${day(next.endDate, short)}`;
  return <PhoneItem icon={next.status === "APPROVED" ? Plane : CalendarDays} title={`Leave ${range}`} text={next.status === "APPROVED" ? "Approved" : "Waiting for a decision"} to="/app/attendance/team?view=calendar" />;
}

function Totals({ person }: Readonly<{ person: TeamReport }>) {
  const s = person.stats;
  if (s?.pending == null) return null;
  return (
    <PhoneSection title="Timesheets, last 90 days">
      <Figures
        of={[
          { value: s.total, label: "entries" },
          { value: s.pending, label: "pending now" },
          { value: s.approved, label: "approved" },
          { value: s.rejected, label: "rejected" },
          { value: s.slaBreached, label: "SLA breaches" },
          { value: formatHours(s.approvedHours), label: "approved hours" }
        ]}
      />
    </PhoneSection>
  );
}
