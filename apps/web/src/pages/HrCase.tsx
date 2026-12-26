/** WHAT: one request, for the person it is about (/app/hr-help/cases/:id) and for the desk (/app/people/cases/:id). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LifeBuoy, Sparkles } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useParams } from "react-router";
import {
  HR_CASE_PRIORITY_LABELS,
  HR_CASE_RATINGS,
  HR_CASE_STATUS_LABELS_DESK,
  hrCasePriorities,
  hrCaseRatingSchema,
  hrCaseReplySchema,
  type HrCaseEventView,
  type HrCasePriority,
  type HrCaseView
} from "@timesheet/shared";
import { HrField, HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrPageHeader, revealProps } from "../components/people/ui";
import { FileField, PersonLine, SupportAiCard, SupportCard, SupportFiles, SupportProblem } from "../components/support/support-ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { CASE_TONES, caseStatusLabel, dateTime, errorCode, errorStatus, finishedLine, shortDate } from "../lib/hr-support";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { HR_HELP_KEY, hrHelpApi } from "../services/hr-help-api";

export function HrCasePage() {
  const { id = "" } = useParams();
  const item = useQuery({ queryKey: [...HR_HELP_KEY, "case", id], queryFn: () => hrHelpApi.case(id), retry: false });
  if (item.isLoading) return <Skeleton className="h-64 w-full" />;
  if (item.isError || !item.data) {
    if (errorStatus(item.error) === 404) return <p role="alert" className="text-sm">This request was not found.</p>;
    return <HrLoadError error={item.error} fallback="The request could not be loaded." onRetry={() => item.refetch()} />;
  }
  return <Case key={item.data.id} c={item.data} reload={() => item.refetch()} />;
}

/** Every write of a case goes through here: the answer replaces what is shown, and lists refresh. */
function useCaseWrite(c: HrCaseView) {
  const qc = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const run = useMutation({
    mutationFn: ({ write }: { write: () => Promise<HrCaseView>; done: string; after?: () => void }) => write(),
    onMutate: () => {
      setProblem(null);
      setConflict(false);
    },
    onSuccess: (next, { done, after }) => {
      qc.setQueryData([...HR_HELP_KEY, "case", c.id], next);
      runInBackground(qc.invalidateQueries({ queryKey: HR_HELP_KEY, predicate: (q) => q.queryKey[2] !== "case" }));
      toast.success(done);
      after?.();
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not save. Try again."));
      setConflict(errorCode(err) === "HR_CASE_CHANGED");
    }
  });
  return { run, problem, conflict };
}

function Case({ c, reload }: Readonly<{ c: HrCaseView; reload: () => Promise<unknown> }>) {
  const { run, problem, conflict } = useCaseWrite(c);
  const busy = run.isPending;
  const [draft, setDraft] = useState("");
  const load = (fileId: string) => hrHelpApi.file(c.id, fileId);
  const label = c.desk ? HR_CASE_STATUS_LABELS_DESK[c.status] : caseStatusLabel(c.status);
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title={c.subject}
        icon={LifeBuoy}
        crumbLabel={c.code}
        description={[c.code, c.category.name, c.priority === "HIGH" ? HR_CASE_PRIORITY_LABELS.HIGH : ""].filter(Boolean).join(" · ")}
        actions={<Badge variant={CASE_TONES[c.status]}>{label}</Badge>}
      />
      <SupportProblem message={problem} conflict={conflict} onReload={reload} />
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 content-start gap-4">
          <SupportCard title="The request">
            <p className="whitespace-pre-wrap break-words text-sm">{c.details}</p>
            <SupportFiles files={c.files} load={load} />
          </SupportCard>
          <SupportCard title="Messages" order={1}>
            {c.timeline.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet.</p>}
            <ol className="grid min-w-0 gap-3">
              {c.timeline.map((e, i) => <Event key={e.id} e={e} index={i} load={load} />)}
            </ol>
          </SupportCard>
          {(c.can.reply || c.can.note) && <Reply c={c} run={run.mutate} busy={busy} text={draft} setText={setDraft} />}
        </div>
        <div className="grid min-w-0 content-start gap-4">
          <SupportCard title="Details" order={2}>
            {c.person && <PersonLine person={c.person} sub="Whose request it is" />}
            {c.assignee && <PersonLine person={c.assignee} sub="Working on it" />}
            {c.raisedBy && <p className="text-xs text-muted-foreground">{`Raised for them by ${c.raisedBy.name}`}</p>}
            <p className="text-xs text-muted-foreground">{`Raised ${shortDate(c.createdAt)}`}</p>
            {finishedLine(c) && <p className="text-sm">{finishedLine(c)}</p>}
            {c.dueAt && !finishedLine(c) && <p className="text-sm">{c.overdue ? `Overdue since ${shortDate(c.dueAt)}` : `Reply by ${shortDate(c.dueAt)}`}</p>}
            {c.reopenUntil && <p className="text-xs text-muted-foreground">{`Can be reopened until ${shortDate(c.reopenUntil)}`}</p>}
          </SupportCard>
          {(c.can.assign || c.can.change) && <DeskForm key={c.version} c={c} run={run.mutate} busy={busy} />}
          {c.can.draftReply && <Draft c={c} onUse={setDraft} />}
          <Finish c={c} run={run.mutate} busy={busy} />
          {(c.can.rate || c.rating) && <Rating c={c} run={run.mutate} busy={busy} />}
        </div>
      </div>
    </div>
  );
}

