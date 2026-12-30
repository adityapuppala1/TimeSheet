/** WHAT: the requests this person may see, newest first. Nothing says that there could be others. */
import { useInfiniteQuery } from "@tanstack/react-query";
import { Info, Power } from "lucide-react";
import { Link } from "react-router";
import type { BuddyInvestigationItem } from "@timesheet/shared";
import { chatsSummary, coveredText, INVESTIGATIONS_KEY, requestPath, shortDay, stateOf, UNKEPT, whenText } from "../../../lib/buddy/investigations";
import { sayError } from "../../../lib/buddy/errors";
import { runInBackground } from "../../../lib/run-in-background";
import { useMediaQuery } from "../../../lib/use-media-query";
import { buddyInvestigationsApi as api } from "../../../services/buddy-investigations-api";
import { useAuthStore } from "../../../store/auth";
import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../ui/card";
import { Loading, Pill, Trouble } from "./parts";

const approvalsText = (r: BuddyInvestigationItem) => (r.state === "REFUSED" ? "Refused" : `${r.approvals} of 2`);

function State({ request }: Readonly<{ request: BuddyInvestigationItem }>) {
  const state = stateOf(request);
  return (
    <span className="grid gap-0.5">
      <Pill tone={state.tone}>{state.word}</Pill>
      {request.open && request.accessEndsAt && <span className="text-xs text-muted-foreground">until {shortDay(request.accessEndsAt)}</span>}
      {request.mayDecide && !request.cantDecide && <span className="text-xs font-semibold">Your decision is needed</span>}
      {request.waitsUntil && <span className="text-xs text-muted-foreground">You can go on from {whenText(request.waitsUntil)}</span>}
    </span>
  );
}

const Name = ({ request }: Readonly<{ request: BuddyInvestigationItem }>) => (
  <Link to={requestPath(request.id)} data-request={request.id} className="focus-ring inline-flex min-h-[44px] items-center rounded-sm font-semibold wrap-anywhere underline decoration-primary/60 underline-offset-4">
    {request.title}
  </Link>
);

export function RequestList() {
  const meId = useAuthStore((s) => s.user?.id);
  const wide = useMediaQuery("(min-width: 768px)");
  const list = useInfiniteQuery({ queryKey: [...INVESTIGATIONS_KEY, meId, "list"], queryFn: ({ pageParam }) => api.list(pageParam), initialPageParam: undefined as string | undefined, getNextPageParam: (last) => last.cursor ?? undefined, ...UNKEPT });
  const requests = list.data?.pages.flatMap((p) => p.requests) ?? [];
  let body;
  if (list.isPending) body = <Loading label="Loading the requests" />;
  else if (list.isError && !list.data) body = <Trouble text={sayError(list.error, "The requests could not be loaded.")} retry={() => list.refetch()} />;
  else if (!requests.length) body = <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">No request yet.</p>;
  else if (wide) {
    body = (
      <table className="w-full table-fixed text-left text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="w-[30%] border-b border-border p-2 font-semibold">Request</th>
            <th scope="col" className="w-[38%] border-b border-border p-2 font-semibold">Chats and dates</th>
            <th scope="col" className="border-b border-border p-2 font-semibold">Approvals</th>
            <th scope="col" className="border-b border-border p-2 font-semibold">State</th>
          </tr>
        </thead>
        <tbody>
          {requests.map((r) => (
            <tr key={r.id} className="border-b border-border align-top last:border-0">
              <td className="p-2">
                <Name request={r} />
                <p className="text-xs text-muted-foreground">Asked by {r.askedBy.name}</p>
              </td>
              <td className="p-2 wrap-anywhere">
                <p className="pt-2.5">{chatsSummary(r.chats)}</p>
                <p className="text-xs text-muted-foreground">{coveredText(r)}</p>
              </td>
              <td className="p-2 pt-5">{approvalsText(r)}</td>
              <td className="p-2 pt-5">
                <State request={r} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  } else {
    body = (
      <ul className="grid min-w-0" aria-label="Requests">
        {requests.map((r) => (
          <li key={r.id} className="grid min-w-0 gap-1 border-b border-border py-3 text-sm last:border-0">
            <div className="flex min-w-0 items-start justify-between gap-2">
              <Name request={r} />
              <State request={r} />
            </div>
            <p className="wrap-anywhere">{chatsSummary(r.chats)}</p>
            <p className="text-xs text-muted-foreground">
              {coveredText(r)} · Asked by {r.askedBy.name} · {r.state === "REFUSED" ? "Refused" : `${r.approvals} of 2 approvals`}
            </p>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="grid min-w-0 gap-4">
      <Alert variant="info">
        <Info />
        <AlertDescription>Each request covers only the chats and dates in it, and access ends after 14 days at most.</AlertDescription>
      </Alert>
      <Card className="min-w-0">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Requests</CardTitle>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-2">
          {body}
          {list.isFetchNextPageError && <p role="alert" className="text-sm text-destructive-ink">{sayError(list.error)}</p>}
          {list.hasNextPage && (
            <Button variant="ghost" className="min-h-[44px]" disabled={list.isFetchingNextPage} onClick={() => runInBackground(list.fetchNextPage())}>
              {list.isFetchingNextPage ? "Loading…" : "Show more requests"}
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export const SwitchedOff = () => (
  <Alert variant="warning">
    <Power />
    <AlertDescription>Investigations are switched off. You can still read the records. Nobody can ask, approve or open a chat.</AlertDescription>
  </Alert>
);
