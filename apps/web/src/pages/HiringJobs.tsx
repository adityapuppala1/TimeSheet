/** WHAT: /app/hiring/jobs. The jobs the server lets this person see. */
import { useQuery } from "@tanstack/react-query";
import { Briefcase, Plus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { HR_JOB_PAGE_SIZE, HR_JOB_STATUS_LABELS, hrJobStatuses, type HrJobRow, type HrJobStatus } from "@timesheet/shared";
import { HrHiringGate } from "../components/hiring/HrHiringGate";
import { HrPager } from "../components/hiring/HrPager";
import { HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import { useHiringAccess } from "../lib/use-hiring";
import { HR_HIRING_KEY, hrHiringApi } from "../services/hr-hiring-api";

export const JOB_STATUS_VARIANTS: Record<HrJobStatus, "muted" | "success" | "warning" | "secondary"> = { DRAFT: "secondary", OPEN: "success", ON_HOLD: "warning", CLOSED: "muted" };

export function HiringJobsPage() {
  return (
    <HrHiringGate need="jobs">
      <Jobs />
    </HrHiringGate>
  );
}

function Jobs() {
  const access = useHiringAccess().data;
  const [status, setStatus] = useState<HrJobStatus | "">("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(search.trim(), 250);
  const filters = { status: status || undefined, q: q || undefined, page };
  const list = useQuery({ queryKey: [...HR_HIRING_KEY, "jobs", filters], queryFn: () => hrHiringApi.jobs(filters), retry: false });
  const open = access?.hiring && access.recruits ? (
    <Button asChild className="min-h-[44px]">
      <Link to="/app/hiring/jobs/new">
        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Open a job
      </Link>
    </Button>
  ) : undefined;
  const filtered = status !== "" || q !== "";
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Jobs" icon={Briefcase} description="Jobs made from approved requisitions." actions={open} />
      <div {...revealProps(0, "flex min-w-0 flex-wrap gap-2")}>
        <Input type="search" aria-label="Search jobs" placeholder="Search by title or code" className="min-h-[44px] min-w-0 flex-1" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <select aria-label="Status" className={`${HR_SELECT_CLASS} sm:w-52`} value={status} onChange={(e) => { setStatus(e.target.value as HrJobStatus | ""); setPage(1); }}>
          <option value="">All statuses</option>
          {hrJobStatuses.map((s) => <option key={s} value={s}>{HR_JOB_STATUS_LABELS[s]}</option>)}
        </select>
      </div>
      {list.isLoading && <Skeleton className="h-40 w-full" />}
      {list.isError && <HrLoadError error={list.error} fallback="The jobs could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && (
        <HrEmptyState icon={Briefcase} title={filtered ? "No jobs match" : "No jobs yet"} description={filtered ? "Change the search or the status." : "A job is opened from an approved requisition."} action={filtered ? undefined : open} />
      )}
      {list.data && list.data.items.length > 0 && (
        <ul className="grid min-w-0 gap-2">
          {list.data.items.map((job, i) => <Row key={job.id} job={job} index={i} />)}
        </ul>
      )}
      <HrPager page={page} total={list.data?.total ?? 0} size={HR_JOB_PAGE_SIZE} onPage={setPage} />
    </div>
  );
}

function Row({ job, index }: Readonly<{ job: HrJobRow; index: number }>) {
  return (
    <li {...revealProps(index, "min-w-0")}>
      <Link to={`/app/hiring/jobs/${encodeURIComponent(job.id)}`} className="focus-ring grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:border-primary/35 md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.2fr)] md:items-center">
        <div className="min-w-0">
          <p className="break-words text-sm font-medium">{job.title}</p>
          <p className="break-words text-xs tabular-nums text-muted-foreground">{`${job.code} · ${job.department.name} · ${job.location}`}</p>
        </div>
        <p className="break-words text-xs text-muted-foreground">{`${job.active} active, ${job.hired} of ${job.openings} hired`}</p>
        <div className="flex min-w-0 flex-wrap items-center gap-2 md:justify-end">
          {job.waiting > 0 && <Badge variant="warning">{`${job.waiting} waiting on us`}</Badge>}
          <Badge variant={JOB_STATUS_VARIANTS[job.status]}>{HR_JOB_STATUS_LABELS[job.status]}</Badge>
        </div>
      </Link>
    </li>
  );
}