type Run = (v: { write: () => Promise<HrCaseView>; done: string; after?: () => void }) => void;

const EVENT_WORDS: Record<HrCaseEventView["kind"], string> = {
  RAISED: "Raised",
  MESSAGE: "Message",
  NOTE: "Internal note",
  ASSIGNED: "Assigned",
  CATEGORY: "Category changed",
  PRIORITY: "Priority changed",
  WAITING: "Waiting for the employee",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
  REOPENED: "Reopened",
  ESCALATED: "Escalated"
};

function Event({ e, index, load }: Readonly<{ e: HrCaseEventView; index: number; load: (id: string) => Promise<Blob> }>) {
  const move = [e.from, e.to].filter(Boolean).join(" to ");
  return (
    <li {...revealProps(index, `grid min-w-0 gap-1 border-l-2 pl-3 ${e.kind === "NOTE" ? "border-warning" : "border-border"}`)}>
      <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
        <span className="min-w-0 break-words">{e.by?.name ?? "TimeSphere"}</span>
        <Badge variant={e.kind === "NOTE" ? "warning" : "muted"}>{EVENT_WORDS[e.kind]}</Badge>
        <span className="text-xs font-normal text-muted-foreground">{dateTime(e.at)}</span>
      </p>
      {move && <p className="break-words text-xs text-muted-foreground">{move}</p>}
      {e.text && <p className="whitespace-pre-wrap break-words text-sm">{e.text}</p>}
      <SupportFiles files={e.files} load={load} />
    </li>
  );
}

function Reply({ c, run, busy, text, setText }: Readonly<{ c: HrCaseView; run: Run; busy: boolean; text: string; setText: (t: string) => void }>) {
  const id = useId();
  const [internal, setInternal] = useState(false);
  const [wait, setWait] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string>();
  const note = internal || !c.can.reply;
  const send = () => {
    const parsed = hrCaseReplySchema.safeParse({ text, internal: note, waitForEmployee: wait && !note });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message);
    setError(undefined);
    run({
      write: () => hrHelpApi.reply(c.id, parsed.data, files),
      done: note ? "Note added" : "Sent",
      after: () => {
        setText("");
        setFiles([]);
        setWait(false);
      }
    });
  };
  return (
    <SupportCard title={c.desk ? "Reply" : "Add a message"} order={2}>
      <HrField label="Message" required error={error}>{(p) => <Textarea {...p} rows={4} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} />}</HrField>
      {c.can.note && c.can.reply && (
        <Tick id={`${id}-note`} checked={internal} onChange={setInternal}>Internal note: the employee never sees it</Tick>
      )}
      {c.can.wait && !note && (
        <Tick id={`${id}-wait`} checked={wait} onChange={setWait}>Ask the employee and stop the clock until they answer</Tick>
      )}
      <FileField files={files} onChange={setFiles} />
      <Button className="min-h-[44px] justify-self-start" disabled={busy} onClick={send}>{note ? "Add note" : "Send"}</Button>
    </SupportCard>
  );
}

function Tick({ id, checked, onChange, children }: Readonly<{ id: string; checked: boolean; onChange: (v: boolean) => void; children: ReactNode }>) {
  return (
    <div className="flex min-h-[44px] items-center gap-3">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor={id} className="min-w-0">{children}</Label>
    </div>
  );
}

/** Assignee, category and priority change only when Save is pressed. */
function DeskForm({ c, run, busy }: Readonly<{ c: HrCaseView; run: Run; busy: boolean }>) {
  const options = useQuery({ queryKey: [...HR_HELP_KEY, "options"], queryFn: hrHelpApi.options, enabled: c.can.change, retry: false });
  const [assigneeId, setAssigneeId] = useState(c.assignee?.id ?? "");
  const [categoryId, setCategoryId] = useState(c.category.id);
  const [priority, setPriority] = useState<HrCasePriority>(c.priority);
  const people = c.assignee && !c.assignees.some((p) => p.id === c.assignee!.id) ? [c.assignee, ...c.assignees] : c.assignees;
  const categories = options.data?.categories ?? [];
  const listed = categories.some((x) => x.id === c.category.id) ? categories : [c.category, ...categories];
  const patch = {
    ...(c.can.assign && assigneeId !== (c.assignee?.id ?? "") ? { assigneeId: assigneeId || null } : {}),
    ...(c.can.change && categoryId !== c.category.id ? { categoryId } : {}),
    ...(c.can.change && priority !== c.priority ? { priority } : {})
  };
  return (
    <SupportCard title="Handling" order={3}>
      {c.can.assign && (
        <HrField label="Assigned to">
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
              <option value="">Nobody (queue)</option>
              {people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          )}
        </HrField>
      )}
      {c.can.change && (
        <>
          <HrField label="Category">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                {listed.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            )}
          </HrField>
          <HrField label="Priority">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={priority} onChange={(e) => setPriority(e.target.value as HrCasePriority)}>
                {hrCasePriorities.map((x) => <option key={x} value={x}>{HR_CASE_PRIORITY_LABELS[x]}</option>)}
              </select>
            )}
          </HrField>
        </>
      )}
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={busy || Object.keys(patch).length === 0} onClick={() => run({ write: () => hrHelpApi.update(c.id, { version: c.version, ...patch }), done: "Saved" })}>Save changes</Button>
    </SupportCard>
  );
}

