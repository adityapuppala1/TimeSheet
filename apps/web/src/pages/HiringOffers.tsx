/** WHAT: /app/hiring/offers. Every offer this person may see, newest first. No pay is ever in this list. */
import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { useState } from "react";
import { Link, Navigate } from "react-router";
import { HR_OFFER_PAGE_SIZE, HR_OFFER_STATUS_LABELS, type HrOfferListState, type HrOfferRow } from "@timesheet/shared";
import { HrPager } from "../components/hiring/HrPager";
import { HrLoadError, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, HrTabsList, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import { useHiringAccess } from "../lib/use-hiring";
import { expiryWord, openedWhen } from "../lib/hr-interviews";
import { OFFER_STATUS_VARIANTS } from "../lib/hr-offers";
import { longDay } from "../lib/hr-requisitions";
import { allHiringJobs, HR_HIRING_KEY } from "../services/hr-hiring-api";
import { HR_OFFERS_KEY, hrOffersApi } from "../services/hr-offers-api";

const TABS: Array<[HrOfferListState, string]> = [["OPEN", "Open"], ["SENT", "Sent"], ["ACCEPTED", "Accepted"], ["CLOSED", "Closed"], ["ALL", "All"]];

/** For an offer that is out: whether the link has been opened. */
function openedLine(o: HrOfferRow): string {
  if (o.status !== "SENT") return "";
  return o.openedAt ? ` Opened ${openedWhen(o.openedAt)}.` : " Not opened yet.";
}

/** Opened by address by somebody the menu does not offer it to, it goes home, like the other hiring pages. */
export function HiringOffersPage() {
  const access = useHiringAccess();
  if (access.isLoading) return <Skeleton className="h-64 w-full" />;
  if (access.data && !access.data.offers) return <Navigate to="/app" replace />;
  return <Offers />;
}

function Offers() {
  const [state, setState] = useState<HrOfferListState>("OPEN");
  const [jobId, setJobId] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(search.trim(), 250);
  const params = { state, jobId: jobId || undefined, q: q || undefined, page };
  const list = useQuery({ queryKey: [...HR_OFFERS_KEY, "list", params], queryFn: () => hrOffersApi.offers(params), retry: false, placeholderData: (previous) => previous });
  const jobs = useQuery({ queryKey: [...HR_HIRING_KEY, "job-filter"], queryFn: () => allHiringJobs(), retry: false });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Offers" icon={FileText} description="Offers being prepared, sent and answered." />
      <Tabs value={state} onValueChange={(v) => { setState(v as HrOfferListState); setPage(1); }} className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <HrTabsList aria-label="Which offers">
            {TABS.map(([value, label]) => <TabsTrigger key={value} value={value} className="min-h-[44px]">{label}</TabsTrigger>)}
          </HrTabsList>
          <Input type="search" aria-label="Search offers" placeholder="Search by name or number" className="min-h-[44px] min-w-0 flex-1" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          <select aria-label="Job" className={`${HR_SELECT_CLASS} sm:w-64`} value={jobId} onChange={(e) => { setJobId(e.target.value); setPage(1); }}>
            <option value="">All jobs</option>
            {(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{`${j.code} · ${j.title}`}</option>)}
          </select>
        </div>
        <TabsContent value={state} className="grid min-w-0 gap-3">
          {list.isLoading && <Skeleton className="h-64 w-full" />}
          {list.isError && <HrLoadError error={list.error} fallback="The offers could not be loaded." onRetry={() => list.refetch()} />}
          {list.data?.items.length === 0 && <HrEmptyState icon={FileText} title="No offers here" description="An offer is prepared from a candidate's page." />}
          <ul aria-label="Offers" className="grid min-w-0 grid-cols-1 gap-2">
            {(list.data?.items ?? []).map((o, i) => (
              <li key={o.id} {...revealProps(i, "min-w-0")}>
                <Link to={`/app/hiring/offers/${encodeURIComponent(o.id)}`} className={`focus-ring ${HR_CARD_CLASS} sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center`}>
                  <span className="min-w-0">
                    <span className="block break-words text-sm font-semibold">{o.candidateName}</span>
                    <span className="block break-words text-xs text-muted-foreground">{`${o.code} · ${o.designation} · ${o.job.title}`}</span>
                    <span className="block text-xs text-muted-foreground">{`Joining ${longDay(o.joiningDate)}. Answer by ${longDay(o.expiresOn)}.${openedLine(o)}`}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    {o.expiresSoon && <Badge variant="warning">{`Expires ${expiryWord(o.expiresOn)}`}</Badge>}
                    <Badge variant={OFFER_STATUS_VARIANTS[o.status]}>{HR_OFFER_STATUS_LABELS[o.status]}</Badge>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <HrPager page={page} total={list.data?.total ?? 0} size={HR_OFFER_PAGE_SIZE} onPage={setPage} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
