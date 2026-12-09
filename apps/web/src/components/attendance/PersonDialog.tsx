/**
 * The person view opened from a Team board card or table row: who they are and how their week went.
 *
 * Header (avatar, role, today's status), a 7-day strip drawing each day's punch-in to punch-out on a
 * 06:00-22:00 axis, four KPIs, and the activity timeline grouped by day with filter chips. Same data
 * as the old side sheet (GET /attendance/team/:id/timeline) plus the punch times from
 * GET /attendance/day-grid?punches=1. A phone gets it full screen; from 640px it is a centred dialog.
 *
 * Statuses and the attendance % come from the server's verdicts via lib/attendance-rollup.ts; locations
 * stay coarse labels and no one is ranked.
 */
import { runInBackground } from "../../lib/run-in-background";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, ChevronRight, Clock, FileEdit, FilePlus2, Fingerprint, LogIn, Mail, MessageSquareText, Plane, Send } from "lucide-react";
import { useMemo, useState } from "react";
import { addDayKeys } from "../../lib/attendance-calendar";
import { AXIS_END_MINUTE, AXIS_START_MINUTE, averageMinute, barSpan, collapseSignIns, filterTimeline, groupCounts, minuteText, TIMELINE_GROUPS, type TimelineGroup } from "../../lib/attendance-person";
import { cellFor, rollupPerson, type Cell, type Lateness } from "../../lib/attendance-rollup";
import { clockText, localMinuteOf, STATUS_META, shortDay, type StatusKey } from "../../lib/attendance-status";
import { groupTimelineByDay, relativeTime } from "../../lib/attendance-team";
import { cn } from "../../lib/utils";
import { attendanceApi, attendanceTeamApi, type DayGridDay, type TeamDayRow, type TimelineKind } from "../../services/attendance-api";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { EmptyState } from "../ui/empty-state";
import { Skeleton } from "../ui/skeleton";
import { useAuthStore } from "../../store/auth";
import { usePublishAskContext } from "../../store/ask-page-context";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { AttendanceStatusBadge } from "./AttendanceStatusBadge";
import { RevokeReasonDialog } from "./RevokeReasonDialog";
import { CardError, FilterChip, PersonAvatar } from "./attendance-ui";

const KIND_ICONS: Record<TimelineKind, typeof LogIn> = {
  LOGIN: LogIn,
  PUNCH_IN: Fingerprint,
  TIMESHEET_CREATED: FilePlus2,
  TIMESHEET_SUBMITTED: Send,
  TIMESHEET_UPDATED: FileEdit,
  MISSED_REASON: MessageSquareText,
  REMINDER_EMAIL: Mail,
  LEAVE: Plane
};

const AXIS_TICKS = [6, 9, 12, 15, 18, 21];

