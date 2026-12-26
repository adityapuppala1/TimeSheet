/** WHAT: /app/people/performance (hr:view). The review cycles. */
import { useQuery } from "@tanstack/react-query";
import { Plus, TrendingUp } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { HR_PERF_CYCLE_STATUS_LABELS, HR_PERF_PAGE_SIZE, hrPerfCycleStatuses, type HrPerfCycleStatus } from "@timesheet/shared";
import { HrPager } from "../components/hiring/HrPager";
import { PerfLink } from "../components/performance/HrPerfParts";
import { HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Progress } from "../components/ui/progress";
import { Skeleton } from "../components/ui/skeleton";
import { periodLabel } from "../lib/hr-perf";
import { longDay } from "../lib/hr-requisitions";
import { HR_PERF_KEY, hrPerfApi } from "../services/hr-perf-api";

export function PerfCyclesPage() {
  const [status, setStatus] = useState<HrPerfCycleStatus | "">("");
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: [...HR_PERF_KEY, "cycles", status, page], queryFn: () => hrPerfApi.cycles({ status: status || undefined, page }), retry: false });
  const create = list.data?.canCreate ? (
    <Button asChild className="min-h-[44px]">
      <Link to="/app/people/performance/new">
        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
        New cycle
      </Link>
    </Button>
  ) : undefined;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Performance" icon={TrendingUp} description="Review cycles: goals, reviews, calibration and results." actions={create} />
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <select aria-label="Status" className={`${HR_SELECT_CLASS} sm:w-52`} value={status} onChange={(e) => { setStatus(e.target.value as HrPerfCycleStatus | ""); setPage(1); }}>
          <option value="">All cycles</option>
          {hrPerfCycleStatuses.map((s) => <option key={s} value={s}>{HR_PERF_CYCLE_STATUS_LABELS[s]}</option>)}
        </select>
        <PerfLink to="/app/people/performance/plans">Improvement plans</PerfLink>
      </div>
      {list.isLoading && <Skeleton className="h-40 w-full" />}
      {list.isError && <HrLoadError error={list.error} fallback="The cycles could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && <HrEmptyState icon={TrendingUp} title="No cycles yet" description="A cycle sets the dates for goals and reviews." action={create} />}
      {list.data && list.data.items.length > 0 && (
        <ul className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
          {list.data.items.map((c, i) => (
            <li key={c.id} {...revealProps(i, "grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4")}>
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h2 className="min-w-0 break-words text-sm font-semibold">{c.name}</h2>
                <Badge variant={c.status === "OPEN" ? "info" : "muted"}>{HR_PERF_CYCLE_STATUS_LABELS[c.status]}</Badge>
              </div>
              <p className="break-words text-xs text-muted-foreground">{`${periodLabel(c.periodStart, c.periodEnd)} · Publishing ${longDay(c.publishOn)}`}</p>
              {c.status !== "DRAFT" && (
                <>
                  <p className="text-sm font-medium">{`${c.published} of ${c.people} results published`}</p>
                  <Progress value={c.people ? (c.published / c.people) * 100 : 0} aria-label={`Results published in ${c.name}`} />
                </>
              )}
              <PerfLink to={`/app/people/performance/${encodeURIComponent(c.id)}`} label={`Open ${c.name}`}>Open cycle</PerfLink>
            </li>
          ))}
        </ul>
      )}
      <HrPager page={page} total={list.data?.total ?? 0} size={HR_PERF_PAGE_SIZE} onPage={setPage} />
    </div>
  );
}
