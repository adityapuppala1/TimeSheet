/** WHAT: /app/hiring/requisitions/:id. The request, its approval progress and what this person may do with it. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { HR_REQUISITION_STATUS_LABELS, type HrRequisitionView } from "@timesheet/shared";
import { payText } from "../lib/hr-pay-text";
import { HrApprovalPanel } from "../components/people/HrApprovalPanel";
import { HrConfirmDialog, HrLoadError, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrPageHeader } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { EMPLOYMENT_TYPE_OPTIONS } from "../lib/employment-type";
import { HR_REQUISITION_STATUS_VARIANTS, longDay } from "../lib/hr-requisitions";
import { serverMessage } from "../lib/payroll";
import { HR_REQUISITIONS_KEY, hrRequisitionsApi, refreshHiring } from "../services/hr-positions-api";

export function HiringRequisitionDetailPage() {
  const { id = "" } = useParams();
  const view = useQuery({ queryKey: [...HR_REQUISITIONS_KEY, "view", id], queryFn: () => hrRequisitionsApi.get(id), retry: false });
  const r = view.data;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title={r ? r.title : "Hiring request"} icon={FileText} description={r ? `${r.code} · ${r.department.name}` : undefined} />
      {view.isLoading && <Skeleton className="h-96 w-full" />}
      {view.isError && <HrLoadError error={view.error} fallback="The request could not be loaded." onRetry={() => view.refetch()} />}
      {r && <Detail r={r} />}
    </div>
  );
}

function Fact({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm font-medium">{value}</dd>
    </div>
  );
}

function experience(r: HrRequisitionView): string {
  if (r.experienceMax === null) return `${r.experienceMin} years or more`;
  return `${r.experienceMin} to ${r.experienceMax} years`;
}

function budgetWord(inBudget: boolean | null): string {
  if (inBudget === null) return "Checked when submitted";
  return inBudget ? "In budget" : "Not in budget";
}

function Detail({ r }: Readonly<{ r: HrRequisitionView }>) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (step: "submit" | "withdraw" | "cancel") => hrRequisitionsApi[step](r.id),
    onSuccess: () => {
      toast.success("Saved");
      setProblem(null);
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again.")),
    onSettled: () => refreshHiring(qc)
  });
  const type = EMPLOYMENT_TYPE_OPTIONS.find(([v]) => v === r.employmentType)?.[1] ?? r.employmentType;
  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="grid min-w-0 gap-4">
        <section aria-label="Request" className={HR_CARD_CLASS}>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Badge variant={HR_REQUISITION_STATUS_VARIANTS[r.status]}>{HR_REQUISITION_STATUS_LABELS[r.status]}</Badge>
            {r.waitingFor && <span className="text-sm text-muted-foreground">{`Waiting for ${r.waitingFor.name}`}</span>}
          </div>
          <dl className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-3">
            <Fact label="Position" value={r.position ? `${r.position.code}, ${r.position.title}` : "None"} />
            <Fact label="Openings" value={String(r.openings)} />
            <Fact label="Employment type" value={type} />
            <Fact label="Site" value={r.site?.name ?? "None"} />
            <Fact label="Hire by" value={longDay(r.hireBy)} />
            <Fact label="Reason" value={r.reason === "NEW" ? "New role" : "Replacement"} />
            {r.replaces && <Fact label="Replacing" value={r.replaces.name} />}
            <Fact label="Experience" value={experience(r)} />
            <Fact label="Hiring manager" value={r.hiringManager?.name ?? "None"} />
            <Fact label="Recruiter" value={r.recruiter?.name ?? "Not chosen yet"} />
            <Fact label="Asked by" value={r.requestedBy?.name ?? "Unknown"} />
            <Fact label="Budget" value={budgetWord(r.inBudget)} />
            {r.budget && <Fact label="Pay range a year" value={`${payText(r.budget.min, r.budget.currency)} to ${payText(r.budget.max, r.budget.currency)}`} />}
          </dl>
          {r.job && (
            <Link to={`/app/hiring/jobs/${encodeURIComponent(r.job.id)}`} className="focus-ring inline-flex min-h-[44px] items-center justify-self-start rounded-sm text-sm text-primary underline underline-offset-2">{`Job ${r.job.code}`}</Link>
          )}
          <div className="min-w-0">
            <h2 className="text-xs text-muted-foreground">Must-have skills</h2>
            <ul className="flex min-w-0 flex-wrap gap-2 pt-1">
              {r.skills.map((s) => <li key={s}><Badge variant="secondary">{s}</Badge></li>)}
            </ul>
          </div>
          <div className="min-w-0">
            <h2 className="text-xs text-muted-foreground">Why this role is needed</h2>
            <p className="whitespace-pre-wrap break-words text-sm">{r.justification}</p>
          </div>
          <div className="min-w-0">
            <h2 className="text-xs text-muted-foreground">Job description</h2>
            <p className="whitespace-pre-wrap break-words text-sm">{r.description || "Not written yet."}</p>
          </div>
        </section>
        <div className="flex min-w-0 flex-wrap gap-2">
          {r.can.openJob && (
            <Button asChild className="min-h-[44px]">
              <Link to={`/app/hiring/jobs/new?requisition=${encodeURIComponent(r.id)}`}>Open a job</Link>
            </Button>
          )}
          {r.can.submit && <Button className="min-h-[44px]" disabled={run.isPending} onClick={() => run.mutate("submit")}>Submit for approval</Button>}
          {r.can.edit && (
            <Button asChild variant="outline" className="min-h-[44px]">
              <Link to={`/app/hiring/requisitions/${encodeURIComponent(r.id)}/edit`}>Edit</Link>
            </Button>
          )}
          {r.can.withdraw && <Button variant="outline" className="min-h-[44px]" disabled={run.isPending} onClick={() => run.mutate("withdraw")}>Withdraw</Button>}
          {r.can.cancel && <Button variant="ghost" className="min-h-[44px]" disabled={run.isPending} onClick={() => setConfirming(true)}>Cancel request</Button>}
        </div>
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      </div>
      <section aria-labelledby="hr-approval-title" className={HR_CARD_CLASS}>
        <h2 id="hr-approval-title" className="text-sm font-semibold">Approval</h2>
        {r.approval ? <HrApprovalPanel approval={r.approval} /> : <p className="text-sm text-muted-foreground">Not submitted yet.</p>}
      </section>
      <HrConfirmDialog
        open={confirming}
        title={`Cancel ${r.code}?`}
        body="The request is closed and cannot be opened again."
        action="Cancel request"
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          run.mutate("cancel");
        }}
      />
    </div>
  );
}
