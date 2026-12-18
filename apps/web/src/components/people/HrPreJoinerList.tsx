/** People > Onboarding lists: one tab's joiners as ProfileCards, paged by cursor. Rows never carry a personal email or phone (D2). */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { AlertTriangle, CalendarDays, Check, FileCheck2, LayoutGrid, ListChecks, Rows3, UserPlus, UserX } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { ProfileCard, ProfileCardBadge, type ProfileCardAccent } from "../ProfileCard";
import type { HrPreJoinerListStatus, HrPreJoinerSummary } from "@timesheet/shared";
import { checklistServerMessage, dueLabel, progressLabel, taskStatusLabel } from "../../lib/hr-checklists";
import { cn } from "../../lib/utils";
import { documentsToCheckLabel, joinLabel, joinerKpis, nextBlocker, preJoinerServerMessage, preJoinerStatusLabel } from "../../lib/hr-pre-joiners";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistRunKey, hrChecklistsApi, hrPreJoinersApi, hrPreJoinersKey } from "../../services/hr-api";
import { PersonAvatar } from "../attendance/attendance-ui";
import { HrProgressBar, HrProgressRing } from "./HrProgressRing";
import { HrEmptyState, HrSheet, HrStatTile, revealProps } from "./ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";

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
    <section aria-label="Joining checklist" className="grid min-w-0 gap-4">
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

function JoinerTable({ rows, selectedId, onSelect }: Readonly<{ rows: HrPreJoinerSummary[]; selectedId: string | null; onSelect: (id: string) => void }>) {
  return (
    <div className="min-w-0 overflow-x-auto rounded-xl border border-border bg-card shadow-xs">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Person</TableHead>
            <TableHead className="hidden md:table-cell">Joins</TableHead>
            <TableHead className="hidden sm:table-cell">Readiness</TableHead>
            <TableHead>Next blocker</TableHead>
            <TableHead className="text-right">Checklist</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((p) => {
            const join = joinLabel(p);
            const blocker = nextBlocker(p);
            const picked = p.id === selectedId;
            return (
              <TableRow key={p.id} data-state={picked ? "selected" : undefined}>
                <TableCell className="min-w-0">
                  <div className="flex min-w-0 items-center gap-3">
                    <PersonAvatar name={p.name} className="h-9 w-9 shrink-0" />
                    <div className="min-w-0">
                      <Link to={`/app/people/onboarding/${encodeURIComponent(p.id)}`} className="focus-ring break-words rounded text-sm font-medium hover:underline">
                        {p.name}
                      </Link>
                      <p className="break-words text-xs text-muted-foreground">{[p.designation, p.department].filter(Boolean).join(" · ") || preJoinerStatusLabel(p.status)}</p>
                      {p.manager && <p className="break-words text-xs text-muted-foreground">{`Manager ${p.manager.name}`}</p>}
                      <p className="break-words text-xs text-muted-foreground md:hidden">{join.text}</p>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <span className={cn("text-sm", join.tone === "danger" && "font-medium text-destructive")}>{join.text}</span>
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  {p.checklist ? (
                    <div className="grid min-w-[7rem] gap-1">
                      <span className="text-xs text-muted-foreground">{progressLabel(p.checklist.progress)}</span>
                      <HrProgressBar fraction={p.checklist.progress.done / p.checklist.progress.total} />
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground">No checklist</span>
                  )}
                </TableCell>
                <TableCell>
                  {blocker && <Badge variant={TONE_BADGE[blocker.tone]}>{blocker.text}</Badge>}
                  {!blocker && <span className="text-xs text-muted-foreground">{preJoinerStatusLabel(p.status)}</span>}
                </TableCell>
                <TableCell className="text-right">
                  {p.checklist ? (
                    <Button type="button" variant="ghost" size="sm" className="min-h-[44px]" aria-label={`Show ${p.name}'s checklist`} onClick={() => onSelect(p.id)}>
                      <ListChecks className="h-4 w-4" aria-hidden="true" />
                      <span className="ml-1.5 hidden sm:inline">Open</span>
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">None yet</span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function JoinerKpiStrip({ rows }: Readonly<{ rows: HrPreJoinerSummary[] }>) {
  const k = joinerKpis(rows);
  return (
    <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4" role="group" aria-label="Onboarding at a glance">
      <HrStatTile label="Joining this week" value={k.joiningThisWeek} icon={<CalendarDays className="h-4 w-4" aria-hidden="true" />} />
      <HrStatTile label="Overdue tasks" value={k.overdueTasks} icon={<AlertTriangle className="h-4 w-4" aria-hidden="true" />} tone={k.overdueTasks > 0 ? "destructive" : "default"} />
      <HrStatTile label="No checklist" value={k.noChecklist} icon={<UserX className="h-4 w-4" aria-hidden="true" />} tone={k.noChecklist > 0 ? "warning" : "default"} />
      <HrStatTile label="Documents to check" value={k.documentsToCheck} icon={<FileCheck2 className="h-4 w-4" aria-hidden="true" />} tone={k.documentsToCheck > 0 ? "warning" : "default"} />
    </div>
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
  const [layout, setLayout] = useState<"table" | "cards">("table");
  const selected = rows.find((p) => p.id === selectedId && p.checklist) ?? null;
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
      {rows.length > 0 && status === "upcoming" && <JoinerKpiStrip rows={rows} />}
      {rows.length > 0 && (
        <div className="flex min-w-0 justify-end" role="group" aria-label="List layout">
          <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
            <Button type="button" variant={layout === "table" ? "secondary" : "ghost"} size="sm" className="min-h-[44px]" aria-pressed={layout === "table"} onClick={() => setLayout("table")}>
              <Rows3 className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Table
            </Button>
            <Button type="button" variant={layout === "cards" ? "secondary" : "ghost"} size="sm" className="min-h-[44px]" aria-pressed={layout === "cards"} onClick={() => setLayout("cards")}>
              <LayoutGrid className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Cards
            </Button>
          </div>
        </div>
      )}
      {rows.length > 0 && layout === "table" && <JoinerTable rows={rows} selectedId={selected?.id ?? null} onSelect={setSelectedId} />}
      {rows.length > 0 && layout === "cards" && (
        <ul className={CARD_GRID}>
          {rows.map((p, i) => (
            <JoinerCard key={p.id} p={p} index={i} selected={p.id === selected?.id} onSelect={() => setSelectedId(p.id)} />
          ))}
        </ul>
      )}
      <HrSheet open={selected !== null} onOpenChange={(o) => !o && setSelectedId(null)} title={selected ? `${selected.name}'s checklist` : "Checklist"} description="Read-only. Open the checklist to complete tasks.">
        {selected?.checklist && <JoinerChecklistPanel key={selected.id} p={selected} checklist={selected.checklist} />}
      </HrSheet>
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
