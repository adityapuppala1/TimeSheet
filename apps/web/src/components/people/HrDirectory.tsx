/**
 * The People directory list: debounced search (from 2 characters), an include-deactivated toggle, cards below md
 * and a table from md, and "Load more" by cursor. Names and codes only: no sensitive value is on this payload.
 */
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import type { HrDirectoryEntry } from "@timesheet/shared";
import { ChevronRight, Search, SearchX, Users } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Link } from "react-router";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { hrDirectoryKey, hrProfileApi } from "../../services/hr-api";
import { PersonAvatar } from "../attendance/attendance-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { HrEmptyState, HrSpotlightCard, revealProps } from "./ui";

export const HR_DIRECTORY_MIN_SEARCH = 2;
const STATUS_TEXT: Record<HrDirectoryEntry["status"], string> = { ACTIVE: "Active", INACTIVE: "Deactivated", PENDING_VERIFICATION: "Invited" };

/** What is sent: under 2 characters means no search (the API ignores it too). */
export function effectiveSearch(raw: string): string {
  const t = raw.trim();
  return t.length >= HR_DIRECTORY_MIN_SEARCH ? t : "";
}

const personPath = (id: string) => `/app/people/${encodeURIComponent(id)}`;

export function HrDirectory() {
  const [text, setText] = useState("");
  const [includeInactive, setIncludeInactive] = useState(false);
  const searchId = useId();
  const inactiveId = useId();
  const search = effectiveSearch(useDebouncedValue(text, 300));
  const list = useInfiniteQuery({
    queryKey: hrDirectoryKey(search, includeInactive),
    queryFn: ({ pageParam }) => hrProfileApi.directory({ search, includeInactive, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    retry: false
  });
  const stale = list.isPlaceholderData;
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const searching = search !== "";

  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-3 shadow-xs sm:flex-row sm:items-end">
        <div className="grid min-w-0 flex-1 gap-1.5">
          <Label htmlFor={searchId}>Search people</Label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input id={searchId} type="search" className="min-h-[44px] pl-9" placeholder="Name, email or employee code" value={text} autoComplete="off" onChange={(e) => setText(e.target.value)} />
          </div>
        </div>
        <div className="flex min-h-[44px] items-center gap-2">
          <Checkbox id={inactiveId} checked={includeInactive} onCheckedChange={(v) => setIncludeInactive(v === true)} />
          <Label htmlFor={inactiveId}>Include deactivated people</Label>
        </div>
      </div>

      {stale && (
        <p role="status" className="text-sm text-muted-foreground">
          Searching…
        </p>
      )}

      {list.isLoading && (
        <div className="grid gap-2" aria-busy="true" aria-label="Loading people">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      )}

      {list.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{serverMessage(list.error, "The people list could not be loaded.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(list.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}

      {!list.isLoading && !list.isError && items.length === 0 && <HrEmptyState icon={searching ? SearchX : Users} title={searching ? "No people match your search." : "No people yet."} />}

      {items.length > 0 && (
        <>
          <ul className={`grid gap-2 md:hidden${stale ? " opacity-50" : ""}`} aria-label="People">
            {items.map((p, i) => (
              <li key={p.id} {...revealProps(i, "min-w-0")}>
                <HrSpotlightCard asChild className="focus-ring pressable flex min-h-[44px] min-w-0 items-center gap-3 rounded-xl p-3">
                <Link to={personPath(p.id)}>
                  <PersonAvatar name={p.name} avatarUrl={p.avatarUrl} className="h-9 w-9" />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="truncate text-sm font-semibold">{p.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{[p.employeeCode, p.designation, p.department].filter(Boolean).join(" · ") || p.workEmail}</span>
                  </span>
                  {p.status !== "ACTIVE" && <Badge variant="secondary">{STATUS_TEXT[p.status]}</Badge>}
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </Link>
                </HrSpotlightCard>
              </li>
            ))}
          </ul>
          <div className={`hidden min-w-0 overflow-x-auto rounded-xl border border-border bg-card shadow-xs md:block${stale ? " opacity-50" : ""}`}>
            <Table aria-label="People directory">
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Employee code</TableHead>
                  <TableHead>Designation</TableHead>
                  <TableHead>Department</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((p, i) => (
                  <TableRow key={p.id} {...revealProps(i, "group transition-colors hover:bg-primary/5 focus-within:bg-primary/5")}>
                    <TableCell>
                      <Link to={personPath(p.id)} className="focus-ring flex min-h-[44px] min-w-0 items-center gap-2 rounded font-medium hover:underline">
                        <PersonAvatar name={p.name} avatarUrl={p.avatarUrl} className="ring-2 ring-transparent transition-shadow group-hover:ring-primary/30" />
                        <span className="truncate">{p.name}</span>
                      </Link>
                    </TableCell>
                    <TableCell>{p.employeeCode ?? "-"}</TableCell>
                    <TableCell>{p.designation ?? "-"}</TableCell>
                    <TableCell>{p.department ?? "-"}</TableCell>
                    <TableCell>
                      <Badge variant={p.status === "ACTIVE" ? "success" : "secondary"}>{STATUS_TEXT[p.status]}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      {list.hasNextPage && (
        <div>
          <Button variant="outline" className="min-h-[44px] w-full sm:w-auto" disabled={list.isFetchingNextPage || stale} onClick={() => runInBackground(list.fetchNextPage())}>
            {list.isFetchingNextPage ? "Loading..." : "Load more"}
          </Button>
        </div>
      )}
    </div>
  );
}
