/** People > Onboarding lists: one tab's joiners, paged by cursor. Rows never carry a personal email or phone (D2). */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Check, UserPlus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { HrPreJoinerListStatus, HrPreJoinerSummary } from "@timesheet/shared";
import { checklistServerMessage, dueLabel, progressLabel, taskStatusLabel } from "../../lib/hr-checklists";
import { cn } from "../../lib/utils";
import { documentsToCheckLabel, joinLabel, preJoinerServerMessage, preJoinerStatusLabel } from "../../lib/hr-pre-joiners";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistRunKey, hrChecklistsApi, hrPreJoinersApi, hrPreJoinersKey } from "../../services/hr-api";
import { PersonAvatar } from "../attendance/attendance-ui";
import { HrProgressBar, HrProgressRing } from "./HrProgressRing";
import { HrEmptyState, HrSpotlightCard, revealProps } from "./ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

const TONE_BADGE = { danger: "destructive", warning: "warning", neutral: "muted", success: "success" } as const;
const EMPTY_TEXT: Record<HrPreJoinerListStatus, string> = {
  upcoming: "Nobody is waiting to join.",
  joined: "Nobody has joined through Onboarding yet.",
  withdrawn: "No withdrawn offers."
};

function JoinerCard({ p, index, selected, onSelect }: Readonly<{ p: HrPreJoinerSummary; index: number; selected: boolean; onSelect: () => void }>) {
  const join = joinLabel(p);
  const docs = documentsToCheckLabel(p.documentsToCheck);
  const role = [p.designation, p.department].filter(Boolean).join(", ");
  return (
    <li {...revealProps(index, "min-w-0")}>
      <HrSpotlightCard className={cn("relative grid min-w-0 gap-1.5 rounded-xl p-3 shadow-xs", selected && "border-primary/50 bg-primary/5")}>
        {/* The whole card picks the checklist shown beside the list; the name link stays on top and opens the joiner's page. */}
        {p.checklist && <button type="button" className="focus-ring absolute inset-0 rounded-xl" aria-pressed={selected} aria-label={`Show ${p.name}'s checklist`} onClick={onSelect} />}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <PersonAvatar name={p.name} className="h-9 w-9" />
          <Link to={`/app/people/onboarding/${encodeURIComponent(p.id)}`} className="focus-ring relative flex min-h-[44px] min-w-0 items-center break-words rounded text-sm font-semibold hover:underline">
            {p.name}
          </Link>
          <Badge variant="muted">{preJoinerStatusLabel(p.status)}</Badge>
          {(join.tone === "danger" || join.tone === "warning") && <Badge variant={TONE_BADGE[join.tone]}>{join.tone === "danger" ? "Late" : "Today"}</Badge>}
        </div>
        <p className="break-words text-xs text-muted-foreground">{[join.text, role].filter(Boolean).join(" - ")}</p>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {p.manager && <span className="break-words">{`Manager ${p.manager.name}`}</span>}
          {p.checklist && <span>{progressLabel(p.checklist.progress)}</span>}
          {docs && <span>{docs}</span>}
        </div>
        {p.checklist && <HrProgressBar fraction={p.checklist.progress.done / p.checklist.progress.total} />}
      </HrSpotlightCard>
    </li>
  );
}

