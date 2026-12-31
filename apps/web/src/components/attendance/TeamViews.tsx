/**
 * Team (V17 UI v2): who is in today as tiles that double as filters, an avatar board or a table
 * (remembered per person), the person timeline drawer, and the team leave calendar.
 *
 * A phone shows a segmented control [Who's in | Approvals | Calendar | Insights]; a wide screen shows
 * the board with the Approvals inbox as a 320px rail. The table exists from 768px up only: below
 * that the same people read as two-line rows, never a dense grid.
 *
 * Locations are coarse labels here; the Map view (TeamMapView) adds status, site and distance, with
 * coordinates for super admins only. A person's leave is shown by type only, and nothing here ranks
 * people by punctuality.
 */
import { runInBackground } from "../../lib/run-in-background";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Mail, Search, ShieldCheck, Users2 } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { runsByGroup, type TeamFiltersApi } from "../../lib/team-filters";
import { TablePager } from "../UserBulkToolbar";
import { Button } from "../ui/button";
import { TeamFilterBar } from "./TeamFilterBar";
import { useRememberedView, type CardsOrTable } from "../../lib/use-remembered-view";
import { clockText, minutesLate, STATUS_META, type StatusKey } from "../../lib/attendance-status";
import { cn } from "../../lib/utils";
import { attendanceTeamApi, type PunchSourceKind, type TeamDayRow, type TeamDayStatus, type TeamGroupKey, type TeamGroupTotal } from "../../services/attendance-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { DatePicker } from "../ui/date-picker";
import { EmptyState } from "../ui/empty-state";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { AttendanceStatusBadge } from "./AttendanceStatusBadge";
import { CardError, PersonAvatar, Segmented, todayKey } from "./attendance-ui";
import { PersonDialog } from "./PersonDialog";
import { AutoClosedBadge } from "./AutoClosedBadge";
import { WorkMarkerChip } from "./WorkHours";
import { autoClosedSummary } from "../../lib/auto-punch-out";
import { TeamMapView } from "./TeamMapView";
import { PhoneWhosInChoices } from "../phone/team/PhoneWhosInChoices";
import { usePhoneFrame } from "../../lib/phone-look";

const ALL = "ALL";
const PAGE_SIZES = [25, 50, 100] as const;
const TEAM_VIEWS: ReadonlyArray<CardsOrTable | "map"> = ["cards", "table", "map"];

/* ----------------------------------- helpers ----------------------------------- */

export function rowKey(row: TeamDayRow, lateness: { enabled: boolean; expectedStartMinute: number } | null): StatusKey {
  if (row.status !== "PRESENT" || !lateness?.enabled || !row.punch) return row.status;
  // The server's verdict uses the PERSON's window (their shift start + grace), not the viewer's start.
  const late = row.late ?? minutesLate(row.punch.punchInAt, lateness.expectedStartMinute) > 0;
  return late ? "LATE" : row.status;
}

function punchText(row: TeamDayRow): string {
  if (!row.punch) {
    if (row.status === "LEAVE" && row.leave) return `On leave (${row.leave.type})`;
    return row.holidayName ?? "No punch yet";
  }
  // The punch-out shows once there is one, so an auto-closed day says what time it was closed at.
  const out = row.punch.punchOutAt ? `–${clockText(row.punch.punchOutAt)}` : "";
  return `${clockText(row.punch.punchInAt)}${out} · ${row.punch.sourceLabel}`;
}

function timesheetText(row: TeamDayRow): string {
  if (row.timesheet.state === "NONE") return "None";
  return `${row.timesheet.hours}h · ${row.timesheet.state === "SUBMITTED" ? "Submitted" : "Draft"}`;
}

interface Tile {
  key: StatusKey;
  filter: TeamDayStatus | "LATE";
  count: number;
}

/* ------------------------------------ Who's in ------------------------------------ */

