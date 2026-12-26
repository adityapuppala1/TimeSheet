/** WHAT: /app/my-reviews. The person's cycles and results, feedback asked of them, and their improvement plan. */
import { useQuery } from "@tanstack/react-query";
import { Star } from "lucide-react";
import { HR_IMPROVEMENT_PLAN_STATUS_LABELS, HR_PERF_ENTRY_STATE_LABELS, HR_PERF_STEP_LABELS, type HrPerfMine } from "@timesheet/shared";
import { PerfCard, PerfLink } from "../components/performance/HrPerfParts";
import { HrLoadError } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Skeleton } from "../components/ui/skeleton";
import { periodLabel } from "../lib/hr-perf";
import { longDay } from "../lib/hr-requisitions";
import { HR_PERF_KEY, hrPerfApi } from "../services/hr-perf-api";

const REQUEST_WORDS = { OPEN: "Waiting for you", SUBMITTED: "Sent", DECLINED: "Declined", CLOSED: "Closed" } as const;

export function PerfMyReviewsPage() {
  const mine = useQuery({ queryKey: [...HR_PERF_KEY, "mine"], queryFn: hrPerfApi.mine, retry: false });
  const data = mine.data;
  const nothing = data && data.entries.length + data.peerRequests.length + data.plans.length === 0;
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title="My reviews" icon={Star} description="Your results, feedback you were asked for and your plan." />
      {mine.isLoading && <Skeleton className="h-64 w-full" />}
      {mine.isError && <HrLoadError error={mine.error} fallback="Your reviews could not be loaded." onRetry={() => mine.refetch()} />}
      {nothing && <HrEmptyState icon={Star} title="Nothing yet" description="Reviews appear here when a cycle that includes you is opened." />}
      {data && data.peerRequests.length > 0 && (
        <PerfCard title="Feedback asked of you">
          <ul className="grid divide-y divide-border">
            {data.peerRequests.map((r) => (
              <li key={r.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{r.person.name}</p>
                  <p className="break-words text-xs text-muted-foreground">{`${r.cycle} · Due ${longDay(r.dueOn)}`}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={r.status === "OPEN" ? "warning" : "muted"}>{REQUEST_WORDS[r.status]}</Badge>
                  <PerfLink to={`/app/feedback/${encodeURIComponent(r.id)}`} label={`Open feedback for ${r.person.name}`}>Open</PerfLink>
                </div>
              </li>
            ))}
          </ul>
        </PerfCard>
      )}
      {data && data.entries.length > 0 && (
        <ul className="grid min-w-0 gap-3">
          {data.entries.map((e, i) => <Cycle key={e.id} row={e} index={i} />)}
        </ul>
      )}
      {data && data.plans.length > 0 && (
        <PerfCard title="Your improvement plan" index={2}>
          <ul className="grid divide-y divide-border">
            {data.plans.map((p) => (
              <li key={p.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
                <p className="min-w-0 break-words text-sm">{[`${longDay(p.startsOn)} to ${longDay(p.endsOn)}`, p.manager?.name].filter(Boolean).join(" · ")}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">{HR_IMPROVEMENT_PLAN_STATUS_LABELS[p.status]}</Badge>
                  <PerfLink to={`/app/people/performance/plans/${encodeURIComponent(p.id)}`}>Open plan</PerfLink>
                </div>
              </li>
            ))}
          </ul>
        </PerfCard>
      )}
    </div>
  );
}

function Cycle({ row, index }: Readonly<{ row: HrPerfMine["entries"][number]; index: number }>) {
  return (
    <li {...revealProps(index, "grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4")}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 break-words text-sm font-semibold">{row.cycle.name}</h2>
        <Badge variant="secondary">{HR_PERF_ENTRY_STATE_LABELS[row.state]}</Badge>
      </div>
      <p className="break-words text-xs text-muted-foreground">{[periodLabel(row.cycle.periodStart, row.cycle.periodEnd), row.reviewer && `Manager: ${row.reviewer.name}`].filter(Boolean).join(" · ")}</p>
      {row.result && <p className="text-lg font-bold">{`${row.result.finalRating} · ${row.result.finalLabel}`}</p>}
      {row.result && !row.result.acknowledgedAt && <p><Badge variant="warning">Not marked as read yet</Badge></p>}
      {row.next && <p className="text-sm">{`Next: ${HR_PERF_STEP_LABELS[row.next.step]}, due ${longDay(row.next.dueOn)}`}</p>}
      <PerfLink to={`/app/reviews/${encodeURIComponent(row.id)}`} label={`Open my review for ${row.cycle.name}`}>Open</PerfLink>
    </li>
  );
}
