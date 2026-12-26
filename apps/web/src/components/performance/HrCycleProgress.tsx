/** An open or closed cycle: how far each step is, what HR has to look at, publishing and the people in it. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { HR_PERF_PAGE_SIZE, HR_PERF_STEP_LABELS, type HrPerfCycleView, type HrPerfEntryFilter, type HrPerfEntryRow, type HrPerfStepProgress } from "@timesheet/shared";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { longDay } from "../../lib/hr-requisitions";
import { HR_PERF_KEY, hrPerfApi, refreshPerf } from "../../services/hr-perf-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Progress } from "../ui/progress";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrPager } from "../hiring/HrPager";
import { HrSearchPicker, type Picked } from "../people/HrSearchPicker";
import { HrConfirmDialog, HrLoadError, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrEntryRows } from "./HrEntryRows";
import { PerfCard, PerfProblem, useAction } from "./HrPerfParts";

const DONE_WORDS: Record<HrPerfStepProgress["step"], string> = { GOALS: "goal sheets approved", SELF: "self reviews done", PEER: "feedback answers received", REVIEW: "manager reviews done" };
/** An anonymous feedback round gives no count: it would say who has answered. */
const doneText = (p: HrPerfStepProgress) => (p.done === null ? `${p.total} asked, anonymous` : `${p.done} of ${p.total} ${DONE_WORDS[p.step]}`);
const FILTERS: Array<[HrPerfEntryFilter, string]> = [
  ["ALL", "Everyone"],
  ["OVERDUE", "Overdue"],
  ["ATTENTION", "Needs HR"],
  ["GOALS_WAITING", "Goals waiting"],
  ["REVIEW_WAITING", "Review waiting"],
  ["READY", "Ready to publish"],
  ["PUBLISHED", "Published"],
  ["LEFT_OUT", "Left out"]
];

