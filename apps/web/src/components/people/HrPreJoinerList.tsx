/** People > Onboarding lists: one tab's joiners, paged by cursor. Rows never carry a personal email or phone (D2). */
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import type { HrPreJoinerListStatus, HrPreJoinerSummary } from "@timesheet/shared";
import { progressLabel } from "../../lib/hr-checklists";
import { documentsToCheckLabel, joinLabel, preJoinerServerMessage, preJoinerStatusLabel } from "../../lib/hr-pre-joiners";
import { runInBackground } from "../../lib/run-in-background";
import { hrPreJoinersApi, hrPreJoinersKey } from "../../services/hr-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

const TONE_BADGE = { danger: "destructive", warning: "warning", neutral: "muted", success: "success" } as const;
const EMPTY = "rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground";
const EMPTY_TEXT: Record<HrPreJoinerListStatus, string> = {
  upcoming: "Nobody is waiting to join.",
  joined: "Nobody has joined through Onboarding yet.",
  withdrawn: "No withdrawn offers."
};

function JoinerCard({ p }: Readonly<{ p: HrPreJoinerSummary }>) {
  const join = joinLabel(p);
  const docs = documentsToCheckLabel(p.documentsToCheck);
  const role = [p.designation, p.department].filter(Boolean).join(", ");
  return (
    <li className="grid min-w-0 gap-1.5 rounded-lg border border-border bg-card p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Link to={`/app/people/onboarding/${encodeURIComponent(p.id)}`} className="focus-ring flex min-h-[44px] min-w-0 items-center break-words rounded text-sm font-medium hover:underline">
          {p.name}
        </Link>
        <Badge variant="muted">{preJoinerStatusLabel(p.status)}</Badge>
      </div>
      <p className="break-words text-xs text-muted-foreground">{[join.text, role].filter(Boolean).join(" - ")}</p>
      {(join.tone === "danger" || join.tone === "warning") && (
        <Badge variant={TONE_BADGE[join.tone]} className="w-fit">
          {join.tone === "danger" ? "Late" : "Today"}
        </Badge>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {p.manager && <span className="break-words">{`Manager ${p.manager.name}`}</span>}
        {p.checklist && <span>{progressLabel(p.checklist.progress)}</span>}
        {docs && <span>{docs}</span>}
      </div>
    </li>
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
      {q.data && rows.length === 0 && <p className={EMPTY}>{EMPTY_TEXT[status]}</p>}
      {rows.length > 0 && (
        <ul className="grid min-w-0 gap-2">
          {rows.map((p) => (
            <JoinerCard key={p.id} p={p} />
          ))}
        </ul>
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
