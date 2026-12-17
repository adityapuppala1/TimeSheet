/**
 * People > Exits: one tab's exits, paged by cursor. Cards below md, a table from md (the HrPreJoinerList pattern).
 * Rows never carry a reason or an interview (they are not in the list). The caller's own exit is not in it either.
 */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { Link } from "react-router";
import type { HrExitListView, HrExitSummary } from "@timesheet/shared";
import { exitManagerLabel, exitRowDayLine, exitStatusLabel, exitStatusTone, exitTypeLabel, offboardingServerMessage, pendingRequestText } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrExitByPersonKey, hrExitsApi, hrExitsKey } from "../../services/hr-api";
import { PersonAvatar } from "../attendance/attendance-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { HrEmptyState, HrSpotlightCard, revealProps } from "./ui";
import { Skeleton } from "../ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";

const EMPTY: Record<HrExitListView, { title: string; description: string }> = {
  open: { title: "No one is leaving right now.", description: "A resignation or a recorded exit shows up here until the last day passes." },
  left: { title: "No one has left yet.", description: "People appear here after their last working day." },
  withdrawn: { title: "No withdrawn exits.", description: "Resignations that were withdrawn or rescinded show up here." }
};

export const exitPath = (id: string) => `/app/people/exits/${encodeURIComponent(id)}`;

function Badges({ e }: Readonly<{ e: HrExitSummary }>) {
  const manager = exitManagerLabel(e);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <Badge variant={exitStatusTone(e.status)}>{exitStatusLabel(e.status)}</Badge>
      {manager && <Badge variant="outline">{manager}</Badge>}
      {e.pendingRequestKind && <Badge variant="warning">{pendingRequestText(e.pendingRequestKind)}</Badge>}
    </div>
  );
}

function ExitCard({ e }: Readonly<{ e: HrExitSummary }>) {
  return (
    <li className="min-w-0 motion-safe:animate-fade-in">
      <HrSpotlightCard className="grid min-w-0 gap-1.5 rounded-xl p-3 shadow-xs">
      <div className="flex min-w-0 items-center gap-2">
        <PersonAvatar name={e.subject.name} avatarUrl={e.subject.avatarUrl} />
        <Link to={exitPath(e.id)} className="focus-ring flex min-h-[44px] min-w-0 items-center break-words rounded text-sm font-medium hover:underline">
          {e.subject.name}
        </Link>
      </div>
      <p className="break-words text-xs text-muted-foreground">{`${exitTypeLabel(e.type)} · ${exitRowDayLine(e)}`}</p>
      <Badges e={e} />
      </HrSpotlightCard>
    </li>
  );
}

function ExitTable({ rows }: Readonly<{ rows: HrExitSummary[] }>) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Person</TableHead>
          <TableHead>Type</TableHead>
          <TableHead>Last day</TableHead>
          <TableHead>Status</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((e, i) => (
          <TableRow key={e.id} {...revealProps(i, "transition-colors hover:bg-primary/5 focus-within:bg-primary/5")}>
            <TableCell className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <PersonAvatar name={e.subject.name} avatarUrl={e.subject.avatarUrl} />
                <Link to={exitPath(e.id)} className="focus-ring min-w-0 break-words rounded font-medium hover:underline">
                  {e.subject.name}
                </Link>
              </div>
            </TableCell>
            <TableCell>{exitTypeLabel(e.type)}</TableCell>
            <TableCell className="text-sm text-muted-foreground">{exitRowDayLine(e)}</TableCell>
            <TableCell>
              <Badges e={e} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function HrExitList({ view }: Readonly<{ view: HrExitListView }>) {
  const q = useInfiniteQuery({
    queryKey: hrExitsKey(view),
    queryFn: ({ pageParam }) => hrExitsApi.list(view, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="grid min-w-0 gap-3 pt-3">
      {q.isLoading && (
        <div className="grid gap-2" aria-busy="true" aria-label="Loading exits">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {q.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{offboardingServerMessage(q.error)}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {q.data && rows.length === 0 && <HrEmptyState icon={LogOut} title={EMPTY[view].title} description={EMPTY[view].description} />}
      {rows.length > 0 && (
        <>
          <ul className="grid min-w-0 gap-2 md:hidden" aria-label="Exits">
            {rows.map((e) => (
              <ExitCard key={e.id} e={e} />
            ))}
          </ul>
          <div className="hidden min-w-0 overflow-x-auto rounded-xl border border-border bg-card shadow-xs md:block">
            <ExitTable rows={rows} />
          </div>
        </>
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

/** "Exit" on a person's HR page (plan 8 R1): their open exit, else their newest completed one, from one read about this person
 *  (never a search through the paged Open list). Nothing when they have none, and nothing on a refusal. */
export function HrPersonExitLink({ userId }: Readonly<{ userId: string }>) {
  const q = useQuery({ queryKey: hrExitByPersonKey(userId), queryFn: () => hrExitsApi.byPerson(userId), retry: false });
  const exit = q.data?.exit ?? null;
  if (!exit) return null;
  return (
    <Button asChild variant="outline" className="min-h-[44px]">
      <Link to={exitPath(exit.id)}>{`Exit: ${exitStatusLabel(exit.status)}`}</Link>
    </Button>
  );
}