export function PersonDialog({ row, date, lateness, statusKey, onClose }: Readonly<{ row: TeamDayRow | null; date: string; lateness: Lateness | null; statusKey: StatusKey | null; onClose: () => void }>) {
  const from = addDayKeys(date, -6);
  const userId = row?.user.id;
  usePublishAskContext(userId ? { kind: "person", id: userId } : null);
  const timeline = useQuery({ queryKey: ["attendance", "timeline", userId, from, date], queryFn: () => attendanceTeamApi.timeline(userId!, from, date), enabled: Boolean(row) });
  const grid = useQuery({ queryKey: ["attendance", "day-grid", "punches", from, date], queryFn: () => attendanceApi.dayGrid(from, date, true), enabled: Boolean(row) });

  const dayKeys = useMemo(() => Array.from({ length: 7 }, (_, i) => addDayKeys(from, i)), [from]);
  const person = grid.data?.enabled ? grid.data.people.find((p) => p.userId === userId) : undefined;
  const cells = useMemo(
    () => dayKeys.map((d) => cellFor({ date: d, today: date, day: person?.days[d] as DayGridDay | undefined, pendingLeave: false, lateness })),
    [dayKeys, person, date, lateness]
  );
  const rollup = useMemo(() => rollupPerson(cells), [cells]);
  const avgIn = useMemo(() => averageMinute(cells.filter((c) => c.punchInAt).map((c) => localMinuteOf(c.punchInAt!))), [cells]);

  const [group, setGroup] = useState<TimelineGroup>("ALL");
  const events = useMemo(() => timeline.data?.events ?? [], [timeline.data]);
  const counts = useMemo(() => groupCounts(events), [events]);
  const days = useMemo(() => groupTimelineByDay(filterTimeline(events, group)), [events, group]);

  return (
    <Dialog open={Boolean(row)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-sm:left-0 max-sm:top-0 max-sm:h-[100dvh] max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:p-4 sm:max-w-3xl sm:gap-5"
        data-testid="person-dialog"
      >
        <DialogHeader className="pr-8">
          <div className="flex min-w-0 items-center gap-3">
            {row && <PersonAvatar name={row.user.name} avatarUrl={row.user.avatarUrl} className="h-14 w-14 text-lg" />}
            <div className="min-w-0 text-left">
              <DialogTitle className="truncate text-xl">{row?.user.name ?? "Team member"}</DialogTitle>
              <DialogDescription className="truncate capitalize">{row?.user.title.replaceAll("_", " ").toLowerCase()}</DialogDescription>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                {statusKey && <AttendanceStatusBadge statusKey={statusKey} />}
                {row?.punch && <span className="text-xs text-muted-foreground">In at {clockText(row.punch.punchInAt)} · {row.punch.sourceLabel}</span>}
                {row && !row.punch && row.status === "LEAVE" && row.leave && <span className="text-xs text-muted-foreground">On leave ({row.leave.type})</span>}
                {row?.holidayName && !row.punch && <span className="text-xs text-muted-foreground">{row.holidayName}</span>}
              </div>
            </div>
          </div>
        </DialogHeader>

        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Last 7 days" data-testid="person-kpis">
          <Kpi label="Attendance · last 7 days" value={rollup.pct == null ? "–" : `${rollup.pct}%`} hint={rollup.elapsed ? `${rollup.present} of ${rollup.elapsed} working days` : "no working day yet"} />
          <Kpi label="Avg. in-time" value={minuteText(avgIn)} hint="average punch-in" />
          <Kpi label="Hours" value={rollup.hours ? `${rollup.hours}h` : "–"} hint="punched in the last 7 days" />
          <Kpi label="Late days" value={lateness?.enabled ? String(rollup.late) : "Off"} hint={lateness?.enabled ? "after the expected start" : "lateness is not switched on"} />
        </dl>

        <section aria-labelledby="person-week" className="grid gap-2">
          <h3 id="person-week" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Last 7 days</h3>
          {grid.isLoading && <Skeleton className="h-40 w-full" />}
          {grid.isError && <CardError message="Punch times could not be loaded." onRetry={() => runInBackground(grid.refetch())} />}
          {!grid.isLoading && !grid.isError && <WeekStrip dayKeys={dayKeys} cells={cells} today={date} />}
        </section>

        {row && <RevokeAttendance userId={row.user.id} name={row.user.name} dayKeys={dayKeys} cells={cells} />}

        <section aria-labelledby="person-activity" className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="person-activity" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Activity</h3>
            <div role="group" aria-label="Filter activity" className="flex flex-wrap gap-1.5">
              {TIMELINE_GROUPS.filter((g) => g.value === "ALL" || counts[g.value] > 0).map((g) => (
                <FilterChip key={g.value} active={group === g.value} onClick={() => setGroup(g.value)}>
                  {g.label} <span className="tabular-nums opacity-70">{counts[g.value]}</span>
                </FilterChip>
              ))}
            </div>
          </div>
          {timeline.isLoading && <Skeleton className="h-40 w-full" />}
          {timeline.isError && <CardError message="This timeline could not be loaded." onRetry={() => runInBackground(timeline.refetch())} />}
          {timeline.data && days.length === 0 && <EmptyState compact icon={Clock} title="No activity in this window" />}
          {timeline.data && days.length > 0 && <TimelineDays days={days} />}
        </section>
      </DialogContent>
    </Dialog>
  );
}

const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

/** Super admin only: revoke a punched day in this window, with a reason (the day then counts as not punched). */
function RevokeAttendance({ userId, name, dayKeys, cells }: Readonly<{ userId: string; name: string; dayKeys: string[]; cells: Cell[] }>) {
  const superAdmin = useAuthStore((s) => s.user?.role === "SUPER_ADMIN");
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: ({ day, reason }: { day: string; reason: string }) => attendanceTeamApi.revokeDay(userId, day, reason),
    onSuccess: () => {
      toast.success("Attendance revoked", { description: "The person is told, with your reason. They can punch in or ask for a correction again." });
      setTarget(null);
      runInBackground(queryClient.invalidateQueries({ queryKey: ["attendance"] }));
    },
    onError: (err) => toast.error("Could not revoke", { description: serverMessage(err, "Try again.") })
  });
  if (!superAdmin) return null;
  const punched = dayKeys.filter((_, i) => cells[i]?.punchInAt);
  if (punched.length === 0) return null;
  return (
    <section aria-labelledby="person-revoke" className="grid gap-2" data-testid="person-revoke">
      <h3 id="person-revoke" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Revoke attendance (super admin)</h3>
      <ul className="flex flex-wrap gap-2">
        {punched.map((d) => (
          <li key={d}>
            <Button variant="outline" size="sm" className="min-h-[44px] gap-1.5 sm:min-h-8" onClick={() => setTarget(d)} aria-label={`Revoke attendance for ${WEEKDAY(d)} ${shortDay(d)}`}>
              <Ban className="h-3.5 w-3.5" aria-hidden="true" />
              {WEEKDAY(d)} {shortDay(d)}
            </Button>
          </li>
        ))}
      </ul>
      <RevokeReasonDialog
        open={Boolean(target)}
        title={`Revoke ${name}'s attendance?`}
        description={target ? `${WEEKDAY(target)} ${shortDay(target)}. The punch is kept on record but no longer counts; an approved correction for the day is revoked too. They can punch in or ask for a correction again.` : ""}
        confirmLabel="Revoke attendance"
        pending={revoke.isPending}
        onConfirm={(reason) => target && revoke.mutate({ day: target, reason })}
        onClose={() => setTarget(null)}
      />
    </section>
  );
}

