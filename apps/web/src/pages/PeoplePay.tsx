/** /app/people/pay ("Pay records"): a list without amounts, and the pay reviews. Also /app/team-pay for managers. */
import { useQuery } from "@tanstack/react-query";
import { IndianRupee, Plus, Settings, Upload } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { PayNotFound, Restricted, RTable, type Column } from "../components/pay/pay-ui";
import { Tag } from "../components/exit-work/exit-ui";
import { errorStatus } from "../components/joining/use-hr-write";
import { HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, HrStatTile, HrTabsList } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import {
  HR_PAY_PAGE_SIZE,
  HR_PAY_ROUND_STATUS_LABELS,
  hrPayListFilters,
  type HrPayListFilter,
  type HrPayPersonRow,
  type HrPayRoundRow,
  canChangeHrSettings
} from "@timesheet/shared";
import { monthDay, shortDay } from "../lib/hr-exit-work";
import { HR_PAY_KEY, hrPayApi } from "../services/hr-pay-api";
import { hrSettingsHref } from "../lib/hr-settings-section";
import { useAuthStore } from "../store/auth";
import { usePhoneFrame } from "../lib/phone-look";
import { PhonePayPeople } from "../components/phone/money/ListPages";
import { Pager } from "./ExitWork";

const FILTER_LABELS: Record<HrPayListFilter, string> = { ALL: "Everybody", MISSING: "No pay record", WAITING: "Waiting for approval", UPCOMING: "A change from a later day" };
const year = (day: string) => `${shortDay(day)} ${day.slice(0, 4)}`;

export function PeoplePayPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "reviews" ? "reviews" : "people";
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title="Pay records" icon={IndianRupee} description="Who has a pay record, and the reviews. Amounts are opened one person at a time." actions={<Restricted />} />
      <Tabs value={tab} onValueChange={(v) => setParams(v === "reviews" ? { tab: v } : {}, { replace: true })}>
        <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          <TabsTrigger value="people" className="min-h-[44px]">People</TabsTrigger>
          <TabsTrigger value="reviews" className="min-h-[44px]">Pay reviews</TabsTrigger>
        </HrTabsList>
        <TabsContent value={tab}>{tab === "people" ? <People /> : <Reviews />}</TabsContent>
      </Tabs>
    </div>
  );
}

const columns: Column<HrPayPersonRow>[] = [
  { head: "Person", cell: (r) => <span className="font-medium">{r.person.name}</span> },
  { head: "Designation", cell: (r) => [r.designation, r.department].filter(Boolean).join(" · ") },
  {
    head: "Pay since",
    cell: (r) => (
      <>
        {r.since ? year(r.since) : <Tag tone="warning">No record</Tag>}
        {r.upcomingFrom && <p className="text-xs text-muted-foreground">{`Changes on ${year(r.upcomingFrom)}`}</p>}
        {r.waiting && <p><Tag tone="info">Waiting for approval</Tag></p>}
      </>
    )
  },
  {
    head: "",
    right: true,
    cell: (r) => (
      <Button asChild variant="outline" className="min-h-[44px]">
        <Link to={`/app/people/pay/${encodeURIComponent(r.person.id)}`} aria-label={`Open the pay record of ${r.person.name}`}>Open</Link>
      </Button>
    )
  }
];

function PeopleList({ rows }: Readonly<{ rows: HrPayPersonRow[] }>) {
  if (usePhoneFrame()) return <PhonePayPeople rows={rows} />;
  return (
    <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
      <RTable label="People and their pay records" columns={columns} rows={rows} keyOf={(r) => r.person.id} />
    </div>
  );
}

