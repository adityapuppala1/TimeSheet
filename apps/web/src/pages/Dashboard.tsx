/**
 * WHAT: the post-login landing page — a Trackline-style overview built from four bands:
 * three hero cards (week-at-a-glance segmented bar, weekday activity chart, progress meters),
 * a "today" timeline of the user's actual logged entries, the role-aware operational banners,
 * and a per-project rollup table.
 * WHY this shape: everything on it answers "how am I doing right now" from data the app
 * already returns (the timesheet list, daily status, ticket list, admin summary) — no
 * dashboard-only endpoints. The timeline is the one genuinely novel surface, and it exists
 * because timesheet entries carry real start/end times AND the server forbids overlaps, which
 * guarantees a clean single-track day view with zero collision handling.
 * WHY it exists separately from Insights.tsx: this is a fast, at-a-glance "how's everything
 * doing right now" view for daily use; Insights.tsx is the deeper analytics/trend-analysis
 * page for periodic review — different jobs, different pages.
 * Chart conventions (see the dataviz notes in the PR that introduced this layout): every chart
 * here is single-series (titled, so no legend); the only adjacent color trio is the
 * approved/pending/rejected STATUS bar, which always ships with labeled value rows and 2px
 * segment gaps so state is never encoded by color alone.
 * WHO renders this: `App.tsx`'s `/app` (index) route.
 */
import { AnnouncementsCard } from "../components/announcements/AnnouncementsCard";
import { SurveysCard } from "../components/surveys/SurveysCard";
import { CelebrationsStrip } from "../components/attendance/Celebrations";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "../components/PageHeader";
import { DayHeader } from "../components/dashboard/DayHeader";
import { Enter } from "../components/ui/enter";
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CalendarPlus2,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Clock3,
  FolderKanban,
  GitPullRequestArrow,
  Gauge,
  Maximize2,
  PencilLine,
  Send,
  Ticket as TicketIcon,
  TrendingUp,
  Users2,
  X
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
// Aliased: `Tooltip` in this module is recharts' chart tooltip, and the rollup table needs the
// UI one. Importing both unaliased would silently shadow whichever came second.
import {
  Tooltip as HoverTip,
  TooltipContent as HoverTipContent,
  TooltipTrigger as HoverTipTrigger
} from "../components/ui/tooltip";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { useDismissed } from "../hooks/use-dismissed";
import { GoalsGlanceCard } from "../components/GoalsGlanceCard";
import { useMyToday } from "../components/PunchIn";
import { SetupChecklistCard } from "../components/SetupChecklistCard";
import { restsToday } from "../lib/missed-punch-nudge";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { EmptyState } from "../components/ui/empty-state";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Progress } from "../components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Skeleton } from "../components/ui/skeleton";
import { StatCard, TrendBadge } from "../components/ui/stat-card";
import { ProjectUtilizationChart } from "../components/ProjectUtilizationChart";
import { DayFillGrid } from "../components/DayFillGrid";
import { TimesheetEntryDialog } from "../components/TimesheetEntryDialog";
import { computeTrend, type Trend } from "../lib/trend";
import { cn } from "../lib/utils";
import { joinDayOf, likeForLikeWindow, periodNote, summarisePersonalPeriod } from "../lib/personal-period";
import { isoToLocalDate, localDateKey } from "../lib/local-day";
import { formatDate, formatHours, formatNumber, formatPercent, NO_VALUE } from "../lib/format";
import { dashboardAdminTiles } from "../lib/admin-tiles";
import { QueryError, QueryState } from "../components/QueryState";
import { changeApi, dashboardApi, reportApi, ticketApi, timesheetApi, type AdminSummary, type MyMonthRollup, type TicketRow } from "../services/api";
import { DateRangePicker, type DateRangeValue } from "../components/ui/date-range-picker";
import type { CalendarDayAnnotations } from "../components/ui/calendar-primitives";
import { useAuthStore } from "../store/auth";
import { homeModules } from "../lib/home-modules";
import { useChangesOn } from "../lib/use-changes-on";
import { Show } from "../components/access/Show";
import { useCardLayout } from "../lib/use-media-query";
import { usePhoneFrame } from "../lib/phone-look";
import { useWorkingDays } from "../lib/use-planning";
import { clampGridRange, dayOffWeight, dayStatusLookup, laneLabel, type DayStatusLookup } from "../lib/day-grid";
import { STATUS_META } from "../lib/attendance-status";
import { attendanceApi } from "../services/attendance-api";

function startOfWeek(date: Date) {
  const d = new Date(date);
  const day = (d.getDay() + 6) % 7;
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - day);
  return d;
}

