/**
 * Team calendar (Week and Month): leave AND attendance, per person per day.
 *
 * Data: the server's own verdicts. GET /attendance/day-grid?punches=1 gives each visible person's day
 * (weekend / holiday / leave / present / absent / not yet, with punch times), GET /leave/team adds
 * pending requests and the busy-day hatch. Nothing here re-decides a status or the attendance %:
 * lib/attendance-rollup.ts folds the server statuses with the same definition the analytics use.
 *
 * Layout: from 768px a table with a sticky person column, a sticky attendance % column and a team
 * presence bar under every day. Below 768px each person is a card with a mini calendar, so nothing
 * scrolls sideways.
 *
 * Scale: rows come from GET /attendance/day-grid?scope=team — Team's scope, narrowed by the filter
 * bar (department / manager / location), sorted, grouped and PAGED by the server. The KPIs, the
 * group subtotals and the "Team in" bars are the server's figures over every filtered person, not
 * the page. Export CSV walks every page of the same filtered read.
 */
import { runInBackground } from "../../lib/run-in-background";
import { useQuery } from "@tanstack/react-query";
import { CalendarRange, ChevronLeft, ChevronRight, Download, Loader2 } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { runsByGroup, type TeamFiltersApi } from "../../lib/team-filters";
import { TablePager } from "../UserBulkToolbar";
import { GroupHeader } from "./TeamViews";
import { TeamFilterBar } from "./TeamFilterBar";
import { addDayKeys, mondayIndex, monthBounds, monthLabel, monthOf, shiftMonth, WEEKDAY_HEADERS, weekDays } from "../../lib/attendance-calendar";
import { cellFor, presenceOn, rollupPerson, rollupTeam, type Cell, type CellKind, type Lateness } from "../../lib/attendance-rollup";
import { teamAttendanceCsv } from "../../lib/attendance-export";
import { AUTO_CLOSED_LABEL, AUTO_CLOSED_TOOLTIP } from "../../lib/auto-punch-out";
import { downloadText } from "../../lib/csv-export";
import { STATUS_META, type StatusKey } from "../../lib/attendance-status";
import { dayLoads, leaveCellTitle, portionOn, teamMatrix } from "../../lib/leave-ui";
import { cn } from "../../lib/utils";
import { calendarCoverageMarks } from "../../lib/absence-insights";
import { attendanceApi, type DayGridDay, type DayGridResponse, type OrgFacts, type TeamGridParams, type WorkTotals } from "../../services/attendance-api";
import { leaveApi } from "../../services/leave-api";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Skeleton } from "../ui/skeleton";
import { CardError, PersonAvatar, Segmented, SectionCard, todayKey } from "./attendance-ui";
import { CelebrationsStrip } from "./Celebrations";
import { useWfhTeam } from "./WorkFromHome";

type Span = "week" | "month";

const shortLabel = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const isWeekend = (key: string) => [0, 6].includes(new Date(`${key}T12:00:00Z`).getUTCDay());

/** How each cell kind looks: a status class (colour tokens), a letter and a word, so colour is never alone. */
const KIND: Record<CellKind, { status: StatusKey | null; letter: string; label: string; dashed?: boolean }> = {
  PRESENT: { status: "PRESENT", letter: "P", label: "Present" },
  LATE: { status: "LATE", letter: "L", label: "Late" },
  HALF: { status: "LEAVE", letter: "½", label: "Half day" },
  ABSENT: { status: "ABSENT", letter: "A", label: "Absent" },
  LEAVE: { status: "LEAVE", letter: "V", label: "On leave" },
  LEAVE_PENDING: { status: "LEAVE", letter: "V", label: "Leave pending", dashed: true },
  HOLIDAY: { status: "HOLIDAY", letter: "H", label: "Holiday" },
  WEEKEND: { status: "WEEKEND", letter: "", label: "Weekend" },
  NOT_YET: { status: "PENDING", letter: "–", label: "Not yet in" },
  FUTURE: { status: null, letter: "", label: "Upcoming" },
  UNKNOWN: { status: null, letter: "", label: "No data" }
};

