/** People > Checklists lists: In progress, Unassigned and Finished, each paged by cursor with "Load more". */
import { useInfiniteQuery } from "@tanstack/react-query";
import { CalendarDays } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { HrChecklistRunSummary, HrChecklistTaskView } from "@timesheet/shared";
import { checklistKindOn, checklistServerMessage, dueLabel, ownerLabel, progressLabel, runStatusLabel } from "../../lib/hr-checklists";
import { formatDate } from "../../lib/format";
import { hrExpiryDay } from "../../lib/hr-documents";
import { checklistRunMonth } from "../../lib/hr-payroll";
import { anchorLabel, subjectPath } from "../../lib/hr-pre-joiners";
import { useChecklistTaskActions } from "../../lib/use-checklist-actions";
import { useHrmsStatus } from "../../lib/use-hrms";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistRunsKey, hrChecklistUnassignedKey, hrChecklistsApi } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { PersonAvatar } from "../attendance/attendance-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { HrChecklistAssignDialog } from "./HrChecklistAssignDialog";

const DUE_BADGE = { danger: "destructive", warning: "warning", neutral: "muted", success: "success" } as const;
const EMPTY = "rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground";

function Problem({ error, retry }: Readonly<{ error: unknown; retry: () => void }>) {
  return (
    <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
      <p className="text-sm text-destructive">{checklistServerMessage(error, "Could not load the list.")}</p>
      <div>
        <Button variant="outline" className="min-h-[44px]" onClick={retry}>
          Try again
        </Button>
      </div>
    </div>
  );
}

const Loading = () => (
  <div className="grid gap-2" aria-busy="true" aria-label="Loading checklists">
    <Skeleton className="h-16 w-full" />
    <Skeleton className="h-16 w-full" />
  </div>
);

function LoadMore({ show, busy, onClick }: Readonly<{ show: boolean; busy: boolean; onClick: () => void }>) {
  if (!show) return null;
  return (
    <div>
      <Button variant="outline" className="min-h-[44px] w-full sm:w-auto" disabled={busy} onClick={onClick}>
        {busy ? "Loading..." : "Load more"}
      </Button>
    </div>
  );
}

