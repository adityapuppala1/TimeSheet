/** Who still has to accept a policy, and who has: two tabs, each paged by cursor with "Load more". Names link to the person's page. */
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { policyErrorMessage, policyPersonLabel } from "../../lib/hr-policies";
import { runInBackground } from "../../lib/run-in-background";
import { hrPoliciesApi, hrPolicyPeopleKey } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";

type Which = "pending" | "acknowledged";

export function HrPolicyPeople({ policyId }: Readonly<{ policyId: string }>) {
  const [which, setWhich] = useState<Which>("pending");
  return (
    <Tabs value={which} onValueChange={(v) => setWhich(v === "acknowledged" ? "acknowledged" : "pending")}>
      <TabsList>
        <TabsTrigger value="pending" className="min-h-[44px]">
          Still to accept
        </TabsTrigger>
        <TabsTrigger value="acknowledged" className="min-h-[44px]">
          Accepted
        </TabsTrigger>
      </TabsList>
      <TabsContent value={which}>
        <PeopleList key={which} policyId={policyId} status={which} />
      </TabsContent>
    </Tabs>
  );
}

function PeopleList({ policyId, status }: Readonly<{ policyId: string; status: Which }>) {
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
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{policyErrorMessage(q.error, "Could not load the list.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {q.data && rows.length === 0 && <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{status === "pending" ? "Everyone has accepted." : "Nobody has accepted yet."}</p>}
      {rows.length > 0 && (
        <ul className="grid min-w-0 gap-2">
          {rows.map((r) => (
            <li key={r.person.id} className="grid min-w-0 gap-1 rounded-lg border border-border p-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
              <Link to={`/app/people/${encodeURIComponent(r.person.id)}`} className="focus-ring flex min-h-[44px] min-w-0 items-center break-words rounded text-sm font-medium hover:underline">
                {r.person.name}
              </Link>
              <p className="min-w-0 break-words text-xs text-muted-foreground">
                {policyPersonLabel(r)}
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