function Draft({ c, onUse }: Readonly<{ c: HrCaseView; onUse: (text: string) => void }>) {
  const draft = useMutation({ mutationFn: () => hrHelpApi.draftReply(c.id), gcTime: 0 });
  return (
    <SupportAiCard title="Reply help" order={4} source="You edit and send it. Notes and files never reach AI.">
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={draft.isPending} onClick={() => draft.mutate()}>
        <Sparkles className="mr-1.5 h-4 w-4" aria-hidden="true" />
        {draft.isPending ? "Drafting..." : "Draft a reply"}
      </Button>
      {draft.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(draft.error, "Could not draft a reply. Try again.")}</p>}
      {draft.data && (
        <div className="grid min-w-0 gap-2">
          <p className="whitespace-pre-wrap break-words text-sm">{draft.data.text}</p>
          {draft.data.citations.map((x) => <p key={`${x.versionId}-${x.section}`} className="break-words text-xs text-muted-foreground">{`${x.policyTitle} v${x.version}, section ${x.section}`}</p>)}
          <Button className="min-h-[44px] justify-self-start" onClick={() => onUse(draft.data.text)}>Put it in the reply</Button>
        </div>
      )}
    </SupportAiCard>
  );
}

function Finish({ c, run, busy }: Readonly<{ c: HrCaseView; run: Run; busy: boolean }>) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  if (!c.can.resolve && !c.can.close && !c.can.reopen) return null;
  const withText = (write: (t: string) => Promise<HrCaseView>, done: string, missing: string) => {
    if (!text.trim()) return setError(missing);
    setError(undefined);
    run({ write: () => write(text.trim()), done, after: () => setText("") });
  };
  return (
    <SupportCard title="Finish" order={4}>
      {(c.can.resolve || c.can.reopen) && (
        <HrField label={c.can.reopen ? "What is still open?" : "What was done?"} required={c.can.reopen} error={error}>
          {(p) => <Textarea {...p} rows={3} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} />}
        </HrField>
      )}
      <div className="flex min-w-0 flex-wrap gap-2">
        {c.can.resolve && <Button className="min-h-[44px]" disabled={busy} onClick={() => withText((t) => hrHelpApi.resolve(c.id, c.version, t), "Resolved", "Say what was done, so the employee can check it.")}>Resolve</Button>}
        {c.can.reopen && <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => withText((t) => hrHelpApi.reopen(c.id, c.version, t), "Reopened", "Say what is still open.")}>Reopen</Button>}
        {c.can.close && <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => run({ write: () => hrHelpApi.close(c.id, c.version), done: "Closed" })}>Close request</Button>}
      </div>
    </SupportCard>
  );
}

function Rating({ c, run, busy }: Readonly<{ c: HrCaseView; run: Run; busy: boolean }>) {
  const [rating, setRating] = useState(c.rating?.rating ?? 0);
  const [comment, setComment] = useState(c.rating?.comment ?? "");
  const [error, setError] = useState<string>();
  const name = useId();
  if (!c.can.rate) return <SupportCard title="Rating" order={5}><p className="text-sm">{`${c.rating?.rating} of 5`}{c.rating?.comment ? `: ${c.rating.comment}` : ""}</p></SupportCard>;
  const save = () => {
    const parsed = hrCaseRatingSchema.safeParse({ rating, comment });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message);
    setError(undefined);
    run({ write: () => hrHelpApi.rate(c.id, parsed.data), done: "Thank you" });
  };
  return (
    <SupportCard title="How did it go?" order={5}>
      <fieldset className="grid gap-1">
        <legend className="mb-1 text-sm font-medium">Rate from 1 to 5</legend>
        <div className="flex flex-wrap gap-1">
          {HR_CASE_RATINGS.map((n) => (
            <label key={n} className={`relative grid h-11 w-11 cursor-pointer place-items-center rounded-md border text-sm font-medium focus-within:ring-2 focus-within:ring-ring ${rating === n ? "border-primary bg-primary/10" : "border-border"}`}>
              <input type="radio" name={name} className="sr-only" checked={rating === n} onChange={() => setRating(n)} />
              {n}
            </label>
          ))}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </fieldset>
      <HrField label="Comment">{(p) => <Textarea {...p} rows={2} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} />}</HrField>
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={busy} onClick={save}>Save rating</Button>
    </SupportCard>
  );
}
