/**
 * People > Data access log: filters, rows (cards below md, a table from md), Load more and the CSV download.
 * Rows carry labels only, never a value or an id. Defaults (30 days, own data hidden) come from the server.
 */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Download, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";
import { HR_ACCESS_LOG_HOLDS_LABELS, HR_ACCESS_LOG_OWN_ROWS_NOTE, type HrAccessLogRow } from "@timesheet/shared";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { ACCESS_LOG_EMPTY, ACCESS_LOG_FOOTNOTE, ACCESS_LOG_LOAD_ERROR, ACCESS_LOG_TABLE_CAPTION, KIND_OPTIONS, NO_FILTERS, accessLogError, accessLogWhen, activeFilterCount, subjectText } from "../../lib/hr-access-log";
import { cn } from "../../lib/utils";
import { usePhoneTarget } from "../phone/people/use-phone-wrap";
import { runInBackground } from "../../lib/run-in-background";
import { hrAccessLogApi, hrAccessLogKey, hrDirectoryKey, hrProfileApi, type HrAccessLogFilters } from "../../services/hr-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DateRangePicker } from "../ui/date-range-picker";
import { PersonAvatar } from "../attendance/attendance-ui";
import { HrEmptyState, revealProps } from "./ui";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";

function resultCount(n: number | null, more: boolean): string {
  if (n === null) return "";
  if (n === 0) return "No rows";
  const unit = n === 1 ? "row" : "rows";
  return `${n} ${unit} shown${more ? ", more available" : ""}`;
}

const personPath = (id: string) => `/app/people/${encodeURIComponent(id)}`;

