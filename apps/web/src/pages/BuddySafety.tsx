/**
 * WHAT: "Buddy Chat safety" (/app/chat/safety): reported messages, for reviewers, and on a second tab investigations. It opens while
 * Buddy Chat is off and for somebody who can't use the chat: what decides is GET /buddy/reports/waiting, and GET
 * /buddy/investigations/access for the tab (components/buddy/investigations/).
 *
 * EVERY OPENING OF A REPORT IS RECORDED, so a report is asked for only when somebody presses for it, never because of an address (use-opened-report.ts).
 * A reporter's name is held here only, and only after it was asked for with a reason.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, BadgeCheck, Check, CircleHelp, Forward, LifeBuoy, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import {
  BUDDY_REPORT_LIMITS,
  BUDDY_REPORT_REASON_LABELS,
  HR_COMMITTEE_MIN_MEMBERS,
  type BuddyDecisionInput,
  type BuddyReportCopy,
  type BuddyReportDecision,
  type BuddyReporterName,
  type BuddyReportHrKind,
  type BuddyReportItem,
  type BuddyReportProof,
  type BuddyReportView
} from "@timesheet/shared";
import { Choice } from "../components/buddy/Choice";
import { REPORTS_WAITING_KEY } from "../components/buddy/keys";
import { MessageFiles } from "../components/buddy/files/MessageFiles";
import { NewRequestSheet } from "../components/buddy/investigations/NewRequestSheet";
import { RequestList, SwitchedOff } from "../components/buddy/investigations/RequestList";
import { RequestView } from "../components/buddy/investigations/RequestView";
import { reportSource } from "../components/buddy/files/source";
import { MessageText } from "../components/buddy/MessageRow";
import { useOpenedReport, type OpenedReport } from "../components/buddy/use-opened-report";
import { useReportsWaiting } from "../components/buddy/use-reports-waiting";
import { Pill } from "../components/buddy/investigations/parts";
import { PageHeader } from "../components/PageHeader";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { Textarea } from "../components/ui/textarea";
import { codeOf, sayError, statusOf } from "../lib/buddy/errors";
import { dayLabel, firstName, timeOf } from "../lib/buddy/format";
import { OWN_SIGN_IN_ONLY, showsInvestigations, useInvestigationsAccess } from "../lib/buddy/investigations";
import { useBuddyStatus } from "../lib/buddy-shell";
import { useOffline } from "../lib/buddy/outage";
import { runInBackground } from "../lib/run-in-background";
import { cn } from "../lib/utils";
import { buddyApi } from "../services/buddy-api";
import { buddyChatApi as api } from "../services/buddy-chat-api";
import { useAuthStore } from "../store/auth";

const LIST_KEY = ["buddy", "reports", "list"] as const;

const DECISION_TEXT: Record<BuddyReportDecision, string> = { REMOVE: "Message removed", NOTHING_WRONG: "Nothing wrong", DEALT_WITH: "Looked at, dealt with elsewhere", PASS_TO_HR: "Passed to HR" };
const HR_TEXT: Record<BuddyReportHrKind, string> = { POSH: "Sexual harassment (POSH)", GRIEVANCE: "Grievance" };
const EVENT_TEXT = { OPENED: "Opened the report", NAME_ASKED: "Asked who reported it", DECIDED: "Decided" } as const;
/** In the list, and in an opened report. */
const KIND_TEXT: Record<BuddyReportItem["chatKind"], string> = { DIRECT: "Direct chat", GROUP: "Group", PRIVATE: "Private chat" };
const whereOf = (report: BuddyReportView) => ({ DIRECT: "A direct chat", GROUP: report.chatName ?? "A group", PRIVATE: "A private chat" })[report.chatKind];
const when = (iso: string) => `${dayLabel(iso)}, ${timeOf(iso)}`;

