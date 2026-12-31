/** WHAT: /app/hiring/jobs/:id. One job: its board and table, its link, and opening, holding and closing it. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Briefcase, CalendarDays, Clock, FileStack, FileText, Link2, UserCheck, UserPlus, Users } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { HR_APPLICATION_PAGE_SIZE, HR_BUILT_IN_SOURCE_LABELS, HR_JOB_CLOSE_REASON_LABELS, HR_JOB_STATUS_LABELS, hrBuiltInSources, hrJobCloseReasons, type HrJobAction, type HrJobCloseReason, type HrJobView, type HrNamed } from "@timesheet/shared";
import { HrAddCandidateSheet } from "../components/hiring/HrAddCandidate";
import { HrApplicationRows } from "../components/hiring/HrApplicationRows";
import { HrBoard } from "../components/hiring/HrBoard";
import { HrJobPlanSheet, planKey } from "../components/hiring/HrJobPlanSheet";
import { HrNextSteps } from "../components/hiring/HrNextSteps";
import { HrPager } from "../components/hiring/HrPager";
import { HrResumeUploadStart } from "../components/hiring/HrResumeUploadStart";
import { HrServiceCard, useHrServicesOn } from "../components/hiring/HrServiceCard";
import { HrShareSheet } from "../components/hiring/HrShareDialog";
import { ActionBar, MoreActs } from "../components/phone/hire/HireActs";
import { Figures } from "../components/phone/kit";
import { usePhoneFrame } from "../lib/phone-look";
import { HrField, HrLoadError, HrSheetForm, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, HrStatTile, HrTabsList } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Enter } from "../components/ui/enter";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { toast } from "../components/ui/toaster";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import { expiryWord } from "../lib/hr-interviews";
import { longDay } from "../lib/hr-requisitions";
import { useHiringAccess } from "../lib/use-hiring";
import { serverMessage } from "../lib/payroll";
import { HR_HIRING_KEY, hrHiringApi, refreshRecruiting } from "../services/hr-hiring-api";
import { allPages, HR_INTERVIEWS_KEY, HR_OFFERS_KEY, hrOffersApi } from "../services/hr-offers-api";
import { JOB_STATUS_VARIANTS } from "./HiringJobs";

/** The built-in sources and the workspace's own. */
export function sourceChoices(own: HrNamed[] | undefined): HrNamed[] {
  return [...hrBuiltInSources.map((id) => ({ id: id as string, name: HR_BUILT_IN_SOURCE_LABELS[id] })), ...(own ?? [])];
}

export function HiringJobPage() {
  const { id = "" } = useParams();
  const view = useQuery({ queryKey: [...HR_HIRING_KEY, "job", id], queryFn: () => hrHiringApi.job(id), retry: false });
  const job = view.data;
  return (
    <div className="grid min-w-0 gap-5">
      {!job && <HrPageHeader title="Job" icon={Briefcase} />}
      {view.isLoading && <Skeleton className="h-96 w-full" />}
      {view.isError && <HrLoadError error={view.error} fallback="The job could not be loaded." onRetry={() => view.refetch()} />}
      {job && <Job key={job.id} job={job} />}
    </div>
  );
}

type Sheet = "share" | "add" | "upload" | "close" | "plan" | null;