/** Pick one person by name (the People directory search). The id stays in state; only the name is shown. */
function PersonFilter({ label, id, personId, onPick }: Readonly<{ label: string; id: string; personId: string; onPick: (id: string, name: string) => void }>) {
  const [search, setSearch] = useState("");
  const [name, setName] = useState("");
  const term = useDebouncedValue(search.trim().length >= 2 ? search.trim() : "", 300);
  const people = useQuery({ queryKey: hrDirectoryKey(term, true, true), queryFn: () => hrProfileApi.directory({ search: term, includeInactive: true, includeNonEmployees: true }), enabled: term !== "" && personId === "", retry: false });
  const options = (people.data?.items ?? []).slice(0, 6);
  if (personId) {
    return (
      <div className="grid min-w-0 gap-1.5">
        <span className="text-sm font-medium">{label}</span>
        <div className="flex min-h-[44px] min-w-0 items-center justify-between gap-2 rounded-md border border-input px-3 text-sm">
          <span className="min-w-0 break-words">{name || "Selected person"}</span>
          <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Clear ${label}`} onClick={() => { setName(""); setSearch(""); onPick("", ""); }}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="search" className="min-h-[44px]" placeholder="Type a name" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
      {term !== "" && people.isFetching && <p role="status" className="text-xs text-muted-foreground">Searching…</p>}
      {term !== "" && people.isSuccess && options.length === 0 && <p className="text-xs text-muted-foreground">No people match.</p>}
      {options.length > 0 && (
        <ul aria-label={`${label} results`} className="grid min-w-0 gap-1">
          {options.map((p) => (
            <li key={p.id}>
              <Button type="button" variant="outline" className="min-h-[44px] w-full justify-start break-words text-left" onClick={() => { setName(p.name); onPick(p.id, p.name); }}>
                {p.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Filters({ filters, setFilters, shown }: Readonly<{ filters: HrAccessLogFilters; setFilters: (f: HrAccessLogFilters) => void; shown: { from: string; to: string } | null }>) {
  const base = useId();
  const range = filters.from || filters.to ? { from: filters.from, to: filters.to } : (shown ?? { from: "", to: "" });
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${base}-range`}>Dates</Label>
        <DateRangePicker id={`${base}-range`} allowAllTime={false} value={range} onChange={(v) => setFilters({ ...filters, from: v.from, to: v.to })} />
      </div>
      <PersonFilter label="Who" id={`${base}-who`} personId={filters.actorId} onPick={(id) => setFilters({ ...filters, actorId: id })} />
      <PersonFilter label="Whose data" id={`${base}-whose`} personId={filters.subjectUserId} onPick={(id) => setFilters({ ...filters, subjectUserId: id })} />
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${base}-kind`}>Kind</Label>
        <select id={`${base}-kind`} className="focus-ring min-h-[44px] w-full rounded-md border border-input bg-background px-3 text-sm" value={filters.category} onChange={(e) => setFilters({ ...filters, category: e.target.value as HrAccessLogFilters["category"] })}>
          {KIND_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex min-h-[44px] items-center gap-3 sm:col-span-2 lg:col-span-1">
        <Switch id={`${base}-own`} checked={filters.includeOwn} onCheckedChange={(v) => setFilters({ ...filters, includeOwn: v })} />
        <Label htmlFor={`${base}-own`}>{"Include people's own data"}</Label>
      </div>
    </div>
  );
}

function SubjectCell({ s }: Readonly<{ s: HrAccessLogRow["subject"] }>) {
  const target = usePhoneTarget();
  if (s.kind === "person" && s.linkable) {
    return (
      <Link to={personPath(s.userId)} className={cn("focus-ring inline-flex min-h-[44px] min-w-0 items-center break-words rounded font-medium hover:underline md:min-h-0", target)}>
        {s.name}
      </Link>
    );
  }
  return <span className="min-w-0 break-words">{subjectText(s)}</span>;
}

function RowBadges({ r }: Readonly<{ r: HrAccessLogRow }>) {
  if (!r.holds) return null;
  return <Badge variant={r.holds === "BANK_PAN" ? "warning" : "info"}>{HR_ACCESS_LOG_HOLDS_LABELS[r.holds]}</Badge>;
}

function LogCard({ r, index }: Readonly<{ r: HrAccessLogRow; index: number }>) {
  return (
    <li {...revealProps(index, "grid min-w-0 gap-1.5 rounded-xl border border-border bg-card p-3 text-sm shadow-xs")}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 break-words font-medium">{r.label}</span>
        <RowBadges r={r} />
      </div>
      <p className="text-xs text-muted-foreground">{accessLogWhen(r.at)}</p>
      <p className="min-w-0 break-words">
        <span className="text-muted-foreground">By </span>
        {r.actor.name}
      </p>
      <p className="min-w-0 break-words">
        <span className="text-muted-foreground">Whose data: </span>
        <SubjectCell s={r.subject} />
        {r.ownData && <span className="text-muted-foreground"> (their own data)</span>}
      </p>
      {r.detail && <p className="min-w-0 break-words text-muted-foreground">{r.detail}</p>}
      <p className="text-xs text-muted-foreground">{`Device: ${r.device ?? "Not recorded"}`}</p>
      <p className="text-xs text-muted-foreground">{`IP address: ${r.ip ?? "Not recorded"}`}</p>
    </li>
  );
}

function LogTable({ rows }: Readonly<{ rows: HrAccessLogRow[] }>) {
  return (
    <div className="min-w-0 overflow-x-auto rounded-xl border border-border bg-card shadow-xs">
      <Table>
        <TableCaption className="sr-only">{ACCESS_LOG_TABLE_CAPTION}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>When</TableHead>
            <TableHead>Who</TableHead>
            <TableHead>What</TableHead>
            <TableHead>Whose data</TableHead>
            <TableHead>Detail</TableHead>
            <TableHead>Device</TableHead>
            <TableHead>IP address</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r, i) => (
            <TableRow key={r.key} {...revealProps(i, "transition-colors hover:bg-primary/5 focus-within:bg-primary/5")}>
              <TableCell className="whitespace-nowrap text-sm">{accessLogWhen(r.at)}</TableCell>
              <TableCell className="min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                  <span aria-hidden="true" className="contents"><PersonAvatar name={r.actor.name} /></span>
                  <span className="min-w-0 break-words font-medium">{r.actor.name}</span>
                </div>
              </TableCell>
              <TableCell>
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="break-words">{r.label}</span>
                  <RowBadges r={r} />
                </div>
              </TableCell>
              <TableCell className="min-w-0">
                <SubjectCell s={r.subject} />
                {r.ownData && <span className="text-muted-foreground"> (their own data)</span>}
              </TableCell>
              <TableCell className="min-w-0 break-words text-muted-foreground">{r.detail ?? "-"}</TableCell>
              <TableCell className="min-w-0 break-words text-muted-foreground">{r.device ?? "Not recorded"}</TableCell>
              <TableCell className="whitespace-nowrap text-muted-foreground">{r.ip ?? "Not recorded"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function HrAccessLog() {
  const [filters, setFilters] = useState<HrAccessLogFilters>(NO_FILTERS);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadProblem, setDownloadProblem] = useState<string | null>(null);
  const q = useInfiniteQuery({
    queryKey: hrAccessLogKey(filters),
    queryFn: ({ pageParam }) => hrAccessLogApi.page(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false
  });
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  const first = q.data?.pages[0];
  const shown = first ? { from: first.from, to: first.to } : null;
  const count = activeFilterCount(filters);
  const update = (f: HrAccessLogFilters) => {
    setDownloadProblem(null);
    setFilters(f);
  };
  const download = async () => {
    if (downloading) return;
    setDownloadProblem(null);
    setDownloading(true);
    try {
      await hrAccessLogApi.exportCsv(filters);
    } catch (e) {
      setDownloadProblem(accessLogError(e, "We couldn't download the log. Try again."));
    } finally {
      setDownloading(false);
    }
  };
  const loadingFirst = q.isLoading;
  return (
    <div className="grid min-w-0 gap-4">
      <div className="hidden min-w-0 rounded-xl border border-border bg-card p-3 shadow-xs md:block">
        <Filters filters={filters} setFilters={update} shown={shown} />
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button type="button" variant="outline" className="min-h-[44px] md:hidden" onClick={() => setSheetOpen(true)}>
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          {count > 0 ? `Filters (${count})` : "Filters"}
        </Button>
        <Button type="button" variant="outline" className="min-h-[44px]" disabled={loadingFirst || downloading} onClick={() => runInBackground(download())}>
          <Download className="h-4 w-4" aria-hidden="true" />
          {downloading ? "Preparing..." : "Download CSV"}
        </Button>
        {count > 0 && (
          <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => update(NO_FILTERS)}>
            Clear filters
          </Button>
        )}
        <p role="status" aria-live="polite" className="min-w-0 text-sm text-muted-foreground">
          {resultCount(q.data ? rows.length : null, q.hasNextPage)}
        </p>
      </div>
      {downloadProblem && (
        <p role="alert" className="rounded-xl border border-destructive/40 p-3 text-sm text-destructive">
          {downloadProblem}
        </p>
      )}

      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-[440px]">
          <SheetHeader>
            <SheetTitle>Filters</SheetTitle>
            <SheetDescription>Narrow the data access log.</SheetDescription>
          </SheetHeader>
          <Filters filters={filters} setFilters={update} shown={shown} />
          <Button type="button" className="min-h-[44px]" onClick={() => setSheetOpen(false)}>
            Show results
          </Button>
        </SheetContent>
      </Sheet>

      {loadingFirst && (
        <div className="grid gap-2" aria-busy="true" aria-label="Loading the data access log">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {q.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-xl border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{accessLogError(q.error, ACCESS_LOG_LOAD_ERROR)}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {q.data && rows.length === 0 && !q.hasNextPage && <HrEmptyState icon={ShieldCheck} title={ACCESS_LOG_EMPTY} description="Try a longer date range, or clear the filters." />}
      {rows.length > 0 && (
        <>
          <ul className="grid min-w-0 gap-2 md:hidden" aria-label={ACCESS_LOG_TABLE_CAPTION}>
            {rows.map((r, i) => (
              <LogCard key={r.key} r={r} index={i} />
            ))}
          </ul>
          <div className="hidden min-w-0 md:block">
            <LogTable rows={rows} />
          </div>
        </>
      )}
      {q.hasNextPage && !q.isError && (
        <div>
          <Button variant="outline" className="min-h-[44px] w-full sm:w-auto" disabled={q.isFetchingNextPage} onClick={() => runInBackground(q.fetchNextPage())}>
            {q.isFetchingNextPage ? "Loading..." : "Load more"}
          </Button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{HR_ACCESS_LOG_OWN_ROWS_NOTE}</p>
      <p className="text-xs text-muted-foreground">{ACCESS_LOG_FOOTNOTE}</p>
    </div>
  );
}