function RunCard({ run }: Readonly<{ run: HrChecklistRunSummary }>) {
  const finished = run.status !== "OPEN";
  const when = run.status === "DONE" ? run.completedAt : run.cancelledAt;
  const month = checklistRunMonth(run.subject);
  return (
    <li className="grid min-w-0 gap-1.5 rounded-lg border border-border bg-card p-3">
      <div className="flex min-w-0 items-center gap-3">
        {month === null && <PersonAvatar name={run.subject.name} avatarUrl={run.subject.avatarUrl} />}
        {month !== null && <CalendarDays className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
        <Link to={`/app/people/checklists/${encodeURIComponent(run.id)}`} className="focus-ring flex min-h-[44px] min-w-0 items-center break-words rounded text-sm font-medium hover:underline">
          {run.subject.name}
        </Link>
      </div>
      <p className="break-words text-xs text-muted-foreground">{run.templateName}</p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {month === null && <span>{`${anchorLabel(run.subject)} ${hrExpiryDay(run.anchorDate)}`}</span>}
        <span>{progressLabel(run.progress)}</span>
        {run.progress.overdue > 0 && <Badge variant="destructive">Overdue</Badge>}
        {finished && <Badge variant={run.status === "DONE" ? "success" : "muted"}>{runStatusLabel(run.status)}</Badge>}
        {finished && when && <span>{formatDate(when)}</span>}
      </div>
    </li>
  );
}

function useRuns(status: "open" | "done" | "cancelled", enabled = true) {
  return useInfiniteQuery({
    queryKey: hrChecklistRunsKey(status),
    queryFn: ({ pageParam }) => hrChecklistsApi.runs(status, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    retry: false
  });
}

export function HrChecklistInProgress() {
  const q = useRuns("open");
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="grid min-w-0 gap-3 pt-3">
      {q.isLoading && <Loading />}
      {q.isError && <Problem error={q.error} retry={() => runInBackground(q.refetch())} />}
      {q.data && rows.length === 0 && <p className={EMPTY}>No checklists in progress.</p>}
      {rows.length > 0 && (
        <ul className="grid min-w-0 gap-2">
          {rows.map((r) => (
            <RunCard key={r.id} run={r} />
          ))}
        </ul>
      )}
      <LoadMore show={Boolean(q.hasNextPage)} busy={q.isFetchingNextPage} onClick={() => runInBackground(q.fetchNextPage())} />
    </div>
  );
}

export function HrChecklistFinished() {
  const done = useRuns("done");
  const cancelled = useRuns("cancelled");
  const rows = [...(done.data?.pages.flatMap((p) => p.items) ?? []), ...(cancelled.data?.pages.flatMap((p) => p.items) ?? [])].sort((a, b) =>
    (b.completedAt ?? b.cancelledAt ?? "").localeCompare(a.completedAt ?? a.cancelledAt ?? "")
  );
  const loading = done.isLoading || cancelled.isLoading;
  const error = done.error ?? cancelled.error;
  const more = Boolean(done.hasNextPage || cancelled.hasNextPage);
  const loadMore = async () => {
    await Promise.all([done.hasNextPage ? done.fetchNextPage() : null, cancelled.hasNextPage ? cancelled.fetchNextPage() : null]);
  };
  return (
    <div className="grid min-w-0 gap-3 pt-3">
      {loading && <Loading />}
      {error && (
        <Problem
          error={error}
          retry={() => {
            runInBackground(done.refetch());
            runInBackground(cancelled.refetch());
          }}
        />
      )}
      {!loading && !error && rows.length === 0 && <p className={EMPTY}>No finished checklists yet.</p>}
      {rows.length > 0 && (
        <ul className="grid min-w-0 gap-2">
          {rows.map((r) => (
            <RunCard key={r.id} run={r} />
          ))}
        </ul>
      )}
      <LoadMore show={more} busy={done.isFetchingNextPage || cancelled.isFetchingNextPage} onClick={() => runInBackground(loadMore())} />
    </div>
  );
}

export function HrChecklistUnassigned() {
  const status = useHrmsStatus();
  const selfId = useAuthStore((s) => s.user?.id);
  const { refresh } = useChecklistTaskActions();
  const [assign, setAssign] = useState<HrChecklistTaskView | null>(null);
  const [assignSubject, setAssignSubject] = useState("");
  const q = useInfiniteQuery({
    queryKey: hrChecklistUnassignedKey,
    queryFn: ({ pageParam }) => hrChecklistsApi.unassigned(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="grid min-w-0 gap-3 pt-3">
      {q.isLoading && <Loading />}
      {q.isError && <Problem error={q.error} retry={() => runInBackground(q.refetch())} />}
      {q.data && rows.length === 0 && <p className={EMPTY}>Every open task has an owner.</p>}
      {rows.length > 0 && (
        <ul className="grid min-w-0 gap-2">
          {rows.map((r) => {
            const due = dueLabel(r.task);
            return (
              <li key={r.task.id} className="grid min-w-0 gap-1.5 rounded-lg border border-border bg-card p-3">
                <div className="flex min-w-0 items-center gap-3">
                  <PersonAvatar name={r.subject.name} avatarUrl={r.subject.avatarUrl} />
                  <Link to={`/app/people/checklists/${encodeURIComponent(r.runId)}`} className="focus-ring flex min-h-[44px] min-w-0 items-center break-words rounded text-sm font-medium hover:underline">
                    {r.subject.name}
                  </Link>
                  {r.subject.preJoiner && (
                    <Link to={subjectPath(r.subject)} className="focus-ring inline-flex min-h-[44px] shrink-0 items-center rounded text-xs text-primary underline-offset-2 hover:underline">
                      Joiner page
                    </Link>
                  )}
                </div>
                <p className="break-words text-sm">{r.task.title}</p>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>{`Owner: ${ownerLabel(r.task)}`}</span>
                  <Badge variant={DUE_BADGE[due.tone]}>{due.text}</Badge>
                </div>
                {checklistKindOn(status, r.kind) && r.task.can.edit && r.task.ownerRole !== "EMPLOYEE" && r.subject.id !== selfId && (
                  <div>
                    <Button type="button" variant="outline" size="sm" className="min-h-[44px]" onClick={() => {
                        setAssignSubject(r.subject.id);
                        setAssign(r.task);
                      }}>
                      Assign
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <LoadMore show={Boolean(q.hasNextPage)} busy={q.isFetchingNextPage} onClick={() => runInBackground(q.fetchNextPage())} />
      <HrChecklistAssignDialog task={assign} subjectId={assignSubject} onClose={() => setAssign(null)} onSaved={refresh} />
    </div>
  );
}