const LEGEND: CellKind[] = ["PRESENT", "LATE", "HALF", "ABSENT", "LEAVE", "LEAVE_PENDING", "HOLIDAY", "WEEKEND", "NOT_YET"];

function clock(iso: string | null): string {
  return iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
}

function cellTitle(name: string, date: string, cell: Cell, leaveName: string | null): string {
  const meta = KIND[cell.kind];
  const parts = [`${name}, ${shortLabel(date)}: ${meta.label}`];
  if (cell.holidayName) parts.push(cell.holidayName);
  if (leaveName) parts.push(leaveName);
  if (cell.punchInAt) {
    const out = cell.punchOutAt ? `, out ${clock(cell.punchOutAt)}` : ", not out yet";
    parts.push(`in ${clock(cell.punchInAt)}${out}`);
  }
  if (cell.autoClosed) parts.push(`${AUTO_CLOSED_LABEL}: ${AUTO_CLOSED_TOOLTIP}`);
  if (cell.hours != null) parts.push(`${cell.hours}h`);
  return parts.join(" · ");
}

type GridPerson = Extract<DayGridResponse, { enabled: true }>["people"][number];
type CalendarPerson = { id: string; name: string; avatarUrl: string | null; org: OrgFacts; work?: WorkTotals };

const CALENDAR_SORTS = ["name", "department", "manager", "site"] as const;
const PAGE_SIZES = [25, 50, 100, 200] as const;
const EXPORT_PAGE = 200;

const toCalendarPerson = (p: GridPerson): CalendarPerson => ({
  id: p.userId,
  name: p.name,
  avatarUrl: p.avatarUrl ?? null,
  org: p.org ?? { department: null, manager: null, site: null },
  // Worked hours (only while that feature is on): the CSV's extra columns.
  ...(p.work ? { work: p.work } : {})
});