export function WhosInBoard({ leaveOn, lateness, filters }: Readonly<{ leaveOn: boolean; lateness: { enabled: boolean; expectedStartMinute: number } | null; filters: TeamFiltersApi }>) {
  const userId = useAuthStore((s) => s.user?.id);
  const phone = usePhoneFrame();
  const [view, setView] = useRememberedView<CardsOrTable | "map">(`attendance.team.view.${userId ?? "anon"}`, "cards", TEAM_VIEWS);
  const [date, setDate] = useState(todayKey);
  const [status, setStatus] = useState<TeamDayStatus | "LATE" | typeof ALL>(ALL);
  const [source, setSource] = useState<PunchSourceKind | typeof ALL>(ALL);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<TeamDayRow | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const { filterParams, listParams, active, clearFilters } = filters;

  // Everything is decided by the server over the WHOLE filtered team: the tiles, the Late tile, the
  // status filter, the sort, the group subtotals and the total. The client only holds one page.
  const term = search.trim() || undefined;
  let statusParams: { late?: 1; status?: TeamDayStatus } = {};
  if (status === "LATE") statusParams = { late: 1 };
  else if (status !== ALL) statusParams = { status };
  const params = { date, search: term, source: source === ALL ? undefined : source, ...statusParams, ...filterParams, ...listParams, page, pageSize };
  const team = useQuery({ queryKey: ["attendance", "team", params], queryFn: () => attendanceTeamApi.teamDay(params), placeholderData: (prev) => prev });
  const rows = useMemo(() => team.data?.rows ?? [], [team.data]);

  // Any change to what is being looked at starts again at page 1.
  const resetKey = JSON.stringify([date, term, source, status, filterParams, listParams, pageSize]);
  useEffect(() => setPage(1), [resetKey]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { PRESENT: 0, PENDING: 0, ABSENT: 0, LEAVE: 0, HOLIDAY: 0, LATE: 0, ...team.data?.summary };
    c.LATE = team.data?.late ?? 0;
    return c;
  }, [team.data]);

  const tiles: Tile[] = [
    { key: "PRESENT", filter: "PRESENT", count: counts.PRESENT },
    ...(lateness?.enabled ? [{ key: "LATE" as const, filter: "LATE" as const, count: counts.LATE }] : []),
    { key: "PENDING", filter: "PENDING", count: counts.PENDING },
    { key: "ABSENT", filter: "ABSENT", count: counts.ABSENT },
    ...(leaveOn ? [{ key: "LEAVE" as const, filter: "LEAVE" as const, count: counts.LEAVE }] : []),
    { key: "HOLIDAY", filter: "HOLIDAY", count: counts.HOLIDAY }
  ];

  const group = listParams.group ?? "none";
  const sections = useMemo(() => runsByGroup(rows, group, (r) => r.user), [rows, group]);
  const totalsBy = useMemo(() => new Map((team.data?.groups ?? []).map((g) => [g.key, g])), [team.data]);
  const toggleGroup = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const total = team.data?.total ?? 0;
  const filtered = active > 0 || Boolean(term) || source !== ALL;
  let emptyText = "No one has this status. Pick the tile again to clear it.";
  if (status === ALL) emptyText = filtered ? "No one in your team matches these filters for this day." : "No one in your team for this day.";

  const dayPicker = <DatePicker value={date} onChange={setDate} className="w-full sm:w-44" />;
  const searchBox = (
    <div className="relative min-w-0 flex-1 sm:max-w-xs">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search people" aria-label="Search people" className="pl-8" />
    </div>
  );
  const viewChoices = (
    <>
      <Select value={source} onValueChange={(v) => setSource(v as PunchSourceKind | typeof ALL)}>
        <SelectTrigger className="w-full sm:w-40" aria-label="Filter by source">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All sources</SelectItem>
          <SelectItem value="WEB">Web</SelectItem>
          <SelectItem value="API">API</SelectItem>
          <SelectItem value="WEBHOOK">Integration</SelectItem>
          <SelectItem value="MCP">AI assistant</SelectItem>
          <SelectItem value="CSV">Import</SelectItem>
        </SelectContent>
      </Select>
      <Segmented
        label="View"
        value={view}
        onChange={setView}
        className="ml-auto"
        options={[
          { value: "cards", label: "Cards" },
          { value: "table", label: "Table" },
          { value: "map", label: "Map" }
        ]}
      />
    </>
  );
  const teamFilters = <TeamFilterBar filters={filters} showSort={view !== "map"} showGroup={view !== "map"} />;

  return (
    <div className="grid min-w-0 content-start gap-4">
      {!phone && view !== "map" && <div role="group" aria-label="Filter by status" className="grid grid-cols-2 gap-2 sm:grid-cols-3 2xl:grid-cols-6">
        {tiles.map((t) => {
          const active = status === t.filter;
          const meta = STATUS_META[t.key];
          return (
            <button
              key={t.key}
              type="button"
              aria-pressed={active}
              onClick={() => setStatus(active ? ALL : t.filter)}
              className={cn(
                "focus-ring flex min-h-[64px] min-w-0 items-center gap-2.5 rounded-lg border bg-card p-2.5 text-left transition-colors",
                active ? "border-primary ring-2 ring-primary" : "border-border hover:bg-muted/50"
              )}
            >
              <span className={cn("status-fill grid h-8 w-8 shrink-0 place-items-center rounded-full", meta.className)}>
                <meta.icon className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-lg font-black leading-none tabular-nums">{team.isLoading ? "–" : t.count}</span>
                <span className="block truncate text-xs text-muted-foreground">{meta.label}</span>
              </span>
            </button>
          );
        })}
      </div>}
      {view !== "map" && autoClosedSummary(team.data?.autoClosed) && (
        <p className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
          <AutoClosedBadge />
          {autoClosedSummary(team.data?.autoClosed)}
        </p>
      )}

      {phone && (
        <PhoneWhosInChoices
          status={view === "map" ? null : status}
          onStatus={(v) => setStatus(v as TeamDayStatus | "LATE" | typeof ALL)}
          tiles={tiles.map((t) => ({ value: t.filter, label: STATUS_META[t.key].label, count: team.isLoading ? 0 : t.count }))}
          search={searchBox}
          date={date}
          today={date === todayKey()}
        >
          {dayPicker}
          {viewChoices}
          {teamFilters}
        </PhoneWhosInChoices>
      )}
      {!phone && (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {dayPicker}
            {searchBox}
            {viewChoices}
          </div>
          {teamFilters}
        </>
      )}

      {view === "map" && (
        <TeamMapView
          date={date}
          search={term}
          source={source === ALL ? undefined : source}
          filters={filterParams}
          onOpenPerson={(id) => setSelected(rows.find((r) => r.user.id === id) ?? null)}
        />
      )}
      {view !== "map" && team.isLoading && <Skeleton className="h-64 w-full" aria-busy="true" />}
      {view !== "map" && team.isError && <CardError message="Team attendance could not be loaded. The module may be off, or this view is not open to your role." onRetry={() => runInBackground(team.refetch())} />}
      {view !== "map" && team.data && rows.length === 0 && (
        <EmptyState
          icon={Users2}
          title={active > 0 ? "No one matches these filters" : "Nobody to show"}
          description={emptyText}
          action={active > 0 ? <Button variant="outline" onClick={clearFilters}>Clear filters</Button> : undefined}
        />
      )}
      {view !== "map" && team.data && rows.length > 0 && (
        <div className={cn("grid min-w-0 gap-3", team.isFetching && "opacity-70 motion-safe:transition-opacity")} aria-busy={team.isFetching}>
          {sections.map((section) => {
            const open = !collapsed.has(section.key);
            const body = view === "cards" ? <AvatarBoard rows={section.rows} lateness={lateness} onOpen={setSelected} /> : <TeamTable rows={section.rows} lateness={lateness} onOpen={setSelected} />;
            if (group === "none") return <Fragment key={section.key}>{body}</Fragment>;
            return (
              <section key={section.key} className="grid min-w-0 gap-2" aria-label={section.label}>
                <GroupHeader label={section.label} totals={totalsBy.get(section.key)} group={group} open={open} onToggle={() => toggleGroup(section.key)} lateOn={Boolean(lateness?.enabled)} />
                {open && body}
              </section>
            );
          })}
        </div>
      )}
      {view !== "map" && team.data && total > 0 && (
        <TablePager page={page} pageSize={pageSize} total={total} sizes={PAGE_SIZES} onPage={setPage} onPageSize={setPageSize} />
      )}

      <PersonDialog row={selected} date={date} lateness={lateness} statusKey={selected ? rowKey(selected, lateness) : null} onClose={() => setSelected(null)} />
    </div>
  );
}