function Kpi({ label, value, hint }: Readonly<{ label: string; value: string; hint: string }>) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card p-3">
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-xl font-black tabular-nums">{value}</dd>
      <p className="text-[11px] leading-tight text-muted-foreground">{hint}</p>
    </div>
  );
}

const WEEKDAY = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });

const KIND_STATUS: Partial<Record<Cell["kind"], StatusKey>> = {
  ABSENT: "ABSENT",
  LEAVE: "LEAVE",
  LEAVE_PENDING: "LEAVE",
  HOLIDAY: "HOLIDAY",
  WEEKEND: "WEEKEND",
  NOT_YET: "PENDING"
};

/** The strip row's accessible name: the punch window and hours, or the day's status. */
function dayLabel(d: string, c: Cell, status: StatusKey | undefined): string {
  const head = `${WEEKDAY(d)} ${shortDay(d)}`;
  if (!c.punchInAt) return `${head}: ${status ? STATUS_META[status].label : "no data"}`;
  const parts = [`in ${clockText(c.punchInAt)}`, c.punchOutAt ? `out ${clockText(c.punchOutAt)}` : "not out yet"];
  if (c.hours != null) parts.push(`${c.hours} hours`);
  if (c.kind === "LATE") parts.push("late");
  return `${head}: ${parts.join(", ")}`;
}

function hoursText(c: Cell): string {
  if (c.hours != null) return `${c.hours}h`;
  return c.punchInAt ? "…" : "";
}