export function TeamAttendanceCalendar({ lateness, filters }: Readonly<{ lateness: Lateness | null; filters: TeamFiltersApi }>) {
  const today = todayKey();
  const [span, setSpan] = useState<Span>("week");
  const [anchor, setAnchor] = useState(today);
  const days = useMemo(() => {
    if (span === "week") return weekDays(anchor);
    const { from, to } = monthBounds(monthOf(anchor));
    const out: string[] = [];
    for (let d = from; d <= to; d = addDayKeys(d, 1)) out.push(d);
    return out;
  }, [span, anchor]);
  const from = days[0];
  const to = days[days.length - 1];

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  const { filterParams, listParams } = filters;
  // The calendar has no punch time or status to sort by: those fall back to name.
  const sort = (CALENDAR_SORTS as readonly string[]).includes(listParams.sort ?? "name") ? listParams.sort : "name";
  const group = listParams.group ?? "none";
  const baseParams: TeamGridParams = { from, to, ...filterParams, ...listParams, sort };
  const resetKey = JSON.stringify([from, to, filterParams, listParams, pageSize]);
  useEffect(() => setPage(1), [resetKey]);

  const wfh = useWfhTeam(from, to);
  const leave = useQuery({ queryKey: ["leave", "team", from, to], queryFn: () => leaveApi.team(from, to) });
  // Coverage warning (off by default): days where a department / team has too many people off. Scope is the server's.
  const coverage = useQuery({ queryKey: ["leave", "team-coverage", from, to], queryFn: () => leaveApi.teamCoverage(from, to), retry: false, staleTime: 60_000 });
  const coverageMarks = useMemo(() => calendarCoverageMarks(coverage.data?.enabled ? coverage.data.days : []), [coverage.data]);
  const gridParams = { ...baseParams, page, pageSize };
  const grid = useQuery({ queryKey: ["attendance", "team-grid", gridParams], queryFn: () => attendanceApi.teamGrid(gridParams), placeholderData: (prev) => prev });
  const teamPage = grid.data?.enabled ? grid.data.team : undefined;

  // Rows are the server's page, in the server's order (group, then sort); leave only fills cells.
  const peopleRows = useMemo(() => (grid.data?.enabled ? grid.data.people.map(toCalendarPerson) : []), [grid.data]);
  const items = useMemo(() => leave.data ?? [], [leave.data]);
  const leaveCells = useMemo(() => teamMatrix([], items), [items]);
  const matrix = useMemo(() => ({ rows: peopleRows, cell: leaveCells.cell }), [peopleRows, leaveCells]);
  const loads = useMemo(() => dayLoads(days, items, Math.max(matrix.rows.length, teamPage?.total ?? 0), 0.25), [days, items, matrix.rows.length, teamPage]);

  const gridDays = useMemo(() => {
    const out = new Map<string, Record<string, DayGridDay>>();
    if (grid.data?.enabled) for (const p of grid.data.people) out.set(p.userId, p.days);
    return out;
  }, [grid.data]);

  /** One cell per person and day, from the server's verdict, falling back to approved leave when the grid has no row. */
  const cells = useMemo(() => {
    const byPerson = new Map<string, Cell[]>();
    for (const p of matrix.rows) {
      byPerson.set(
        p.id,
        days.map((d) => {
          const item = matrix.cell(p.id, d);
          const pendingLeave = item?.status === "PENDING";
          let day: DayGridDay | undefined = gridDays.get(p.id)?.[d];
          if (!day && item && !pendingLeave) day = { status: "LEAVE", leaveTypeCode: item.leaveType.code };
          return cellFor({ date: d, today, day, pendingLeave, lateness });
        })
      );
    }
    return byPerson;
  }, [matrix, days, gridDays, today, lateness]);

  const rollups = useMemo(() => new Map(matrix.rows.map((p) => [p.id, rollupPerson(cells.get(p.id) ?? [])])), [matrix.rows, cells]);
  const pageTeam = useMemo(() => rollupTeam([...rollups.values()]), [rollups]);
  // Whole-team figures come from the server (every filtered person); the page rollup is a fallback.
  const team = teamPage
    ? { pct: teamPage.totals.pct, late: teamPage.totals.late ?? pageTeam.late, leaveDays: teamPage.totals.leaveDays, absent: teamPage.totals.absent, people: teamPage.totals.people }
    : pageTeam;
  const perDay = useMemo(
    () =>
      days.map((d, i) => {
        const server = teamPage?.perDay[d];
        if (!server) return presenceOn(matrix.rows.map((p) => cells.get(p.id)![i]));
        return { ...server, total: server.present + server.absent + server.leave };
      }),
    [days, matrix.rows, cells, teamPage]
  );
  const sections = useMemo(() => runsByGroup(matrix.rows, group, (p) => p.org), [matrix.rows, group]);
  const totalsBy = useMemo(() => new Map((teamPage?.groups ?? []).map((g) => [g.key, g])), [teamPage]);
  const toggleGroup = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const shownRows = sections.flatMap((s) => (group === "none" || !collapsed.has(s.key) ? s.rows : []));

  /** Every page of the SAME filtered, sorted read, so the file follows the filters, not the page on screen. */
  async function exportCsv() {
    setExporting(true);
    try {
      const all: CalendarPerson[] = [];
      const allCells = new Map<string, Cell[]>();
      for (let p = 1; p <= 100; p += 1) {
        const res = await attendanceApi.teamGrid({ ...baseParams, page: p, pageSize: EXPORT_PAGE });
        if (!res.enabled) break;
        for (const gp of res.people) {
          const person = toCalendarPerson(gp);
          all.push(person);
          allCells.set(
            person.id,
            days.map((d) => {
              const item = leaveCells.cell(person.id, d);
              const pendingLeave = item?.status === "PENDING";
              return cellFor({ date: d, today, day: gp.days[d], pendingLeave, lateness });
            })
          );
        }
        if (!res.team || p * EXPORT_PAGE >= res.team.total) break;
      }
      const allRollups = new Map(all.map((p) => [p.id, rollupPerson(allCells.get(p.id) ?? [])]));
      downloadText(`team-attendance-${from}_${to}.csv`, teamAttendanceCsv(days, all, allCells, allRollups));
    } finally {
      setExporting(false);
    }
  }

  const step = (dir: -1 | 1) => setAnchor(span === "week" ? addDayKeys(anchor, dir * 7) : `${shiftMonth(monthOf(anchor), dir)}-01`);
  const title = span === "week" ? `${shortLabel(days[0])} – ${shortLabel(days[6])}` : monthLabel(monthOf(anchor));
  const compact = days.length > 10;
  const loading = leave.isLoading || grid.isLoading;
  const attendanceOn = grid.data?.enabled === true && grid.data.attendanceEnabled;
  const leaveNameOf = (id: string, d: string) => {
    const item = matrix.cell(id, d);
    return item ? leaveCellTitle(item.leaveType.name, portionOn(item, d), item.status === "PENDING") : null;
  };

  return (
    <>
      <CelebrationsStrip />
      <SectionCard
        title="Team calendar"
        description="Who was in, who is off and who was missed, day by day. Leave, holidays and weekends are never counted as absences."
        headingId="team-leave-calendar"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              label="Calendar range"
              value={span}
              onChange={(v) => {
                setSpan(v);
                setAnchor(today);
              }}
              options={[
                { value: "week", label: "Week" },
                { value: "month", label: "Month" }
              ]}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={loading || exporting || matrix.rows.length === 0}
              onClick={() => runInBackground(exportCsv())}
              title={filters.active > 0 ? "Exports every person matching the filters" : "Exports everyone in your team"}
            >
              {exporting ? <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="mr-1 h-4 w-4" aria-hidden="true" />}
              Export CSV
            </Button>
            <div className="flex items-center gap-1">
              <Button variant="outline" size="icon" aria-label={`Previous ${span}`} onClick={() => step(-1)}>
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </Button>
              <span className="min-w-[8rem] text-center text-sm font-semibold" aria-live="polite">{title}</span>
              <Button variant="outline" size="icon" aria-label={`Next ${span}`} onClick={() => step(1)}>
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        }
      >
        <TeamFilterBar filters={filters} sortKeys={CALENDAR_SORTS} />
        {loading && <Skeleton className="h-56 w-full" aria-busy="true" />}
        {leave.isError && <CardError message="The team calendar could not be loaded." onRetry={() => runInBackground(leave.refetch())} />}
        {grid.isError && <CardError message="Attendance for this period could not be loaded." onRetry={() => runInBackground(grid.refetch())} />}
        {!loading && leave.data && matrix.rows.length === 0 && (
          <EmptyState
            compact
            icon={CalendarRange}
            title={filters.active > 0 ? "No one matches these filters" : "No one to show"}
            description={filters.active > 0 ? "Try removing a filter." : "People who report to you appear here."}
            action={filters.active > 0 ? <Button variant="outline" size="sm" onClick={filters.clearFilters}>Clear filters</Button> : undefined}
          />
        )}

        {!loading && leave.data && matrix.rows.length > 0 && (
          <>
            {!attendanceOn && <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">Attendance is not switched on, so this shows leave, holidays and weekends only.</p>}

            <div className="hidden min-w-0 overflow-x-auto rounded-md border border-border md:block" data-testid="team-calendar-table">
              <table className="w-full border-collapse text-xs" aria-label={`Team attendance and leave, ${title}`}>
                <thead>
                  <tr>
                    <th scope="col" className="sticky left-0 z-10 min-w-[9.5rem] bg-card px-2 py-2 text-left font-medium text-muted-foreground">Person</th>
                    {days.map((d, i) => {
                      const load = loads[i];
                      const cover = coverageMarks.get(d);
                      return (
                        <th
                          key={d}
                          scope="col"
                          aria-label={shortLabel(d) + (load.busy ? `, busy: ${load.off} people off` : "") + (cover ? `, coverage warning: ${cover.text}` : "")}
                          title={cover ? `Coverage warning: ${cover.text}` : undefined}
                          className={cn(
                            "px-0.5 py-1 text-center font-medium",
                            compact ? "min-w-[1.6rem]" : "min-w-[3.75rem]",
                            isWeekend(d) && "bg-muted/50 text-muted-foreground",
                            d === today && "text-primary",
                            load.busy && "busy-hatch",
                            cover && "ring-2 ring-inset",
                            cover && (cover.over ? "ring-warning" : "ring-warning/40")
                          )}
                        >
                          <span className="block">{compact ? d.slice(8) : new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" })}</span>
                          {!compact && <span className="block text-[11px] font-normal">{d.slice(8)}</span>}
                          {load.busy && <span className="block text-[10px] font-bold text-warning-ink">{compact ? "!" : "Busy"}</span>}
                        </th>
                      );
                    })}
                    <th scope="col" className="sticky right-0 z-10 min-w-[3.5rem] bg-card px-2 py-2 text-center font-medium text-muted-foreground">
                      <abbr title={`Attendance for ${title}: present working days over working days elapsed`} className="no-underline">Att.</abbr>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sections.map((section) => (
                    <Fragment key={section.key}>
                      {group !== "none" && (
                        <tr className="border-t border-border">
                          <td colSpan={days.length + 2} className="p-1">
                            <GroupHeader label={section.label} totals={totalsBy.get(section.key)} group={group} open={!collapsed.has(section.key)} onToggle={() => toggleGroup(section.key)} lateOn={Boolean(lateness?.enabled)} />
                          </td>
                        </tr>
                      )}
                  {(group === "none" || !collapsed.has(section.key)) && section.rows.map((p) => {
                    const row = cells.get(p.id)!;
                    const r = rollups.get(p.id)!;
                    return (
                      <tr key={p.id} className="border-t border-border">
                        <th scope="row" className="sticky left-0 z-10 bg-card px-2 py-1.5 text-left font-medium">
                          <span className="flex min-w-0 items-center gap-2">
                            <PersonAvatar name={p.name} avatarUrl={p.avatarUrl} className="h-6 w-6" />
                            <span className="min-w-0">
                              <span className="block truncate">{p.name}</span>
                              {p.org.department && <span className="block truncate text-[10px] font-normal text-muted-foreground">{p.org.department}</span>}
                            </span>
                          </span>
                        </th>
                        {days.map((d, i) => (
                          <td key={d} className={cn("h-10 border-l border-border/40 p-0.5", isWeekend(d) && "bg-muted/40", loads[i].busy && "busy-hatch")}>
                            <DayCell cell={row[i]} compact={compact} wfh={wfh.get(`${p.id}|${d}`)} title={cellTitle(p.name, d, row[i], leaveNameOf(p.id, d))} />
                          </td>
                        ))}
                        <td className="sticky right-0 z-10 bg-card px-2 text-center font-semibold tabular-nums" title={r.pct == null ? "No working day has elapsed yet" : `${r.present} of ${r.elapsed} working days`}>
                          {r.pct == null ? "–" : `${r.pct}%`}
                        </td>
                      </tr>
                    );
                  })}
                    </Fragment>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-border">
                    <th scope="row" className="sticky left-0 z-10 bg-card px-2 py-1.5 text-left font-medium text-muted-foreground">Team in</th>
                    {perDay.map((p, i) => (
                      <td key={days[i]} className="border-l border-border/40 p-0.5">
                        <PresenceBar presence={p} date={days[i]} />
                      </td>
                    ))}
                    <td className="sticky right-0 z-10 bg-card px-2 text-center font-bold tabular-nums">{team.pct == null ? "–" : `${team.pct}%`}</td>
                  </tr>
                </tfoot>
              </table>
            </div>

            <ul className="grid min-w-0 gap-2 md:hidden" aria-label={`Team attendance and leave, ${title}`} data-testid="team-calendar-cards">
              {shownRows.map((p) => {
                const row = cells.get(p.id)!;
                const r = rollups.get(p.id)!;
                return (
                  <li key={p.id} className="min-w-0 rounded-lg border border-border bg-card p-3">
                    <div className="mb-2 flex min-w-0 items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <PersonAvatar name={p.name} avatarUrl={p.avatarUrl} className="h-7 w-7" />
                        <span className="min-w-0 truncate text-sm font-medium">{p.name}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-base font-black leading-none tabular-nums">{r.pct == null ? "–" : `${r.pct}%`}</span>
                        <span className="block text-[10px] text-muted-foreground">{span === "week" ? "week" : "month"}</span>
                      </span>
                    </div>
                    <MiniCalendar days={days} span={span} cells={row} today={today} name={p.name} />
                    <p className="mt-2 text-xs text-muted-foreground">
                      {r.present} in · {r.late} late · {r.absent} absent · {r.leaveDays} leave
                    </p>
                  </li>
                );
              })}
            </ul>

            {teamPage && teamPage.total > 0 && (
              <TablePager page={page} pageSize={pageSize} total={teamPage.total} sizes={PAGE_SIZES} onPage={setPage} onPageSize={setPageSize} />
            )}

            <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="Summary for this period" data-testid="team-calendar-summary">
              <Kpi label="Team attendance" value={team.pct == null ? "–" : `${team.pct}%`} hint={`${title} · ${team.people} ${team.people === 1 ? "person" : "people"}`} />
              <Kpi label="Late arrivals" value={lateness?.enabled ? String(team.late) : "Off"} hint={lateness?.enabled ? "after the expected start" : "lateness is not switched on"} />
              <Kpi label="Leave days" value={String(team.leaveDays)} hint="approved, half days count 0.5" />
              <Kpi label="Absent days" value={String(team.absent)} hint="working days with no punch" />
            </dl>
          </>
        )}

        <ul className="flex flex-wrap gap-x-3 gap-y-1.5 text-xs text-muted-foreground" aria-label="Calendar legend">
          {LEGEND.map((k) => (
            <li key={k} className="flex items-center gap-1.5">
              <Swatch kind={k} />
              {KIND[k].label}
            </li>
          ))}
          {wfh.size > 0 && (
            <li className="flex items-center gap-1.5"><span className="rounded bg-info px-1 text-[9px] font-bold text-info-foreground" aria-hidden="true">WFH</span>Working from home (faint: pending)</li>
          )}
          <li className="flex items-center gap-1.5"><span className="busy-hatch inline-block h-5 w-6 rounded border border-border" aria-hidden="true" />Busy day, a quarter or more of the team off</li>
          {coverage.data?.enabled && (
            <li className="flex items-center gap-1.5">
              <span className="inline-block h-5 w-6 rounded ring-2 ring-inset ring-warning" aria-hidden="true" />
              Coverage warning: a group is over its limit (faint ring: only if pending requests are approved)
            </li>
          )}
        </ul>
      </SectionCard>
    </>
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

function Swatch({ kind }: Readonly<{ kind: CellKind }>) {
  const m = KIND[kind];
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex h-5 w-6 items-center justify-center rounded text-[10px] font-bold", m.status && `status-cell ${STATUS_META[m.status].className}`, m.dashed && "border-dashed")}
    >
      {m.letter}
    </span>
  );
}

/** What a cell says: nothing on a weekend, hours for a punched day, the leave code for leave, else the letter. */
function cellText(cell: Cell, compact: boolean): string {
  const letter = KIND[cell.kind].letter;
  if (cell.kind === "WEEKEND") return "";
  // "~" marks hours that rest on an automatic punch-out (the title says why).
  if ((cell.kind === "PRESENT" || cell.kind === "LATE") && !compact && cell.hours != null) return `${cell.autoClosed ? "~" : ""}${cell.hours}h`;
  if ((cell.kind === "LEAVE" || cell.kind === "LEAVE_PENDING") && !compact) return cell.leaveCode ?? letter;
  return letter;
}

/** A small "WFH" corner marker, distinct from leave. Pending days read fainter. */
function WfhMark({ status }: Readonly<{ status: string }>) {
  return (
    <span
      aria-hidden="true"
      data-testid="wfh-mark"
      className={cn("pointer-events-none absolute right-0 top-0 rounded-bl bg-info px-0.5 text-[8px] font-bold leading-3 text-info-foreground", status !== "APPROVED" && "opacity-60")}
    >
      WFH
    </span>
  );
}

function DayCell({ cell, compact, title, wfh }: Readonly<{ cell: Cell; compact: boolean; title: string; wfh?: string }>) {
  const m = KIND[cell.kind];
  const wfhSuffix = wfh === "APPROVED" ? "" : " (pending approval)";
  const fullTitle = wfh ? `${title}. Working from home${wfhSuffix}.` : title;
  if (!m.status) {
    return (
      <span className="relative block h-8" title={cell.kind === "UNKNOWN" && !wfh ? undefined : fullTitle}>
        {wfh && <WfhMark status={wfh} />}
      </span>
    );
  }
  const text = cellText(cell, compact);
  return (
    <span
      role="img"
      aria-label={fullTitle}
      title={fullTitle}
      className={cn("status-cell relative flex h-8 items-center justify-center rounded text-[10px] font-bold", STATUS_META[m.status].className, m.dashed && "border-dashed", cell.kind === "WEEKEND" && "opacity-60")}
    >
      {text}
      {wfh && <WfhMark status={wfh} />}
    </span>
  );
}

/** A day's team presence as a stacked bar: in, on leave, absent. Heights are shares of those who were counted. */
function PresenceBar({ presence, date }: Readonly<{ presence: ReturnType<typeof presenceOn>; date: string }>) {
  if (presence.total === 0) return <span className="block h-8" />;
  const share = (n: number) => `${(n / presence.total) * 100}%`;
  return (
    <span
      role="img"
      aria-label={`${shortLabel(date)}: ${presence.present} in, ${presence.leave} on leave, ${presence.absent} absent`}
      title={`${presence.present} in · ${presence.leave} leave · ${presence.absent} absent`}
      className="mx-auto flex h-8 w-3 flex-col-reverse overflow-hidden rounded-sm bg-muted"
    >
      <span className="bg-[hsl(var(--status-present)/0.7)]" style={{ height: share(presence.present) }} />
      <span className="bg-[hsl(var(--status-leave)/0.7)]" style={{ height: share(presence.leave) }} />
      <span className="bg-[hsl(var(--status-absent)/0.7)]" style={{ height: share(presence.absent) }} />
    </span>
  );
}

/** Phones: seven columns, Monday first, padded for a month. Letters carry the meaning; colour backs them up. */
function MiniCalendar({ days, span, cells, today, name }: Readonly<{ days: string[]; span: Span; cells: Cell[]; today: string; name: string }>) {
  const pad = span === "month" ? mondayIndex(days[0]) : 0;
  return (
    <div className="grid grid-cols-7 gap-1">
      {WEEKDAY_HEADERS.map((h) => (
        <span key={h} className="text-center text-[10px] text-muted-foreground">{h[0]}</span>
      ))}
      {Array.from({ length: pad }, (_, i) => <span key={`p${i}`} />)}
      {days.map((d, i) => {
        const m = KIND[cells[i].kind];
        return (
          <span
            key={d}
            role="img"
            aria-label={cellTitle(name, d, cells[i], null)}
            title={cellTitle(name, d, cells[i], null)}
            className={cn(
              "flex h-8 flex-col items-center justify-center rounded text-[10px] leading-none",
              m.status ? `status-cell font-bold ${STATUS_META[m.status].className}` : "border border-dashed border-border/60 text-muted-foreground",
              m.dashed && "border-dashed",
              cells[i].kind === "WEEKEND" && "opacity-60",
              d === today && "ring-2 ring-primary"
            )}
          >
            <span className="text-[9px] font-normal opacity-80">{d.slice(8)}</span>
            <span>{m.letter}</span>
          </span>
        );
      })}
    </div>
  );
}
