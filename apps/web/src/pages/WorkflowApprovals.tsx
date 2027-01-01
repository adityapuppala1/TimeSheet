/**
 * WHAT: /app/workflow-approvals, where the notice and the mail of a workflow's approval step lead: the steps waiting for the
 * person who asks, and the two answers. WHY not the Workflows page: that one shows every workflow of the company, and an
 * external account named as approver may not see it, but must be able to answer.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Workflow, X } from "lucide-react";
import { PageHeader } from "../components/PageHeader";
import { QueryError } from "../components/QueryState";
import { askOnPhone, PhoneAskHost } from "../components/phone/settings/phone-ask";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";
import { EmptyState } from "../components/ui/empty-state";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { flowApi } from "../services/api";

const WAITING_KEY = ["flows", "waiting"];

export function WorkflowApprovalsPage() {
  const qc = useQueryClient();
  const waiting = useQuery({ queryKey: WAITING_KEY, queryFn: flowApi.waiting, retry: false });
  const decide = useMutation({
    mutationFn: ({ runId, approved }: { runId: string; approved: boolean }) => flowApi.decide(runId, approved),
    onSuccess: (_data, { approved }) => {
      toast.success(approved ? "Approved" : "Declined", { description: approved ? "The rest of the workflow is running now." : "Nothing after the approval happened." });
    },
    onError: (err) => toast.error("Could not record that", { description: serverMessage(err, "Try again.") }),
    onSettled: () => runInBackground(qc.invalidateQueries({ queryKey: ["flows"] }))
  });
  const approve = (runId: string) => askOnPhone("Approve this step?", () => decide.mutate({ runId, approved: true }), { text: "The rest of the workflow runs straight away.", yes: "Approve" });
  const decline = (runId: string) => askOnPhone("Decline this step?", () => decide.mutate({ runId, approved: false }), { text: "Nothing after the approval will happen.", yes: "Decline" });

  return (
    <div className="grid gap-4">
      <PageHeader title="Workflow approvals" description="Workflows that stopped and wait for your answer." icon={Workflow} />
      {waiting.isLoading && <Skeleton className="h-24 w-full" />}
      {waiting.isError && <QueryError what="What waits for you" onRetry={() => waiting.refetch()} />}
      {waiting.data?.length === 0 && <EmptyState icon={Check} title="Nothing is waiting for you" description="When a workflow needs your answer, you get a notice and find it here." />}
      {waiting.data?.map((run) => (
        <Card key={run.id}>
          <CardContent className="flex flex-wrap items-center gap-3 p-4">
            <div className="min-w-0 flex-1 basis-60">
              <p className="font-medium">{run.flow.emoji} {run.flow.name}</p>
              <p className="break-words text-sm text-muted-foreground">
                {run.subjectLabel ?? "No item"}, stopped at step {run.awaitingOrder ?? 1}, started {new Date(run.startedAt).toLocaleString()}. Nothing after this step happens until you decide.
              </p>
            </div>
            <Button className="min-h-[44px]" disabled={decide.isPending} onClick={() => approve(run.id)}><Check className="h-4 w-4" />Approve</Button>
            <Button variant="outline" className="min-h-[44px]" disabled={decide.isPending} onClick={() => decline(run.id)}><X className="h-4 w-4" />Decline</Button>
          </CardContent>
        </Card>
      ))}
      <PhoneAskHost />
    </div>
  );
}
