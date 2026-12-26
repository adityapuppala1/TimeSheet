/** WHAT: /app/feedback/:requestId. Somebody who was asked writes about one person, after reading who will see it. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MessagesSquare, Send } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";
import { hrPerfPeerProblems, type HrPerfPeerContent, type HrPerfPeerRequestView } from "@timesheet/shared";
import { PerfCard, PerfProblem, SaveProblem, SaveStatus, useAction } from "../components/performance/HrPerfParts";
import { HrConfirmDialog, HrField, HrLoadError } from "../components/people/hr-org-ui";
import { HrPageHeader } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { problemMap } from "../lib/hr-perf";
import { longDay } from "../lib/hr-requisitions";
import { useAutosave } from "../lib/use-perf";
import { HR_PERF_KEY, hrPerfApi, refreshPerfQuietly } from "../services/hr-perf-api";

export function PerfFeedbackPage() {
  const { requestId = "" } = useParams();
  const [generation, setGeneration] = useState(0);
  const view = useQuery({ queryKey: [...HR_PERF_KEY, "request", requestId], queryFn: () => hrPerfApi.peerRequest(requestId), retry: false, gcTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false });
  const r = view.data;
  const reload = async () => {
    await view.refetch();
    setGeneration((g) => g + 1);
  };
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title={r ? `Feedback for ${r.person.name}` : "Feedback"} icon={MessagesSquare} description={r ? `${r.cycle} · Due ${longDay(r.dueOn)}` : undefined} />
      {view.isLoading && <Skeleton className="h-64 w-full" />}
      {view.isError && !r && <HrLoadError error={view.error} fallback="The request could not be loaded." onRetry={() => view.refetch()} />}
      {r && <Request key={`${r.id}:${r.status}:${generation}`} r={r} reload={reload} />}
    </div>
  );
}

function whoSees(r: HrPerfPeerRequestView): string {
  const person = r.rules.sharedWithPerson ? ` ${r.person.name} also reads it, with their published result.` : ` ${r.person.name} does not read it.`;
  if (!r.rules.anonymous) return `The manager and HR read what you write, with your name.${person}`;
  return `Your name is not shown. The manager knows who was asked. Answers are shown only after the due date and when at least ${r.rules.minimum} people answered.${person}`;
}

function Request({ r, reload }: Readonly<{ r: HrPerfPeerRequestView; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const draft = useAutosave<HrPerfPeerContent>({
    initial: r.content,
    version: r.version,
    save: (content, version) => hrPerfApi.savePeer(r.id, version, content),
    onSaved: (content, result) => qc.setQueryData<HrPerfPeerRequestView>([...HR_PERF_KEY, "request", r.id], (now) => now && { ...now, content, version: result.version })
  });
  // Once sending was refused, the messages follow what is typed.
  const [tried, setTried] = useState(false);
  const [declining, setDeclining] = useState(false);
  const action = useAction();
  const d = draft.value;
  const problems = tried ? problemMap(hrPerfPeerProblems(d)) : {};
  const found = { ...problems, ...action.fields };
  const done = (next: HrPerfPeerRequestView) => {
    qc.setQueryData([...HR_PERF_KEY, "request", r.id], next);
    refreshPerfQuietly(qc);
  };
  const submit = () => {
    const missing = problemMap(hrPerfPeerProblems(d));
    setTried(true);
    if (Object.keys(missing).length === 0) action.run(async () => hrPerfApi.submitPeer(r.id, await draft.flush()), done);
  };
  return (
    <div className="grid min-w-0 gap-4">
      <p className="rounded-lg border border-info/40 bg-info/10 px-3 py-2 text-sm">{whoSees(r)}</p>
      {r.status === "SUBMITTED" && <p className="text-sm">Sent. Thank you.</p>}
      {r.status === "DECLINED" && <p className="text-sm">You declined this request.</p>}
      {r.status === "CLOSED" && <p className="text-sm">It is too late to answer: the review is already done or the date has passed.</p>}
      <SaveProblem state={draft.state} problem={draft.problem} onReload={reload} onTryAgain={draft.flush} />
      <PerfProblem problem={action.problem} stale={action.stale} onReload={reload} />
      {(r.can.edit || r.status === "SUBMITTED") && (
        <PerfCard title="Your feedback">
          <HrField label="What does this person do well?" required={r.can.edit} error={found.strengths}>{(p) => <Textarea {...p} rows={5} maxLength={3000} readOnly={!r.can.edit} value={d.strengths} onChange={(e) => draft.change((now) => ({ ...now, strengths: e.target.value }))} />}</HrField>
          <HrField label="What could they do better?" required={r.can.edit} error={found.improvements}>{(p) => <Textarea {...p} rows={5} maxLength={3000} readOnly={!r.can.edit} value={d.improvements} onChange={(e) => draft.change((now) => ({ ...now, improvements: e.target.value }))} />}</HrField>
        </PerfCard>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {r.can.edit && <SaveStatus state={draft.state} />}
        {r.can.decline && <Button type="button" variant="outline" className="min-h-[44px]" disabled={action.busy} onClick={() => setDeclining(true)}>Decline</Button>}
        {r.can.edit && (
          <Button type="button" className="min-h-[44px]" disabled={action.busy} onClick={submit}>
            <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Send feedback
          </Button>
        )}
      </div>
      <HrConfirmDialog
        open={declining}
        title="Decline this request?"
        body="The manager is not given a reason. What you have written is not sent."
        action="Decline"
        onClose={() => setDeclining(false)}
        onConfirm={() => {
          setDeclining(false);
          action.run(async () => hrPerfApi.declinePeer(r.id, await draft.flush()), done);
        }}
      />
    </div>
  );
}
