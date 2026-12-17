/** People > Onboarding lists: one tab's joiners as ProfileCards, paged by cursor. Rows never carry a personal email or phone (D2). */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { CalendarDays, Check, ListChecks, UserPlus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { ProfileCard, ProfileCardBadge, type ProfileCardAccent } from "../ProfileCard";
import type { HrPreJoinerListStatus, HrPreJoinerSummary } from "@timesheet/shared";
import { checklistServerMessage, dueLabel, progressLabel, taskStatusLabel } from "../../lib/hr-checklists";
import { cn } from "../../lib/utils";
import { documentsToCheckLabel, joinLabel, preJoinerServerMessage, preJoinerStatusLabel } from "../../lib/hr-pre-joiners";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistRunKey, hrChecklistsApi, hrPreJoinersApi, hrPreJoinersKey } from "../../services/hr-api";
import { PersonAvatar } from "../attendance/attendance-ui";
import { HrProgressBar, HrProgressRing } from "./HrProgressRing";
import { HrEmptyState, revealProps } from "./ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

const CARD_GRID = "grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-4";
const TONE_ACCENT: Record<string, ProfileCardAccent> = { danger: "birthday", warning: "milestone" };
const TONE_BADGE = { danger: "destructive", warning: "warning", neutral: "muted", success: "success" } as const;
const EMPTY_TEXT: Record<HrPreJoinerListStatus, string> = {
  upcoming: "Nobody is waiting to join.",
  joined: "Nobody has joined through Onboarding yet.",
  withdrawn: "No withdrawn offers."
};

function JoinerCard({ p, index, selected, onSelect }: Readonly<{ p: HrPreJoinerSummary; index: number; selected: boolean; onSelect: () => void }>) {
  const join = joinLabel(p);
  const docs = documentsToCheckLabel(p.documentsToCheck);
  const urgent = join.tone === "danger" || join.tone === "warning";
  return (
    <li {...revealProps(index, "min-w-0")}>
      {/* The tile opens the joiner's page; the footer button picks the checklist shown beside the list. */}
      <ProfileCard
        as="div"
        name={p.name}
        to={`/app/people/onboarding/${encodeURIComponent(p.id)}`}
        designation={p.designation}
        department={p.department}
        accent={TONE_ACCENT[join.tone] ?? "anniversary"}
        className={cn(selected && "ring-2 ring-primary/60")}
        badges={
          <>
            <ProfileCardBadge>{preJoinerStatusLabel(p.status)}</ProfileCardBadge>
            {urgent && <Badge variant={TONE_BADGE[join.tone]}>{join.tone === "danger" ? "Late" : "Today"}</Badge>}
          </>
        }
        footer={
          p.checklist ? (
            <Button type="button" variant={selected ? "secondary" : "ghost"} size="sm" className={cn("min-h-[44px] w-full", !selected && "profile-card-reveal")} aria-pressed={selected} aria-label={`Show ${p.name}'s checklist`} onClick={onSelect}>
              <ListChecks className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {selected ? "Checklist shown" : "Show checklist"}
            </Button>
          ) : (
            <span className="w-full px-1 text-center text-xs text-muted-foreground">No checklist yet</span>
          )
        }
      >
        <div className="grid min-w-0 gap-2 text-xs text-muted-foreground">
          <p className="flex min-w-0 items-center justify-center gap-1.5">
            <CalendarDays className="profile-card-accent h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{join.text}</span>
          </p>
          {p.manager && <p className="break-words">{`Manager ${p.manager.name}`}</p>}
          {docs && <p>{docs}</p>}
          {p.checklist && (
            <div className="grid min-w-0 gap-1">
              <span>{progressLabel(p.checklist.progress)}</span>
              <HrProgressBar fraction={p.checklist.progress.done / p.checklist.progress.total} />
            </div>
          )}
        </div>
      </ProfileCard>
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
        <div className={CARD_GRID} aria-busy="true" aria-label="Loading joiners">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-72 w-full rounded-[1.25rem]" />
          ))}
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
        <div className={cn("grid min-w-0 items-start gap-4", selected && "lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]")}>
          <ul className={CARD_GRID}>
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