/** Minutes since midnight from an "HH:MM" time string. */
function toMinutes(time: string): number {
  const [h, m] = String(time).split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

/** The stored workDate is UTC midnight of the intended CALENDAR day, so the day is the first 10
 *  chars of the ISO string — and range comparisons must use a LOCAL date built from those parts
 *  (parsing the ISO directly lands on the wrong local day in UTC-negative timezones). */
function workDateParts(workDate: string): { key: string; local: Date } {
  const key = String(workDate).slice(0, 10);
  const [y, m, d] = key.split("-").map(Number);
  return { key, local: new Date(y, (m || 1) - 1, d || 1) };
}

interface TimesheetRowLite {
  id: string;
  workDate: string;
  startTime: string;
  endTime: string;
  totalHours: number | string;
  status: string;
  activityType?: string;
  identityVerified?: boolean;
  project?: { id?: string; name?: string; code?: string };
  /** Present on the admin/approver view — the list endpoint returns everyone they can see, which
   *  is exactly why the timeline lanes by user rather than piling every person onto one track. */
  user?: { id?: string; name?: string };
  userId?: string;
}

/** Monday-to-today, as ISO. The page's default window — it is what every card showed before there
 *  was anything to choose. */
function thisWeekRange(): DateRangeValue {
  const now = new Date();
  const monday = startOfWeek(new Date(now.getFullYear(), now.getMonth(), now.getDate()));
  return { from: localDateKey(monday), to: localDateKey(now) };
}

/** "today" / "this week" / "1 – 27 Aug" — what the selected window is actually called, so a card can
 *  say what it is showing instead of a hardcoded period it may not be showing at all. */
function describeRange(range: DateRangeValue): string {
  const from = isoToLocalDate(range.from);
  const to = isoToLocalDate(range.to);
  if (!from || !to) return "the selected period";

  if (range.from === range.to) {
    return range.from === localDateKey(new Date())
      ? "today"
      : from.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  }

  const week = thisWeekRange();
  if (range.from === week.from && range.to === week.to) return "this week";

  const sameMonth = from.getMonth() === to.getMonth() && from.getFullYear() === to.getFullYear();
  const fmt = (d: Date, withMonth: boolean) =>
    d.toLocaleDateString(undefined, withMonth ? { day: "numeric", month: "short" } : { day: "numeric" });
  return `${fmt(from, !sameMonth)} – ${fmt(to, true)}`;
}

/**
 * The same label with a preposition when it needs one.
 *
 * "logged something this week" reads; "logged something 1 – 27 Aug" does not. Relative labels
 * ("today", "this week") are already adverbial and take nothing; an explicit date range needs "in".
 * Kept separate from `describeRange` because roughly half the call sites want the bare noun for a
 * heading and the other half want the phrase mid-sentence.
 */
function periodPhrase(label: string): string {
  if (/^(today|this )/.test(label)) return label;
  const span = label.split(" – ");
  return span.length === 2 ? `between ${span[0]} and ${span[1]}` : `on ${label}`;
}

/**
 * WHOSE hours the overview cards count. A reports:view holder (admin, manager, team lead) is
 * looking at the people they oversee, so the cards follow the same role-scoped set as the day
 * timeline — everyone for an admin, their reports for a manager. Counting only the viewer's own
 * entries left an admin who logs no time with a row of 0.0h cards directly above a timeline full
 * of the team's hours. Everyone else still sees exactly their own.
 *
 * `cardAudience` is what the cards are told: whose hours they hold, or null for the viewer's own.
 */
function overviewScope(permissionList: readonly string[] | undefined) {
  const teamView = Boolean(permissionList?.includes("reports:view"));
  const audience = permissionList?.includes("users:manage") ? "the workspace" : "your team";
  const cardAudience = teamView ? audience : null;
  const hoursWhat = cardAudience ? `the hours for ${cardAudience}` : "your hours for this period";
  return { teamView, cardAudience, hoursWhat };
}

/** The team's figures and their request, or the viewer's own — whichever `overviewScope` chose. */
function pickOverview<D, Q extends { isError: boolean; data?: unknown }>(
  teamView: boolean,
  team: { derived: D; source: Q },
  own: { derived: D; source: Q }
) {
  const pick = teamView ? team : own;
  return { shown: pick.derived, shownSource: pick.source, shownFailed: pick.source.isError && !pick.source.data };
}

/** Every tile, or all but the security one when that module is switched off. */
function tilesFor<T extends { label: string }>(security: boolean, tiles: T[]): T[] {
  return security ? tiles : tiles.filter((tile) => !tile.label.startsWith("Security"));
}

export function Dashboard() {
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.permissions.includes("reports:view");
  const phoneFrame = usePhoneFrame();
  const { teamView, cardAudience, hoursWhat } = overviewScope(user?.permissions);
  /** Which parts of this page the role may use; everything is true when nothing is switched off. */
  const home = homeModules(user);
  const changesOn = useChangesOn();
  // The sidebar's own planning-settings read (shared cache), not a second request.
  const workingDays = useWorkingDays();

  /**
   * ONE range drives the whole page. Every card used to hardcode its own window — this week, this
   * month, today — so the page could not answer "what did last month look like" at all.
   *
   * It is a QUERY PARAMETER, not a client-side filter, and that distinction is the important one:
   * `GET /timesheets` is capped at the newest rows, so filtering a range in the browser silently
   * under-reports any period that falls outside them. It looks correct in development, where nobody
   * has that many entries, and is wrong in production.
   */
  const [range, setRange] = useState<DateRangeValue>(thisWeekRange);
  const periodLabel = describeRange(range);
  const rangeParams = { from: range.from, to: range.to };
  const myMonthParams = teamView ? { ...rangeParams, scope: "team" as const } : rangeParams;
  /** What every delta on the page is measured against: the same weekdays, whole weeks earlier — the
   *  rule the server's admin summary uses too (utils/date-window.ts), so the label is true of both. */
  const comparison = likeForLikeWindow(range.from, range.to, new Date());
  const comparisonLabel = comparison?.label ?? "vs the previous period";
  const periodIn = periodPhrase(periodLabel);

  /**
   * Every two minutes, not every thirty seconds. The summary is a few dozen aggregate queries, the
   * figures on it move on the scale of hours, and the page was paying for it twice a minute per open
   * tab. React Query already pauses an interval while the tab is hidden (`refetchIntervalInBackground`
   * is false by default), which is stated here so nobody turns it on to "keep it fresh".
   */
  const admin = useQuery({
    queryKey: ["admin-summary", range.from, range.to],
    queryFn: () => reportApi.admin(rangeParams),
    enabled: home.summary,
    refetchInterval: 120_000,
    refetchIntervalInBackground: false
  });
  const security = useQuery({
    queryKey: ["reports", "security-insights"],
    queryFn: reportApi.securityInsights,
    enabled: home.securityFigures,
    refetchInterval: 60_000
  });
  // The range is in the KEY as well as the request: without it React Query serves the previous
  // window's rows from cache and the page shows one period's numbers under another's label.
  //
  // `userId` is the SIGNED-IN person, always. Without it the route hands anyone holding
  // reports:view — every manager, team lead and admin — the whole workspace's rows, and the cards
  // below, all headed "your", added up everybody's hours. The cards also refuse any other row
  // themselves (lib/personal-period.ts), because the calendars merge in the unscoped cache below.
  const timesheets = useQuery({
    queryKey: ["timesheets", "mine", user?.id, range.from, range.to],
    queryFn: () => timesheetApi.list({ ...rangeParams, userId: user?.id }),
    enabled: home.mine
  });
  /** The same person's rows for the comparison window, so "vs the same days last week" is computed
   *  from that week's own rows rather than from whatever of it the newest-100 page happened to hold. */
  const previous = useQuery({
    queryKey: ["timesheets", "mine", user?.id, comparison?.from, comparison?.to],
    queryFn: () => timesheetApi.list({ from: comparison!.from, to: comparison!.to, userId: user?.id }),
    enabled: Boolean(user?.id && comparison && home.hours)
  });
  // Counted server-side and UNCAPPED. The list above is capped, which silently dropped projects
  // from the rollup on any busy account — see dashboardApi.myMonth.
  const myMonth = useQuery({
    queryKey: ["dashboard", "my-month", range.from, range.to, teamView],
    queryFn: () => dashboardApi.myMonth(myMonthParams),
    enabled: home.hours
  });
  /**
   * TODAY, whatever range the page is showing. The banner says "Today's timesheet is logged" or "No
   * entry for today yet" and drives the SLA warning, so it must not be asked about a week: given the
   * page's Monday-to-today range, any entry earlier in the week silenced the warning all week.
   */
  const daily = useQuery({ queryKey: ["daily-status", "today"], queryFn: () => reportApi.dailyStatus(), enabled: home.dailyStatus });
  /** The person's own rows failed to load — every personal figure would otherwise read as zero. */
  const personalFailed = timesheets.isError && !timesheets.data;
  /**
   * The unbounded newest-entries page, used ONLY to annotate the two calendars.
   *
   * Without it the dots would only mark days inside the current range — so opening the picker to
   * choose a different period could not tell you which days outside it have anything on them,
   * which is precisely when you need that. This is the same request the page made before it had a
   * filter, so it restores that reach rather than adding a new cost, and React Query shares the
   * one cache entry with History and Timesheet.
   */
  const recent = useQuery({ queryKey: ["timesheets"], queryFn: () => timesheetApi.list(), enabled: home.hours });
  /**
   * The day timeline's own data, and the reason it is a separate request from the cards above.
   *
   * Two things differ. It is SCOPED BY ROLE — everyone for an admin, self plus direct reports for a
   * manager, just themselves otherwise — because the timeline draws one lane per person and a
   * manager was being shown every person in the company. And it follows the page's range, which
   * the cards' request already did but the timeline was reading out of a set assembled for the
   * personal figures.
   */
  const timelineEntries = useQuery({
    queryKey: ["timesheets", "timeline", range.from, range.to],
    queryFn: () => timesheetApi.list({ ...rangeParams, scope: "team" }),
    enabled: home.hours
  });
  /** Who is expected to log (same scope as the timeline) — entries alone cannot show someone who logged nothing. */
  const teamRoster = useQuery({
    queryKey: ["timesheets", "team-roster"],
    queryFn: timesheetApi.teamRoster,
    staleTime: 5 * 60_000,
    retry: false,
    enabled: home.hours
  });
  /**
   * 7.0.0: leave, holidays and attendance per person per day for the same window and the same
   * people. Answers { enabled: false } with the module off, and then nothing on the page changes.
   */
  const gridRange = clampGridRange(range.from, range.to);
  const dayGrid = useQuery({
    queryKey: ["attendance", "day-grid", gridRange.from, gridRange.to],
    queryFn: () => attendanceApi.dayGrid(gridRange.from, gridRange.to),
    staleTime: 60_000,
    retry: false,
    enabled: home.dayGrid,
    placeholderData: (prev) => prev
  });
  const dayStatus = useMemo(() => dayStatusLookup(dayGrid.data), [dayGrid.data]);
  const gridPeople = dayGrid.data?.enabled ? dayGrid.data.people : undefined;
  /** The same role-scoped set for the comparison window — the team view's "vs last week". */
  const previousTeam = useQuery({
    queryKey: ["timesheets", "timeline", comparison?.from, comparison?.to],
    queryFn: () => timesheetApi.list({ from: comparison!.from, to: comparison!.to, scope: "team" }),
    enabled: Boolean(teamView && comparison && home.hours)
  });
  const myTickets = useQuery({
    queryKey: ["tickets", "for-dashboard", user?.id],
    queryFn: () => ticketApi.list({ assigneeId: user!.id, status: "OPEN,IN_PROGRESS,IN_REVIEW,REOPENED" }),
    enabled: Boolean(user?.id && user.permissions.includes("tickets:view") && home.tickets)
  });
  /**
   * Only for the calendar's hover counts, which is why it asks for `mine` rather than the whole
   * workspace.
   *
   * There is no `changes:view` permission to gate on — change management is a workspace FEATURE
   * that may be off entirely, and the read is authorised by the route itself. So this asks once,
   * does not retry, and a workspace without it simply contributes no change rows to the hover card
   * instead of erroring. A calendar tooltip is not worth a failed request the user can see.
   */
  const changes = useQuery({
    queryKey: ["changes", "for-dashboard", user?.id],
    queryFn: () => changeApi.list({ mine: true }),
    enabled: Boolean(home.changes && changesOn),
    retry: false
  });

  const all: TimesheetRowLite[] = Array.isArray(timesheets.data) ? timesheets.data : [];
  /** The ranged rows plus the unbounded page, de-duplicated by id. Only the day GROUPING reads
   *  this — every total below still counts rows inside the range, so a wider source cannot inflate
   *  a figure; it only lets the calendars mark days the range does not cover. */
  const allForCalendar: TimesheetRowLite[] = useMemo(() => {
    const byId = new Map<string, TimesheetRowLite>();
    for (const row of all) byId.set(row.id, row);
    for (const row of Array.isArray(recent.data) ? (recent.data as TimesheetRowLite[]) : []) {
      if (!byId.has(row.id)) byId.set(row.id, row);
    }
    return [...byId.values()];
  }, [all, recent.data]);

  /**
   * One pass over the person's own entries feeds every personal surface below — see
   * lib/personal-period.ts for the definitions (logged = submitted + approved, the target to date,
   * the like-for-like comparison) and for why it drops anybody else's rows on sight.
   *
   * It takes the SELECTED RANGE rather than computing this-week/this-month from the clock, which is
   * what made the whole page filterable from one control.
   */
  const derived = useMemo(
    () =>
      summarisePersonalPeriod({
        rows: allForCalendar,
        prevRows: Array.isArray(previous.data) ? (previous.data as TimesheetRowLite[]) : undefined,
        from: range.from,
        to: range.to,
        userId: user?.id,
        joinedOn: joinDayOf(user),
        // The workspace's own working week, so the target to date and "days logged / N" agree with
        // the server's utilisation in a six-day (or Sunday–Thursday) workspace.
        workingDays,
        // 7.0.0: holidays and leave are not days owed (only when the module answers enabled).
        dayOff: dayStatus && user?.id ? (key: string) => dayOffWeight(dayStatus.get(user.id, key)) : undefined
      }),
    [allForCalendar, previous.data, range.from, range.to, user, workingDays, dayStatus]
  );
  /** The team view's figures: the timeline's own rows (already role-scoped and range-bounded), with
   *  no owner filter. Never merged with the unscoped `recent` page, which for a manager would add
   *  people outside their team. */
  const derivedTeam = useMemo(
    () =>
      summarisePersonalPeriod({
        rows: Array.isArray(timelineEntries.data) ? (timelineEntries.data as TimesheetRowLite[]) : [],
        prevRows: Array.isArray(previousTeam.data) ? (previousTeam.data as TimesheetRowLite[]) : undefined,
        from: range.from,
        to: range.to,
        userId: undefined,
        workingDays
      }),
    [timelineEntries.data, previousTeam.data, range.from, range.to, workingDays]
  );
  const { shown, shownSource, shownFailed } = pickOverview(teamView, { derived: derivedTeam, source: timelineEntries }, { derived, source: timesheets });

  /** The timeline's rows grouped by calendar day, from its own role-scoped request. Kept separate
   *  from `derived.entriesByDate` (which is deliberately wider, so the calendars can mark days
   *  outside the range) — the timeline must show the selected period and nothing else. */
  const timelineDays = useMemo(() => {
    const map = new Map<string, TimesheetRowLite[]>();
    for (const row of Array.isArray(timelineEntries.data) ? (timelineEntries.data as TimesheetRowLite[]) : []) {
      const { key } = workDateParts(String(row.workDate));
      const list = map.get(key) ?? [];
      list.push(row);
      map.set(key, list);
    }
    for (const list of map.values()) list.sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime));
    return map;
  }, [timelineEntries.data]);

  /**
   * Hover counts for the header calendar: a dot on every day that has something on it, and a card
   * grouping the THREE kinds of thing a day can carry — timesheet entries, tickets raised, and
   * change requests raised. They were previously one undifferentiated list of numbers, so "3, 2, 1"
   * read as one total split three ways rather than three separate tallies.
   *
   * The timesheet rows keep their existing per-status breakdown exactly as it was; the separators
   * only add grouping to what is already there.
   */
  const dayAnnotations = useMemo<CalendarDayAnnotations>(() => {
    const map: CalendarDayAnnotations = {};
    const dayOf = (value: unknown) => (typeof value === "string" ? value.slice(0, 10) : null);

    const ticketsByDay = new Map<string, number>();
    for (const ticket of myTickets.data ?? []) {
      const key = dayOf((ticket as { createdAt?: string }).createdAt);
      if (key) ticketsByDay.set(key, (ticketsByDay.get(key) ?? 0) + 1);
    }
    const changesByDay = new Map<string, number>();
    for (const change of changes.data ?? []) {
      const key = dayOf((change as { createdAt?: string }).createdAt);
      if (key) changesByDay.set(key, (changesByDay.get(key) ?? 0) + 1);
    }

    for (const key of new Set([...derived.entriesByDate.keys(), ...ticketsByDay.keys(), ...changesByDay.keys()])) {
      const list = derived.entriesByDate.get(key) ?? [];
      const tickets = ticketsByDay.get(key) ?? 0;
      const changeCount = changesByDay.get(key) ?? 0;
      if (list.length === 0 && tickets === 0 && changeCount === 0) continue;

      const byStatus: Record<string, number> = {};
      for (const entry of list) byStatus[entry.status] = (byStatus[entry.status] ?? 0) + 1;

      const logRows = [
        { label: "Log entries", count: list.length, dotClassName: "bg-primary" },
        { label: "Approved", count: byStatus.APPROVED ?? 0, dotClassName: "bg-success" },
        { label: "Submitted", count: byStatus.SUBMITTED ?? 0, dotClassName: "bg-warning" },
        { label: "Draft", count: byStatus.DRAFT ?? 0, dotClassName: "bg-muted-foreground" },
        { label: "Rejected", count: byStatus.REJECTED ?? 0, dotClassName: "bg-destructive" }
      ].filter((row) => row.count > 0);

      const otherRows = [
        { label: "Ticket entries", count: tickets, dotClassName: "bg-info" },
        { label: "Change entries", count: changeCount, dotClassName: "bg-[hsl(262_83%_58%)]" }
      ].filter((row) => row.count > 0);

      map[key] = {
        title: `${list.length + tickets + changeCount} on this day`,
        rows: [
          ...logRows,
          // The rule goes above the FIRST non-timesheet row, so the groups read apart whether or
          // not the day happens to have both tickets and changes.
          ...otherRows.map((row, index) => (index === 0 && logRows.length > 0 ? { ...row, separatorBefore: true } : row))
        ]
      };
    }
    return map;
  }, [derived.entriesByDate, myTickets.data, changes.data]);

  const projectTrend = useMemo(() => {
    const rows = admin.data?.byProject ?? [];
    // The axis shows the project CODE (the identifier people already read in ticket keys) —
    // two full names used to eat the whole axis while every bar between them went unlabeled.
    // The full name stays one hover away in the tooltip.
    return rows.map((row) => ({
      name: row.project,
      code: row.projectCode || String(row.project ?? "").slice(0, 10),
      value: Number(row._sum?.totalHours ?? 0)
    }));
  }, [admin.data]);

  // See lib/admin-tiles.ts: "now" tiles carry no delta, period tiles carry a visible comparison, and
  // a figure that did not load is a dash. The risk score is null — not 0 — until it has loaded.
  const adminStats = dashboardAdminTiles(admin.data, security.data?.riskScore ?? null, { periodIn, comparisonLabel });
  const shownTiles = tilesFor(home.security, adminStats);

  const todayLabel = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  const firstName = user?.name?.split(" ")[0] ?? "there";

  const headerActions = (
    <>
      {/* Governs EVERY card below, which is why it sits in the page header rather than on one
          of them. The same calendar the day timeline uses, so between-dates selection behaves
          identically in both places. */}
      <DateRangePicker
        id="dashboard-range"
        value={range}
        onChange={setRange}
        allowAllTime={false}
        className="w-full sm:w-60"
        dayAnnotations={dayAnnotations}
      />
      {home.approveButton && (
        <Button asChild variant="outline">
          <Link to="/app/approvals"><CheckCircle2 className="h-4 w-4" />Approvals</Link>
        </Button>
      )}
      <Show when={home.log}>
        <Button asChild>
          <Link to="/app/timesheet"><CalendarPlus2 className="h-4 w-4" />Log new entry</Link>
        </Button>
      </Show>
    </>
  );

  return (
    <div className="grid gap-5">
      {/* The dashboard is the app's landmark, so it carries no breadcrumb. On a computer it opens under the sky of the hour; the figures
          view of the phone frame keeps the phone's own page head. */}
      {phoneFrame ? (
        <PageHeader
          breadcrumb={false}
          title={isAdmin ? "Admin command center" : `Good day, ${firstName}`}
          description={
            <span className="flex items-center gap-1.5">
              <CalendarClock className="h-3.5 w-3.5" />
              {todayLabel} — role-aware productivity, submissions, and operational signals.
            </span>
          }
          actions={headerActions}
        />
      ) : (
        <DayHeader role={isAdmin ? "Admin command center" : undefined} actions={headerActions} />
      )}

      <AnnouncementsCard />
      <SurveysCard />

      {/* 7.0.0: renders nothing unless celebrations are on and someone in view has a day this week. */}
      <CelebrationsStrip />

      <Show when={home.focus}>
      <FocusLane
        hours={personalFailed ? null : derived.loggedHours}
        pendingCount={personalFailed ? null : derived.pendingCount}
        ticketsFailed={myTickets.isError && !myTickets.data}
        tickets={myTickets.data ?? []}
        periodLabel={periodLabel}
        loading={timesheets.isLoading || myTickets.isLoading}
      />
      </Show>

      {/* First-run checklist — self-hides once complete (or dismissed, unless a REQUIRED face
          enrollment is pending, which blocks real submissions and so stays visible). */}
      <SetupChecklistCard />
      <GoalsGlanceCard />

      {/* Personal daily status hero */}
      <Show when={home.dailyStatus}><DailyStatusBanner status={daily.data} loading={daily.isLoading} /></Show>

      {/* Open tickets assigned to me — any role */}
      <Show when={home.tickets}><MyTicketsBanner tickets={myTickets.data} loading={myTickets.isLoading} /></Show>

      {/* ---- Hero band: week at a glance / activity / progress ---- */}
      {/* Your hours did not load: a dash and a Retry in place of three cards that would otherwise all
          read "0.0h" — a claim that you logged nothing. */}
      {home.hours && shownFailed && <QueryError what={hoursWhat} onRetry={() => shownSource.refetch()} />}
      {home.hours && !shownFailed && (
      <div data-tour="dashboard-overview" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <HeroCard delay={0}>
          <WeekAtAGlance
            loading={shownSource.isLoading}
            hours={shown.loggedHours}
            byStatus={shown.byStatus}
            projects={shown.rangeProjects}
            pendingCount={shown.pendingCount}
            daysLogged={shown.daysLogged}
            workingDaysToDate={shown.workingDaysToDate}
            trend={shown.trend}
            periodLabel={periodLabel}
            periodIn={periodIn}
            audience={cardAudience}
          />
        </HeroCard>
        <HeroCard delay={0.05}>
          <ActivityCard
            loading={shownSource.isLoading}
            trend={shown.trend}
            hours={shown.loggedHours}
            prevHours={shown.prevLoggedHours}
            comparisonLabel={comparisonLabel}
            periodLabel={periodLabel}
            audience={cardAudience}
          />
        </HeroCard>
        <HeroCard delay={0.1} className="md:col-span-2 xl:col-span-1">
          <ProgressCard
            loading={shownSource.isLoading}
            hours={shown.loggedHours}
            people={cardAudience ? Math.max(1, shown.people) : 1}
            audience={cardAudience}
            workingDays={shown.workingDaysToDate}
            periodLabel={periodIn}
            showTickets={home.tickets}
            completion={myMonth.data?.completion}
            totals={myMonth.data?.totals}
          />
        </HeroCard>
      </div>
      )}

      <Show when={home.hours}>
      {/* ---- Day timeline — real entries on a real clock, any loaded date ---- */}
      <DayTimeline
        entriesByDate={timelineDays}
        todayKey={derived.todayKey}
        rangeFrom={range.from}
        rangeTo={range.to}
        periodLabel={periodLabel}
        loading={timelineEntries.isLoading}
        dayStatus={dayStatus}
        statusPeople={gridPeople}
        rangeControl={
          <DateRangePicker id="timeline-dialog-range" value={range} onChange={setRange} allowAllTime={false} className="w-60" dayAnnotations={dayAnnotations} />
        }
      />

      {/* ---- Daily logging status — who filled which day, same range and same people as above ---- */}
      <DayFillGrid
        rows={Array.isArray(timelineEntries.data) ? (timelineEntries.data as TimesheetRowLite[]) : []}
        roster={teamRoster.data}
        groupable={Boolean(user?.permissions.includes("users:manage"))}
        rangeFrom={range.from}
        rangeTo={range.to}
        todayKey={derived.todayKey}
        workingDays={workingDays}
        loading={timelineEntries.isLoading}
        dayStatus={dayStatus}
        rangeControl={
          <DateRangePicker id="fill-dialog-range" value={range} onChange={setRange} allowAllTime={false} className="w-60" dayAnnotations={dayAnnotations} />
        }
      />
      </Show>

      {/* Admin / manager: workforce daily logging snapshot */}
      {/* Admin / manager: workforce snapshot and the stat tiles. A failed summary is a dash and a
          Retry, never a row of zeroes (components/QueryState.tsx). */}
      {home.summary && (
        <QueryState query={admin} what="the workforce summary" loading={<Skeleton className="h-40 w-full" />}>
          {(data) => (
            <WorkforceSnapshot showTickets={home.tickets} data={data} periodLabel={periodLabel} periodIn={periodIn} comparisonLabel={comparisonLabel} />
          )}
        </QueryState>
      )}

      {home.summary && (
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 md:grid-cols-5">
          {shownTiles.map((stat, index) => (
            <Enter key={stat.label} delay={index * 0.05} duration={0.25} className="h-full [&>*]:h-full">
              <StatCard label={stat.label} value={stat.value} tone={stat.tone} trend={stat.trend} trendLabel={stat.trendLabel} hint={stat.hint} />
            </Enter>
          ))}
        </div>
      )}

      <Show when={home.hours}>
      {/*
        STACKED, NOT SIDE BY SIDE. These were a 1.3fr/0.7fr split, which gave project utilization
        about a third of the page — and a categorical axis in a third of a page is where the label
        collision came from: eight project codes drawn on top of each other. Both charts read
        left-to-right across their full range, so neither gains anything from sharing a row, and
        the narrower one lost the thing that made it readable.
      */}
      <div className="grid gap-5">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <TrendingUp className="h-4 w-4 text-primary" /> Productivity
            </CardTitle>
            <CardDescription>
              {teamView ? `Logged hours (submitted and approved) across ${cardAudience}` : "Your logged hours (submitted and approved)"}, {periodLabel}.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {shownFailed ? (
              <QueryError what={hoursWhat} onRetry={() => shownSource.refetch()} compact />
            ) : (
            <div className="h-64" role="img" aria-label={trendSummary(shown.trend, periodLabel)}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={shown.trend} accessibilityLayer>
                  <defs>
                    <linearGradient id="primaryGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.4} />
                      <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis dataKey="day" stroke="hsl(var(--muted-foreground))" fontSize={12} />
                  <YAxis stroke="hsl(var(--muted-foreground))" fontSize={12} />
                  <Tooltip contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 8, color: "hsl(var(--popover-foreground))" }} />
                  <Area dataKey="hours" stroke="hsl(var(--primary))" strokeWidth={2} fill="url(#primaryGrad)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            {/* "Project hours", not "utilization": there is no capacity in this figure, only logged hours
                (submitted and approved) per project. */}
            <CardTitle className="text-base">Project hours</CardTitle>
            <CardDescription>
              {isAdmin
                ? `Logged hours (submitted and approved) per project across the workspace, ${periodLabel}, largest first.`
                : "Sign in as an admin for the full breakdown."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {/* Changes FORM with the viewport rather than shrinking — horizontal bars where names
                fit in a gutter, a donut plus a numbered legend where they don't. See the
                component's header for why an axis was the wrong instrument here. */}
            <ProjectUtilizationChart rows={projectTrend} />
          </CardContent>
        </Card>
      </div>

      {/* ---- Per-project rollup — the Trackline "Project List", from data already loaded ---- */}
      <ProjectRollup showTickets={home.tickets} rollup={myMonth.data} loading={myMonth.isLoading} periodLabel={periodLabel} audience={cardAudience} />
      </Show>

    </div>
  );
}

