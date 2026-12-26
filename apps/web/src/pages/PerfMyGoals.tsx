/** WHAT: /app/my-goals. The person's goal sheet for the cycle they are in, as the mockup "My goals" shows it. */
import { useQuery } from "@tanstack/react-query";
import { Target } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import type { HrPerfMine } from "@timesheet/shared";
import { HrGoalSheet } from "../components/performance/HrGoalSheet";
import { PerfLink, PerfNotFound, PerfRefreshFailed, PerfSteps } from "../components/performance/HrPerfParts";
import { usePerfEntry } from "../components/performance/use-entry";
import { HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { Skeleton } from "../components/ui/skeleton";
import { currentEntry, entrySteps, periodLabel } from "../lib/hr-perf";
import { HR_PERF_KEY, hrPerfApi } from "../services/hr-perf-api";

export function PerfMyGoalsPage() {
  const mine = useQuery({ queryKey: [...HR_PERF_KEY, "mine"], queryFn: hrPerfApi.mine, retry: false });
  const [chosen, setChosen] = useState("");
  const entries = mine.data?.entries ?? [];
  const picked = entries.find((e) => e.id === chosen) ?? currentEntry(entries);
  if (picked) return <Sheet key={picked.id} id={picked.id} entries={entries} onPick={setChosen} />;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="My goals" icon={Target} />
      {mine.isLoading && <Skeleton className="h-64 w-full" />}
      {mine.isError && <HrLoadError error={mine.error} fallback="Your goals could not be loaded." onRetry={() => mine.refetch()} />}
      {mine.data && <HrEmptyState icon={Target} title="No goals to set yet" description="Your goals appear here when a review cycle that includes you is opened." />}
    </div>
  );
}

function Sheet({ id, entries, onPick }: Readonly<{ id: string; entries: HrPerfMine["entries"]; onPick: (id: string) => void }>) {
  const { query, generation, onEntry, reload } = usePerfEntry(id);
  const entry = query.data;
  const description = entry ? [entry.cycle.name, periodLabel(entry.cycle.periodStart, entry.cycle.periodEnd), entry.reviewer && `Manager: ${entry.reviewer.name}`].filter(Boolean).join(" · ") : undefined;
  // The sheet's buttons sit in the page header, which comes first, above the cycle picker and the steps.
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const header = (actions: React.ReactNode) => (slot ? createPortal(actions, slot) : null);
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title="My goals" icon={Target} description={description} actions={<div ref={setSlot} className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden" />} />
      {query.isLoading && <Skeleton className="h-64 w-full" />}
      {query.isError && !entry && <HrLoadError error={query.error} fallback="Your goals could not be loaded." onRetry={() => query.refetch()} />}
      {query.isError && entry && <PerfRefreshFailed onRetry={() => query.refetch()} />}
      {entry === null && <PerfNotFound />}
      {entries.length > 1 && (
        <select aria-label="Cycle" className={`${HR_SELECT_CLASS} sm:w-64`} value={id} onChange={(e) => onPick(e.target.value)}>
          {entries.map((e) => <option key={e.id} value={e.id}>{e.cycle.name}</option>)}
        </select>
      )}
      {entry && !entry.cycle.phases.GOALS && (
        <>
          <HrEmptyState icon={Target} title="No goals in this cycle" description="This cycle rates competencies only." />
        </>
      )}
      {entry?.cycle.phases.GOALS && (
        <>
          <PerfSteps steps={entrySteps(entry)} />
          {entry.goalsLeftOut && <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">HR left goals out of your score in this cycle.</p>}
          <HrGoalSheet key={`${entry.sheet?.status}:${entry.can.editGoals}:${generation}`} entry={entry} onEntry={onEntry} reload={reload} header={header} />
        </>
      )}
      {entry && <PerfLink to={`/app/reviews/${encodeURIComponent(entry.id)}`}>Open my review for this cycle</PerfLink>}
    </div>
  );
}
