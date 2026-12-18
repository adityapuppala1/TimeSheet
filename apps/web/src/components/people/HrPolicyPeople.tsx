/** Who still has to accept a policy, and who has: two tabs, each paged by cursor with "Load more". Names link to the person's page. */
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { POLICY_WAITING_CLASS, policyDaysWaiting, policyErrorMessage, policyPersonLabel, policyWaitingText, policyWaitingTone } from "../../lib/hr-policies";
import { runInBackground } from "../../lib/run-in-background";
import { hrPoliciesApi, hrPolicyPeopleKey } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../ui/tabs";
import { UserCheck, Users } from "lucide-react";
import { PersonAvatar } from "../attendance/attendance-ui";
import { HrEmptyState, HrTabsList, revealProps } from "./ui";

type Which = "pending" | "acknowledged";

/** `since` = when the current version was published: pending rows show how long they have waited. */
export function HrPolicyPeople({ policyId, since }: Readonly<{ policyId: string; since?: string | null }>) {
  const [which, setWhich] = useState<Which>("pending");
  return (
    <Tabs value={which} onValueChange={(v) => setWhich(v === "acknowledged" ? "acknowledged" : "pending")}>
      <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
        <TabsTrigger value="pending" className="min-h-[44px]">
          Still to accept
        </TabsTrigger>
        <TabsTrigger value="acknowledged" className="min-h-[44px]">
          Accepted
        </TabsTrigger>
      </HrTabsList>
      <TabsContent value={which}>
        <PeopleList key={which} policyId={policyId} status={which} since={since ?? null} />
      </TabsContent>
    </Tabs>
  );
}

function PeopleList({ policyId, status, since }: Readonly<{ policyId: string; status: Which; since: string | null }>) {
  const days = status === "pending" ? policyDaysWaiting(since, new Date()) : null;
  const waiting = policyWaitingText(days);
  const tone = policyWaitingTone(days);
  const q = useInfiniteQuery({
    queryKey: hrPolicyPeopleKey(policyId, status),
    queryFn: ({ pageParam }) => hrPoliciesApi.people(policyId, status, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="grid min-w-0 gap-3 pt-3">
      {q.isLoading && (
        <div className="grid gap-2" aria-busy="true" aria-label="Loading people">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      )}
      {q.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-xl border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{policyErrorMessage(q.error, "Could not load the list.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {q.data && rows.length === 0 && <HrEmptyState compact icon={status === "pending" ? UserCheck : Users} title={status === "pending" ? "Everyone has accepted." : "Nobody has accepted yet."} />}
      {rows.length > 0 && (
        <ul className="grid min-w-0 gap-2">
          {rows.map((r, i) => (
            <li key={r.person.id} {...revealProps(i, "grid min-w-0 gap-1 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:bg-primary/5 focus-within:bg-primary/5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center")}>
              <Link to={`/app/people/${encodeURIComponent(r.person.id)}`} className="focus-ring flex min-h-[44px] min-w-0 items-center gap-3 break-words rounded text-sm font-medium hover:underline">
                <span aria-hidden="true" className="contents"><PersonAvatar name={r.person.name} /></span>
                {r.person.name}
              </Link>
              <p className="min-w-0 break-words text-xs text-muted-foreground">
                {policyPersonLabel(r)}
                {waiting && <span className={`ml-2 ${POLICY_WAITING_CLASS[tone]}`}>{`· ${waiting}`}</span>}
              </p>
            </li>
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