const GROUP_NOUN: Record<TeamGroupKey, string> = { none: "", department: "Department", manager: "Manager", site: "Location" };

/** A collapsible group header with the server's subtotal for the whole group (every page). */
export function GroupHeader({ label, totals, group, open, onToggle, lateOn }: Readonly<{
  label: string;
  totals: Pick<TeamGroupTotal, "people" | "present" | "absent" | "pct"> & { late: number | null; leave?: number; leaveDays?: number } | undefined;
  group: TeamGroupKey;
  open: boolean;
  onToggle: () => void;
  lateOn: boolean;
}>) {
  const leave = totals?.leave ?? totals?.leaveDays;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="focus-ring flex min-h-[44px] w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-muted/40 px-3 py-2 text-left hover:bg-muted/70"
    >
      <ChevronDown className={cn("h-4 w-4 shrink-0 motion-safe:transition-transform", !open && "-rotate-90")} aria-hidden="true" />
      <span className="min-w-0 truncate text-sm font-semibold">
        <span className="sr-only">{GROUP_NOUN[group]}: </span>
        {label}
      </span>
      {totals && (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
          <span>{totals.people} {totals.people === 1 ? "person" : "people"}</span>
          <span>{totals.present} present</span>
          {lateOn && totals.late !== null && <span>{totals.late} late</span>}
          <span>{totals.absent} absent</span>
          {leave !== undefined && <span>{leave} on leave</span>}
          <span className="font-semibold text-foreground">{totals.pct == null ? "–" : `${totals.pct}%`}</span>
        </span>
      )}
    </button>
  );
}

