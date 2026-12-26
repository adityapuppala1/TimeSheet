/**
 * WHAT: one private report, /app/hr-help/private/:id, for the person who sent it and for its committee readers. The
 * server decides which of the two this is and what they may do. No toasts, a plain heading, nothing kept in the cache.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LifeBuoy } from "lucide-react";
import { useId, useState } from "react";
import { Link, useParams } from "react-router";
import {
  HR_COMMITTEE_ROLE_LABELS,
  HR_POSH_DATES_NOTE,
  HR_POSH_DATE_LABELS,
  HR_PRIVATE_CASE_KIND_LABELS,
  HR_PRIVATE_CASE_STATUS_LABELS,
  HR_PRIVATE_OUTCOME_LABELS,
  hrPrivateCloseSchema,
  hrPrivateOutcomes,
  hrPrivateReplySchema,
  type HrPrivateCaseView,
  type HrPrivateEventKind,
  type HrPrivateOutcome
} from "@timesheet/shared";
import { HrField, HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrPageHeader, revealProps } from "../components/people/ui";
import { HrPrivatePeople, type PrivatePerson } from "../components/support/HrPrivatePeople";
import { FileField, PersonLine, SupportCard, SupportFiles, SupportProblem } from "../components/support/support-ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { PRIVATE_TONES, dateTime, errorCode, errorStatus, shortDate } from "../lib/hr-support";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { HR_PRIVATE_KEY, PRIVATE_QUERY, hrPrivateApi } from "../services/hr-private-api";

export function HrPrivateReportPage() {
  const { id = "" } = useParams();
  const report = useQuery({ queryKey: [...HR_PRIVATE_KEY, "report", id], queryFn: () => hrPrivateApi.get(id), ...PRIVATE_QUERY });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="HR help" icon={LifeBuoy} description="A private page." actions={<Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/hr-help/private">Back</Link></Button>} />
      {report.isLoading && <Skeleton className="h-64 w-full" />}
      {report.isError && errorStatus(report.error) === 404 && <p role="alert" className="text-sm">This page was not found.</p>}
      {report.isError && errorStatus(report.error) !== 404 && <HrLoadError error={report.error} fallback="This page could not be loaded." onRetry={() => report.refetch()} />}
      {/* Access can end while the page is open: what was read before is taken off the screen. */}
      {report.data && ![403, 404].includes(errorStatus(report.error) ?? 0) && <Report key={report.data.id} r={report.data} reload={() => report.refetch()} />}
    </div>
  );
}

type Run = (write: () => Promise<HrPrivateCaseView>, after?: () => void, refused?: (message: string) => void) => void;