function FocusLane({
  hours,
  pendingCount,
  tickets,
  ticketsFailed,
  periodLabel,
  loading
}: {
  /** Null when the person's hours did not load — a dash, never "0.0h". */
  hours: number | null;
  pendingCount: number | null;
  tickets: TicketRow[];
  /** The ticket list did not load — "0 high-priority" would be a green all-clear nobody measured. */
  ticketsFailed: boolean;
  periodLabel: string;
  loading: boolean;
}) {
  const urgent = tickets.filter((ticket) => ticket.priority === "CRITICAL" || ticket.priority === "HIGH").length;
  const nextTicket = tickets.find((ticket) => ticket.status === "IN_PROGRESS") ?? tickets[0];

  if (loading) return <Skeleton className="h-[112px] w-full rounded-md" />;

  return (
    <section aria-labelledby="focus-lane-title" className="overflow-hidden rounded-md border border-border bg-card shadow-xs">
      <div className="grid lg:grid-cols-[minmax(0,1.25fr)_repeat(3,minmax(0,.72fr))]">
        <div className="relative flex min-h-[108px] flex-col justify-between overflow-hidden border-b border-border p-4 lg:border-b-0 lg:border-r">
          <div className="absolute inset-y-0 left-0 w-1 bg-primary" aria-hidden />
          <div>
            <p className="text-xs font-semibold uppercase text-primary">Focus lane</p>
            <h2 id="focus-lane-title" className="mt-1 text-base font-semibold">Your clearest next move</h2>
          </div>
          {nextTicket ? (
            <Link to={`/app/tickets?open=${nextTicket.id}`} className="group mt-3 flex min-w-0 items-center gap-2 text-sm font-medium hover:text-primary">
              <TicketIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="truncate">Continue {nextTicket.key}: {nextTicket.title}</span>
              <ArrowRight className="h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
            </Link>
          ) : (
            <Link to="/app/tickets?new=1" className="mt-3 flex items-center gap-2 text-sm font-medium text-primary">
              Plan the next piece of work <ArrowRight className="h-4 w-4" />
            </Link>
          )}
        </div>
        <FocusSignal icon={Clock3} label={`Logged hours ${periodLabel}`} value={formatHours(hours)} to="/app/history" tone="primary" />
        <FocusSignal
          icon={TicketIcon}
          label="High-priority work"
          value={ticketsFailed ? NO_VALUE : formatNumber(urgent)}
          to="/app/my-work"
          tone={signalTone(ticketsFailed ? null : urgent)}
        />
        <FocusSignal icon={CheckCircle2} label="Awaiting review" value={formatNumber(pendingCount)} to="/app/history" tone={signalTone(pendingCount)} />
      </div>
    </section>
  );
}