function Failed({ text, retry }: Readonly<{ text: string; retry: () => unknown }>) {
  return (
    <div role="alert" className="grid justify-items-start gap-2 text-sm">
      <p>{text}</p>
      <Button variant="outline" onClick={() => runInBackground(Promise.resolve(retry()))}>Try again</Button>
    </div>
  );
}
const Wait = () => <p role="status" className="text-sm text-muted-foreground">Loading…</p>;

/* ---------- The list ---------- */

function ReportList({ selected, onOpen }: Readonly<{ selected: string | null; onOpen: (id: string) => void }>) {
  const [state, setState] = useState<"OPEN" | "DECIDED">("OPEN");
  const [pages, setPages] = useState<{ of: string; reports: BuddyReportItem[]; cursor: string | null } | null>(null);
  const [trouble, setTrouble] = useState<{ of: string; text: string } | null>(null);
  /** The page on its way, by the list it follows and the place in it. */
  const [asking, setAsking] = useState<string | null>(null);
  const asked = useRef<string | null>(null);
  const query = useQuery({ queryKey: [...LIST_KEY, state], queryFn: () => api.reports(state), retry: false });
  // The further pages belong to the first page they follow. Loaded anew, or the other list: they no longer do.
  const of = `${state}:${query.dataUpdatedAt}`;
  const listed = useRef(of);
  useLayoutEffect(() => {
    listed.current = of;
  }, [of]);
  const older = pages?.of === of ? pages : null;
  const problem = trouble?.of === of ? trouble.text : null;
  const reports = [...(query.data?.reports ?? []), ...(older?.reports ?? [])];
  const cursor = older ? older.cursor : (query.data?.cursor ?? null);
  const place = `${of}:${cursor}`;
  const more = () => {
    if (asked.current === place) return;
    asked.current = place;
    setAsking(place);
    setTrouble(null);
    const done = (change: () => void) => {
      if (asked.current === place) {
        asked.current = null;
        setAsking(null);
      }
      if (listed.current === of) change();
    };
    const held = older?.reports ?? [];
    runInBackground(
      api.reports(state, cursor!).then(
        (page) => done(() => setPages({ of, reports: [...held, ...page.reports], cursor: page.cursor })),
        (error: unknown) => done(() => setTrouble({ of, text: sayError(error) }))
      )
    );
  };
  return (
    <div className="grid min-w-0 content-start gap-2">
      <div role="group" aria-label="Which reports" className="flex gap-1 rounded-lg bg-muted p-1">
        {(["OPEN", "DECIDED"] as const).map((value) => (
          <button key={value} type="button" aria-pressed={state === value} data-which={value} onClick={() => setState(value)} className="focus-ring min-h-[40px] flex-1 rounded-md text-sm font-semibold text-muted-foreground pointer-coarse:min-h-[44px] aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs">
            {value === "OPEN" ? "Waiting" : "Decided"}
          </button>
        ))}
      </div>
      {query.isPending && <Wait />}
      {query.isError && !query.data && <Failed text="The reports could not be loaded." retry={() => query.refetch()} />}
      {query.data && !reports.length && <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">{state === "OPEN" ? "No report is waiting." : "No report was decided yet."}</p>}
      <ul className="grid min-w-0 gap-2" aria-label={state === "OPEN" ? "Reports waiting" : "Decided reports"}>
        {reports.map((r) => (
          <li key={r.id}>
            <button type="button" data-report={r.id} aria-current={r.id === selected ? "true" : undefined} onClick={() => onOpen(r.id)} className={cn("focus-ring grid min-h-[56px] w-full min-w-0 gap-0.5 rounded-lg border border-border bg-card p-3 text-left hover:bg-muted", r.id === selected && "border-primary bg-primary/10 hover:bg-primary/10")}>
              <span className="font-semibold">{BUDDY_REPORT_REASON_LABELS[r.reason]}</span>
              <span className="text-xs text-muted-foreground">
                {KIND_TEXT[r.chatKind]} · {when(r.at)}
              </span>
              {r.decision && <span className="text-xs font-semibold">{DECISION_TEXT[r.decision]}</span>}
            </button>
          </li>
        ))}
      </ul>
      {problem && <p role="alert" className="text-sm text-destructive-ink">{problem}</p>}
      {cursor && <Button variant="ghost" disabled={asking === place} onClick={more}>{asking === place ? "Loading…" : "Show more reports"}</Button>}
    </div>
  );
}

/* ---------- One report ---------- */

/** Of a private message: whether the server could check the text. In full for the reported message, as one line for those before it. */
const UNPROVEN_TEXT = {
  NOT_PROVEN: "The reporter sent this text, and it can't be checked.",
  NO_TRACE: "The reporter sent this text. The server has no trace of such a message."
};
function Proof({ proof, name, reported }: Readonly<{ proof: BuddyReportProof; name: string; reported: boolean }>) {
  const proven = proof === "PROVEN";
  const Icon = proven ? BadgeCheck : CircleHelp;
  const says = proof === "PROVEN" ? `Proven: this is what ${name}'s device sent.` : UNPROVEN_TEXT[proof];
  return (
    <div data-proof={proof} className={cn("flex min-w-0 items-start gap-2", reported ? "mt-1 w-full rounded-lg px-3 py-2 text-sm" : "text-xs", reported && (proven ? "bg-success/10" : "bg-warning/15"))}>
      <Icon aria-hidden="true" className={cn("h-4 w-4 shrink-0", reported && "mt-0.5", proven ? "text-success-ink" : "text-warning-ink")} />
      <div className="min-w-0 wrap-anywhere">
        <p className={cn(reported && proven && "font-semibold")}>
          {!proven && <span className="font-semibold">Not proven. </span>}
          {says}
        </p>
        {reported && proven && <p>This holds for people who trust the server. A database administrator could forge it.</p>}
        {reported && proof === "NO_TRACE" && <p>It may never have been sent, or the server lost its entry when a backup was put back.</p>}
      </div>
    </div>
  );
}

/** What a copy says. A private text is shown as text, exactly as it was sent in, and never as HTML. */
function CopyText({ copy }: Readonly<{ copy: BuddyReportCopy }>) {
  if (copy.proof && typeof copy.text === "string") return <p dir="auto" translate="no" className="whitespace-pre-wrap" data-private-text>{copy.text}</p>;
  if (copy.html === null) return <p className="italic text-muted-foreground">This message can't be shown any more.</p>;
  return !copy.files || copy.html ? <MessageText html={copy.html} /> : null;
}

function Copy({ copy, author, reportId, reported = false }: Readonly<{ copy: BuddyReportCopy; author: string; reportId: string; reported?: boolean }>) {
  const source = useMemo(() => reportSource(reportId), [reportId]);
  const name = copy.from === "AUTHOR" ? author : `Person ${copy.from}`;
  const claimed = copy.proof !== undefined && copy.proof !== "PROVEN";
  return (
    <li className="grid min-w-0 justify-items-start gap-0.5" data-copy={copy.seq}>
      <p className="text-sm font-bold">
        {name} <span className="font-normal text-muted-foreground">{when(copy.sentAt)}{copy.editedAt ? " · Edited" : ""}{claimed ? " (time as given by the reporter)" : ""}</span>
      </p>
      <div className={cn("w-fit min-w-0 max-w-full wrap-anywhere rounded-2xl rounded-tl-sm border border-border bg-card px-3 py-2", reported && "border-destructive/50")}>
        {copy.files && <MessageFiles files={copy.files} source={source} by={name} at={copy.sentAt} />}
        <CopyText copy={copy} />
      </div>
      {reported && <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-semibold text-destructive-ink">Reported</span>}
      {copy.proof && <Proof proof={copy.proof} name={copy.from === "AUTHOR" ? firstName(author) : name} reported={reported} />}
    </li>
  );
}

function Reporter({ report }: Readonly<{ report: BuddyReportView }>) {
  const [asking, setAsking] = useState(false);
  const [why, setWhy] = useState("");
  const [answer, setAnswer] = useState<BuddyReporterName | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const two = report.chatKind !== "GROUP";
  // What was pressed is gone: on to the name, or back to "Ask for the name".
  const line = useRef<HTMLParagraphElement>(null);
  const ask = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    if (answer) line.current?.focus();
    else if (wasAsking.current && !asking) ask.current?.focus();
    wasAsking.current = asking;
  }, [answer, asking]);
  const by = answer ? (answer.reporter?.name ?? "A person whose data was erased") : "Hidden until you ask";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (why.trim().length < BUDDY_REPORT_LIMITS.whyMin) return setProblem("Say in a few words why you need the name.");
    setBusy(true);
    setProblem(null);
    runInBackground(
      api.reporter(report.id, why.trim()).then(
        (found) => {
          setAnswer(found);
          setBusy(false);
        },
        (error: unknown) => {
          setProblem(sayError(error));
          setBusy(false);
        }
      )
    );
  };
  return (
    <div className="grid min-w-0 gap-2 border-t border-border pt-3">
      <p ref={line} tabIndex={-1} role="group" aria-label={`Reported by: ${by}`} className="focus-ring rounded-sm text-sm">
        <span className="font-semibold">Reported by: </span>
        {by}
      </p>
      {two && !answer && <p className="text-sm text-muted-foreground">In a {report.chatKind === "PRIVATE" ? "private" : "direct"} chat the reporter is always the other person.</p>}
      {!answer && !asking && <Button ref={ask} variant="outline" className="min-h-[44px] justify-self-start" onClick={() => setAsking(true)}>Ask for the name</Button>}
      {!answer && asking && (
        <form className="grid min-w-0 gap-2" onSubmit={submit} noValidate>
          <label className="grid gap-1 text-sm font-semibold">
            Why do you need the name? This is recorded.
            <Textarea autoFocus className="min-h-[64px] font-normal" value={why} maxLength={BUDDY_REPORT_LIMITS.whyMax} onChange={(e) => setWhy(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-[44px]" disabled={busy}>Show the name</Button>
            <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => setAsking(false)}>Cancel</Button>
          </div>
        </form>
      )}
      {problem && <p role="alert" className="text-sm font-medium text-destructive-ink">{problem}</p>}
    </div>
  );
}

