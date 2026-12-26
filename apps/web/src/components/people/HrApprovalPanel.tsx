/** One approval request: the steps in order, then approve, reject and reassign when the server allows them. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, UserCog, X } from "lucide-react";
import { useId, useState } from "react";
import type { HrApprovalRequestView, HrApprovalStepStatus, HrApprovalStepView } from "@timesheet/shared";
import { HR_APPROVER_LABELS } from "../../lib/hr-chains";
import { longDay } from "../../lib/hr-requisitions";
import { serverMessage } from "../../lib/payroll";
import { hrApprovalRequestsApi, refreshHiring } from "../../services/hr-positions-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { PersonPicker, type PickedPerson } from "./PersonPicker";

const STEP_TAGS: Record<HrApprovalStepStatus, { label: string; variant: "muted" | "info" | "success" | "destructive" }> = {
  WAITING: { label: "Not yet", variant: "muted" },
  PENDING: { label: "Waiting", variant: "info" },
  APPROVED: { label: "Approved", variant: "success" },
  REJECTED: { label: "Rejected", variant: "destructive" },
  SKIPPED: { label: "Skipped", variant: "muted" }
};

/** Why nobody was asked. A request that ended early leaves later steps skipped with nothing to explain. */
function skippedBecause(step: HrApprovalStepView, steps: readonly HrApprovalStepView[]): string {
  if (step.status !== "SKIPPED") return "";
  if (step.outcome === "SKIP_CONDITION") return ". The condition is not met";
  return steps.some((s) => s.status === "APPROVED" && s.person?.id === step.person?.id) ? ". Approved an earlier step" : "";
}

function Step({ step, steps }: Readonly<{ step: HrApprovalStepView; steps: readonly HrApprovalStepView[] }>) {
  const tag = STEP_TAGS[step.status];
  return (
    <li className="min-w-0 border-l-2 border-border pl-3">
      <p className="flex flex-wrap items-center gap-2 break-words text-sm font-medium">
        {step.person?.name ?? HR_APPROVER_LABELS[step.approver]}
        <Badge variant={tag.variant}>{tag.label}</Badge>
      </p>
      <p className="break-words text-xs text-muted-foreground">
        {HR_APPROVER_LABELS[step.approver]}
        {skippedBecause(step, steps)}
        {step.decidedAt && `. ${longDay(step.decidedAt)}`}
        {step.status === "PENDING" && step.dueAt && `. Due ${longDay(step.dueAt)}`}
        {step.movedFrom && `. Moved from ${step.movedFrom.name}`}
      </p>
      {step.note && <p className="mt-1 break-words text-sm">{step.note}</p>}
    </li>
  );
}

export function HrApprovalPanel({ approval, onSettled }: Readonly<{ approval: HrApprovalRequestView; onSettled?: () => void }>) {
  const qc = useQueryClient();
  const id = useId();
  const [note, setNote] = useState("");
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const [reassigning, setReassigning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const current = approval.steps.find((s) => s.status === "PENDING");
  const settled = () => {
    setProblem(null);
    refreshHiring(qc);
    onSettled?.();
  };
  const refused = (err: unknown) => {
    setProblem(serverMessage(err, "Could not save. Try again."));
    refreshHiring(qc);
    onSettled?.();
  };
  const decide = useMutation({
    mutationFn: (decision: "APPROVE" | "REJECT") => hrApprovalRequestsApi.decide(approval.id, { stepId: current!.id, decision, note: note.trim() || undefined }),
    onSuccess: (_r, decision) => {
      toast.success(decision === "APPROVE" ? "Approved" : "Rejected");
      setNote("");
      settled();
    },
    onError: refused
  });
  const reassign = useMutation({
    mutationFn: () => hrApprovalRequestsApi.reassign(approval.id, { stepId: current!.id, personId: person!.id }),
    onSuccess: () => {
      toast.success("Reassigned");
      setReassigning(false);
      setPerson(null);
      settled();
    },
    onError: refused
  });
  const busy = decide.isPending || reassign.isPending;
  const reject = () => {
    if (!note.trim()) {
      setProblem("Give a reason the requester can read.");
      document.getElementById(`${id}-note`)?.focus();
      return;
    }
    decide.mutate("REJECT");
  };
  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-xs text-muted-foreground">
        Asked {longDay(approval.requestedAt)}
        {approval.requestedBy && ` by ${approval.requestedBy.name}`}
        {approval.status === "WITHDRAWN" && ". Withdrawn."}
      </p>
      <ol className="grid min-w-0 gap-3">
        {approval.steps.map((s) => <Step key={s.id} step={s} steps={approval.steps} />)}
      </ol>
      {approval.can.decide && current && (
        <div className="grid gap-2 border-t border-border pt-3">
          <Label htmlFor={`${id}-note`}>Note (needed to reject)</Label>
          <Textarea id={`${id}-note`} rows={2} maxLength={500} aria-describedby={problem ? `${id}-problem` : undefined} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-[44px]" disabled={busy} onClick={() => decide.mutate("APPROVE")}>
              <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Approve
            </Button>
            <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={reject}>
              <X className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Reject
            </Button>
          </div>
        </div>
      )}
      {approval.can.reassign && current && (
        <div className="grid gap-2 border-t border-border pt-3">
          {!reassigning && (
            <Button variant="outline" className="min-h-[44px] w-fit" onClick={() => setReassigning(true)}>
              <UserCog className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Reassign
            </Button>
          )}
          {reassigning && (
            <>
              <PersonPicker label="Give this step to" value={person} onChange={setPerson} />
              <div className="flex flex-wrap gap-2">
                <Button className="min-h-[44px]" disabled={!person || busy} onClick={() => reassign.mutate()}>Save</Button>
                <Button variant="ghost" className="min-h-[44px]" onClick={() => setReassigning(false)}>Cancel</Button>
              </div>
            </>
          )}
        </div>
      )}
      {problem && <p id={`${id}-problem`} role="alert" className="text-sm text-destructive">{problem}</p>}
    </div>
  );
}