function AvatarBoard({ rows, lateness, onOpen }: Readonly<{ rows: TeamDayRow[]; lateness: { enabled: boolean; expectedStartMinute: number } | null; onOpen: (r: TeamDayRow) => void }>) {
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
      {rows.map((row) => {
        const key = rowKey(row, lateness);
        const meta = STATUS_META[key];
        return (
          <li key={row.user.id} className="min-w-0">
            <button
              type="button"
              onClick={() => onOpen(row)}
              aria-label={`${row.user.name}, ${meta.label}. Open timeline`}
              className="focus-ring grid min-h-[44px] w-full min-w-0 justify-items-center gap-1.5 rounded-lg border border-border bg-card p-3 text-center transition-colors hover:bg-muted/50"
            >
              <span className="relative">
                <PersonAvatar name={row.user.name} avatarUrl={row.user.avatarUrl} className="h-12 w-12" />
                <AttendanceStatusBadge statusKey={key} compact className="absolute -bottom-1 -right-1 h-5 w-5 ring-2 ring-card" />
              </span>
              <span className="w-full truncate text-sm font-medium">{row.user.name}</span>
              <span className="w-full truncate text-xs text-muted-foreground">{punchText(row)}</span>
              {row.punch?.autoClosed && <AutoClosedBadge nested />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function PersonCell({ row }: Readonly<{ row: TeamDayRow }>) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <PersonAvatar name={row.user.name} avatarUrl={row.user.avatarUrl} />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{row.user.name}</p>
        <p className="truncate text-xs text-muted-foreground">{row.user.title.replaceAll("_", " ").toLowerCase()}</p>
      </div>
    </div>
  );
}

/** Department and manager on one line, the home site under it. */
function OrgCell({ row }: Readonly<{ row: TeamDayRow }>) {
  const { department, manager, site } = row.user;
  return (
    <div className="min-w-0 text-xs">
      <p className="truncate">{[department, manager ? `reports to ${manager.name}` : null].filter(Boolean).join(" · ") || "—"}</p>
      <p className="truncate text-muted-foreground">{site?.name ?? "No site"}</p>
    </div>
  );
}

function FaceBadge({ face }: Readonly<{ face: "PASSED" | "FLAGGED" | "NONE" | undefined }>) {
  if (face === "PASSED") return <Badge variant="success"><ShieldCheck className="mr-1 h-3 w-3" aria-hidden="true" />Verified</Badge>;
  if (face === "FLAGGED") return <Badge variant="warning">Flagged</Badge>;
  return <span className="text-xs text-muted-foreground">—</span>;
}

function RowNotes({ row }: Readonly<{ row: TeamDayRow }>) {
  return (
    <div className="flex flex-wrap gap-1">
      {row.missedReason && <Badge variant="info">Reason: {row.missedReason.code.replaceAll("_", " ").toLowerCase()}</Badge>}
      {row.reminderSent && <Badge variant="muted"><Mail className="mr-1 h-3 w-3" aria-hidden="true" />Reminded</Badge>}
      {row.punchedOnLeave && <Badge variant="warning">Punched in on leave</Badge>}
      {row.punch?.autoClosed && <AutoClosedBadge nested />}
    </div>
  );
}

function TeamTable({ rows, lateness, onOpen }: Readonly<{ rows: TeamDayRow[]; lateness: { enabled: boolean; expectedStartMinute: number } | null; onOpen: (r: TeamDayRow) => void }>) {
  return (
    <>
      <div className="hidden min-w-0 overflow-hidden rounded-lg border border-border md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Team</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Punch</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Face</TableHead>
              <TableHead>Timesheet</TableHead>
              <TableHead>Notes</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow
                key={row.user.id}
                tabIndex={0}
                onClick={() => onOpen(row)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpen(row);
                  }
                }}
                className="cursor-pointer"
                aria-label={`Open ${row.user.name}'s timeline`}
              >
                <TableCell className="max-w-[16rem]"><PersonCell row={row} /></TableCell>
                <TableCell className="max-w-[12rem]"><OrgCell row={row} /></TableCell>
                <TableCell><AttendanceStatusBadge statusKey={rowKey(row, lateness)} /></TableCell>
                <TableCell className="whitespace-nowrap text-sm">
                  {punchText(row)}
                  <WorkMarkerChip work={row.work} className="ml-1.5" />
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">{row.punch?.location ?? "—"}</TableCell>
                <TableCell><FaceBadge face={row.punch?.face} /></TableCell>
                <TableCell className="whitespace-nowrap text-sm">{timesheetText(row)}</TableCell>
                <TableCell className="text-xs text-muted-foreground"><RowNotes row={row} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="grid min-w-0 gap-2 md:hidden">
        {rows.map((row) => (
          <li key={row.user.id} className="min-w-0">
            <button type="button" onClick={() => onOpen(row)} className="focus-ring grid min-h-[44px] w-full min-w-0 gap-1.5 rounded-lg border border-border bg-card p-3 text-left">
              <span className="flex min-w-0 items-center justify-between gap-2">
                <PersonCell row={row} />
                <AttendanceStatusBadge statusKey={rowKey(row, lateness)} />
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{punchText(row)}</span>
                <WorkMarkerChip work={row.work} />
                <span>Timesheet: {timesheetText(row)}</span>
                <FaceBadge face={row.punch?.face} />
              </span>
              <RowNotes row={row} />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
