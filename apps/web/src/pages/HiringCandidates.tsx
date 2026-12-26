/** WHAT: /app/hiring/candidates. Applications across the jobs this person may see, with adding and importing. */
import { useQuery } from "@tanstack/react-query";
import { FileStack, Upload, UserPlus, Users } from "lucide-react";
import { useState } from "react";
import { HR_APPLICATION_PAGE_SIZE, hrApplicationListStates, type HrApplicationListState } from "@timesheet/shared";
import { HrAddCandidateSheet } from "../components/hiring/HrAddCandidate";
import { HrApplicationRows } from "../components/hiring/HrApplicationRows";
import { HrHiringGate } from "../components/hiring/HrHiringGate";
import { HrImportCandidatesSheet } from "../components/hiring/HrImportCandidates";
import { HrPager } from "../components/hiring/HrPager";
import { HrOpenResumeUploads, HrResumeUploadStart } from "../components/hiring/HrResumeUploadStart";
import { HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import { useHiringAccess } from "../lib/use-hiring";
import { allHiringJobs, HR_HIRING_KEY, hrHiringApi } from "../services/hr-hiring-api";
import { sourceChoices } from "./HiringJob";

const STATE_LABELS: Record<HrApplicationListState, string> = {
  ACTIVE: "In progress",
  WAITING: "Waiting on us",
  HIRED: "Hired",
  REJECTED: "Not selected",
  WITHDRAWN: "Withdrew",
  TALENT_POOL: "Talent pool",
  ALL: "Everyone"
};

export function HiringCandidatesPage() {
  return (
    <HrHiringGate need="jobs">
      <Candidates />
    </HrHiringGate>
  );
}

function Candidates() {
  const access = useHiringAccess().data;
  const [state, setState] = useState<HrApplicationListState>("ACTIVE");
  const [jobId, setJobId] = useState("");
  const [source, setSource] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [sheet, setSheet] = useState<"add" | "import" | "upload" | null>(null);
  const q = useDebouncedValue(search.trim(), 250);
  const params = { state, jobId: jobId || undefined, source: source || undefined, q: q || undefined, page };
  const list = useQuery({ queryKey: [...HR_HIRING_KEY, "applications", params], queryFn: () => hrHiringApi.applications(params), retry: false });
  const jobs = useQuery({ queryKey: [...HR_HIRING_KEY, "job-filter"], queryFn: () => allHiringJobs(), retry: false });
  const options = useQuery({ queryKey: [...HR_HIRING_KEY, "options"], queryFn: hrHiringApi.options, enabled: Boolean(access?.recruits || access?.seesAll), retry: false });
  const canAdd = Boolean(access?.hiring && access.recruits);
  const sources = options.data?.sources ?? [];
  const reset = () => setPage(1);
  const actions = canAdd ? (
    <div className="flex min-w-0 flex-wrap gap-2">
      <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("import")}>
        <Upload className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Import
      </Button>
      <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("upload")}>
        <FileStack className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Upload résumés
      </Button>
      <Button className="min-h-[44px]" onClick={() => setSheet("add")}>
        <UserPlus className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Add candidate
      </Button>
    </div>
  ) : undefined;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Candidates" icon={Users} description="Everyone who applied, was referred or was added." actions={actions} />
      {canAdd && <HrOpenResumeUploads />}
      <div {...revealProps(0, "grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-4")}>
        <Input type="search" aria-label="Search candidates" placeholder="Search candidates" className="min-h-[44px] min-w-0" value={search} onChange={(e) => { setSearch(e.target.value); reset(); }} />
        <select aria-label="Show" className={HR_SELECT_CLASS} value={state} onChange={(e) => { setState(e.target.value as HrApplicationListState); reset(); }}>
          {hrApplicationListStates.map((s) => <option key={s} value={s}>{STATE_LABELS[s]}</option>)}
        </select>
        <select aria-label="Job" className={HR_SELECT_CLASS} value={jobId} onChange={(e) => { setJobId(e.target.value); reset(); }}>
          <option value="">All jobs</option>
          {(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{`${j.code}, ${j.title}`}</option>)}
        </select>
        <select aria-label="Source" className={HR_SELECT_CLASS} value={source} onChange={(e) => { setSource(e.target.value); reset(); }}>
          <option value="">All sources</option>
          {sourceChoices(sources).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </div>
      {state === "TALENT_POOL" && <p className="text-xs text-muted-foreground">People who agreed to hear about other jobs and are not in progress anywhere.</p>}
      {list.isLoading && <Skeleton className="h-40 w-full" />}
      {list.isError && <HrLoadError error={list.error} fallback="The candidates could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && <HrEmptyState icon={Users} title="Nobody to show" description="Change what is shown, the job, the source or the search." />}
      {list.data && list.data.items.length > 0 && (
        <div {...revealProps(1, "min-w-0")}>
          <HrApplicationRows items={list.data.items} showJob />
        </div>
      )}
      <HrPager page={page} total={list.data?.total ?? 0} size={HR_APPLICATION_PAGE_SIZE} onPage={setPage} />
      {sheet === "add" && <HrAddCandidateSheet jobId={null} sources={sources} resumeFill={Boolean(options.data?.ai.resumeFill)} onClose={() => setSheet(null)} />}
      {sheet === "upload" && <HrResumeUploadStart job={null} onClose={() => setSheet(null)} />}
      {sheet === "import" && <HrImportCandidatesSheet sources={sources} onClose={() => setSheet(null)} />}
    </div>
  );
}