function Report({ r, reload }: Readonly<{ r: HrPrivateCaseView; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const [conflict, setConflict] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const write = useMutation({
    mutationFn: ({ call }: { call: () => Promise<HrPrivateCaseView>; after?: () => void; refused?: (message: string) => void }) => call(),
    gcTime: 0,
    onMutate: () => {
      setProblem(null);
      setConflict(false);
      setDone(false);
    },
    onSuccess: (next, { after }) => {
      // Only replaces what is on screen: an answer that arrives after the page was left is not stored.
      qc.setQueryData<HrPrivateCaseView>([...HR_PRIVATE_KEY, "report", r.id], (old) => (old ? next : undefined));
      setDone(true);
      after?.();
    },
    onError: (err: unknown, { refused }) => {
      const message = serverMessage(err, "Could not save. Try again.");
      const changed = errorCode(err) === "HR_PRIVATE_CHANGED";
      const gone = [403, 404].includes(errorStatus(err) ?? 0);
      // A refusal of what was entered is said beside that field; the rest at the top.
      if (refused && !changed && !gone) refused(message);
      else setProblem(message);
      setConflict(changed);
      if (gone) runInBackground(reload());
    }
  });
  const run: Run = (call, after, refused) => write.mutate({ call, after, refused });
  const busy = write.isPending;
  const load = (fileId: string) => hrPrivateApi.file(r.id, fileId);
  return (
    <div className="grid min-w-0 gap-4">
      <SupportCard>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="min-w-0 break-words text-base font-semibold tabular-nums">{r.code}</h2>
          <Badge variant={PRIVATE_TONES[r.status]}>{HR_PRIVATE_CASE_STATUS_LABELS[r.status]}</Badge>
        </div>
        <p className="text-sm text-muted-foreground">{[`${HR_PRIVATE_CASE_KIND_LABELS[r.kind]}. Sent ${shortDate(r.createdAt)}`, r.raisedBy && !r.mine ? `by ${r.raisedBy.name}` : ""].filter(Boolean).join(" ")}</p>
        {r.closedAt && <p className="text-sm text-muted-foreground">{[`Closed ${shortDate(r.closedAt)}`, r.outcome ? HR_PRIVATE_OUTCOME_LABELS[r.outcome] : "", r.keepUntil ? `Erased on ${shortDate(r.keepUntil)}` : ""].filter(Boolean).join(". ")}</p>}
      </SupportCard>
      <SupportProblem message={problem} conflict={conflict} onReload={reload} />
      <p role="status" className="text-sm text-muted-foreground">{done ? "Saved." : ""}</p>
      {r.can.resend && (
        <SupportCard title="Nobody can read this now">
          <p className="text-sm">The committee members it was sent to have left. You can send it to the present committee.</p>
          <Button className="min-h-[44px] justify-self-start" disabled={busy} onClick={() => run(() => hrPrivateApi.resend(r.id, r.version))}>Send to the present committee</Button>
        </SupportCard>
      )}
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 content-start gap-4">
          <SupportCard title="What was reported" order={1}>
            {r.happenedOn && <p className="break-words text-xs text-muted-foreground">{`When: ${r.happenedOn}`}</p>}
            <p className="whitespace-pre-wrap break-words text-sm">{r.details}</p>
            <SupportFiles files={r.files} load={load} />
          </SupportCard>
          <Messages r={r} load={load} />
          {r.can.reply && <Reply r={r} run={run} busy={busy} />}
        </div>
        <div className="grid min-w-0 content-start gap-4">
          <SupportCard title="Who can read it" order={2}>
            {r.readers.length === 0 && <p className="text-sm text-muted-foreground">No committee member.</p>}
            <ul className="grid gap-2">
              {r.readers.map((p) => <li key={p.id}><PersonLine person={p} /></li>)}
            </ul>
            <p className="text-xs text-muted-foreground">{r.mine ? "And you." : "And the person who sent it."}</p>
          </SupportCard>
          {r.can.start && <Button className="min-h-[44px]" disabled={busy} onClick={() => run(() => hrPrivateApi.start(r.id, r.version))}>Start looking at it</Button>}
          {r.about && <About key={`about-${r.version}`} r={r} run={run} busy={busy} />}
          {r.dates && <Dates key={`dates-${r.version}`} r={r} run={run} busy={busy} />}
          {r.can.letIn && r.mayLetIn.length > 0 && <LetIn r={r} run={run} busy={busy} />}
          {r.can.close && <Close r={r} run={run} busy={busy} />}
          {r.can.reopen && <Reopen r={r} run={run} busy={busy} />}
          {r.accessLog && (
            <SupportCard title="Who opened it" order={5}>
              <ul className="grid gap-1 text-xs text-muted-foreground">
                {r.accessLog.map((e, i) => <li key={`${e.at}-${i}`} className="break-words">{`${e.by?.name ?? "Someone"} ${e.what === "FILE_OPENED" ? "opened a file" : "opened it"}, ${dateTime(e.at)}`}</li>)}
              </ul>
            </SupportCard>
          )}
        </div>
      </div>
    </div>
  );
}

const EVENT_WORDS: Record<HrPrivateEventKind, string> = {
  RAISED: "Sent",
  MESSAGE: "Message",
  NOTE: "Committee note",
  STARTED: "Started",
  ABOUT_CHANGED: "People it is about changed",
  PROGRESS: "Dates updated",
  LET_IN: "Member let in",
  CLOSED: "Closed",
  REOPENED: "Reopened"
};

function Messages({ r, load }: Readonly<{ r: HrPrivateCaseView; load: (id: string) => Promise<Blob> }>) {
  return (
    <SupportCard title="Messages" order={2}>
      <ol className="grid min-w-0 gap-3">
        {r.timeline.map((e, i) => (
          <li key={e.id} {...revealProps(i, `grid min-w-0 gap-1 border-l-2 pl-3 ${e.kind === "NOTE" ? "border-warning" : "border-border"}`)}>
            <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
              {e.by && <span className="min-w-0 break-words">{e.by.name}</span>}
              <Badge variant={e.kind === "NOTE" ? "warning" : "muted"}>{EVENT_WORDS[e.kind]}</Badge>
              <span className="text-xs font-normal text-muted-foreground">{dateTime(e.at)}</span>
            </p>
            {e.text && <p className="whitespace-pre-wrap break-words text-sm">{e.text}</p>}
            <SupportFiles files={e.files} load={load} />
          </li>
        ))}
      </ol>
    </SupportCard>
  );
}

function Reply({ r, run, busy }: Readonly<{ r: HrPrivateCaseView; run: Run; busy: boolean }>) {
  const id = useId();
  const [text, setText] = useState("");
  const [internal, setInternal] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string>();
  const send = () => {
    const parsed = hrPrivateReplySchema.safeParse({ text, internal });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message);
    setError(undefined);
    run(() => hrPrivateApi.reply(r.id, parsed.data, files), () => {
      setText("");
      setFiles([]);
    });
  };
  return (
    <SupportCard title="Write a message" order={3}>
      <HrField label="Message" required error={error}>{(p) => <Textarea {...p} rows={5} maxLength={10_000} spellCheck={false} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />}</HrField>
      {r.can.note && (
        <div className="flex min-h-[44px] items-center gap-3">
          <Checkbox id={id} checked={internal} onCheckedChange={(v) => setInternal(v === true)} />
          <Label htmlFor={id} className="min-w-0">Committee note: the person who sent the report never sees it</Label>
        </div>
      )}
      <FileField files={files} onChange={setFiles} />
      <Button className="min-h-[44px] justify-self-start" disabled={busy} onClick={send}>{internal ? "Add note" : "Send"}</Button>
    </SupportCard>
  );
}