function WeekStrip({ dayKeys, cells, today }: Readonly<{ dayKeys: string[]; cells: Cell[]; today: string }>) {
  return (
    <div className="grid gap-1 rounded-lg border border-border bg-card p-2" data-testid="person-week-strip">
      <div className="grid grid-cols-[3.25rem_minmax(0,1fr)_3rem] items-end gap-2 text-[10px] text-muted-foreground">
        <span />
        <div className="relative h-3" aria-hidden="true">
          {AXIS_TICKS.map((h) => (
            <span key={h} className="absolute -translate-x-1/2 tabular-nums" style={{ left: `${(((h * 60 - AXIS_START_MINUTE) / (AXIS_END_MINUTE - AXIS_START_MINUTE)) * 100).toFixed(2)}%` }}>
              {String(h).padStart(2, "0")}
            </span>
          ))}
        </div>
        <span />
      </div>
      {dayKeys.map((d, i) => {
        const c = cells[i];
        const status = KIND_STATUS[c.kind];
        const span = c.punchInAt ? barSpan(c.punchInAt, c.punchOutAt) : null;
        const late = c.kind === "LATE";
        const label = dayLabel(d, c, status);
        return (
          <div key={d} role="img" aria-label={label} className={cn("grid min-h-9 grid-cols-[3.25rem_minmax(0,1fr)_3rem] items-center gap-2 rounded px-0.5", d === today && "bg-primary/5")}>
            <span className="text-xs leading-tight">
              <span className="block font-medium">{WEEKDAY(d)}</span>
              <span className="block text-[10px] text-muted-foreground">{shortDay(d)}</span>
            </span>
            <div className="relative h-5 rounded-full bg-muted/60">
              {AXIS_TICKS.map((h) => (
                <span key={h} aria-hidden="true" className="absolute top-0 h-full w-px bg-border/60" style={{ left: `${(((h * 60 - AXIS_START_MINUTE) / (AXIS_END_MINUTE - AXIS_START_MINUTE)) * 100).toFixed(2)}%` }} />
              ))}
              {span && (
                <span
                  className={cn("absolute top-0.5 h-4 rounded-full", late ? "bg-[hsl(var(--status-late)/0.7)]" : "bg-[hsl(var(--status-present)/0.65)]", span.open && "opacity-70 [mask-image:linear-gradient(90deg,#000_70%,transparent)]")}
                  style={{ left: `${span.left}%`, width: `${span.width}%` }}
                />
              )}
              {!span && status && (
                <span className={cn("status-chip absolute inset-y-0 left-2 my-auto inline-flex h-4 items-center gap-1 rounded-full px-2 text-[10px] font-semibold", STATUS_META[status].className)}>
                  {STATUS_META[status].label}
                </span>
              )}
            </div>
            <span className="text-right text-xs font-semibold tabular-nums">{hoursText(c)}</span>
          </div>
        );
      })}
    </div>
  );
}

function TimelineDays({ days }: Readonly<{ days: ReturnType<typeof groupTimelineByDay<{ at: string; kind: TimelineKind; label: string; detail: string | null }>> }>) {
  return (
    <div className="grid gap-5">
      {days.map((day) => (
        <section key={day.dateKey} aria-label={day.dateKey} className="grid gap-2">
          <h4 className="text-xs font-semibold text-muted-foreground">
            {new Date(`${day.dateKey}T12:00:00Z`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" })}
          </h4>
          <ol className="relative grid gap-3 border-l border-border pl-5">
            {collapseSignIns(day.events).map((row, i) => (
              <TimelineItem key={`${row.event.at}-${i}`} row={row} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

type Ev = { at: string; kind: TimelineKind; label: string; detail: string | null };

function EventBody({ event }: Readonly<{ event: Ev }>) {
  return (
    <>
      <p className="text-sm font-medium">{event.label}</p>
      <p className="text-xs text-muted-foreground">
        <time dateTime={event.at} title={new Date(event.at).toLocaleString()}>
          {clockText(event.at)} · {relativeTime(event.at)}
        </time>
        {event.detail ? ` · ${event.detail}` : ""}
      </p>
    </>
  );
}

function TimelineItem({ row }: Readonly<{ row: { event: Ev; events: Ev[] } }>) {
  const [open, setOpen] = useState(false);
  const Icon = KIND_ICONS[row.event.kind] ?? Clock;
  const count = row.events.length;
  const last = row.events[count - 1];
  return (
    <li className="relative motion-safe:animate-in motion-safe:fade-in">
      <span className="absolute -left-[1.85rem] grid h-6 w-6 place-items-center rounded-full border border-border bg-card">
        <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
      </span>
      {count === 1 ? (
        <EventBody event={row.event} />
      ) : (
        <>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="group flex w-full min-w-0 items-start gap-1 rounded text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChevronRight className={cn("mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden="true" />
            <span className="min-w-0">
              <span className="block text-sm font-medium">{row.event.label} ×{count}</span>
              <span className="block text-xs text-muted-foreground">
                {clockText(row.event.at)}–{clockText(last.at)}
                {row.event.detail ? ` · ${row.event.detail}` : ""}
              </span>
            </span>
          </button>
          {open && (
            <ul className="mt-2 grid gap-1.5 border-l border-border pl-3">
              {row.events.map((e, i) => (
                <li key={`${e.at}-${i}`} className="text-xs text-muted-foreground">
                  <time dateTime={e.at}>{clockText(e.at)}</time>
                  {e.detail ? ` · ${e.detail}` : ""}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </li>
  );
}