function Job({ job }: Readonly<{ job: HrJobView }>) {
  const qc = useQueryClient();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tab, setTab] = useState("board");
  const [search, setSearch] = useState("");
  const phone = usePhoneFrame();
  const [source, setSource] = useState("");
  const q = useDebouncedValue(search.trim(), 250);
  const filters = { q: q || undefined, source: source || undefined };
  const boardKey = [...HR_HIRING_KEY, "board", job.id, filters];
  const board = useQuery({ queryKey: boardKey, queryFn: () => hrHiringApi.board(job.id, filters), enabled: tab === "board", retry: false, placeholderData: (previous) => previous });
  // For "Add candidate": the workspace's sources and the AI switch. A hiring manager is refused this and never asks.
  const options = useQuery({ queryKey: [...HR_HIRING_KEY, "options"], queryFn: hrHiringApi.options, enabled: job.can.addCandidate, retry: false });
  // The plan numbers the rounds on the badges. Feedback owed and offers out feed the suggested steps. A refusal leaves them out.
  const plan = useQuery({ queryKey: planKey(job.id), queryFn: () => hrOffersApi.plan(job.id), retry: false });
  const interviews = useQuery({
    queryKey: [...HR_INTERVIEWS_KEY, "job", job.id],
    queryFn: () => allPages((page) => hrOffersApi.list({ state: "FEEDBACK", jobId: job.id, page })),
    retry: false
  });
  const posts = useHrServicesOn();
  const seesOffers = Boolean(useHiringAccess().data?.offers);
  const offers = useQuery({ queryKey: [...HR_OFFERS_KEY, "job", job.id], queryFn: () => allPages((page) => hrOffersApi.offers({ state: "SENT", jobId: job.id, page })), enabled: seesOffers, retry: false });
  const out = (offers.data ?? []).filter((o) => o.status === "SENT");
  const soonest = [...out].sort((a, b) => a.expiresOn.localeCompare(b.expiresOn))[0];
  const act = useMutation({
    mutationFn: (action: Exclude<HrJobAction, "close">) => hrHiringApi.jobAction(job.id, action),
    onMutate: () => setProblem(null),
    onSuccess: (next) => {
      qc.setQueryData([...HR_HIRING_KEY, "job", job.id], next);
      toast.success(`The job is ${HR_JOB_STATUS_LABELS[next.status].toLowerCase()}`);
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not change the job. Try again.")),
    onSettled: () => refreshRecruiting(qc)
  });
  const press = (action: Exclude<HrJobAction, "close">, label: string, primary = false) => (
    <Button variant={primary ? "default" : "outline"} className="min-h-[44px]" disabled={act.isPending} onClick={() => act.mutate(action)}>{label}</Button>
  );
  const description = [job.code, job.location, job.openings === 1 ? "1 opening" : `${job.openings} openings`, job.hiringManager ? `Hiring manager: ${job.hiringManager.name}` : ""].filter(Boolean).join(" · ");
  const rest = (
    <>
      {job.publicPath && (
        <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("share")}>
          <Link2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Share link
        </Button>
      )}
      {plan.data && (
        <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("plan")}>Interview plan</Button>
      )}
      {job.can.edit && (
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to={`/app/hiring/jobs/${encodeURIComponent(job.id)}/edit`}>Edit</Link>
        </Button>
      )}
      {job.can.open && press("open", "Open job", true)}
      {job.can.hold && press("hold", "Put on hold")}
      {job.can.resume && press("resume", "Resume", true)}
      {job.can.close && <Button variant="ghost" className="min-h-[44px]" onClick={() => setSheet("close")}>Close job</Button>}
      {job.can.addCandidate && (
        <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("upload")}>
          <FileStack className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Upload résumés
        </Button>
      )}
    </>
  );
  const add = job.can.addCandidate && (
    <Button className="min-h-[44px]" onClick={() => setSheet("add")}>
      <UserPlus className="mr-1.5 h-4 w-4" aria-hidden="true" />
      Add candidate
    </Button>
  );
  const hasRest = [job.publicPath, plan.data, job.can.edit, job.can.open, job.can.hold, job.can.resume, job.can.close, job.can.addCandidate].some(Boolean);
  const actions = (
    <div className="flex min-w-0 flex-wrap gap-2">
      {rest}
      {add}
    </div>
  );

  return (
    <>
      <Enter>
        <HrPageHeader title={job.title} icon={Briefcase} description={description} crumbLabel={job.code} actions={phone ? undefined : actions} />
      </Enter>
      <Enter delay={0.05} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        <Badge variant={JOB_STATUS_VARIANTS[job.status]}>{HR_JOB_STATUS_LABELS[job.status]}</Badge>
        {job.recruiter && <span className="text-muted-foreground">{`Recruiter: ${job.recruiter.name}`}</span>}
        <Link to={`/app/hiring/requisitions/${encodeURIComponent(job.requisition.id)}`} className="focus-ring inline-flex min-h-[44px] items-center rounded-sm text-primary underline-offset-2 hover:underline">{`Requisition ${job.requisition.code}`}</Link>
        {job.closeReason && <span className="text-muted-foreground">{HR_JOB_CLOSE_REASON_LABELS[job.closeReason]}</span>}
      </Enter>
      {job.status === "CLOSED" && job.active > 0 && <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">{`${job.active} still need an answer. Nobody was rejected when the job closed.`}</p>}
      {problem && <p role="alert" className="rounded-lg border border-destructive/30 px-3 py-2 text-sm text-destructive">{problem}</p>}
      {phone && <PhoneJobFigures job={job} out={offers.data ? out.length : null} expires={soonest?.expiresSoon ? expiryWord(soonest.expiresOn) : null} />}
      {!phone && <Enter delay={0.1} className={`grid min-w-0 grid-cols-2 gap-2 ${offers.data ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}>
        <HrStatTile label="Active candidates" value={job.active} icon={<Users className="h-4 w-4" />} hint={`of ${job.totalApplications} applications`} />
        <HrStatTile label="Days open" value={job.daysOpen} icon={<CalendarDays className="h-4 w-4" />} hint={`Hire by ${longDay(job.hireBy)}`} />
        <HrStatTile label="Waiting on us" value={job.waiting} icon={<Clock className="h-4 w-4" />} tone={job.waiting > 0 ? "warning" : "default"} hint="Past the reply time" />
        {offers.data && <HrStatTile label="Offers out" value={out.length} icon={<FileText className="h-4 w-4" />} hint={soonest?.expiresSoon ? `expires ${expiryWord(soonest.expiresOn)}` : "waiting for an answer"} />}
        <HrStatTile label="Hired" value={job.hired} icon={<UserCheck className="h-4 w-4" />} hint={`of ${job.openings}`} />
      </Enter>}
      {job.can.email && <HrNextSteps jobId={job.id} interviews={interviews.data} offers={offers.data} />}
      <Enter delay={0.15} className="min-w-0">
      <Tabs value={tab} onValueChange={setTab} className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <HrTabsList aria-label="View">
            <TabsTrigger value="board" className="min-h-[44px]">Board</TabsTrigger>
            <TabsTrigger value="table" className="min-h-[44px]">Table</TabsTrigger>
            {posts && <TabsTrigger value="postings" className="min-h-[44px]">Postings</TabsTrigger>}
          </HrTabsList>
          {tab !== "postings" && (
            <>
              <Input type="search" aria-label="Search candidates" placeholder="Search candidates" className="min-h-[44px] min-w-0 flex-1" value={search} onChange={(e) => setSearch(e.target.value)} />
              <select aria-label="Source" className={`${HR_SELECT_CLASS} sm:w-52`} value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="">All sources</option>
                {job.sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </>
          )}
        </div>
        {tab !== "postings" && <p className="mt-2 text-xs text-muted-foreground">Candidates are shown in order of application. AI never scores, ranks or rejects them.</p>}
        <TabsContent value="board" className="min-w-0">
          {board.isLoading && <Skeleton className="h-64 w-full" />}
          {board.isError && <HrLoadError error={board.error} fallback="The board could not be loaded." onRetry={() => board.refetch()} />}
          {board.data && <HrBoard board={board.data} boardKey={boardKey} canMove={job.can.move} canHire={job.can.reject} rounds={plan.data?.rounds} />}
        </TabsContent>
        <TabsContent value="table" className="min-w-0">
          <JobTable key={`${q}|${source}`} job={job} filters={filters} rounds={plan.data?.rounds} />
        </TabsContent>
        <TabsContent value="postings" className="min-w-0">
          <HrServiceCard kind="JOB_BOARD" id={job.id} />
        </TabsContent>
      </Tabs>
      </Enter>
      {sheet === "share" && job.publicPath && <HrShareSheet path={job.publicPath} sources={job.sources} linkOnly={job.visibility === "LINK"} onClose={() => setSheet(null)} />}
      {sheet === "add" && <HrAddCandidateSheet jobId={job.id} sources={options.data?.sources ?? []} resumeFill={Boolean(options.data?.ai.resumeFill)} onClose={() => setSheet(null)} />}
      {sheet === "upload" && <HrResumeUploadStart job={job} onClose={() => setSheet(null)} />}
      {sheet === "close" && <CloseSheet job={job} onClose={() => setSheet(null)} />}
      {sheet === "plan" && <HrJobPlanSheet jobId={job.id} onClose={() => setSheet(null)} />}
      {phone && (hasRest || add) && (
        <ActionBar className="">
          {hasRest && <MoreActs title={job.title}>{rest}</MoreActs>}
          {add}
        </ActionBar>
      )}
    </>
  );
}

function PhoneJobFigures({ job, out, expires }: Readonly<{ job: HrJobView; out: number | null; expires: string | null }>) {
  return (
    <div className="grid gap-2">
      <Figures
        of={[
          { value: job.active, label: "Active candidates" },
          { value: job.waiting, label: "Waiting on us" },
          ...(out === null ? [] : [{ value: out, label: "Offers out" }]),
          { value: `${job.hired} of ${job.openings}`, label: "Hired" }
        ]}
      />
      <p className="text-sm text-muted-foreground">{`Applications: ${job.totalApplications}. Days open: ${job.daysOpen}. Hire by ${longDay(job.hireBy)}.`}</p>
      {expires && <p className="text-sm text-warning-ink">{`An offer expires ${expires}.`}</p>}
    </div>
  );
}

function JobTable({ job, filters, rounds }: Readonly<{ job: HrJobView; filters: { q?: string; source?: string }; rounds?: ReadonlyArray<{ name: string }> }>) {
  const [stageId, setStageId] = useState("");
  const [page, setPage] = useState(1);
  const params = { ...filters, jobId: job.id, state: "ALL" as const, stageId: stageId || undefined, page };
  const list = useQuery({ queryKey: [...HR_HIRING_KEY, "applications", params], queryFn: () => hrHiringApi.applications(params), retry: false });
  return (
    <div className="grid min-w-0 gap-2">
      <select aria-label="Stage" className={`${HR_SELECT_CLASS} sm:w-52`} value={stageId} onChange={(e) => { setStageId(e.target.value); setPage(1); }}>
        <option value="">All stages</option>
        {job.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      {list.isLoading && <Skeleton className="h-40 w-full" />}
      {list.isError && <HrLoadError error={list.error} fallback="The candidates could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && <HrEmptyState icon={Users} title="Nobody here" description="Change the search, the source or the stage." />}
      {list.data && <HrApplicationRows items={list.data.items} showJob={false} rounds={rounds} />}
      <HrPager page={page} total={list.data?.total ?? 0} size={HR_APPLICATION_PAGE_SIZE} onPage={setPage} />
    </div>
  );
}

function CloseSheet({ job, onClose }: Readonly<{ job: HrJobView; onClose: () => void }>) {
  const qc = useQueryClient();
  const [reason, setReason] = useState<HrJobCloseReason | "">("");
  const [error, setError] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | null>(null);
  const close = useMutation({
    mutationFn: (why: HrJobCloseReason) => hrHiringApi.jobAction(job.id, "close", why),
    onSuccess: (next) => {
      qc.setQueryData([...HR_HIRING_KEY, "job", job.id], next);
      toast.success("Job closed");
      refreshRecruiting(qc);
      onClose();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not close the job. Try again."))
  });
  return (
    <HrSheetForm
      title={`Close ${job.code}?`}
      description="A closed job cannot be opened again."
      onClose={onClose}
      saving={close.isPending}
      problem={problem}
      action="Close job"
      onSubmit={() => {
        if (!reason) {
          setError("Choose why the job is closing.");
          return;
        }
        setError(undefined);
        close.mutate(reason);
      }}
    >
      {job.status === "DRAFT" && <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">{`This job is still a draft. Closing it uses up its approved request ${job.requisition.code} for good: hiring again needs a new request.`}</p>}
      {job.active > 0 && <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">{`${job.active} still need an answer. Closing does not reject them.`}</p>}
      <HrField label="Why is it closing?" required error={error}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={reason} onChange={(e) => setReason(e.target.value as HrJobCloseReason | "")}>
            <option value="">Choose a reason</option>
            {hrJobCloseReasons.map((r) => <option key={r} value={r}>{HR_JOB_CLOSE_REASON_LABELS[r]}</option>)}
          </select>
        )}
      </HrField>
    </HrSheetForm>
  );
}
