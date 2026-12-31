/** WHAT: /app/team/reviews. The people whose goals and reviews the caller looks after. */
import { useQuery } from "@tanstack/react-query";
import { Star } from "lucide-react";
import { useState } from "react";
import { HR_PERF_PAGE_SIZE, type HrPerfEntryFilter } from "@timesheet/shared";
import { HrPager } from "../components/hiring/HrPager";
import { HrEntryRows } from "../components/performance/HrEntryRows";
import { PerfLink } from "../components/performance/HrPerfParts";
import { HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { Skeleton } from "../components/ui/skeleton";
import { HR_PERF_KEY, hrPerfApi } from "../services/hr-perf-api";

const FILTERS: Array<[HrPerfEntryFilter, string]> = [
  ["ALL", "Everyone"],
  ["GOALS_WAITING", "Goals waiting for me"],
  ["REVIEW_WAITING", "Review waiting for me"],
  ["OVERDUE", "Overdue"],
  ["PUBLISHED", "Published"]
];

export function PerfTeamReviewsPage() {
  const [filter, setFilter] = useState<HrPerfEntryFilter>("ALL");
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: [...HR_PERF_KEY, "team", filter, page], queryFn: () => hrPerfApi.team({ filter, page }), retry: false });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Team reviews" icon={Star} description="Goal sheets and reviews of the people you review." />
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <select aria-label="Show" className={`${HR_SELECT_CLASS} sm:w-64`} value={filter} onChange={(e) => { setFilter(e.target.value as HrPerfEntryFilter); setPage(1); }}>
          {FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <PerfLink to="/app/people/performance/plans">Improvement plans</PerfLink>
      </div>
      {list.isLoading && <Skeleton className="h-40 w-full" />}
      {list.isError && <HrLoadError error={list.error} fallback="The reviews could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && <HrEmptyState icon={Star} title={filter === "ALL" ? "Nobody to review yet" : "Nothing here"} description={filter === "ALL" ? "People appear when a cycle opens with you as their reviewer." : "Change what is shown."} />}
      {list.data && list.data.items.length > 0 && <HrEntryRows rows={list.data.items} asReviewer showCycle />}
      <HrPager page={page} total={list.data?.total ?? 0} size={HR_PERF_PAGE_SIZE} onPage={setPage} />
    </div>
  );
}