export function HrCycleProgress({ cycle, onCycle, reload }: Readonly<{ cycle: HrPerfCycleView; onCycle: (next: HrPerfCycleView) => void; reload: () => unknown }>) {
  const qc = useQueryClient();
  const action = useAction();
  const [publishing, setPublishing] = useState(false);
  const review = cycle.progress.find((p) => p.step === "REVIEW");
  const done = (next: HrPerfCycleView, message: string) => {
    toast.success(message);
    onCycle(next);
    refreshPerf(qc);
  };
  const { reviewerLeft, managerChanged } = cycle.attention;
  return (
    <div className="grid min-w-0 gap-4">
      <PerfProblem problem={action.problem} stale={action.stale} onReload={reload} />
      <PerfCard title={`Performance cycle: ${cycle.name}`}>
        {review && (
          <>
            <p className="text-sm font-semibold">{`${review.done ?? 0} of ${review.total} ${DONE_WORDS.REVIEW}`}</p>
            <Progress value={review.total ? ((review.done ?? 0) / review.total) * 100 : 0} aria-label="Manager reviews done" />
          </>
        )}
        <ul className="grid min-w-0 divide-y divide-border">
          {cycle.progress.map((p) => (
            <li key={p.step} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div className="min-w-0">
                <p className="font-semibold">{HR_PERF_STEP_LABELS[p.step]}</p>
                <p className="break-words text-xs text-muted-foreground">{[doneText(p), cycle.cycle.phases[p.step] && `Due ${longDay(cycle.cycle.phases[p.step]!.dueOn)}`].filter(Boolean).join(" · ")}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {p.overdue > 0 && <Badge variant="destructive">{`${p.overdue} overdue`}</Badge>}
                {p.canRemind && (
                  <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Remind: ${HR_PERF_STEP_LABELS[p.step]}`} disabled={action.busy} onClick={() => action.run(() => hrPerfApi.remind(cycle.id, p.step), (r) => {
                    toast.success(`${r.told} ${r.told === 1 ? "person" : "people"} reminded`);
                    refreshPerf(qc);
                  })}>Remind</Button>
                )}
              </div>
            </li>
          ))}
        </ul>
        {cycle.calibration && <p className="text-sm">{`Calibration: ${cycle.calibration.locked} locked, ${cycle.calibration.waiting} waiting.`}</p>}
      </PerfCard>

      {reviewerLeft + managerChanged > 0 && (
        <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          {[reviewerLeft > 0 && `${reviewerLeft} have a reviewer who has left`, managerChanged > 0 && `${managerChanged} have a new manager`].filter(Boolean).join(" and ")}
          . Show &ldquo;Needs HR&rdquo; below to hand them over.
        </p>
      )}

      {cycle.can.publish && (
        <PerfCard title="Publish results" index={1}>
          <p className="text-sm">{`${cycle.publish.ready} ready, ${cycle.publish.missing} not ready. Planned for ${longDay(cycle.cycle.publishOn)}.`}</p>
          <p className="text-xs text-muted-foreground">Nothing reaches a person until you publish. The others can follow later.</p>
          <Button type="button" className="min-h-[44px] justify-self-start" disabled={action.busy || cycle.publish.ready === 0} onClick={() => setPublishing(true)}>Publish results</Button>
        </PerfCard>
      )}

      <People cycle={cycle} onCycle={done} />

      <HrConfirmDialog
        open={publishing}
        title={`Publish ${cycle.publish.ready} ${cycle.publish.ready === 1 ? "result" : "results"}?`}
        body="Each of these people can then read their result."
        action="Publish"
        onClose={() => setPublishing(false)}
        onConfirm={() => {
          setPublishing(false);
          action.run(() => hrPerfApi.publish(cycle.id, cycle.publish.ready, cycle.publish.missing), (next) => done(next, "Results published"));
        }}
      />
    </div>
  );
}

function People({ cycle, onCycle }: Readonly<{ cycle: HrPerfCycleView; onCycle: (next: HrPerfCycleView, message: string) => void }>) {
  const [filter, setFilter] = useState<HrPerfEntryFilter>("ALL");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [handing, setHanding] = useState<HrPerfEntryRow[] | null>(null);
  const q = useDebouncedValue(search.trim(), 250);
  const list = useQuery({ queryKey: [...HR_PERF_KEY, "entries", cycle.id, filter, q, page], queryFn: () => hrPerfApi.entries(cycle.id, { filter, q: q || undefined, page }), retry: false });
  const rows = list.data?.items ?? [];
  // The server says which rows may be handed over: never the caller's own, never a finished one.
  const movable = rows.filter((r) => r.can.handOver);
  return (
    <PerfCard title="People" index={2}>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Input type="search" aria-label="Search people" placeholder="Search by name" className="min-h-[44px] min-w-0 flex-1" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <select aria-label="Show" className={`${HR_SELECT_CLASS} sm:w-52`} value={filter} onChange={(e) => { setFilter(e.target.value as HrPerfEntryFilter); setPage(1); }}>
          {FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {filter === "ATTENTION" && movable.length > 1 && <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => setHanding(movable)}>{`Hand over all ${movable.length} shown`}</Button>}
      {list.isLoading && <Skeleton className="h-32 w-full" />}
      {list.isError && <HrLoadError error={list.error} fallback="The people could not be loaded." onRetry={() => list.refetch()} />}
      {list.data && rows.length === 0 && <p className="text-sm text-muted-foreground">Nobody to show.</p>}
      <HrEntryRows
        rows={rows}
        showReviewer
        extra={(row) => row.can.handOver && <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Hand over ${row.person.name}`} onClick={() => setHanding([row])}>Hand over</Button>}
      />
      <HrPager page={page} total={list.data?.total ?? 0} size={HR_PERF_PAGE_SIZE} onPage={setPage} />
      {handing && <HandOver cycle={cycle} rows={handing} onClose={() => setHanding(null)} onDone={(next) => { setHanding(null); onCycle(next, "Handed over"); }} />}
    </PerfCard>
  );
}

function HandOver({ cycle, rows, onClose, onDone }: Readonly<{ cycle: HrPerfCycleView; rows: HrPerfEntryRow[]; onClose: () => void; onDone: (next: HrPerfCycleView) => void }>) {
  const [reviewer, setReviewer] = useState<Picked | null>(null);
  const action = useAction();
  return (
    <HrSheetForm
      title={rows.length === 1 ? `Hand over ${rows[0]!.person.name}` : `Hand over ${rows.length} people`}
      description="The new reviewer takes over the goals and the review. The old one loses access at once."
      onClose={onClose}
      saving={action.busy}
      problem={action.problem}
      action="Hand over"
      onSubmit={() => action.run(() => hrPerfApi.handOver(cycle.id, rows.map((r) => ({ entryId: r.id, version: r.version, reviewerId: reviewer?.id ?? null }))), onDone)}
    >
      <HrSearchPicker label="New reviewer" value={reviewer} onChange={setReviewer} search={hrPerfApi.people} searchKey="perf-people" help="Leave empty to use each person's manager now." />
    </HrSheetForm>
  );
}
