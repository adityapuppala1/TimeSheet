/**
 * WHAT: /app/hiring/jobs/new?requisition=<id> and /app/hiring/jobs/:id/edit. A new job starts from its approved
 * requisition. Openings, department, position and hiring manager stay the requisition's.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BriefcaseBusiness } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { canConfigureHrms, HR_JOB_VISIBILITY_LABELS, HR_WORK_MODE_LABELS, hrJobVisibilities, hrWorkModes, type HrJobOptions, type HrJobStart, type HrJobView, type HrJobVisibility, type HrOrgPerson, type HrWorkMode } from "@timesheet/shared";
import { HrJobDescription } from "../components/hiring/HrJobDescription";
import { HrQuestionEditor } from "../components/hiring/HrQuestionEditor";
import { HrSkillsInput } from "../components/hiring/HrSkillsInput";
import { HrConfirmDialog, HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { useUnsavedGuard } from "../hooks/use-unsaved-guard";
import { jobDraftFromStart, jobDraftFromView, parseJobDraft, type JobDraft } from "../lib/hr-hiring";
import { serverMessage } from "../lib/payroll";
import { HR_HIRING_KEY, hrHiringApi, refreshRecruiting } from "../services/hr-hiring-api";
import { useAuthStore } from "../store/auth";
import { ActionBar } from "../components/phone/hire/HireActs";

const LIST = "/app/hiring/jobs";
const openingsWord = (n: number) => (n === 1 ? "1 opening" : `${n} openings`);

export function HiringJobFormPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const me = useAuthStore((s) => s.user?.id) ?? "";
  const options = useQuery({ queryKey: [...HR_HIRING_KEY, "options"], queryFn: hrHiringApi.options, retry: false, refetchOnWindowFocus: false, refetchOnMount: "always" });
  const existing = useQuery({ queryKey: [...HR_HIRING_KEY, "job", id], queryFn: () => hrHiringApi.job(id!), enabled: Boolean(id), retry: false, refetchOnWindowFocus: false, refetchOnMount: "always" });
  // Never start from a cached copy: saving would put old values back over a newer edit.
  const ready = options.isFetchedAfterMount && options.data && (!id || (existing.isFetchedAfterMount && existing.data));
  const failedView = id && existing.isError ? existing : null;
  const broken = options.isError ? options : failedView;
  const requisition = params.get("requisition");
  const start = options.data?.requisitions.find((r) => r.requisitionId === requisition);
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title={id ? "Edit job" : "Open a job"} icon={BriefcaseBusiness} description="What candidates read, and what you ask them." />
      {!ready && !broken && <Skeleton className="h-96 w-full" />}
      {broken && <HrLoadError error={broken.error} fallback="The form could not be loaded." onRetry={() => broken.refetch()} />}
      {ready && existing.data && !existing.data.can.edit && <HrReadOnlyNote>This job cannot be edited now.</HrReadOnlyNote>}
      {ready && !id && !start && <Picker requisitions={options.data!.requisitions} />}
      {ready && !id && start && <JobForm key={start.requisitionId} job={null} requisition={start} start={startFor(start, options.data!, me)} options={options.data!} />}
      {ready && existing.data?.can.edit && <JobForm key={existing.data.id} job={existing.data} requisition={null} start={jobDraftFromView(existing.data)} options={options.data!} />}
    </div>
  );
}

function startFor(start: HrJobStart, options: HrJobOptions, me: string): JobDraft {
  return jobDraftFromStart(start, options.pipelines[0]?.id ?? "", me);
}

/** No requisition chosen yet, or the chosen one already has a job. */
function Picker({ requisitions }: Readonly<{ requisitions: HrJobStart[] }>) {
  if (requisitions.length === 0) return <HrEmptyState icon={BriefcaseBusiness} title="No requisition is ready" description="A job is opened from an approved requisition that has no job yet." />;
  return (
    <section aria-label="Choose a requisition" {...revealProps(0, HR_CARD_CLASS)}>
      <h2 className="text-sm font-semibold">Choose a requisition</h2>
      <ul className="grid min-w-0 gap-2">
        {requisitions.map((r) => (
          <li key={r.requisitionId}>
            <Link to={`${LIST}/new?requisition=${encodeURIComponent(r.requisitionId)}`} className="focus-ring flex min-h-[44px] flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 hover:border-primary/35">
              <span className="min-w-0 break-words text-sm font-medium">{`${r.code} · ${r.title}`}</span>
              <span className="text-xs text-muted-foreground">{r.department.name}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The recruiters on offer, keeping whoever the draft already names. */
function recruiterChoices(all: HrOrgPerson[], current: string, kept: HrOrgPerson | null, me: { id: string; name: string } | null): Array<{ id: string; name: string }> {
  if (!current || all.some((p) => p.id === current)) return all;
  if (kept?.id === current) return [kept, ...all];
  return me?.id === current ? [me, ...all] : all;
}

function JobForm({ job, requisition, start, options }: Readonly<{ job: HrJobView | null; requisition: HrJobStart | null; start: JobDraft; options: HrJobOptions }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const [d, setD] = useState(start);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const dirtyRef = useRef(false);
  const initial = useMemo(() => JSON.stringify(start), [start]);
  const [saved, setSaved] = useState(false);
  const dirty = !saved && JSON.stringify(d) !== initial;
  dirtyRef.current = dirty;
  const blocker = useUnsavedGuard(dirtyRef, dirty);
  const set = (patch: Partial<JobDraft>) => setD((now) => ({ ...now, ...patch }));
  const back = job ? `${LIST}/${encodeURIComponent(job.id)}` : LIST;
  const fixedPipeline = job !== null && job.status !== "DRAFT";
  const stages = fixedPipeline ? job.stages : (options.pipelines.find((p) => p.id === d.pipelineId)?.stages ?? []);
  const recruiters = recruiterChoices(options.recruiters, d.recruiterId, job?.recruiter ?? requisition?.recruiter ?? null, user ? { id: user.id, name: user.name } : null);

  const send = useMutation({
    mutationFn: async () => {
      const input = parseJobDraft(d).input!;
      return job ? hrHiringApi.updateJob(job.id, input) : hrHiringApi.createJob({ requisitionId: requisition!.requisitionId, job: input });
    },
    onSuccess: async (view) => {
      toast.success(job ? "Saved" : "Draft saved. Open the job when you are ready.");
      setSaved(true);
      dirtyRef.current = false;
      qc.setQueryData([...HR_HIRING_KEY, "job", view.id], view);
      refreshRecruiting(qc);
      await navigate(`${LIST}/${encodeURIComponent(view.id)}`);
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });
  const submit = () => {
    const parsed = parseJobDraft(d);
    setErrors(parsed.errors);
    setProblem(null);
    if (parsed.input) {
      send.mutate();
      return;
    }
    setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
  };
  const from = job ? job.requisition.code : requisition!.code;
  const openings = job ? job.openings : requisition!.openings;

  return (
    <form
      ref={formRef}
      noValidate
      {...revealProps(0, `${HR_CARD_CLASS} gap-6`)}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-sm text-muted-foreground">{`From requisition ${from}, ${openingsWord(openings)}.`}</p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <HrField label="Title" required error={errors.title}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={d.title} onChange={(e) => set({ title: e.target.value })} />}</HrField>
        <HrField label="Location" required error={errors.location} help="As candidates read it, for example Hyderabad.">{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={d.location} onChange={(e) => set({ location: e.target.value })} />}</HrField>
        <HrField label="Work mode" required error={errors.workMode}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={d.workMode} onChange={(e) => set({ workMode: e.target.value as HrWorkMode })}>
              {hrWorkModes.map((m) => <option key={m} value={m}>{HR_WORK_MODE_LABELS[m]}</option>)}
            </select>
          )}
        </HrField>
        <HrField label="Who can see the job" required error={errors.visibility}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={d.visibility} onChange={(e) => set({ visibility: e.target.value as HrJobVisibility })}>
              {hrJobVisibilities.map((v) => <option key={v} value={v}>{HR_JOB_VISIBILITY_LABELS[v]}</option>)}
            </select>
          )}
        </HrField>
        <HrField label="Last day to apply" error={errors.closesOn} help="Leave empty to take applications until the job is closed.">{(p) => <Input {...p} className="min-h-[44px]" type="date" value={d.closesOn} onChange={(e) => set({ closesOn: e.target.value })} />}</HrField>
        <HrField label="Recruiter" required error={errors.recruiterId} help={canConfigureHrms(user) ? undefined : "Only an HR admin can name someone else."}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={d.recruiterId} disabled={!canConfigureHrms(user)} onChange={(e) => set({ recruiterId: e.target.value })}>
              <option value="">Choose the recruiter</option>
              {recruiters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          )}
        </HrField>
        <HrField label="Experience from (years)" required error={errors.experienceMin}>{(p) => <Input {...p} className="min-h-[44px]" type="number" inputMode="numeric" min={0} max={50} value={d.experienceMin} onChange={(e) => set({ experienceMin: e.target.value })} />}</HrField>
        <HrField label="Experience to (years)" error={errors.experienceMax}>{(p) => <Input {...p} className="min-h-[44px]" type="number" inputMode="numeric" min={0} max={50} value={d.experienceMax} onChange={(e) => set({ experienceMax: e.target.value })} />}</HrField>
        <div className="min-w-0 sm:col-span-2">
          <HrSkillsInput value={d.skills} onChange={(skills) => set({ skills })} error={errors.skills} />
        </div>
      </div>
      <HrJobDescription value={d.description} onChange={(description) => set({ description })} aiDraft={false} draftInput={null} error={errors.description} help="Candidates read this." />
      <div className="grid min-w-0 gap-2">
        <HrField label="Pipeline" required error={errors.pipelineId} help={fixedPipeline ? "Fixed once the job has been opened." : "The stages are copied when the job is opened."}>
          {(p) => (
            <select {...p} className={`${HR_SELECT_CLASS} sm:max-w-sm`} value={d.pipelineId} disabled={fixedPipeline} onChange={(e) => set({ pipelineId: e.target.value })}>
              {options.pipelines.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              {!options.pipelines.some((x) => x.id === d.pipelineId) && <option value={d.pipelineId}>This job's own stages</option>}
            </select>
          )}
        </HrField>
        <p className="break-words text-xs text-muted-foreground">{stages.map((s) => s.name).join(", ")}</p>
      </div>
      <HrQuestionEditor value={d.questions} onChange={(questions) => set({ questions })} errors={errors} />
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <ActionBar className="flex min-w-0 flex-wrap justify-end gap-2 border-t border-border pt-3">
        <Button asChild variant="ghost" className="min-h-[44px]">
          <Link to={back}>Cancel</Link>
        </Button>
        <Button type="submit" className="min-h-[44px]" disabled={send.isPending}>{send.isPending && "Saving..."}{!send.isPending && (job ? "Save" : "Save draft")}</Button>
      </ActionBar>
      <HrConfirmDialog open={blocker.state === "blocked"} title="Leave without saving?" body="What you changed here will be lost." action="Leave" onClose={() => blocker.reset?.()} onConfirm={() => blocker.proceed?.()} />
    </form>
  );
}
