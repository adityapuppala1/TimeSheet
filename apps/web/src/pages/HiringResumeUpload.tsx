/** WHAT: /app/hiring/candidates/upload/:batchId. Many résumés at once: send, wait, check, then add. Nobody is a candidate before the last step. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileStack, Files, Sparkles, Trash2, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { HR_RESUME_BATCH_MAX, type HrCandidateUpdateInput, type HrResumeBatchItem, type HrResumeBatchSaved, type HrResumeBatchView } from "@timesheet/shared";
import { HrHiringGate } from "../components/hiring/HrHiringGate";
import { HrResumeReadyRows, HrResumeRefusedRows, HrResumeRowSheet } from "../components/hiring/HrResumeRows";
import { HrConfirmDialog, HrField, HrLoadError, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { FileDropzone } from "../components/ui/file-dropzone";
import { Progress } from "../components/ui/progress";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { canAddRow, dismissSending, forgetSending, pickResumes, sendAgain, sendResumes, startsTicked, useResumeSending, type SendingState } from "../lib/hr-resume-uploader";
import { instantDay } from "../lib/hr-interviews";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { HR_HIRING_KEY, hrHiringApi, refreshRecruiting } from "../services/hr-hiring-api";
import { hrResumeBatchesApi, HR_RESUME_BATCHES_KEY } from "../services/hr-resume-batches-api";

const ACCEPT = {
  "application/pdf": [".pdf"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "application/zip": [".zip"]
};
const POLL_MS = 2000;
const CANDIDATES = "/app/hiring/candidates";
const isUnread = (item: HrResumeBatchItem) => item.state === "WAITING" || item.state === "STORED";
const files = (n: number) => (n === 1 ? "1 file" : `${n} files`);
const people = (n: number) => (n === 1 ? "1 candidate" : `${n} candidates`);

export function HiringResumeUploadPage() {
  const { batchId = "" } = useParams();
  return (
    <HrHiringGate need="jobs">
      <Upload key={batchId} batchId={batchId} />
    </HrHiringGate>
  );
}

function Upload({ batchId }: Readonly<{ batchId: string }>) {
  const sending = useResumeSending(batchId);
  const view = useQuery({
    queryKey: [...HR_RESUME_BATCHES_KEY, batchId],
    queryFn: () => hrResumeBatchesApi.get(batchId),
    retry: false,
    refetchInterval: (q) => (q.state.data?.working || sending.active.length > 0 ? POLL_MS : false)
  });
  const batch = view.data;
  const { refetch } = view;
  const waiting = sending.active.length;
  // Each file that got through is news, the last one above all: the regular look may stop with it.
  useEffect(() => {
    if (waiting === 0) runInBackground(refetch());
  }, [waiting, refetch]);
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Upload résumés" icon={FileStack} description={batch ? `For ${batch.job.title}` : undefined} crumbLabel="Upload résumés" />
      {view.isLoading && <Skeleton className="h-64 w-full" />}
      {view.isError && !batch && <Gone error={view.error} onRetry={() => view.refetch()} />}
      {batch && <Batch batch={batch} sending={sending} lost={view.isError} onRetry={() => view.refetch()} />}
    </div>
  );
}

function Gone({ error, onRetry }: Readonly<{ error: unknown; onRetry: () => Promise<unknown> }>) {
  return (
    <div className="grid justify-items-start gap-3">
      <div className="w-full"><HrLoadError error={error} fallback="The upload could not be loaded." onRetry={onRetry} /></div>
      <Button asChild variant="outline" className="min-h-[44px]"><Link to={CANDIDATES}>Go to candidates</Link></Button>
    </div>
  );
}

/** What was done with the rows, said after the answer: the toast is short and the rows left over say why. */
function savedMessage({ added, skipped, failed }: HrResumeBatchSaved): string {
  const parts = [`${people(added)} added`];
  if (skipped > 0) parts.push(`${skipped} had applied already`);
  if (failed.length > 0) parts.push(`${failed.length} need a check`);
  return parts.join(", ");
}