function People() {
  // Pay settings are in Workspace settings, which a super admin and an HR Admin can open.
  const maySet = useAuthStore((s) => canChangeHrSettings(s.user));
  const [filter, setFilter] = useState<HrPayListFilter>("ALL");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(search.trim(), 250);
  const list = useQuery({ queryKey: [...HR_PAY_KEY, "people", filter, q, page], queryFn: () => hrPayApi.people({ filter, page, ...(q ? { q } : {}) }), retry: false });
  if (errorStatus(list.error) === 404 || errorStatus(list.error) === 403) return <PayNotFound />;
  if (list.isLoading) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading pay records" />;
  if (!list.data) return <HrLoadError error={list.error} fallback="The list could not be loaded." onRetry={() => list.refetch()} />;
  const { items, numbers, total, can } = list.data;
  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4">
        <HrStatTile label="People" value={numbers.people} />
        <HrStatTile label="No pay record" value={numbers.missing} />
        <HrStatTile label="Waiting for approval" value={numbers.waiting} />
        <HrStatTile label="Changes to come" value={numbers.upcoming} />
      </div>
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <div className="grid min-w-0 gap-1">
          <Label htmlFor="pay-search">Search people</Label>
          <Input id="pay-search" type="search" autoComplete="off" className="min-h-[44px]" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor="pay-filter">Show</Label>
          <select id="pay-filter" className={HR_SELECT_CLASS} value={filter} onChange={(e) => { setFilter(e.target.value as HrPayListFilter); setPage(1); }}>
            {hrPayListFilters.map((f) => <option key={f} value={f}>{FILTER_LABELS[f]}</option>)}
          </select>
        </div>
        {can.configure && maySet && (
          <Button asChild variant="outline" className="min-h-[44px]">
            <Link to={hrSettingsHref("pay")}><Settings className="h-4 w-4" aria-hidden="true" />Pay settings</Link>
          </Button>
        )}
      </div>
      {items.length === 0 ? (
        <HrEmptyState icon={IndianRupee} title="Nobody matches" description="Change the search or the filter." />
      ) : (
        <PeopleList rows={items} />
      )}
      {total > HR_PAY_PAGE_SIZE && <Pager page={page} total={total} size={HR_PAY_PAGE_SIZE} onPage={setPage} />}
    </div>
  );
}

function Reviews({ team = false }: Readonly<{ team?: boolean }>) {
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: [...HR_PAY_KEY, "rounds", page], queryFn: () => hrPayApi.rounds({ page }), retry: false });
  // Which buttons a reader has is on the people list; a manager is not asked for it.
  const people = useQuery({ queryKey: [...HR_PAY_KEY, "people", "ALL", "", 1], queryFn: () => hrPayApi.people({ filter: "ALL", page: 1 }), enabled: !team, retry: false });
  if (errorStatus(list.error) === 404 || errorStatus(list.error) === 403) return <PayNotFound />;
  if (list.isLoading) return <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading pay reviews" />;
  if (!list.data) return <HrLoadError error={list.error} fallback="The pay reviews could not be loaded." onRetry={() => list.refetch()} />;
  const can = people.data?.can;
  const buttons = (can?.round || can?.load) && (
    <div className="flex flex-wrap gap-2">
      {can.round && (
        <Button asChild className="min-h-[44px]">
          <Link to="/app/people/pay/reviews/new"><Plus className="h-4 w-4" aria-hidden="true" />New pay review</Link>
        </Button>
      )}
      {can.load && (
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to="/app/people/pay/reviews/new?kind=LOAD"><Upload className="h-4 w-4" aria-hidden="true" />Load pay from a file</Link>
        </Button>
      )}
    </div>
  );
  if (list.data.items.length === 0) {
    const description = team ? "Nothing asks for your proposals now." : "Start one for all departments or some of them, with or without a review cycle.";
    return <HrEmptyState icon={IndianRupee} title="No pay review yet" description={description} action={buttons || undefined} />;
  }
  const rows: Column<HrPayRoundRow>[] = [
    { head: "Name", cell: (r) => <span className="font-medium">{r.name}</span> },
    { head: "From", cell: (r) => year(r.effectiveFrom) },
    { head: "People", right: true, cell: (r) => (r.open > 0 ? `${r.people}, ${r.open} not decided` : r.people) },
    { head: "State", cell: (r) => <><Tag tone={r.status === "DONE" ? "success" : "warning"}>{HR_PAY_ROUND_STATUS_LABELS[r.status]}</Tag>{r.proposeBy && <p className="text-xs text-muted-foreground">{`Proposals by ${monthDay(r.proposeBy)}`}</p>}</> },
    { head: "", right: true, cell: (r) => <Button asChild variant="outline" className="min-h-[44px]"><Link to={`/app/people/pay/reviews/${encodeURIComponent(r.id)}`} aria-label={`Open ${r.name}`}>Open</Link></Button> }
  ];
  return (
    <div className="grid min-w-0 gap-3">
      {buttons}
      <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
        <RTable label="Pay reviews" columns={rows} rows={list.data.items} keyOf={(r) => r.id} />
      </div>
      {list.data.total > HR_PAY_PAGE_SIZE && <Pager page={page} total={list.data.total} size={HR_PAY_PAGE_SIZE} onPage={setPage} />}
    </div>
  );
}

export function TeamPayPage() {
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title="Team pay review" icon={IndianRupee} description="Propose for the people who report to you." />
      <Reviews team />
    </div>
  );
}