function About({ r, run, busy }: Readonly<{ r: HrPrivateCaseView; run: Run; busy: boolean }>) {
  const [people, setPeople] = useState<PrivatePerson[]>(() => (r.about?.people ?? []).map((p) => ({ id: p.id, name: p.name, fixed: p.givenBySender })));
  const [text, setText] = useState(r.about?.text ?? "");
  const names = r.about?.people.map((p) => p.name).join(", ");
  const [error, setError] = useState<string>();
  const save = () => {
    setError(undefined);
    run(() => hrPrivateApi.about(r.id, { version: r.version, aboutIds: people.map((p) => p.id), aboutText: text.trim() }), undefined, setError);
  };
  return (
    <SupportCard title="Who it is about" order={3}>
      {!r.can.about && <p className="break-words text-sm">{[names, r.about?.text].filter(Boolean).join(". ") || "Not said."}</p>}
      {r.can.about && (
        <>
          <HrPrivatePeople label="People in the company" value={people} onChange={setPeople} error={error} />
          <HrField label="Anyone else, or a description">{(p) => <Input {...p} className="min-h-[44px]" maxLength={300} spellCheck={false} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />}</HrField>
          <p className="text-xs text-muted-foreground">A member named here can never read this again. Names the sender gave stay.</p>
          <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={busy} onClick={save}>Save</Button>
        </>
      )}
    </SupportCard>
  );
}