function useBatchWork(batch: HrResumeBatchView) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [problem, setProblem] = useState<string | null>(null);
  const [rowProblems, setRowProblems] = useState<Record<string, string>>({});
  const put = (next: HrResumeBatchView) => qc.setQueryData([...HR_RESUME_BATCHES_KEY, batch.id], next);
  const leave = () => {
    forgetSending(batch.id);
    void navigate(CANDIDATES);
    qc.removeQueries({ queryKey: [...HR_RESUME_BATCHES_KEY, batch.id] });
    refreshRecruiting(qc);
  };
  const failed = (fallback: string) => (err: unknown) => {
    setProblem(serverMessage(err, fallback));
    runInBackground(qc.invalidateQueries({ queryKey: [...HR_RESUME_BATCHES_KEY, batch.id] }));
  };
  const onMutate = () => setProblem(null);
  const save = useMutation({
    mutationFn: (d: { itemIds: string[]; sourceId: string | null }) => hrResumeBatchesApi.save(batch.id, d.itemIds, d.sourceId),
    onMutate,
    onSuccess: (result) => {
      toast.success(savedMessage(result));
      setRowProblems(Object.fromEntries(result.failed.map((f) => [f.itemId, f.message])));
      if (!result.batch.items.some((i) => i.state === "READY" || isUnread(i))) return leave();
      put(result.batch);
      refreshRecruiting(qc);
    },
    onError: failed("Could not add them. Try again.")
  });
  const remove = useMutation({ mutationFn: (itemId: string) => hrResumeBatchesApi.removeItem(batch.id, itemId), onMutate, onSuccess: put, onError: failed("Could not remove it. Try again.") });
  const discard = useMutation({
    mutationFn: () => hrResumeBatchesApi.discard(batch.id),
    onMutate,
    onSuccess: () => {
      toast.success("Upload removed");
      leave();
    },
    onError: failed("Could not remove the upload. Try again.")
  });
  const correct = useMutation({
    mutationFn: (d: { itemId: string; input: HrCandidateUpdateInput }) => hrResumeBatchesApi.correct(batch.id, d.itemId, d.input),
    onSuccess: (next, { itemId }) => {
      put(next);
      setRowProblems((now) => ({ ...now, [itemId]: "" }));
    }
  });
  return { problem, rowProblems, save, remove, discard, correct };
}

function Batch({ batch, sending, lost, onRetry }: Readonly<{ batch: HrResumeBatchView; sending: SendingState; lost: boolean; onRetry: () => Promise<unknown> }>) {
  const work = useBatchWork(batch);
  const [asking, setAsking] = useState(false);
  const refused = batch.items.filter((i) => i.state === "REFUSED");
  const ready = batch.items.filter((i) => i.state === "READY");
  const added = batch.items.filter((i) => i.state === "SAVED").length;
  const busy = work.save.isPending || work.remove.isPending || work.discard.isPending;
  const room = HR_RESUME_BATCH_MAX - batch.items.length - sending.active.length;
  return (
    <>
      <AddFiles batch={batch} room={room} />
      <Working batch={batch} sending={sending} />
      {lost && <HrLoadError error={null} fallback="The list may be out of date." onRetry={onRetry} />}
      {work.problem && <p role="alert" className="rounded-lg border border-destructive/30 px-3 py-2 text-sm text-destructive">{work.problem}</p>}
      {ready.length > 0 && <Review batch={batch} ready={ready} work={work} busy={busy} />}
      {ready.length === 0 && batch.items.length === 0 && sending.active.length === 0 && <HrEmptyState icon={Files} title="No files yet" description="Choose résumés or a zip above. You will see everyone here before they are added." />}
      {refused.length > 0 && (
        <section aria-labelledby="hr-refused" className={HR_CARD_CLASS}>
          <h2 id="hr-refused" className="text-sm font-semibold">{`Could not be used (${refused.length})`}</h2>
          <HrResumeRefusedRows items={refused} busy={busy} onRemove={(item) => work.remove.mutate(item.id)} />
        </section>
      )}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-xs text-muted-foreground">{`${added > 0 ? "People you added stay. " : ""}Files you do not add are deleted on ${instantDay(batch.expiresAt)}. Only you can see this upload.`}</p>
        <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => setAsking(true)}>
          <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Remove this upload
        </Button>
      </div>
      <HrConfirmDialog open={asking} title="Remove this upload?" body="The files you have not added are deleted. People you added stay candidates." action="Remove" onConfirm={() => work.discard.mutate()} onClose={() => setAsking(false)} />
    </>
  );
}

function AddFiles({ batch, room }: Readonly<{ batch: HrResumeBatchView; room: number }>) {
  const qc = useQueryClient();
  const [problems, setProblems] = useState<string[]>([]);
  const pick = (chosen: File[]) => {
    const picked = pickResumes(chosen, room);
    setProblems(picked.problems);
    if (picked.files.length === 0) return;
    sendResumes(batch.id, picked.files, picked.zip);
    // Starts the regular look at how far it is.
    runInBackground(qc.invalidateQueries({ queryKey: [...HR_RESUME_BATCHES_KEY, batch.id] }));
  };
  return (
    <section aria-labelledby="hr-add-files" className={HR_CARD_CLASS}>
      <h2 id="hr-add-files" className="text-sm font-semibold">Add files</h2>
      <FileDropzone files={[]} onChange={pick} accept={ACCEPT} maxFiles={HR_RESUME_BATCH_MAX} maxSizeMb={50} hint={`PDF or Word (.docx), up to 5 MB each, or one zip up to 50 MB. ${files(Math.max(0, room))} left.`} />
      <p className="flex min-w-0 items-start gap-2 text-xs text-muted-foreground">
        {batch.ai && <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />}
        {batch.ai ? "AI reads the details from each file. Please check them." : "Name, email and phone are looked up in each file. Please check them."}
      </p>
      {problems.length > 0 && (
        <ul role="alert" className="grid gap-1 text-sm text-destructive">
          {problems.map((p) => <li key={p} className="break-words">{p}</li>)}
        </ul>
      )}
    </section>
  );
}