function Decide({ report, onDecided, reload }: Readonly<{ report: BuddyReportView; onDecided: (next: BuddyReportView) => void; reload: () => unknown }>) {
  const [note, setNote] = useState("");
  const [kind, setKind] = useState<BuddyReportHrKind | "">(report.hrKinds.length === 1 ? report.hrKinds[0] : "");
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const isPrivate = report.chatKind === "PRIVATE";
  const removeButton = useRef<HTMLButtonElement>(null);
  const written = note.trim();
  const decide = (body: BuddyDecisionInput) => {
    setBusy(true);
    setProblem(null);
    runInBackground(
      api.decide(report.id, body).then(onDecided, (error: unknown) => {
        setStale(codeOf(error) === "BUDDY_REPORT_DECIDED");
        setProblem(sayError(error, "The decision was not saved. Try again."));
        setBusy(false);
      })
    );
  };
  const needNote = () => setProblem("Write a short note.");
  const remove = () => (written ? setConfirming(true) : needNote());
  const hr = () => {
    if (!written) return needNote();
    if (!kind) return setProblem("Choose what it is about.");
    decide({ decision: "PASS_TO_HR", note: written, kind });
  };
  const elsewhere = () => (written ? decide({ decision: "DEALT_WITH", note: written }) : needNote());
  return (
    <>
      <div className="grid min-w-0 gap-2">
        <label className="grid gap-1 text-sm font-semibold">
          Note for the record
          <Textarea className="font-normal" value={note} maxLength={BUDDY_REPORT_LIMITS.decisionNoteMax} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className="text-xs text-muted-foreground">{isPrivate && "Private messages can't be removed from here. "}A note is needed for everything but "Nothing wrong".</p>
        {!isPrivate && (
          <Button ref={removeButton} variant="outline" className="min-h-[44px]" disabled={busy} onClick={remove}>
            <Trash2 aria-hidden="true" /> Remove the message
          </Button>
        )}
        <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => decide({ decision: "NOTHING_WRONG", ...(written ? { note: written } : {}) })}>
          <Check aria-hidden="true" /> Nothing wrong
        </Button>
        <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={elsewhere}>
          <Forward aria-hidden="true" /> Dealt with elsewhere
        </Button>
        {report.hrKinds.length === 0 && <p className="text-xs text-muted-foreground">HR takes no such cases here at the moment. A super admin can choose the committee for them, at least {HR_COMMITTEE_MIN_MEMBERS} people, in Workspace settings → People (HR) → Private reports.</p>}
        {report.hrKinds.length > 0 && (
          <>
            {report.hrKinds.length > 1 && (
              <Choice label="What is it about?" className="border-t border-border pt-2" placeholder="Choose" value={kind} options={report.hrKinds.map((k) => ({ value: k, label: HR_TEXT[k] }))} onChange={setKind} />
            )}
            <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={hr}>
              <LifeBuoy aria-hidden="true" /> Pass to HR as a case
            </Button>
          </>
        )}
        {problem && <p role="alert" className="text-sm font-medium text-destructive-ink">{problem}</p>}
        {stale && <Button variant="outline" onClick={() => runInBackground(Promise.resolve(reload()))}>Show what was decided</Button>}
      </div>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        {/* After "Remove for everybody" the focus goes to what was decided, not back to a button that is gone. */}
        <AlertDialogContent onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (!busy) removeButton.current?.focus();
        }}>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this message?</AlertDialogTitle>
            <AlertDialogDescription>
              The text disappears for everybody in the chat. The copy in this report stays as the record.
              {report.chatKind === "DIRECT" && <span className="mt-2 block font-semibold text-foreground">Only two people are in this chat, so the author can work out who reported it.</span>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => decide({ decision: "REMOVE", note: written })}>Remove for everybody</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function History({ events }: Readonly<{ events: BuddyReportView["events"] }>) {
  return (
    <Card className="min-w-0">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Record</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="grid max-h-64 min-w-0 gap-2 overflow-y-auto text-sm" tabIndex={0} aria-label="What was done with this report">
          {events.map((event, i) => (
            // The server's list is never reordered here.
            <li key={i} className="min-w-0">
              <p className="font-semibold">{EVENT_TEXT[event.what]}</p>
              <p className="text-xs text-muted-foreground">{event.by.name} · {when(event.at)}</p>
              {event.note && <p className="wrap-anywhere">{event.note}</p>}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

const NOW_TEXT = { THERE: "Still in the chat", EDITED: "Edited since the report", GONE: "Deleted since" } as const;

function Fact({ label, children }: Readonly<{ label: string; children: string }>) {
  return (
    <div className="flex min-w-0 flex-wrap justify-between gap-x-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere font-semibold">{children}</dd>
    </div>
  );
}

/** What to do with the report, and afterwards what was decided. One card, so that the change in it is read aloud. */
function Outcome({ report, onDecided, reload }: Readonly<{ report: BuddyReportView; onDecided: (next: BuddyReportView) => void; reload: () => unknown }>) {
  const heading = useRef<HTMLHeadingElement>(null);
  const before = useRef(report.decision);
  useEffect(() => {
    // The button that was pressed is gone.
    if (!before.current && report.decision) heading.current?.focus();
    before.current = report.decision;
  }, [report.decision]);
  return (
    <Card className="min-w-0">
      <CardHeader className="pb-2">
        <CardTitle ref={heading} tabIndex={-1} className="focus-ring rounded-sm text-base">{report.decision ? "What was decided" : "What happens next"}</CardTitle>
      </CardHeader>
      <CardContent>
        <div role="status" className="text-sm" data-decided>
          {report.decision && <p className="font-bold">Decided: {DECISION_TEXT[report.decision]}</p>}
          {report.decidedAt && <p className="text-muted-foreground">{when(report.decidedAt)}</p>}
        </div>
        {!report.decision && <Decide report={report} onDecided={onDecided} reload={reload} />}
      </CardContent>
    </Card>
  );
}

const Back = ({ onBack }: Readonly<{ onBack: () => void }>) => (
  <Button variant="ghost" className="min-h-[44px] justify-self-start lg:hidden" onClick={onBack}>
    <ArrowLeft aria-hidden="true" /> All reports
  </Button>
);

/** In place of the report: to be opened, on its way, or not to be had. */
function NoReport({ onBack, children }: Readonly<{ onBack: () => void; children: ReactNode }>) {
  return (
    <div className="grid min-w-0 content-start gap-3">
      <Back onBack={onBack} />
      {children}
    </div>
  );
}

function Report({ opened: { id, report, error }, onBack, reload, take }: Readonly<{ opened: OpenedReport; onBack: () => void; reload: (id: string) => void; take: (next: BuddyReportView) => void }>) {
  const queryClient = useQueryClient();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (report) title.current?.focus({ preventScroll: true });
    // Once for each report, not again after a decision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report?.id]);
  if (!report) {
    return (
      <NoReport onBack={onBack}>
        {error ? <Failed text={statusOf(error) === 404 ? "This report was not found." : sayError(error, "The report could not be loaded.")} retry={() => reload(id)} /> : <Wait />}
      </NoReport>
    );
  }
  const decided = (next: BuddyReportView) => {
    take(next);
    runInBackground(queryClient.invalidateQueries({ queryKey: LIST_KEY }));
    runInBackground(queryClient.invalidateQueries({ queryKey: REPORTS_WAITING_KEY }));
  };
  const author = report.author.name;
  return (
    <div className="grid min-w-0 content-start gap-3">
      <Back onBack={onBack} />
      <div className="grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <h2 ref={title} tabIndex={-1} className="focus-ring rounded-sm text-base font-bold">Report from {when(report.at)}</h2>
            <p className="text-xs text-muted-foreground">Every time a report is opened, this is recorded with the person and the time.</p>
          </CardHeader>
          <CardContent className="grid min-w-0 gap-3">
            <dl className="grid min-w-0 gap-1 text-sm">
              <Fact label="Reason">{BUDDY_REPORT_REASON_LABELS[report.reason]}</Fact>
              <Fact label="About a message by">{author}</Fact>
              <Fact label="Where">{whereOf(report)}</Fact>
              {report.now && <Fact label="The message now">{NOW_TEXT[report.now]}</Fact>}
            </dl>
            {report.note && (
              <p className="wrap-anywhere text-sm">
                <span className="font-semibold">Note from the reporter: </span>
                {report.note}
              </p>
            )}
            <Reporter key={report.id} report={report} />
            <div className="grid min-w-0 gap-2 border-t border-border pt-3">
              <h3 className="text-sm font-bold">{report.chatKind === "PRIVATE" ? "What the reporter sent in" : "The message and what came before"}</h3>
              <ul className="grid min-w-0 gap-3 rounded-lg border border-border bg-background p-3">
                {report.earlier.map((copy) => (
                  <Copy reportId={report.id} key={copy.seq} copy={copy} author={author} />
                ))}
                <Copy reportId={report.id} copy={report.message} author={author} reported />
              </ul>
              {report.asRemoved && (
                <>
                  <h3 className="text-sm font-bold">As it was when it was removed</h3>
                  <ul className="grid min-w-0 gap-3 rounded-lg border border-border bg-background p-3">
                    <Copy reportId={report.id} copy={report.asRemoved} author={author} />
                  </ul>
                </>
              )}
            </div>
          </CardContent>
        </Card>
        <div className="grid min-w-0 content-start gap-3">
          {Boolean(error) && <p role="alert" className="text-sm font-medium text-destructive-ink">{sayError(error, "The report could not be loaded.")}</p>}
          <Outcome key={report.id} report={report} onDecided={decided} reload={() => reload(id)} />
          <History events={report.events} />
        </div>
      </div>
    </div>
  );
}

/* ---------- The page ---------- */

/** For somebody who may not review: a super admin with an External account learns how many wait, and nothing else. */
function waitingText(count: number | null): string {
  if (count === null) return "Only reviewers can see reported messages.";
  const reports = count === 1 ? "1 report is" : `${count} reports are`;
  return `${reports} waiting. Only a reviewer with an Employee account can open them.`;
}

function Body() {
  const [search, setSearch] = useSearchParams();
  const selected = search.get("report");
  const waiting = useReportsWaiting(true);
  const { opened, open, reload, take } = useOpenedReport(selected, (id) => setSearch(search.has("tab") ? { tab: "reports", report: id } : { report: id }));
  const back = () => setSearch(search.has("tab") ? { tab: "reports" } : {});
  // Back in the list, the focus goes to the report it came from, or to the list it was in.
  const list = useRef<HTMLDivElement>(null);
  const last = useRef(selected);
  useEffect(() => {
    const from = last.current;
    last.current = selected;
    if (!from || selected || (document.activeElement && document.activeElement !== document.body)) return;
    const row = [...(list.current?.querySelectorAll<HTMLElement>("[data-report]") ?? [])].find((el) => el.dataset.report === from);
    (row ?? list.current?.querySelector<HTMLElement>('[data-which][aria-pressed="true"]'))?.focus();
  }, [selected]);
  if (waiting.isPending) return <Wait />;
  if (!waiting.data) return <Failed text="The page could not be loaded." retry={() => waiting.refetch()} />;
  const { mayReview, waiting: count, needsReviewer } = waiting.data;
  return (
    <>
      {needsReviewer && (
        <Alert variant="warning">
          <ShieldAlert />
          <AlertTitle>Add another reviewer in the settings</AlertTitle>
          <AlertDescription>
            <Link to="/app/settings?tab=buddy" className="focus-ring inline-flex min-h-[44px] items-center rounded-sm font-semibold underline">Open the Buddy Chat settings</Link>
          </AlertDescription>
        </Alert>
      )}
      {!mayReview && (
        <p className="rounded-lg border border-border bg-card p-4 text-sm">
          {waitingText(count)}
        </p>
      )}
      {mayReview && (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <div ref={list} className={cn("min-w-0", selected && "max-lg:hidden")}>
            <ReportList selected={selected} onOpen={open} />
          </div>
          {selected && opened && <Report key={opened.id} opened={opened} onBack={back} reload={reload} take={take} />}
          {selected && !opened && (
            <NoReport onBack={back}>
              <div className="grid justify-items-center gap-3 rounded-lg border border-dashed border-border p-6 text-center text-sm">
                <p>This report is not open. Opening it is recorded with your name and the time.</p>
                <Button className="min-h-[44px]" onClick={() => open(selected)}>Open this report</Button>
              </div>
            </NoReport>
          )}
          {!selected && (
            <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground max-lg:hidden">Choose a report to read it. Opening it is recorded.</p>
          )}
        </div>
      )}
    </>
  );
}

/** For super admins: the way to where a proposal of approvers waits, and whether one does. */
function ApproversLink() {
  const superAdmin = useAuthStore((s) => s.user?.role === "SUPER_ADMIN");
  // Under a key of its own: the settings screen keeps what it read for as long as somebody edits it.
  const proposal = useQuery({ queryKey: ["buddy", "approvers-waiting"], queryFn: buddyApi.settings, select: (view) => view.approversProposal?.people.length ?? 0, enabled: superAdmin, retry: false });
  if (!superAdmin) return null;
  const waiting = proposal.data ?? 0;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1" data-approvers-link>
      <Link to="/app/settings?tab=buddy&section=privacy" className="focus-ring inline-flex min-h-[44px] items-center rounded-sm text-sm font-semibold underline">
        Investigation approvers in the settings
      </Link>
      {waiting > 0 && <Pill tone="warning">{`${waiting} waiting for confirmation`}</Pill>}
    </div>
  );
}

/** The investigations tab, for whoever GET /buddy/investigations/access names. Nobody else learns that there is anything. */
function Investigations({ access }: Readonly<{ access: ReturnType<typeof useInvestigationsAccess> }>) {
  const status = useBuddyStatus();
  if (access.isPending) return <Wait />;
  if (!access.data) return <Failed text="The page could not be loaded." retry={() => access.refetch()} />;
  const { mayAsk, mayApprove, records } = access.data;
  if (!showsInvestigations(access.data)) {
    return (
      <>
        <ApproversLink />
        <p className="rounded-lg border border-border bg-card p-4 text-sm">There is no investigation request for you to see.</p>
      </>
    );
  }
  return (
    <>
      <ApproversLink />
      {records && !mayAsk && !mayApprove && status.data && !status.data.investigations && <SwitchedOff />}
      <RequestList />
    </>
  );
}

export function BuddySafetyPage() {
  const offline = useOffline();
  const [search, setSearch] = useSearchParams();
  const [asking, setAsking] = useState(false);
  const access = useInvestigationsAccess();
  const waiting = useReportsWaiting(true);
  const shows = showsInvestigations(access.data);
  const wanted = search.get("tab");
  // Somebody who is here only for investigations starts there.
  const notReviewer = waiting.data && !waiting.data.mayReview && !waiting.data.needsReviewer && waiting.data.waiting === null;
  const tab = wanted === "investigations" || (!wanted && !search.get("report") && shows && notReviewer) ? "investigations" : "reports";
  const request = tab === "investigations" ? search.get("request") : null;
  const notice = offline && (
    <p className="rounded-md bg-warning/15 px-3 py-2 text-sm font-medium" role="status">{tab === "reports" ? "You're offline. Reports need a connection." : "You're offline. Investigations need a connection."}</p>
  );
  if (request) {
    return (
      <div className="grid w-full min-w-0 max-w-4xl gap-4">
        {notice}
        <RequestView key={request} id={request} />
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-4">
      <PageHeader
        title="Buddy Chat safety"
        description={shows ? "Reported messages and investigations." : "Reported messages. A reviewer sees the reported message and a few before it, never the whole chat."}
        icon={ShieldAlert}
        actions={
          tab === "investigations" && access.data?.mayAsk ? (
            <div className="grid min-w-0 justify-items-start gap-1">
              <Button className="min-h-[44px]" disabled={offline} aria-describedby="inv-ask-sign-in" onClick={() => setAsking(true)}>
                <Plus aria-hidden="true" /> New request
              </Button>
              <p id="inv-ask-sign-in" className="max-w-xs text-xs text-muted-foreground">{OWN_SIGN_IN_ONLY}</p>
            </div>
          ) : undefined
        }
      />
      {notice}
      {shows || tab === "investigations" ? (
        <Tabs value={tab} onValueChange={(value) => setSearch({ tab: value })} className="grid min-w-0 gap-4">
          <TabsList className="h-auto justify-self-start">
            <TabsTrigger value="reports" className="min-h-[44px]">Reports</TabsTrigger>
            <TabsTrigger value="investigations" className="min-h-[44px]">Investigations</TabsTrigger>
          </TabsList>
          <TabsContent value="reports" className="mt-0 grid min-w-0 gap-4">
            <Body />
          </TabsContent>
          <TabsContent value="investigations" className="mt-0 grid min-w-0 gap-4">
            <Investigations access={access} />
          </TabsContent>
        </Tabs>
      ) : (
        <Body />
      )}
      {access.data?.mayAsk && <NewRequestSheet open={asking} onClose={() => setAsking(false)} />}
    </div>
  );
}