function Dates({ r, run, busy }: Readonly<{ r: HrPrivateCaseView; run: Run; busy: boolean }>) {
  const ids = useId();
  const dates = r.dates!;
  const [ended, setEnded] = useState(dates.inquiryEndedOn ?? "");
  const [finished, setFinished] = useState(() => dates.items.filter((i) => i.done).map((i) => i.key));
  const mark = (key: (typeof finished)[number], on: boolean) => setFinished((all) => (on ? [...all, key] : all.filter((k) => k !== key)));
  return (
    <SupportCard title="Dates" order={4}>
      <ul className="grid gap-2">
        {dates.items.map((item) => (
          <li key={item.key} className="flex min-h-[44px] min-w-0 items-center gap-3">
            <Checkbox id={`${ids}-${item.key}`} disabled={!r.can.progress} checked={finished.includes(item.key)} onCheckedChange={(v) => mark(item.key, v === true)} />
            <Label htmlFor={`${ids}-${item.key}`} className="min-w-0 break-words">
              {HR_POSH_DATE_LABELS[item.key]}
              <span className="block text-xs font-normal text-muted-foreground">{item.on ? shortDate(item.on) : "No date yet"}{item.overdue ? " (overdue)" : ""}</span>
            </Label>
          </li>
        ))}
      </ul>
      {r.can.progress && (
        <>
          <HrField label="Inquiry ended on">{(p) => <Input {...p} type="date" className="min-h-[44px]" value={ended} onChange={(e) => setEnded(e.target.value)} />}</HrField>
          <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={busy} onClick={() => run(() => hrPrivateApi.progress(r.id, { version: r.version, inquiryEndedOn: ended || null, done: finished }))}>Save dates</Button>
        </>
      )}
      <p className="text-xs text-muted-foreground">{HR_POSH_DATES_NOTE}</p>
    </SupportCard>
  );
}

function LetIn({ r, run, busy }: Readonly<{ r: HrPrivateCaseView; run: Run; busy: boolean }>) {
  const [memberId, setMemberId] = useState("");
  return (
    <SupportCard title="Let in another member" order={4}>
      <HrField label="Member" help="The person who sent it and the other readers are told.">
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={memberId} onChange={(e) => setMemberId(e.target.value)}>
            <option value="">Choose a member</option>
            {r.mayLetIn.map((m) => <option key={m.id} value={m.id}>{`${m.name}, ${HR_COMMITTEE_ROLE_LABELS[m.role]}`}</option>)}
          </select>
        )}
      </HrField>
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={busy || !memberId} onClick={() => run(() => hrPrivateApi.letIn(r.id, r.version, memberId), () => setMemberId(""))}>Let them in</Button>
    </SupportCard>
  );
}

function Close({ r, run, busy }: Readonly<{ r: HrPrivateCaseView; run: Run; busy: boolean }>) {
  const [outcome, setOutcome] = useState<HrPrivateOutcome | "">("");
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<{ outcome?: string; message?: string }>({});
  const close = () => {
    const parsed = hrPrivateCloseSchema.safeParse({ version: r.version, outcome: outcome || undefined, message });
    if (!parsed.success) return setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path[0], i.message])));
    setErrors({});
    run(() => hrPrivateApi.close(r.id, parsed.data));
  };
  return (
    <SupportCard title="Close" order={5}>
      <HrField label="Outcome" required error={errors.outcome} help="The person who sent it does not see this word.">
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={outcome} onChange={(e) => setOutcome(e.target.value as HrPrivateOutcome | "")}>
            <option value="">Choose one</option>
            {hrPrivateOutcomes.map((o) => <option key={o} value={o}>{HR_PRIVATE_OUTCOME_LABELS[o]}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Closing message" required error={errors.message}>{(p) => <Textarea {...p} rows={4} maxLength={10_000} spellCheck={false} autoComplete="off" value={message} onChange={(e) => setMessage(e.target.value)} />}</HrField>
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={busy} onClick={close}>Close report</Button>
    </SupportCard>
  );
}

function Reopen({ r, run, busy }: Readonly<{ r: HrPrivateCaseView; run: Run; busy: boolean }>) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const reopen = () => {
    if (!text.trim()) return setError("Say why it needs to be opened again.");
    setError(undefined);
    run(() => hrPrivateApi.reopen(r.id, r.version, text.trim()), () => setText(""));
  };
  return (
    <SupportCard title="Open it again" order={5}>
      <HrField label="Why?" required error={error}>{(p) => <Textarea {...p} rows={3} maxLength={10_000} spellCheck={false} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />}</HrField>
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={busy} onClick={reopen}>Reopen</Button>
    </SupportCard>
  );
}