/** Warning when there is something to act on, success when there is measurably nothing, and the
 *  neutral primary tone when the figure did not load — unknown is not "all clear". */
function signalTone(count: number | null): "primary" | "warning" | "success" {
  if (count === null) return "primary";
  return count > 0 ? "warning" : "success";
}

function FocusSignal({ icon: Icon, label, value, to, tone }: { icon: typeof Clock3; label: string; value: string; to: string; tone: "primary" | "warning" | "success" }) {
  let toneClass = "text-primary bg-primary/10";
  if (tone === "warning") toneClass = "text-warning-foreground bg-warning/10";
  if (tone === "success") toneClass = "text-success bg-success/10";
  return (
    <Link to={to} className="group flex min-h-[88px] items-center gap-3 border-b border-border p-4 transition hover:bg-muted/50 last:border-b-0 lg:min-h-[108px] lg:border-b-0 lg:border-r lg:last:border-r-0">
      <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-md", toneClass)}><Icon className="h-4 w-4" /></span>
      <span className="min-w-0">
        <span className="block text-xl font-semibold tabular-nums">{value}</span>
        <span className="block truncate text-xs text-muted-foreground">{label}</span>
      </span>
      <ArrowRight className="ml-auto h-4 w-4 shrink-0 text-muted-foreground opacity-0 transition group-hover:translate-x-0.5 group-hover:opacity-100" />
    </Link>
  );
}

/* ================================ Hero band ================================ */

function HeroCard({ children, delay, className }: { children: React.ReactNode; delay: number; className?: string }) {
  return (
    <Enter delay={delay} duration={0.3} className={className}>
      {children}
    </Enter>
  );
}

const WEEK_SEGMENTS = [
  { key: "APPROVED", label: "Approved", bar: "bg-success", dot: "bg-success" },
  { key: "SUBMITTED", label: "Pending review", bar: "bg-warning", dot: "bg-warning" },
  { key: "REJECTED", label: "Rejected", bar: "bg-destructive", dot: "bg-destructive" },
  { key: "DRAFT", label: "Draft", bar: "bg-muted-foreground/40", dot: "bg-muted-foreground/40" }
] as const;

/** Trackline's "Overall Tasks" card, for hours: headline number + a segmented STATUS bar.
 *  Every segment also gets a labeled value row below — state is never color-alone (the
 *  green↔amber pair sits in the CVD warn band, which is only acceptable with exactly this
 *  kind of secondary encoding). */