/** The selected joiner's checklist, read-only, from the same run endpoint the checklist page uses. */
function JoinerChecklistPanel({ p, checklist }: Readonly<{ p: HrPreJoinerSummary; checklist: NonNullable<HrPreJoinerSummary["checklist"]> }>) {
  const q = useQuery({ queryKey: hrChecklistRunKey(checklist.runId), queryFn: () => hrChecklistsApi.run(checklist.runId), retry: false });
  const { done, total } = q.data?.progress ?? checklist.progress;
  return (
    <section aria-label="Joining checklist" className="grid min-w-0 gap-4 rounded-xl border border-border bg-card p-4 shadow-xs">
      <div className="flex min-w-0 items-center gap-3">
        <PersonAvatar name={p.name} className="h-14 w-14 ring-2 ring-primary/25" />
        <div className="min-w-0">
          <p className="break-words text-base font-semibold">{p.name}</p>
          {p.designation && <p className="break-words text-xs text-muted-foreground">{p.designation}</p>}
        </div>
      </div>
      <h2 className="text-sm font-semibold">Joining checklist</h2>
      <div className="flex min-w-0 flex-wrap items-start gap-4">
        <HrProgressRing fraction={done / total}>
          <span aria-hidden="true">{`${done}/${total}`}</span>
          <span className="sr-only">{progressLabel(q.data?.progress ?? checklist.progress)}</span>
        </HrProgressRing>
        <div className="grid min-w-0 flex-1 basis-48 gap-2">
          {q.isLoading && <Skeleton className="h-24 w-full" aria-busy="true" aria-label="Loading the checklist" />}
          {q.isError && (
            <p role="alert" className="text-sm text-destructive">
              {checklistServerMessage(q.error, "Could not load this checklist.")}
            </p>
          )}
          {q.data && (
            <ul className="grid min-w-0 gap-2" aria-label="Tasks">
              {q.data.tasks.map((t, i) => {
                const due = dueLabel(t);
                const isDone = t.status === "DONE";
                return (
                  <li key={t.id} {...revealProps(i, "flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/20 p-2.5")}>
                    <span aria-hidden="true" className={cn("grid h-5 w-5 shrink-0 place-items-center rounded-md border-2", isDone ? "border-primary bg-primary text-primary-foreground" : "border-border")}>
                      {isDone && <Check className="h-3.5 w-3.5" />}
                    </span>
                    <span className="min-w-0 flex-1 basis-32 break-words text-sm">{t.title}</span>
                    {!isDone && t.status !== "TODO" && <Badge variant="outline">{taskStatusLabel(t.status)}</Badge>}
                    <Badge variant={TONE_BADGE[due.tone]}>{due.text}</Badge>
                  </li>
                );
              })}
            </ul>
          )}
          <div>
            <Button asChild variant="outline" className="min-h-[44px]">
              <Link to={`/app/people/checklists/${encodeURIComponent(checklist.runId)}`}>Open the checklist</Link>
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}

export function HrPreJoinerList({ status }: Readonly<{ status: HrPreJoinerListStatus }>) {
  const q = useInfiniteQuery({
    queryKey: hrPreJoinersKey(status),
    queryFn: ({ pageParam }) => hrPreJoinersApi.list(status, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const withChecklist = rows.filter((p) => p.checklist);
  const selected = withChecklist.find((p) => p.id === selectedId) ?? withChecklist[0] ?? null;
  return (
    <div className="grid min-w-0 gap-3 pt-3">
      {q.isLoading && (
        <div className="grid gap-2" aria-busy="true" aria-label="Loading joiners">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {q.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{preJoinerServerMessage(q.error, "Could not load the list.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {q.data && rows.length === 0 && <HrEmptyState compact icon={UserPlus} title={EMPTY_TEXT[status]} />}
      {rows.length > 0 && (
        <div className={cn("grid min-w-0 items-start gap-4", selected && "lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]")}>
          <ul className="grid min-w-0 gap-2">
            {rows.map((p, i) => (
              <JoinerCard key={p.id} p={p} index={i} selected={p.id === selected?.id} onSelect={() => setSelectedId(p.id)} />
            ))}
          </ul>
          {selected?.checklist && <JoinerChecklistPanel key={selected.id} p={selected} checklist={selected.checklist} />}
        </div>
      )}
      {q.hasNextPage && (
        <div>
          <Button variant="outline" className="min-h-[44px] w-full sm:w-auto" disabled={q.isFetchingNextPage} onClick={() => runInBackground(q.fetchNextPage())}>
            {q.isFetchingNextPage ? "Loading..." : "Load more"}
          </Button>
        </div>
      )}
    </div>
  );
}