/** Two steps, one bar: files sent from here, then files read there. */
function Working({ batch, sending }: Readonly<{ batch: HrResumeBatchView; sending: SendingState }>) {
  const unread = batch.items.filter(isUnread).length;
  const { active, failed, sent } = sending;
  const going = active.length > 0 || batch.working;
  const total = batch.items.length + active.length;
  const done = batch.items.length - unread;
  const line = active.length > 0 ? `Sending ${sent + 1} of ${sent + active.length}` : `Reading ${files(unread)}`;
  if (!going && failed.length === 0) return null;
  return (
    <section aria-labelledby="hr-working" className={HR_CARD_CLASS}>
      <h2 id="hr-working" className="text-sm font-semibold">Progress</h2>
      {going && (
        <>
          <p role="status" className="text-sm">{line}</p>
          <Progress aria-label="Files ready to check" value={total === 0 ? 0 : Math.round((done / total) * 100)} />
          <p className="text-xs text-muted-foreground">{active.length > 0 ? "You can use other pages meanwhile. Keep this tab open until everything is sent." : "You can leave this page. The list is kept."}</p>
        </>
      )}
      {failed.length > 0 && (
        <ul className="grid min-w-0 gap-1">
          {failed.map((f) => (
            <li key={f.key} className="flex min-w-0 flex-wrap items-center gap-2 border-t border-border pt-2 first:border-t-0 first:pt-0">
              <div className="min-w-0 flex-1 basis-48">
                <p className="break-all text-sm">{f.name}</p>
                <p role="alert" className="text-xs text-destructive">{f.problem}</p>
              </div>
              {!f.refused && <Button variant="outline" className="min-h-[44px]" aria-label={`Try again: ${f.name}`} onClick={() => sendAgain(f.key)}>Try again</Button>}
              <Button variant={f.refused ? "outline" : "ghost"} className="min-h-[44px]" aria-label={`Remove ${f.name}`} onClick={() => dismissSending(f.key)}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Review({ batch, ready, work, busy }: Readonly<{ batch: HrResumeBatchView; ready: HrResumeBatchItem[]; work: ReturnType<typeof useBatchWork>; busy: boolean }>) {
  const options = useQuery({ queryKey: [...HR_HIRING_KEY, "options"], queryFn: hrHiringApi.options, retry: false });
  /** Only what the person changed: rows still arriving start as they should. */
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [sourceId, setSourceId] = useState("");
  const [editing, setEditing] = useState<HrResumeBatchItem | null>(null);
  const ticked = new Set(ready.filter((i) => canAddRow(i) && (choices[i.id] ?? startsTicked(i))).map((i) => i.id));
  const tickAll = (on: boolean) => setChoices((now) => ({ ...now, ...Object.fromEntries(ready.map((i) => [i.id, on])) }));
  const saveRow = (input: HrCandidateUpdateInput) => editing && work.correct.mutate({ itemId: editing.id, input }, { onSuccess: () => setEditing(null) });
  return (
    <section aria-labelledby="hr-review" className={HR_CARD_CLASS}>
      <div className="grid gap-1">
        <h2 id="hr-review" className="text-sm font-semibold">Check before adding</h2>
        <p className="text-xs text-muted-foreground">Nobody here is a candidate yet. Correct what was misread, then add the people you chose.</p>
      </div>
      <HrResumeReadyRows
        items={ready}
        ticked={ticked}
        problems={work.rowProblems}
        busy={busy}
        onTick={(id, on) => setChoices((now) => ({ ...now, [id]: on }))}
        onTickAll={tickAll}
        onEdit={(item) => {
          work.correct.reset();
          setEditing(item);
        }}
        onRemove={(item) => work.remove.mutate(item.id)}
      />
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-3 border-t border-border pt-3">
        <div className="min-w-0 flex-1 basis-56 sm:max-w-xs">
          <HrField label="Where they came from">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
                <option value="">Imported</option>
                {(options.data?.sources ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            )}
          </HrField>
        </div>
        <Button className="min-h-[44px]" disabled={busy || ticked.size === 0} onClick={() => work.save.mutate({ itemIds: [...ticked], sourceId: sourceId || null })}>
          <UserPlus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          {work.save.isPending ? "Adding..." : `Add ${people(ticked.size)}`}
        </Button>
      </div>
      {batch.working && <p className="text-xs text-muted-foreground">More files are being read. They are added to this list when ready.</p>}
      {editing && (
        <HrResumeRowSheet
          key={editing.id}
          item={editing}
          saving={work.correct.isPending}
          problem={work.correct.isError ? serverMessage(work.correct.error, "Could not save. Try again.") : null}
          onSave={saveRow}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}