function WeekAtAGlance({
  loading,
  hours,
  byStatus,
  pendingCount,
  daysLogged,
  workingDaysToDate,
  trend,
  projects,
  periodLabel,
  periodIn,
  audience
}: {
  loading: boolean;
  /** Whose hours these are when they are not only the viewer's ("the workspace", "your team"). */
  audience: string | null;
  /** LOGGED hours — submitted plus approved. Drafts and rejected hours have their own rows below
   *  and are never part of this number. */
  hours: number;
  projects: Array<{ label: string; hours: number }>;
  byStatus: Record<string, number>;
  pendingCount: number;
  /** Distinct days in the range that carry logged hours — the denominator for the daily average.
   *  Counted over the whole range rather than off `trend`, whose buckets group days once the range
   *  is longer than a fortnight and would otherwise flatter the average. */
  daysLogged: number;
  /** Working days in the range so far — what "weekdays logged" is out of. It was a fixed "/5",
   *  which read 3/5 on a one-day range and 18/5 over a month. */
  workingDaysToDate: number;
  /** The same series the rhythm chart uses — read here for the insight rows so this card fills its
   *  height with computed facts rather than empty space. Never a second query. */
  trend: Array<{ day: string; hours: number }>;
  periodLabel: string;
  periodIn: string;
}) {
  if (loading) return <Skeleton className="h-full min-h-56 w-full" />;
  // The bar shows EVERY state, so its segments are shares of all four together — the headline
  // (logged only) would let a draft-heavy week's bar run past 100%.
  const segments = WEEK_SEGMENTS.map((s) => ({ ...s, hours: byStatus[s.key] ?? 0 })).filter((s) => s.hours > 0);
  const total = segments.reduce((sum, s) => sum + s.hours, 0) || 1;

  // ── Insights, all derived from data already on this card — nothing invented, nothing fetched.
  // This block exists because the card is the shortest of the three in its row and stretched to a
  // tall empty gap; filling it with real facts is better than padding it with whitespace.
  const busiest = trend.reduce((best, d) => (d.hours > best.hours ? d : best), { day: "—", hours: 0 });
  const dailyAvg = daysLogged > 0 ? hours / daysLogged : 0;
  const note = periodNote(hours, pendingCount, byStatus, periodIn);

  // Three rows keeps the card the same height as its neighbours without scrolling; anything
  // beyond that is summed into one honest "+Nh across M more" line rather than truncated silently.
  const topProjects = projects.slice(0, 3);
  const restProjects = projects.slice(3).reduce((sum, p) => sum + p.hours, 0);
  // Bars are scaled against the BIGGEST project, not against the week total: with one project at
  // 0.5h of a 40h week every bar would round to an invisible sliver and the comparison — which is
  // the only thing a bar is for — would be lost.
  const topShare = topProjects[0]?.hours || 1;

  return (
    <Card className="h-full">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Clock className="h-4 w-4 text-primary" />
          <span className="first-letter:uppercase">{periodLabel}</span>
        </CardTitle>
        <CardDescription>{audience ? `Logged hours by state across ${audience}` : "Your logged hours by state"}, {periodLabel}.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-baseline justify-between">
          <p className="text-3xl font-black tabular-nums tracking-tight">{formatHours(hours)}</p>
          {pendingCount > 0 && <Badge variant="warning">{pendingCount} awaiting review</Badge>}
        </div>

        {/* 2px gaps between segments are part of the encoding, not decoration. */}
        {segments.length > 0 ? (
          <div className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full">
            {segments.map((s) => (
              <div key={s.key} className={`${s.bar} rounded-sm`} style={{ width: `${(s.hours / total) * 100}%` }} title={s.label + ": " + formatHours(s.hours)} />
            ))}
          </div>
        ) : (
          <div className="h-2.5 w-full rounded-full bg-muted" />
        )}

        <div className="grid gap-1.5">
          {WEEK_SEGMENTS.map((s) => (
            <div key={s.key} className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-2">
                <span className={`h-2 w-2 rounded-full ${s.dot}`} aria-hidden />
                {s.label}
              </span>
              <span className="font-semibold tabular-nums">{formatHours(byStatus[s.key] ?? 0)}</span>
            </div>
          ))}
        </div>

        {/* Insight band — fills the height the card was padding with blank space, and gives the
            headline number some context (a busiest day and a daily average) it lacked. */}
        <div className="mt-1 grid grid-cols-3 gap-2 border-t border-border pt-4">
          <div>
            <p className="text-lg font-bold tabular-nums leading-none">{daysLogged}<span className="text-sm font-medium text-muted-foreground">/{workingDaysToDate}</span></p>
            <p className="mt-1 text-xs text-muted-foreground">days logged, of working days so far</p>
          </div>
          <div>
            <p className="text-lg font-bold tabular-nums leading-none">{formatHours(dailyAvg)}</p>
            <p className="mt-1 text-xs text-muted-foreground">avg / logged day</p>
          </div>
          <div>
            <p className="text-lg font-bold tabular-nums leading-none">{busiest.hours > 0 ? busiest.day : "—"}</p>
            <p className="mt-1 text-xs text-muted-foreground">busiest{busiest.hours > 0 ? " · " + formatHours(busiest.hours) : ""}</p>
          </div>
        </div>

        {/* WHERE the hours went, which is the question the status split and the rhythm chart next
            to it both leave unanswered — one says what STATE the time is in, the other says WHICH
            DAY it landed on, and neither says what it was spent on. It is also the fact the weekly
            digest email leads with, so the two now agree.

            Deliberately not another chart: the card beside this one is already a chart, and a third
            visual in the same row reads as decoration. Bars-in-a-row is enough to compare four
            numbers, and the labels stay readable at a phone width. */}
        {projects.length > 0 && (
          <div className="grid gap-2 border-t border-border pt-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{audience ? "Where the hours went" : "Where your hours went"}</p>
            {topProjects.map((p) => (
              <div key={p.label} className="grid gap-1">
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="min-w-0 truncate" title={p.label}>{p.label}</span>
                  <span className="shrink-0 font-semibold tabular-nums">{formatHours(p.hours)}</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${Math.max(2, (p.hours / topShare) * 100)}%` }} />
                </div>
              </div>
            ))}
            {restProjects > 0 && (
              <p className="text-xs text-muted-foreground">
                +{formatHours(restProjects)} across {projects.length - topProjects.length} more
              </p>
            )}
          </div>
        )}

        <p className="text-sm text-muted-foreground">{note}</p>

        <Link to="/app/history" className="mt-auto inline-flex items-center gap-1 pt-1 text-sm font-semibold text-primary hover:underline">
          View history <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </CardContent>
    </Card>
  );
}

/** One sentence a screen reader can say instead of an hours chart (WCAG 1.1.1). */
function trendSummary(trend: Array<{ day: string; hours: number }>, periodLabel: string): string {
  return "Logged hours per day, " + periodLabel + ": " + trend.map((d) => d.day + " " + formatHours(d.hours)).join(", ") + ".";
}

/** The rhythm card's one-line reading of the comparison. Computed, never invented. */
function rhythmNote(hours: number, previous: number, comparisonLabel: string): string {
  if (hours >= previous) {
    if (previous === 0) return `New: nothing was logged ${comparisonLabel.replace(/^vs /, "on ")}.`;
    return `Up ${(hours - previous).toFixed(1)}h ${comparisonLabel}.`;
  }
  return `${(previous - hours).toFixed(1)}h behind, ${comparisonLabel}.`;
}

/** Trackline's "Project Track": a compact single-series chart plus a period-over-period insight
 *  strip. Single series → the title names it, no legend. */
function ActivityCard({
  loading,
  trend,
  hours,
  prevHours,
  comparisonLabel,
  periodLabel,
  audience
}: {
  loading: boolean;
  audience: string | null;
  trend: Array<{ day: string; hours: number }>;
  hours: number;
  /** Null when none of the previous period was loaded. Distinct from 0 on purpose: "nothing to
   *  compare against" and "they logged nothing" must not render as the same claim. */
  prevHours: number | null;
  /** "vs the same days last week" — printed beside the badge, not hidden in its tooltip. */
  comparisonLabel: string;
  periodLabel: string;
}) {
  if (loading) return <Skeleton className="h-full min-h-56 w-full" />;
  const comparable = prevHours != null;
  const previous = prevHours ?? 0;
  const delta = comparable ? computeTrend(hours, previous, true) : null;
  const up = hours >= previous;
  const chartSummary = trendSummary(trend, periodLabel);

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <TrendingUp className="h-4 w-4 text-primary" />
              Daily rhythm
            </CardTitle>
            <CardDescription>
              Logged hours (submitted and approved) per day{audience ? ` across ${audience}` : ""}, {periodLabel}.
            </CardDescription>
          </div>
          {delta && (
            <span className="flex shrink-0 flex-col items-end gap-0.5">
              <TrendBadge trend={delta} label={comparisonLabel} />
              <span className="text-[10px] text-muted-foreground">{comparisonLabel}</span>
            </span>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        <div className="h-36 flex-1" role="img" aria-label={chartSummary}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={trend} margin={{ top: 4, right: 0, bottom: 0, left: -28 }} accessibilityLayer>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
              <XAxis dataKey="day" stroke="hsl(var(--muted-foreground))" fontSize={11} tickLine={false} axisLine={false} />
              <YAxis stroke="hsl(var(--muted-foreground))" fontSize={11} tickLine={false} axisLine={false} />
              <Tooltip
                cursor={{ fill: "hsl(var(--muted) / 0.5)" }}
                contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 8, color: "hsl(var(--popover-foreground))" }}
              />
              <Bar dataKey="hours" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} maxBarSize={22} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        {/* The Trackline-style insight strip — computed, never invented. */}
        {comparable && (hours > 0 || previous > 0) && (
          <div
            className={`flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm ${
              up ? "bg-success/10 text-success-ink" : "bg-warning/10 text-warning-ink"
            }`}
          >
            <span>{rhythmNote(hours, previous, comparisonLabel)}</span>
            <ArrowRight className="h-4 w-4 shrink-0" />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Trackline's "Project Progress" tick-meters, on the two rates that matter here: progress
 *  toward a 40h logged week, and how much of this month's logged time has been approved. */
function ProgressCard({
  loading,
  hours,
  people,
  audience,
  workingDays,
  periodLabel,
  completion,
  totals,
  showTickets
}: {
  showTickets: boolean;
  loading: boolean;
  /** People whose hours are counted — the target is per person, so a team's target is one
   *  person's times the people who logged. 1 for the personal view. */
  people: number;
  audience: string | null;
  /** The signed-in person's LOGGED hours (submitted + approved) in the range. */
  hours: number;
  /** Mon–Fri days in the selected range UP TO TODAY. The target scales against this rather than a
   *  fixed 40h — a one-day range read as a 5% week and a month as 400% — and stops at today, so a
   *  Thursday is measured against four days, not against a Friday that has not happened. */
  workingDays: number;
  periodLabel: string;
  /** The three completion shares, counted server-side. Undefined while the rollup is in flight. */
  completion?: MyMonthRollup["completion"];
  totals?: MyMonthRollup["totals"];
}) {
  if (loading) return <Skeleton className="h-full min-h-56 w-full" />;
  // No working day yet (a range that starts today on a weekend) has no target to be measured
  // against: a dash, not 0% and not 100%.
  const target = workingDays * 8 * people;
  const peopleNote = people > 1 ? people + " people · " : "";
  const whose = audience ? "these" : "your";
  const targetPct = target > 0 ? Math.min(100, Math.round((hours / target) * 100)) : null;
  // The caption and the percentage come from the SAME server rollup, so "Xh of Yh" can never again
  // describe a different population from the percentage beside it.
  const approvedDetail = totals
    ? `${formatHours(totals.approvedHours)} approved of ${formatHours(totals.approvedHours + totals.submittedHours)} logged ${periodLabel}`
    : "Counting…";

  return (
    <Card className="h-full">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Gauge className="h-4 w-4 text-primary" />
          Progress
        </CardTitle>
        <CardDescription>Hours target, then how much of each kind of work is finished.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        <TickMeter
          label={`Target to date (${target}h · ${peopleNote}${workingDays} working ${workingDays === 1 ? "day" : "days"})`}
          percent={targetPct}
          detail={formatHours(hours) + " logged " + periodLabel}
          tone="primary"
        />

        {/* THREE BARS, ONE DEFINITION. Each is "done ÷ total" for its own kind of work, so they can
            be read against each other — hours approved, tickets closed, changes closed. A single
            combined number would hide which of the three is actually stuck. */}
        <TickMeter
          label="Timesheets approved"
          percent={completion?.timesheetPct ?? null}
          detail={approvedDetail}
          tone="success"
        />
        <Show when={showTickets}>
        <TickMeter
          label="Tickets closed"
          percent={completion?.ticketPct ?? null}
          detail={
            totals ? `${totals.tickets.closed} of ${totals.tickets.total} on ${whose} projects` : "Counting…"
          }
          tone="info"
        />
        </Show>
        {/* Absent, not zeroed, when change management is off — a bar reading 0% would claim a
            measurement of something the workspace does not do. */}
        {totals?.changes && (
          <TickMeter
            label="Changes closed"
            percent={completion?.changePct ?? null}
            detail={`${totals.changes.closed} of ${totals.changes.raised} raised on ${whose} projects`}
            tone="warning"
          />
        )}

        <p className="text-xs text-muted-foreground">
          Each bar is finished work over total work of that kind. A dash means there is nothing of that kind yet —
          which is not the same as none of it being done.
        </p>
      </CardContent>
    </Card>
  );
}

/** The Trackline dotted meter: ~36 thin ticks, filled left-to-right. Sequential (one hue) —
 *  magnitude, not identity — with the number said in text right beside it. */
function TickMeter({
  label,
  percent,
  detail,
  tone
}: {
  label: string;
  /** Null when there is nothing to divide by. Rendered as a dash, never as 0% — "no tickets yet"
   *  and "no tickets done" are different claims and only one of them is a measurement. */
  percent: number | null;
  detail: string;
  tone: "primary" | "success" | "info" | "warning";
}) {
  const TICKS = 36;
  const filled = percent === null ? 0 : Math.round((percent / 100) * TICKS);
  const fill = { primary: "bg-primary", success: "bg-success", info: "bg-info", warning: "bg-warning" }[tone];

  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-lg font-black tabular-nums">{percent === null ? <span className="text-muted-foreground">—</span> : `${percent}%`}</p>
      </div>
      {/* THE TICKS FILL THE ROW, they do not add up to it. Each was `w-1` — a quarter of a rem —
          so thirty-six of them plus their gaps measured 231px at the app's 14px root and 357px at a
          reader's 200% text zoom, which is how a meter inside a card pushed the whole dashboard
          104px wider than the window (WCAG SC 1.4.4). `flex-1` makes the row fit whatever it is
          given, at any font size and in any column, and the meter reads the same. */}
      <div className="flex w-full items-end gap-[3px]" role="img" aria-label={`${label}: ${percent === null ? "not measurable yet" : `${percent}%`}`}>
        {Array.from({ length: TICKS }, (_, i) => (
          <span key={i} className={`h-4 min-w-0 flex-1 rounded-full ${i < filled ? fill : "bg-muted"}`} />
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{detail}</p>
    </div>
  );
}

/* ============================== Day timeline ============================== */

/**
 * The user's actual day on an actual clock — possible only because entries carry real
 * start/end times and the server rejects overlapping ranges, so this is guaranteed to be a
 * clean single track. Blocks are colored by STATUS and always carry their text label.
 * The date picker walks any day present in the loaded list (the API returns the latest 100
 * entries, so recent weeks are all navigable).
 */
/**
 * Identity hues for the per-user lanes — the validated categorical palette, in its fixed order.
 * The LANE LABEL is the identity channel (every lane is named); the hue is reinforcement, which
 * is why repeating past eight users is acceptable here where it never would be in a legend-keyed
 * chart: two same-hued lanes are still two labeled rows, not one ambiguous series.
 */
const LANE_HUES = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#4a3aa7", "#e34948"];

/** Status is no longer the block's color (the USER is), so it becomes an icon + tooltip — a
 *  channel colorblind-safe by construction. */
const STATUS_GLYPH: Record<string, { Icon: typeof Check; label: string }> = {
  APPROVED: { Icon: Check, label: "Approved" },
  SUBMITTED: { Icon: Clock3, label: "Pending review" },
  REJECTED: { Icon: X, label: "Rejected" },
  DRAFT: { Icon: PencilLine, label: "Draft" }
};

type LaneStatus = "LEAVE" | "HOLIDAY" | "ABSENT";

interface DayLane {
  key: string;
  name: string;
  hours: number;
  entries: TimesheetRowLite[];
  /** 7.0.0: "On leave · PL", "Holiday · Diwali", "Not punched in" — only with the module on. */
  note?: string | null;
  noteStatus?: LaneStatus;
}

/** Empty lanes added for people off on the day; past this many the card would be a list of absences. */
const MAX_OFF_LANES = 40;

/** One user's clock row. Shared verbatim by the card and the expanded dialog so the two views
 *  can never disagree about what a block means. */
function TimelineLane({
  lane,
  hue,
  windowStart,
  span,
  hourTicks,
  showNow,
  nowMinutes,
  dense,
  onOpenEntry
}: {
  lane: DayLane;
  hue: string;
  windowStart: number;
  span: number;
  hourTicks: number[];
  showNow: boolean;
  nowMinutes: number;
  dense: boolean;
  /** Opens THAT entry. Every block used to be a `<Link to="/app/history">` — you clicked a
   *  specific 3.5h block on a specific person's lane and landed on a list of everything, having
   *  thrown away the one thing your click had said. */
  onOpenEntry: (entry: TimesheetRowLite) => void;
}) {
  const pct = (minutes: number) => ((minutes - windowStart) / span) * 100;
  return (
    <div className="grid grid-cols-[minmax(6rem,8.5rem)_minmax(0,1fr)] items-center gap-2">
      <div className="min-w-0">
        <p className="truncate text-xs font-semibold" title={lane.name}>
          <span className="mr-1.5 inline-block h-2 w-2 rounded-full align-baseline" style={{ background: hue }} aria-hidden />
          {lane.name}
        </p>
        <p className="text-[11px] tabular-nums text-muted-foreground">{lane.hours.toFixed(2)}h</p>
        {lane.note && lane.noteStatus && <LaneNote text={lane.note} status={lane.noteStatus} />}
      </div>
      <div className={`relative rounded-lg border border-border bg-muted/20 ${dense ? "h-10" : "h-12"}`}>
        {hourTicks.map((m) => (
          <span key={m} className="absolute inset-y-0 border-l border-dashed border-border/60" style={{ left: `${pct(m)}%` }} aria-hidden />
        ))}
        {showNow && nowMinutes >= windowStart && nowMinutes <= windowStart + span && (
          <span className="absolute inset-y-0 z-10 w-0.5 bg-primary" style={{ left: `${pct(nowMinutes)}%` }} aria-hidden />
        )}
        {lane.entries.map((entry) => {
          const start = toMinutes(entry.startTime);
          const end = toMinutes(entry.endTime);
          const width = Math.max(pct(end) - pct(start), 1.5);
          const glyph = STATUS_GLYPH[entry.status] ?? STATUS_GLYPH.DRAFT;
          const label = `${entry.project?.name ?? entry.activityType ?? "Entry"} · ${Number(entry.totalHours).toFixed(2)}h`;
          return (
            <button
              key={entry.id}
              type="button"
              data-testid="timeline-entry"
              onClick={() => onOpenEntry(entry)}
              className="focus-ring absolute bottom-1 top-1 flex items-center gap-1 overflow-hidden rounded-md border px-1.5 text-left text-[11px] font-medium text-foreground ring-1 ring-background transition-transform hover:z-10 hover:scale-[1.03]"
              style={{ left: `${pct(start)}%`, width: `${width}%`, background: `${hue}26`, borderColor: `${hue}8c` }}
              title={`${lane.name} · ${entry.startTime}–${entry.endTime} · ${label} · ${glyph.label} — open this entry`}
            >
              <glyph.Icon className="h-3 w-3 shrink-0 opacity-70" aria-label={glyph.label} />
              <span className="truncate">{label}</span>
            </button>
          );
        })}
        {lane.entries.length === 0 && <span className="absolute inset-0" aria-hidden />}
      </div>
    </div>
  );
}

/** The lane's day-status chip: colour + icon + words, from the shared status module. */
function LaneNote({ text, status }: { text: string; status: LaneStatus }) {
  const meta = STATUS_META[status];
  return (
    <span className={cn("status-chip mt-0.5 inline-flex max-w-full items-center gap-1 rounded px-1 text-[10px] font-semibold", meta.className)} data-testid="timeline-lane-note">
      <meta.icon className="h-2.5 w-2.5 shrink-0" aria-hidden />
      <span className="truncate">{text}</span>
    </span>
  );
}

function DayTimeline({
  entriesByDate,
  todayKey,
  rangeFrom,
  rangeTo,
  periodLabel,
  loading,
  rangeControl,
  dayStatus,
  statusPeople
}: {
  /** The page's calendar filter, rendered again inside the expanded dialog (same state). */
  rangeControl?: React.ReactNode;
  /** 7.0.0: per-person day status; undefined with the module off. */
  dayStatus?: DayStatusLookup;
  /** The people the status covers, so someone on leave gets a (labelled, empty) lane. */
  statusPeople?: Array<{ userId: string; name: string }>;
  entriesByDate: Map<string, TimesheetRowLite[]>;
  todayKey: string;
  /** The page's selected window. The timeline lives INSIDE it: its stepper and calendar cannot
   *  leave it, because the request that fed this map only asked for these days — a day outside the
   *  window would render an empty track that reads as "nobody logged anything" rather than "you
   *  are looking somewhere the page is not". */
  rangeFrom: string;
  rangeTo: string;
  periodLabel: string;
  loading: boolean;
}) {
  const maxKey = rangeTo < todayKey ? rangeTo : todayKey;
  const minKey = rangeFrom > maxKey ? maxKey : rangeFrom;

  /**
   * Open on the most recent day in the window that ACTUALLY HAS ENTRIES, falling back to its last
   * day. Anchoring blindly to the window's end was the visible half of this bug: pick "last month"
   * and the timeline opened on the 31st, which was a Sunday nobody logged against, so a month of
   * work looked like nothing at all.
   */
  const anchorKey = useMemo(() => {
    const withEntries = [...entriesByDate.entries()]
      .filter(([key, list]) => list.length > 0 && key >= minKey && key <= maxKey)
      .map(([key]) => key)
      .sort();
    return withEntries.at(-1) ?? maxKey;
  }, [entriesByDate, minKey, maxKey]);

  const [selectedKey, setSelectedKey] = useState(anchorKey);
  // Re-anchor when the page's range moves. Compared during render rather than in an effect so
  // there is no frame where the track shows one period's day under another period's heading.
  const [lastAnchor, setLastAnchor] = useState(anchorKey);
  if (lastAnchor !== anchorKey) {
    setLastAnchor(anchorKey);
    setSelectedKey(anchorKey);
  }
  const [expanded, setExpanded] = useState(false);
  const [laneSearch, setLaneSearch] = useState("");
  const [laneSort, setLaneSort] = useState<"name" | "hours">("name");
  /** The block the user clicked. Opened in place rather than navigated to: the timeline IS the
   *  context — which person, which day, which slot — and a page transition throws all three away
   *  just to show one row. The expanded dialog closes first so the entry doesn't open behind it. */
  const [openEntry, setOpenEntry] = useState<TimesheetRowLite | null>(null);
  const showEntry = (entry: TimesheetRowLite) => {
    setExpanded(false);
    setOpenEntry(entry);
  };
  const isToday = selectedKey === todayKey;
  const entries = entriesByDate.get(selectedKey) ?? [];
  const dayHours = entries.reduce((sum, e) => sum + Number(e.totalHours ?? 0), 0);

  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  // Window defaults to the 07:00–19:00 working day and stretches to fit early/late entries.
  let windowStart = 7 * 60;
  let windowEnd = 19 * 60;
  for (const entry of entries) {
    windowStart = Math.min(windowStart, Math.floor(toMinutes(entry.startTime) / 60) * 60);
    windowEnd = Math.max(windowEnd, Math.ceil(toMinutes(entry.endTime) / 60) * 60);
  }
  const span = windowEnd - windowStart;
  const pct = (minutes: number) => ((minutes - windowStart) / span) * 100;

  const hourTicks: number[] = [];
  for (let m = windowStart; m <= windowEnd; m += 120) hourTicks.push(m);

  // One lane per person. The approver's list endpoint returns everyone they can see, which is
  // what used to pile every user onto one track; an employee's own list has no `user` and
  // collapses to a single "My entries" lane — same code path, no role branch.
  const laneMap = new Map<string, DayLane>();
  for (const entry of entries) {
    const key = entry.user?.id ?? entry.userId ?? "me";
    let lane = laneMap.get(key);
    if (!lane) {
      lane = { key, name: entry.user?.name ?? "My entries", hours: 0, entries: [] };
      laneMap.set(key, lane);
    }
    lane.hours += Number(entry.totalHours ?? 0);
    lane.entries.push(entry);
  }
  if (dayStatus) {
    const noteFor = (id: string) => {
      const day = dayStatus.get(id, selectedKey);
      const note = laneLabel(day, dayStatus.attendanceEnabled);
      if (!note || !day) return null;
      let status: LaneStatus = "LEAVE";
      if (day.status === "HOLIDAY") status = "HOLIDAY";
      else if (day.status === "ABSENT" && !day.halfDay) status = "ABSENT";
      return { note, status };
    };
    for (const lane of laneMap.values()) {
      const n = noteFor(lane.key);
      if (n) Object.assign(lane, { note: n.note, noteStatus: n.status });
    }
    // People off for the whole day get a lane of their own, so "nobody logged" reads as "on leave".
    let added = 0;
    for (const person of statusPeople ?? []) {
      if (laneMap.has(person.userId) || added >= MAX_OFF_LANES) continue;
      const day = dayStatus.get(person.userId, selectedKey);
      if (day?.status !== "LEAVE" && day?.status !== "HOLIDAY") continue;
      const n = noteFor(person.userId);
      laneMap.set(person.userId, { key: person.userId, name: person.name, hours: 0, entries: [], note: n?.note, noteStatus: n?.status });
      added += 1;
    }
  }
  const lanes = [...laneMap.values()].sort((a, b) => a.name.localeCompare(b.name));
  // Hue is assigned from the day's name-sorted order and looked up by lane key, so the dialog's
  // filter/sort can never recolor a person mid-session.
  const laneHue = new Map(lanes.map((lane, i) => [lane.key, LANE_HUES[i % LANE_HUES.length]]));

  const search = laneSearch.trim().toLowerCase();
  const dialogLanes = lanes
    .filter((lane) => !search || lane.name.toLowerCase().includes(search))
    .sort((a, b) => (laneSort === "hours" ? b.hours - a.hours : a.name.localeCompare(b.name)));

  const statusesInDay = Object.keys(STATUS_GLYPH).filter((s) => entries.some((e) => e.status === s));

  /**
   * Every day in the page's window that has something on it. This is what the day strip renders
   * and what the description counts — one pass, so the two can never disagree.
   */
  const daysInWindow = useMemo(() => {
    return [...entriesByDate.entries()]
      .filter(([key, list]) => list.length > 0 && key >= minKey && key <= maxKey)
      .map(([key, list]) => {
        const [y, m, d] = key.split("-").map(Number);
        const date = new Date(y, (m || 1) - 1, d || 1);
        return {
          key,
          entries: list.length,
          hours: list.reduce((sum, e) => sum + Number(e.totalHours ?? 0), 0),
          weekday: date.toLocaleDateString(undefined, { weekday: "short" }),
          label: date.toLocaleDateString(undefined, { day: "numeric", month: "short" })
        };
      })
      .sort((a, b) => a.key.localeCompare(b.key));
  }, [entriesByDate, minKey, maxKey]);

  const entriesInWindow = daysInWindow.reduce((sum, day) => sum + day.entries, 0);

  const [sy, sm, sd] = selectedKey.split("-").map(Number);
  const selectedLabel = new Date(sy, (sm || 1) - 1, sd || 1).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short"
  });

  return (
    <Card>
      {/* Stacks title-over-controls on phones, splits left/right from lg up. Explicit flex-row
          on the wide branch — CardHeader's base is flex-col, and `flex` alone inherits that
          direction, which is what previously centered the whole header. */}
      <CardHeader className="flex flex-col gap-3 space-y-0 pb-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 lg:flex-1">
          <CardTitle className="flex items-center gap-2 text-base">
            <CalendarClock className="h-4 w-4 text-primary" />
            Day timeline
          </CardTitle>
          <CardDescription>
            One lane per person, one color per person — status is the icon on each block. Follows the
            date range at the top of the page, and shows only the people you are entitled to see.
            {daysInWindow.length > 0 && (
              <>
                {" "}
                <span className="font-medium text-foreground">
                  {entriesInWindow} {entriesInWindow === 1 ? "entry" : "entries"} across{" "}
                  {daysInWindow.length} {daysInWindow.length === 1 ? "day" : "days"}
                </span>{" "}
                in this period.
              </>
            )}
          </CardDescription>
        </div>
        {/* Three controls, one row. The prev/next stepper and the second date picker that used to
            sit here are gone — the page has ONE calendar now, at the top, and this card follows it. */}
        <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:justify-end">
          <Badge variant={dayHours > 0 ? "success" : "muted"} className="whitespace-nowrap">
            {dayHours.toFixed(2)}h {isToday ? "today" : `on ${selectedLabel}`}
          </Badge>
          <Button asChild size="sm" variant="outline">
            <Link to="/app/timesheet"><CalendarPlus2 className="h-3.5 w-3.5" />Add</Link>
          </Button>
          {/* Icon-only: the labeled version was wide enough to wrap onto its own lonely row at
              laptop widths, which read as misplacement rather than a control. */}
          <Button
            size="icon"
            variant="outline"
            className="h-8 w-8"
            onClick={() => setExpanded(true)}
            aria-label="Expand the timeline"
            title="Expand the timeline"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="grid gap-3">
        {/*
          THE DAY STRIP — which day inside the page's range this track is showing.
          It replaces the second calendar this card used to carry. Every chip comes from the
          selected range, so there is nothing here to pick that the range does not already cover,
          and a day with no work never appears at all — the old picker would happily land you on
          one and render an empty track that read as "nobody logged anything".
        */}
        {!loading && daysInWindow.length > 1 && (
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
            {daysInWindow.map((day) => {
              const active = day.key === selectedKey;
              return (
                <button
                  key={day.key}
                  type="button"
                  // The day's date key, for anything that must pick a chip by DATE — its visible label
                  // is locale-formatted ("Sep 30" here, "30 Sept" elsewhere) and is no address.
                  data-timeline-day={day.key}
                  onClick={() => setSelectedKey(day.key)}
                  aria-current={active ? "true" : undefined}
                  className={cn(
                    "shrink-0 rounded-lg border px-2.5 py-1.5 text-left transition-colors",
                    active
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border text-muted-foreground hover:bg-muted"
                  )}
                >
                  <span className="block text-[10px] font-semibold uppercase tracking-wide">
                    {day.weekday} {day.key === todayKey && "· today"}
                  </span>
                  <span className="block text-sm font-medium tabular-nums text-foreground">{day.label}</span>
                  <span className="block text-[11px] tabular-nums">
                    {day.hours.toFixed(1)}h · {day.entries}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {loading ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <div className="overflow-x-auto">
            <div className="min-w-[560px]">
              {/* Hour axis, gutter-aligned with the lanes below. Edge labels anchor inward
                  (first left-aligned, last right-aligned) instead of centering on the tick —
                  a centered edge label hangs half outside the container, which manifested as
                  a phantom horizontal scrollbar. */}
              <div className="grid grid-cols-[minmax(6rem,8.5rem)_minmax(0,1fr)] gap-2">
                <div aria-hidden />
                <div className="relative h-5 text-[11px] text-muted-foreground">
                  {hourTicks.map((m, i) => (
                    <span
                      key={m}
                      className={`absolute tabular-nums ${i === 0 ? "" : i === hourTicks.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`}
                      style={{ left: `${pct(m)}%` }}
                    >
                      {String(Math.floor(m / 60)).padStart(2, "0")}:00
                    </span>
                  ))}
                </div>
              </div>

              {/* Capped at ~4 lanes tall; beyond that the card scrolls internally rather than
                  growing — this is the "many users" case the expand dialog exists for. */}
              <div className="max-h-54 space-y-2 overflow-y-auto pr-1" data-testid="day-timeline-track">
                {lanes.map((lane) => (
                  <TimelineLane
                    key={lane.key}
                    lane={lane}
                    hue={laneHue.get(lane.key)!}
                    windowStart={windowStart}
                    span={span}
                    hourTicks={hourTicks}
                    showNow={isToday}
                    nowMinutes={nowMinutes}
                    dense
                    onOpenEntry={showEntry}
                  />
                ))}

                {entries.length === 0 && (
                  <EmptyState
                    compact
                    title={isToday ? "Nothing logged yet today" : `Nothing logged on ${selectedLabel}`}
                    action={
                      isToday ? (
                        <Button asChild variant="outline" size="sm" className="h-[44px]">
                          <Link to="/app/timesheet">Log your first entry</Link>
                        </Button>
                      ) : undefined
                    }
                  />
                )}
              </div>

              {/* Status key — icons carry status now that color carries identity */}
              {statusesInDay.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-3 text-xs text-muted-foreground">
                  {statusesInDay.map((s) => {
                    const glyph = STATUS_GLYPH[s];
                    return (
                      <span key={s} className="inline-flex items-center gap-1.5">
                        <glyph.Icon className="h-3 w-3" aria-hidden />
                        {glyph.label}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </CardContent>

      {/* Full-width day view. Radix supplies every requested close affordance natively:
          the X in DialogContent, Esc, and click-outside all call onOpenChange(false). */}
      <Dialog
        open={expanded}
        onOpenChange={(open) => {
          setExpanded(open);
          if (!open) setLaneSearch("");
        }}
      >
        <DialogContent className="w-[96vw] max-w-[min(96vw,1400px)]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-primary" />
              Day timeline — {selectedLabel}
            </DialogTitle>
            <DialogDescription>
              {lanes.length} {lanes.length === 1 ? "person" : "people"} · {dayHours.toFixed(2)}h logged. Click a block to open that entry in full.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            {rangeControl}
            <Input
              value={laneSearch}
              onChange={(e) => setLaneSearch(e.target.value)}
              placeholder="Filter people…"
              className="h-8 w-56"
            />
            <Select value={laneSort} onValueChange={(v) => setLaneSort(v as "name" | "hours")}>
              <SelectTrigger className="h-8 w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="name">Name A–Z</SelectItem>
                <SelectItem value="hours">Most hours</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="overflow-x-auto">
            <div className="min-w-[640px]">
              <div className="grid grid-cols-[minmax(6rem,8.5rem)_minmax(0,1fr)] gap-2">
                <div aria-hidden />
                <div className="relative h-5 text-[11px] text-muted-foreground">
                  {hourTicks.map((m, i) => (
                    <span
                      key={m}
                      className={`absolute tabular-nums ${i === 0 ? "" : i === hourTicks.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`}
                      style={{ left: `${pct(m)}%` }}
                    >
                      {String(Math.floor(m / 60)).padStart(2, "0")}:00
                    </span>
                  ))}
                </div>
              </div>
              <div className="max-h-[62vh] space-y-2.5 overflow-y-auto pr-1">
                {dialogLanes.map((lane) => (
                  <TimelineLane
                    key={lane.key}
                    lane={lane}
                    hue={laneHue.get(lane.key)!}
                    windowStart={windowStart}
                    span={span}
                    hourTicks={hourTicks}
                    showNow={isToday}
                    nowMinutes={nowMinutes}
                    dense={false}
                    onOpenEntry={showEntry}
                  />
                ))}
                {dialogLanes.length === 0 && (
                  <div className="flex h-16 items-center justify-center rounded-lg border border-border bg-muted/20 text-sm text-muted-foreground">
                    {lanes.length === 0 ? `Nothing logged on ${selectedLabel}.` : "No one matches that filter."}
                  </div>
                )}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* The clicked block, in full — task, notes, attachments as downloadable links, and (for a
          manager or super admin, per the server's own rule) an edit form. Rendered here rather
          than behind a navigation so the day, the person and the slot the user clicked are still
          on screen behind it. */}
      <TimesheetEntryDialog
        entryId={openEntry?.id ?? null}
        initialEntry={openEntry}
        onClose={() => setOpenEntry(null)}
      />
    </Card>
  );
}

/* ============================== Project rollup ============================== */

/** Rows per page for the project rollup. Deliberately client-side (unlike the verification log):
 *  this list is bounded by the projects one person logged against in a single month, and the data
 *  is already in memory from the timesheet query — a server round trip per page would be slower
 *  and buy nothing. */
const ROLLUP_PAGE_SIZE = 10;

/**
 * What share of this project's tickets are finished.
 *
 * Null — never 0 — when there is nothing to divide: no tickets at all, or the counts have not arrived
 * yet. "None of your tickets here are done" and "you have no tickets here" are different facts, and a
 * dashboard that renders both as 0% is the kind that gets quoted in a meeting.
 */
/** The rollup's footnote: only the counts it shows are snapshots. */
function countsNote(tickets: boolean, changes: boolean): string {
  const kinds = [tickets && "ticket", changes && "change"].filter(Boolean).join(" and ");
  return kinds ? ` ${kinds.charAt(0).toUpperCase()}${kinds.slice(1)} counts are a snapshot of now, not of the period.` : "";
}

function ProjectRollup({
  showTickets,
  rollup,
  loading,
  periodLabel,
  audience
}: {
  showTickets: boolean;
  rollup: MyMonthRollup | undefined;
  loading: boolean;
  periodLabel: string;
  /** Set when the hours are a team's rather than the viewer's — see `teamView` on the page. */
  audience: string | null;
}) {
  // Cards or table — only one of them is rendered. See useCardLayout for the measurement.
  // The phone design draws cards up to the width of its own frame: ten columns do not fit a small tablet either.
  const phone = usePhoneFrame();
  const cardLayout = useCardLayout() || phone;
  const [page, setPage] = useState(1);
  const rows = rollup?.projects ?? [];
  const showChanges = Boolean(rollup?.totals.changes);
  const pageCount = Math.max(1, Math.ceil(rows.length / ROLLUP_PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageRows = rows.slice((safePage - 1) * ROLLUP_PAGE_SIZE, safePage * ROLLUP_PAGE_SIZE);
  const firstShown = rows.length === 0 ? 0 : (safePage - 1) * ROLLUP_PAGE_SIZE + 1;
  const lastShown = Math.min(safePage * ROLLUP_PAGE_SIZE, rows.length);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <FolderKanban className="h-4 w-4 text-primary" />
          {audience ? "Projects" : "My projects"}, <span className="lowercase">{periodLabel}</span>
        </CardTitle>
        <CardDescription>
          {audience
            ? `Every project you are assigned to or ${audience} logged against ${periodPhrase(periodLabel)} — hours across ${audience},`
            : `Every project you are assigned to or have logged against ${periodPhrase(periodLabel)} — hours,`} approval progress{showTickets ? ", how each project's tickets stand" : ""}{showChanges ? ", and the changes raised against it" : ""}. Counted server-side over
          the whole period, so a busy one cannot push a project off the list.{countsNote(showTickets, showChanges)}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-32 w-full" />
        ) : rows.length === 0 ? (
          <EmptyState
            compact
            title={`Nothing logged ${periodPhrase(periodLabel)}`}
            description="No projects assigned yet, and no hours logged."
            action={
              <Button asChild variant="outline" size="sm" className="h-[44px]">
                <Link to="/app/timesheet">Log your first entry</Link>
              </Button>
            }
          />
        ) : (
          <>
            {/* Desktop table / mobile cards — same dual rendering the Tickets page uses. */}
            {!cardLayout && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-muted-foreground">
                    <tr>
                      <th className="p-2 font-medium">Project</th>
                      <th className="p-2 text-right font-medium">Hours</th>
                      <th className="p-2 text-right font-medium">Entries</th>
                      <Show when={showTickets}>
                      <th className="p-2 text-right font-medium">Open</th>
                      <th className="p-2 text-right font-medium">Closed</th>
                      <th className="p-2 text-right font-medium">Done</th>
                      </Show>
                      {showChanges && <th className="p-2 text-right font-medium">Changes</th>}
                      {showChanges && <th className="p-2 text-right font-medium">CM done</th>}
                      <th className="whitespace-nowrap p-2 pl-5 text-right font-medium">Last entry</th>
                      <th className="w-[20%] p-2 pl-6 font-medium">Approved</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map((row) => {
                      const approvedPct = row.monthHours > 0 ? Math.round((row.approvedHours / row.monthHours) * 100) : null;
                      const ticketTotal = row.tickets.open + row.tickets.closed;
                      const donePct = ticketTotal > 0 ? Math.round((row.tickets.closed / ticketTotal) * 100) : null;
                      const cmDonePct = row.changes && row.changes.raised > 0 ? Math.round((row.changes.closed / row.changes.raised) * 100) : null;
                      return (
                        <tr key={row.id} className="border-t border-border align-middle">
                          <td className="p-2">
                            <span className="font-medium">{row.name}</span>
                            {row.code && <span className="ml-2 font-mono text-xs text-muted-foreground">{row.code}</span>}
                            {/* Says why a zero-hour row is here at all — without it an untouched project
                                reads as a bug rather than as something you are responsible for. */}
                            {row.entries === 0 && <Badge variant="muted" className="ml-2">assigned</Badge>}
                          </td>
                          <td className="p-2 text-right font-semibold tabular-nums">{formatHours(row.monthHours)}</td>
                          <td className="p-2 text-right tabular-nums text-muted-foreground">{row.entries}</td>
                          <Show when={showTickets}>
                          <td className="p-2 text-right" data-testid="rollup-open">
                            {row.tickets.open > 0 ? (
                              <HoverTip>
                                <HoverTipTrigger asChild>
                                  <Badge variant="info"><TicketIcon className="mr-1 h-3 w-3" />{row.tickets.open}</Badge>
                                </HoverTipTrigger>
                                <HoverTipContent>{row.tickets.mineOpen} of these are assigned to you</HoverTipContent>
                              </HoverTip>
                            ) : (
                              <span className="text-muted-foreground">0</span>
                            )}
                          </td>
                          <td className="p-2 text-right" data-testid="rollup-closed">
                            {row.tickets.closed > 0 ? (
                              <HoverTip>
                                <HoverTipTrigger asChild>
                                  <Badge variant="success"><CheckCircle2 className="mr-1 h-3 w-3" />{row.tickets.closed}</Badge>
                                </HoverTipTrigger>
                                <HoverTipContent>{row.tickets.mineClosed} of these are assigned to you</HoverTipContent>
                              </HoverTip>
                            ) : (
                              <span className="text-muted-foreground">0</span>
                            )}
                          </td>
                          {/* An em dash rather than 0% when there is nothing to divide: "none of these
                              tickets are done" and "there are no tickets here" are different facts. */}
                          <td className="p-2 text-right text-xs font-semibold tabular-nums" data-testid="rollup-done">
                            {donePct === null ? <span className="font-normal text-muted-foreground">—</span> : `${donePct}%`}
                          </td>
                          </Show>
                          {showChanges && (
                            <td className="p-2 text-right" data-testid="rollup-changes">
                              {row.changes && row.changes.raised > 0 ? (
                                <Badge variant="warning"><GitPullRequestArrow className="mr-1 h-3 w-3" />{row.changes.raised}</Badge>
                              ) : (
                                <span className="text-muted-foreground">0</span>
                              )}
                            </td>
                          )}
                          {showChanges && (
                            <td className="p-2 text-right text-xs font-semibold tabular-nums">
                              {cmDonePct === null ? <span className="font-normal text-muted-foreground">—</span> : `${cmDonePct}%`}
                            </td>
                          )}
                          <td className="whitespace-nowrap p-2 pl-5 text-right tabular-nums text-muted-foreground">{formatDate(row.lastDate)}</td>
                          <td className="p-2 pl-6">
                            <div className="flex items-center gap-2">
                              <Progress value={approvedPct ?? 0} className="h-1.5" />
                              <span className="w-9 text-right text-xs font-semibold tabular-nums">
                                {approvedPct === null ? <span className="font-normal text-muted-foreground">—</span> : `${approvedPct}%`}
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {cardLayout && (
              <div className={cn("grid gap-2", phone && "sm:grid-cols-2")}>
                {pageRows.map((row) => {
                  const approvedPct = row.monthHours > 0 ? Math.round((row.approvedHours / row.monthHours) * 100) : null;
                  const ticketTotal = row.tickets.open + row.tickets.closed;
                  const donePct = ticketTotal > 0 ? Math.round((row.tickets.closed / ticketTotal) * 100) : null;
                  return (
                    <div key={row.id} className="rounded-lg border border-border p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="min-w-0 truncate font-medium">{row.name}</p>
                        <span className="font-semibold tabular-nums">{formatHours(row.monthHours)}</span>
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <Progress value={approvedPct ?? 0} className="h-1.5" />
                        <span className="text-xs font-semibold tabular-nums">{approvedPct === null ? "—" : `${approvedPct}%`}</span>
                      </div>
                      <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                        <span>{row.entries} entries · last {formatDate(row.lastDate)}</span>
                        <span className="flex items-center gap-1.5">
                          <Show when={showTickets}>
                          {row.tickets.open > 0 && <Badge variant="info">{row.tickets.open} open</Badge>}
                          {row.tickets.closed > 0 && <Badge variant="success">{row.tickets.closed} closed</Badge>}
                          </Show>
                          {row.changes && row.changes.raised > 0 && <Badge variant="warning">{row.changes.raised} CM</Badge>}
                          <Show when={showTickets && donePct !== null}><span className="font-semibold tabular-nums">{donePct}% done</span></Show>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Stated rather than silent — the server caps the list, and a card that quietly drops
                projects is the bug this whole route was written to fix. */}
            {rollup?.truncated && (
              <p className="mt-3 text-xs text-muted-foreground">
                Showing the busiest projects only — this account is on more than the card can list.
              </p>
            )}

            {/* Only surfaces once there's more than one page — a footer under three rows is
                noise. Same visual shape as DataTable's footer for consistency. */}
            {pageCount > 1 && (
              <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-muted-foreground">
                  Showing {firstShown}-{lastShown} of {rows.length}
                </p>
                <div className="flex items-center gap-2">
                  <Button variant="outline" size="sm" aria-label="Previous page" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={safePage <= 1}>
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </Button>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    Page {safePage} of {pageCount}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label="Next page"
                    onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                    disabled={safePage >= pageCount}
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/* ============================== Banners (unchanged behavior) ============================== */

/** Which of the three things the banner is currently saying — the half of its dismissal
 *  signature that is not the date, so moving between these states brings the banner back. */
function describeDailyState(status?: { hours: number; escalated: boolean }): string {
  if (!status) return "none";
  if (status.escalated) return "escalated";
  return status.hours > 0 ? "logged" : "empty";
}

function DailyStatusBanner({
  status,
  loading
}: {
  status?: { hours: number; entries: number; reminderReceived: boolean; escalated: boolean; date: string };
  loading: boolean;
}) {
  /**
   * The signature is the DAY plus the state being reported, so closing this is consent to hide
   * today's message and nothing more. Miss a different day, or move from "not logged" to
   * "escalated", and the banner returns on its own — which is the whole point, because this is the
   * notice that says an SLA is running.
   *
   * Hooks run before the early returns below, because they must: React requires an unconditional
   * hook order, and `loading` flips on the first render.
   */
  const dailyState = describeDailyState(status);
  const signature = status ? `${status.date}:${dailyState}` : null;
  const { dismissed, dismiss } = useDismissed("dashboard.daily-status", signature);
  const today = useMyToday();

  if (loading || !status || dismissed) return null;

  const logged = status.hours > 0;
  // Nobody is asked for today's time on a day off, unless a reminder did go out.
  if (dailyState === "empty" && !status.reminderReceived && (today.isLoading || restsToday(today.data))) return null;

  if (status.escalated) {
    return (
      <Alert variant="destructive" onDismiss={dismiss} dismissLabel="Dismiss this escalation notice for today">
        <AlertTriangle />
        <AlertTitle>Action required — yesterday's log was escalated</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">
          <span>You missed yesterday's timesheet and it's now visible to your manager. Catch up and file today's entry before 5 PM to avoid an SLA breach.</span>
          <Button asChild size="sm" variant="destructive">
            <Link to="/app/timesheet"><Send className="h-4 w-4" />Catch up now</Link>
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (!logged) {
    return (
      <Alert variant={status.reminderReceived ? "warning" : "info"} onDismiss={dismiss} dismissLabel="Dismiss today's reminder">
        <Clock />
        <AlertTitle>
          {status.reminderReceived
            ? "Daily reminder sent — log today's time"
            : `No entry for ${status.date} yet`}
        </AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">
          <span>
            {status.reminderReceived
              ? "You'll get an escalation tomorrow morning if today stays empty. Two minutes now and it's done."
              : "Capture today's work to keep the chain clean — your manager sees it instantly."}
          </span>
          <Button asChild size="sm">
            <Link to="/app/timesheet"><Send className="h-4 w-4" />Log time</Link>
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert variant="success" onDismiss={dismiss} dismissLabel="Dismiss this confirmation">
      <CheckCircle2 />
      <AlertTitle>Today's timesheet is logged</AlertTitle>
      <AlertDescription>
        {formatHours(status.hours)} captured across {status.entries} {status.entries === 1 ? "entry" : "entries"}. Nice.
      </AlertDescription>
    </Alert>
  );
}

function MyTicketsBanner({ tickets, loading }: { tickets?: TicketRow[]; loading: boolean }) {
  const overdue = tickets?.filter((t) => t.slaBreachAt).length ?? 0;
  /**
   * Keyed on the COUNTS rather than on the day: a ticket banner that came back every morning would
   * be nagging, but one that stayed hidden after a sixth ticket landed — or after one of them went
   * overdue — would be hiding new information. Counts change, the banner returns.
   */
  const signature = tickets ? `${tickets.length}:${overdue}` : null;
  const { dismissed, dismiss } = useDismissed("dashboard.my-tickets", signature);

  if (loading || !tickets || tickets.length === 0 || dismissed) return null;

  return (
    <Alert variant={overdue > 0 ? "destructive" : "info"} onDismiss={dismiss} dismissLabel="Dismiss this ticket notice">
      <TicketIcon />
      <AlertTitle>
        {tickets.length} open ticket{tickets.length === 1 ? "" : "s"} assigned to you
        {overdue > 0 ? ` — ${overdue} overdue` : ""}
      </AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>Bugs and tasks waiting on you.</span>
        <Button asChild size="sm" variant={overdue > 0 ? "destructive" : "default"}>
          <Link to="/app/tickets"><TicketIcon className="h-4 w-4" />View tickets</Link>
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function WorkforceSnapshot({
  showTickets,
  data,
  periodLabel,
  periodIn,
  comparisonLabel
}: {
  showTickets: boolean;
  data: AdminSummary;
  periodLabel: string;
  periodIn: string;
  comparisonLabel: string;
}) {
  const w = data.workforce;
  // Null, not a red 0%, when nobody is in the workforce — a share of nobody is not a measurement.
  const percent = w.loggedPct;
  let badgeVariant: "success" | "warning" | "destructive" | "muted" = "muted";
  if (percent !== null) badgeVariant = percent >= 80 ? "success" : "warning";
  if (percent !== null && percent < 50) badgeVariant = "destructive";

  const vsPrev = computeTrend(w.logged, w.loggedPrev, true);
  const notFilledTrend = computeTrend(w.notLogged, Math.max(0, w.population - w.loggedPrev), false);
  // People logging per working day, against the year-to-date figure in the same unit and over the
  // same people. It compared distinct people across a whole range with a per-calendar-day average.
  const vsYtd = w.avgPerWorkingDay !== null && w.ytdAvgPerWorkingDay !== null ? computeTrend(w.avgPerWorkingDay, w.ytdAvgPerWorkingDay, true) : null;
  const remindersTrend = computeTrend(data.remindersSent, data.remindersSentPrev, false);
  const escalationsTrend = computeTrend(data.escalationsSent, data.escalationsSentPrev, false);
  // More tickets raised is not good news and not bad news on its own, so it carries no colour;
  // closing more is good, and both change figures follow the same reading.
  const ticketsRaisedTrend = computeTrend(data.ticketsRaised, data.ticketsRaisedPrev, null);
  const ticketsClosedTrend = computeTrend(data.ticketsClosed, data.ticketsClosedPrev, true);
  const changesRaisedTrend = data.changesRaised === null ? null : computeTrend(data.changesRaised, data.changesRaisedPrev ?? 0, null);
  const changesClosedTrend = data.changesClosed === null ? null : computeTrend(data.changesClosed, data.changesClosedPrev ?? 0, true);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-3">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2 text-base">
            <Users2 className="h-4 w-4 text-primary" />
            <span className="first-letter:uppercase">{periodLabel}</span> across the workforce
          </CardTitle>
          <CardDescription>
            {w.logged} of {w.population} active employees &amp; team leads have logged something {periodIn}. AI agents and
            deactivated people are not in either number. Changes are {comparisonLabel}.
          </CardDescription>
        </div>
        <Badge variant={badgeVariant}>{formatPercent(percent)}</Badge>
      </CardHeader>
      <CardContent className="grid gap-4">
        <Progress value={percent ?? 0} className={percent !== null && percent < 50 ? "[&>div]:bg-destructive" : percent !== null && percent < 80 ? "[&>div]:bg-warning" : ""} />
        <div className="grid grid-cols-2 gap-2.5 text-sm sm:grid-cols-5">
          <SnapshotStat label="Logged" value={formatNumber(w.logged)} trend={vsPrev} trendLabel={comparisonLabel} />
          <SnapshotStat label="Not yet filled" value={formatNumber(w.notLogged)} trend={notFilledTrend} trendLabel={comparisonLabel} />
          <SnapshotStat label="Reminders sent" value={formatNumber(data.remindersSent)} trend={remindersTrend} trendLabel={comparisonLabel} />
          <SnapshotStat label="Escalations" value={formatNumber(data.escalationsSent)} trend={escalationsTrend} trendLabel={comparisonLabel} />
          <SnapshotStat
            label="Logging per working day"
            value={formatNumber(w.avgPerWorkingDay, 1)}
            trend={vsYtd}
            trendLabel={`vs ${formatNumber(w.ytdAvgPerWorkingDay, 1)} year to date`}
          />
        </div>

        {/* The other two kinds of work the workforce did in this period. Same boundary and same
            comparison as the row above, so the three read as one picture rather than three widgets
            that happen to share a card. */}
        <div className="grid grid-cols-2 gap-2.5 text-sm sm:grid-cols-4">
          <Show when={showTickets}>
          <SnapshotStat label="Tickets raised" value={formatNumber(data.ticketsRaised)} trend={ticketsRaisedTrend} trendLabel={comparisonLabel} />
          <SnapshotStat label="Tickets closed" value={formatNumber(data.ticketsClosed)} trend={ticketsClosedTrend} trendLabel={comparisonLabel} />
          </Show>
          {/* Absent, not zeroed, when change management is off. */}
          {data.changesRaised !== null && (
            <SnapshotStat label="Changes raised" value={formatNumber(data.changesRaised)} trend={changesRaisedTrend} trendLabel={comparisonLabel} />
          )}
          {data.changesClosed !== null && (
            <SnapshotStat label="Changes closed" value={formatNumber(data.changesClosed)} trend={changesClosedTrend} trendLabel={comparisonLabel} />
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function SnapshotStat({ label, value, trend, trendLabel }: { label: string; value: string | number; trend: Trend | null; trendLabel: string }) {
  return (
    <div className="rounded-lg border border-border bg-muted/30 p-2.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="mt-1 flex items-center justify-between gap-1">
        <p className="text-lg font-bold tabular-nums">{value}</p>
        {trend && <TrendBadge trend={trend} label={trendLabel} />}
      </div>
      {/* The comparison is printed, not left in the badge's tooltip — there is no hover on a phone. */}
      {trend && <p className="mt-0.5 text-[10px] leading-tight text-muted-foreground">{trendLabel}</p>}
    </div>
  );
}
