/**
 * WHAT: private reports, /app/hr-help/private (mine, the committee's list, who is on it) and /private/new (the form).
 * On purpose: a plain page heading, no toasts, nothing in browser storage, nothing kept in the cache (PRIVATE_QUERY).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LifeBuoy, Lock } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  HR_COMMITTEE_ROLE_LABELS,
  HR_POSH_DATE_LABELS,
  HR_PRIVATE_CASE_KIND_LABELS,
  HR_PRIVATE_CASE_STATUS_LABELS,
  HR_PRIVATE_LIMITS,
  HR_PRIVATE_PROMISE,
  hrPrivateRaiseSchema,
  type HrPrivateCaseKind,
  type HrPrivateCaseRow,
  type HrPrivateHome
} from "@timesheet/shared";
import { HrConfirmDialog, HrField, HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { HrPrivatePeople, type PrivatePerson } from "../components/support/HrPrivatePeople";
import { FileField, PersonLine, SupportCard } from "../components/support/support-ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { useUnsavedGuard } from "../hooks/use-unsaved-guard";
import { PRIVATE_TONES, shortDate } from "../lib/hr-support";
import { fieldErrors } from "../lib/hr-organisation";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { HR_PRIVATE_KEY, PRIVATE_QUERY, hrPrivateApi } from "../services/hr-private-api";

const useHome = () => useQuery<HrPrivateHome>({ queryKey: [...HR_PRIVATE_KEY, "home"], queryFn: hrPrivateApi.home, ...PRIVATE_QUERY });

export function HrPrivateHomePage() {
  const home = useHome();
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title="HR help"
        icon={LifeBuoy}
        description="Private reports and the committee that reads them."
        actions={<Button asChild className="min-h-[44px]"><Link to="/app/hr-help/private/new">Report a concern privately</Link></Button>}
      />
      {home.isLoading && <Skeleton className="h-64 w-full" />}
      {home.isError && <HrLoadError error={home.error} fallback="This page could not be loaded." onRetry={() => home.refetch()} />}
      {home.data && <Home h={home.data} />}
    </div>
  );
}

function Home({ h }: Readonly<{ h: HrPrivateHome }>) {
  return (
    <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 content-start gap-4">
        {h.locked && (
          <div role="status" className="flex min-w-0 gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-sm">
            <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
            <p className="min-w-0">Private pages are locked on this account, because somebody else reset its sign-in. A committee member can unlock them after speaking with you. You can still send a new report.</p>
          </div>
        )}
        {h.mine && (
          <SupportCard title="Reports you sent">
            {h.mine.length === 0 ? <p className="text-sm text-muted-foreground">You have not sent one.</p> : <Rows rows={h.mine} />}
          </SupportCard>
        )}
        {h.desk && (
          <SupportCard title="Reports you can read as a committee member" order={1}>
            {h.desk.length === 0 ? <HrEmptyState title="Nothing to read" description="Reports sent to you appear here." /> : <Rows rows={h.desk} />}
          </SupportCard>
        )}
        {h.desk && <Unlock />}
      </div>
      <div className="grid min-w-0 content-start gap-4">
        <SupportCard title="Your committee" order={2}>
          {h.members.length === 0 && <p className="text-sm text-muted-foreground">No committee has been named yet.</p>}
          <ul className="grid gap-3">
            {h.members.map((m) => (
              <li key={m.id}>
                <PersonLine person={m.person} name={m.name} sub={`${HR_COMMITTEE_ROLE_LABELS[m.role]}. ${m.kinds.map((k) => HR_PRIVATE_CASE_KIND_LABELS[k]).join(", ")}`} />
              </li>
            ))}
          </ul>
        </SupportCard>
        {h.outsideHelp && (
          <SupportCard title="Help outside the company" order={3}>
            <p className="whitespace-pre-wrap break-words text-sm">{h.outsideHelp}</p>
          </SupportCard>
        )}
      </div>
    </div>
  );
}

function Rows({ rows }: Readonly<{ rows: HrPrivateCaseRow[] }>) {
  return (
    <ul className="grid min-w-0 grid-cols-1 gap-2">
      {rows.map((r, i) => (
        <li key={r.id} {...revealProps(i, "min-w-0")}>
          <Link to={`/app/hr-help/private/${encodeURIComponent(r.id)}`} className="focus-ring grid min-h-[44px] min-w-0 gap-1 rounded-lg border border-border p-3 transition-colors hover:border-primary/35 sm:flex sm:items-center sm:justify-between">
            <span className="min-w-0">
              <span className="block break-words text-sm font-semibold tabular-nums">
                {r.code}
                {r.unread && <Badge className="ml-2">New</Badge>}
              </span>
              <span className="block break-words text-xs text-muted-foreground">{`${HR_PRIVATE_CASE_KIND_LABELS[r.kind]}. Sent ${shortDate(r.createdAt)}`}</span>
              {r.nextDate && <span className="block break-words text-xs">{`${HR_POSH_DATE_LABELS[r.nextDate.key]}: ${shortDate(r.nextDate.on)}${r.nextDate.overdue ? " (overdue)" : ""}`}</span>}
            </span>
            <Badge variant={PRIVATE_TONES[r.status]} className="justify-self-start">{HR_PRIVATE_CASE_STATUS_LABELS[r.status]}</Badge>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Unlock() {
  const qc = useQueryClient();
  const [person, setPerson] = useState<PrivatePerson[]>([]);
  const unlock = useMutation({
    mutationFn: (id: string) => hrPrivateApi.unlock(id),
    gcTime: 0,
    onSuccess: () => {
      setPerson([]);
      runInBackground(qc.invalidateQueries({ queryKey: [...HR_PRIVATE_KEY, "home"] }));
    }
  });
  return (
    <SupportCard title="Unlock somebody's private pages" order={4}>
      <p className="text-sm text-muted-foreground">Do this only after speaking to them and hearing that they are back in control of their sign-in.</p>
      <HrPrivatePeople label="Person" max={1} value={person} onChange={(p) => { unlock.reset(); setPerson(p); }} />
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={person.length === 0 || unlock.isPending} onClick={() => unlock.mutate(person[0].id)}>I have spoken to them, unlock</Button>
      {unlock.isSuccess && <p role="status" className="text-sm">Unlocked.</p>}
      {unlock.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(unlock.error, "Could not unlock. Try again.")}</p>}
    </SupportCard>
  );
}

export function HrPrivateNewPage() {
  const home = useHome();
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="HR help" icon={LifeBuoy} description="Read who can see it before you write." />
      {home.isLoading && <Skeleton className="h-64 w-full" />}
      {home.isError && <HrLoadError error={home.error} fallback="This page could not be loaded." onRetry={() => home.refetch()} />}
      {home.data && <Form h={home.data} />}
    </div>
  );
}

function Form({ h }: Readonly<{ h: HrPrivateHome }>) {
  const navigate = useNavigate();
  const ids = useId();
  const [kind, setKind] = useState<HrPrivateCaseKind | "">(h.open.length === 1 ? h.open[0] : "");
  const [about, setAbout] = useState<PrivatePerson[]>([]);
  const [aboutText, setAboutText] = useState("");
  const [happenedOn, setHappenedOn] = useState("");
  const [details, setDetails] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [understood, setUnderstood] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<{ text: string; outside: string } | null>(null);
  const dirtyRef = useRef(false);
  const dirty = Boolean(details || aboutText || happenedOn || about.length || files.length);
  dirtyRef.current = dirty;
  const blocker = useUnsavedGuard(dirtyRef, dirty);

  const send = useMutation({
    mutationFn: (data: Parameters<typeof hrPrivateApi.send>[0]) => hrPrivateApi.send(data, files),
    gcTime: 0,
    onSuccess: async (made) => {
      dirtyRef.current = false;
      await navigate(`/app/hr-help/private/${encodeURIComponent(made.id)}`, { replace: true });
    },
    onError: (err: unknown) => setProblem({ text: serverMessage(err, "Could not send. Nothing was saved. Try again."), outside: (err as { response?: { data?: { outsideHelp?: string } } })?.response?.data?.outsideHelp ?? "" })
  });
  const submit = () => {
    setProblem(null);
    const parsed = hrPrivateRaiseSchema.safeParse({ kind: kind || undefined, aboutIds: about.map((p) => p.id), aboutText, happenedOn, details, understood });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error.issues));
    setErrors({});
    send.mutate(parsed.data);
  };

  const readers = h.members.filter((m) => m.person && (kind === "" || m.kinds.includes(kind)));
  return (
    <div className="grid min-w-0 gap-4">
      <SupportCard title="Who will read this">
        <ul className="grid list-disc gap-2 pl-5 text-sm">
          {HR_PRIVATE_PROMISE.map((line) => <li key={line}>{line}</li>)}
        </ul>
        <p className="text-sm">{HR_PRIVATE_LIMITS}</p>
        {readers.length > 0 && (
          <ul className="flex min-w-0 flex-wrap gap-4" aria-label="Committee members">
            {readers.map((m) => (
              <li key={m.id} className="min-w-0">
                <PersonLine person={m.person} name={m.name} sub={HR_COMMITTEE_ROLE_LABELS[m.role]} />
              </li>
            ))}
          </ul>
        )}
        {h.outsideHelp && <p className="whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 p-3 text-sm">{`Help outside the company: ${h.outsideHelp}`}</p>}
      </SupportCard>
      {h.open.length === 0 ? (
        <SupportCard title="Private reports are not open yet" order={1}>
          <p className="whitespace-pre-wrap break-words text-sm">{h.outsideHelp || "There is no committee to read a report yet. Speak to someone you trust, or ask your HR team who to turn to."}</p>
        </SupportCard>
      ) : (
        <form
          noValidate
          autoComplete="off"
          {...revealProps(1, "grid min-w-0 gap-4 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4")}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <h2 className="text-sm font-semibold">Your report</h2>
          <HrField label="What is it about?" required error={errors.kind}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={kind} onChange={(e) => setKind(e.target.value as HrPrivateCaseKind | "")}>
                <option value="">Choose one</option>
                {h.open.map((k) => <option key={k} value={k}>{HR_PRIVATE_CASE_KIND_LABELS[k]}</option>)}
              </select>
            )}
          </HrField>
          <HrPrivatePeople label="People in the company it is about" value={about} onChange={setAbout} error={errors.aboutIds} />
          <HrField label="Anyone else, or a description" help="A name typed here shuts nobody out. Choose a committee member from the list above." error={errors.aboutText}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={300} spellCheck={false} value={aboutText} onChange={(e) => setAboutText(e.target.value)} />}</HrField>
          <HrField label="When did it happen?" error={errors.happenedOn} help="A date or a few words.">{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} spellCheck={false} value={happenedOn} onChange={(e) => setHappenedOn(e.target.value)} />}</HrField>
          <HrField label="What happened?" required error={errors.details}>{(p) => <Textarea {...p} rows={10} maxLength={10_000} spellCheck={false} value={details} onChange={(e) => setDetails(e.target.value)} />}</HrField>
          <FileField files={files} onChange={setFiles} />
          <div className="grid gap-1">
            <div className="flex min-h-[44px] items-center gap-3">
              <Checkbox id={`${ids}-ok`} checked={understood} onCheckedChange={(v) => setUnderstood(v === true)} />
              <Label htmlFor={`${ids}-ok`} className="min-w-0">I have read who can see this.</Label>
            </div>
            {errors.understood && <p role="alert" className="text-sm text-destructive">{errors.understood}</p>}
          </div>
          {problem && (
            <div className="grid gap-2 rounded-md border border-destructive/30 p-3">
              <p role="alert" className="break-words text-sm text-destructive">{problem.text}</p>
              {problem.outside && <p className="whitespace-pre-wrap break-words text-sm">{problem.outside}</p>}
            </div>
          )}
          <div className="flex min-w-0 flex-wrap gap-2">
            <Button type="submit" className="min-h-[44px]" disabled={send.isPending}>{send.isPending ? "Sending..." : "Send report"}</Button>
            <Button asChild type="button" variant="outline" className="min-h-[44px]">
              <Link to="/app/hr-help">Cancel</Link>
            </Button>
          </div>
        </form>
      )}
      <HrConfirmDialog open={blocker.state === "blocked"} title="Leave without sending?" body="What you wrote is not kept anywhere." action="Leave" onConfirm={() => blocker.proceed?.()} onClose={() => blocker.reset?.()} />
    </div>
  );
}
