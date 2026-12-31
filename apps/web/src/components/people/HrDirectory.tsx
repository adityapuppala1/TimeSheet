/**
 * The People directory list: debounced search (from 2 characters), an include-deactivated toggle, employees unless external and
 * system accounts are asked for (then each carries its tag), people as ProfileCards
 * (the card User management and Celebrations use) or, from md, as a table, and "Load more" by cursor. Names and codes
 * only: no sensitive value is on this payload.
 */
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import type { HrDirectoryEntry } from "@timesheet/shared";
import { ArrowRight, IdCard, LayoutGrid, List, Search, SearchX, Users } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Link } from "react-router";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { usePhoneFrame } from "../../lib/phone-look";
import { PhonePeopleRows, PhonePeopleTop } from "../phone/people/PhonePeople";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { hrDirectoryKey, hrProfileApi } from "../../services/hr-api";
import { cn } from "../../lib/utils";
import { PersonAvatar } from "../attendance/attendance-ui";
import { ProfileCard, ProfileCardBadge } from "../ProfileCard";
import { AccountTypeBadge } from "../users/AccountType";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { HrEmptyState, revealProps } from "./ui";

export const HR_DIRECTORY_MIN_SEARCH = 2;
const STATUS_TEXT: Record<HrDirectoryEntry["status"], string> = { ACTIVE: "Active", INACTIVE: "Deactivated", PENDING_VERIFICATION: "Invited" };

/** What is sent: under 2 characters means no search (the API ignores it too). */
export function effectiveSearch(raw: string): string {
  const t = raw.trim();
  return t.length >= HR_DIRECTORY_MIN_SEARCH ? t : "";
}

const personPath = (id: string) => `/app/people/${encodeURIComponent(id)}`;

type DirectoryView = "cards" | "table";
const VIEW_KEY = "hr-directory-view";
function savedView(): DirectoryView {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "table" ? "table" : "cards";
  } catch {
    return "cards";
  }
}
function saveView(view: DirectoryView) {
  try {
    window.localStorage.setItem(VIEW_KEY, view);
  } catch {
    /* storage blocked: the choice lasts for this visit */
  }
}
const VIEWS = [
  { value: "cards", label: "Cards", icon: LayoutGrid },
  { value: "table", label: "Table", icon: List }
] as const;
const CARD_GRID = "grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-4";

function PersonCard({ p }: Readonly<{ p: HrDirectoryEntry }>) {
  const active = p.status === "ACTIVE";
  return (
    <ProfileCard
      as="div"
      name={p.name}
      to={personPath(p.id)}
      avatarUrl={p.avatarUrl}
      designation={p.designation}
      department={p.department}
      accent={active ? "anniversary" : "neutral"}
      badges={
        <>
          <ProfileCardBadge icon={<span className={cn("block h-2 w-2 rounded-full", active ? "bg-success" : "bg-muted-foreground")} aria-hidden="true" />}>{STATUS_TEXT[p.status]}</ProfileCardBadge>
          <AccountTypeBadge type={p.accountType} card />
          {p.employeeCode && <ProfileCardBadge icon={<IdCard className="h-3.5 w-3.5" aria-hidden="true" />}>{p.employeeCode}</ProfileCardBadge>}
        </>
      }
      footer={
        <>
          <span className="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground" title={p.workEmail}>
            {p.workEmail}
          </span>
          <ArrowRight className="profile-card-reveal profile-card-accent mr-1 h-4 w-4 shrink-0" aria-hidden="true" />
        </>
      }
    />
  );
}

export function HrDirectory({ showProbation = false }: Readonly<{ showProbation?: boolean }>) {
  const phone = usePhoneFrame();
  const [text, setText] = useState("");
  const [includeInactive, setIncludeInactive] = useState(false);
  const [others, setOthers] = useState(false);
  const [view, setView] = useState(savedView);
  const table = view === "table";
  const searchId = useId();
  const inactiveId = useId();
  const othersId = useId();
  const search = effectiveSearch(useDebouncedValue(text, 300));
  const list = useInfiniteQuery({
    queryKey: hrDirectoryKey(search, includeInactive, others),
    queryFn: ({ pageParam }) => hrProfileApi.directory({ search, includeInactive, includeNonEmployees: others, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    retry: false
  });
  const stale = list.isPlaceholderData;
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const searching = search !== "";
  const phoneProps = { text, onText: setText, includeInactive, onIncludeInactive: setIncludeInactive, others, onOthers: setOthers, items, stale, showProbation, statusText: (s: HrDirectoryEntry["status"]) => STATUS_TEXT[s] };

  return (
    <div className="grid min-w-0 gap-4">
      {phone ? <PhonePeopleTop {...phoneProps} /> : (
      <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-3 shadow-xs sm:flex-row sm:items-end">
        <div className="grid min-w-0 flex-1 gap-1.5">
          <Label htmlFor={searchId}>Search people</Label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input id={searchId} type="search" className="min-h-[44px] pl-9" placeholder="Name, email or employee code" value={text} autoComplete="off" onChange={(e) => setText(e.target.value)} />
          </div>
        </div>
        <div className="grid min-w-0 sm:grid-cols-[auto] lg:flex lg:gap-4">
          <div className="flex min-h-[44px] items-center gap-2">
            <Checkbox id={inactiveId} checked={includeInactive} onCheckedChange={(v) => setIncludeInactive(v === true)} />
            <Label htmlFor={inactiveId}>Include deactivated people</Label>
          </div>
          <div className="flex min-h-[44px] items-center gap-2">
            <Checkbox id={othersId} checked={others} onCheckedChange={(v) => setOthers(v === true)} />
            <Label htmlFor={othersId}>Show external and system accounts</Label>
          </div>
        </div>
        {/* A phone always gets cards, so the choice only appears where the table fits. */}
        <div role="group" aria-label="View" className="hidden items-center gap-1 rounded-lg border border-border p-1 md:flex">
          {VIEWS.map((v) => (
            <Button
              key={v.value}
              type="button"
              size="sm"
              variant={view === v.value ? "secondary" : "ghost"}
              className="min-h-[36px]"
              aria-pressed={view === v.value}
              onClick={() => {
                setView(v.value);
                saveView(v.value);
              }}
            >
              <v.icon className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {v.label}
            </Button>
          ))}
        </div>
      </div>
      )}

      {stale && (
        <p role="status" className="text-sm text-muted-foreground">
          Searching…
        </p>
      )}

      {list.isLoading && (
        <div className={CARD_GRID} aria-busy="true" aria-label="Loading people">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-64 w-full rounded-[1.25rem]" />
          ))}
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

      {!list.isLoading && !list.isError && items.length === 0 && <HrEmptyState icon={searching ? SearchX : Users} title={searching ? "No people match your search." : "No people yet."} description={others ? undefined : "Only employees are listed. External and system accounts have their own choice above."} />}

      {items.length > 0 && phone && <PhonePeopleRows {...phoneProps} />}

      {items.length > 0 && !phone && (
        <>
          <ul className={cn(CARD_GRID, table && "md:hidden", stale && "opacity-50")} aria-label="People">
            {items.map((p, i) => (
              <li key={p.id} {...revealProps(i, "min-w-0")}>
                <PersonCard p={p} />
              </li>
            ))}
          </ul>
          {table && (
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
                        <AccountTypeBadge type={p.accountType} />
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
          )}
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
