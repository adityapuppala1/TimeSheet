/**
 * WHAT: one request: the reason, what it covers, the approvals, the log, and what this person may do with it. Never a message.
 * Which button is there follows the server's answer (mayDecide, mayStop, mayClose, mine and open), never the role.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Ban, Check, Clock, Hourglass, Info, Lock, MessageSquare, ShieldAlert, Square, Users, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Link } from "react-router";
import { BUDDY_INVESTIGATION_LIMITS, BUDDY_INVESTIGATION_RESULT_TEXT, type BuddyInvestigationApprovalView, type BuddyInvestigationDecisionInput, type BuddyInvestigationLogEntry, type BuddyInvestigationView } from "@timesheet/shared";
import { codeOf, sayError, statusOf } from "../../../lib/buddy/errors";
import { chatTitle, coveredText, INVESTIGATIONS_KEY, logText, OWN_SIGN_IN_ONLY, pausedText, readPath, shortDay, stateOf, UNKEPT, waitsText, whenText } from "../../../lib/buddy/investigations";
import { runInBackground } from "../../../lib/run-in-background";
import { buddyInvestigationsApi as api } from "../../../services/buddy-investigations-api";
import { useAuthStore } from "../../../store/auth";
import { Alert, AlertDescription } from "../../ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { Textarea } from "../../ui/textarea";
import { toast } from "../../ui/toaster";
import { useCloseGuard } from "../../salary/use-close-guard";
import { Face, Loading, Pill, Section, Trouble } from "./parts";

const L = BUDDY_INVESTIGATION_LIMITS;
type Take = (next: BuddyInvestigationView) => void;

/** Nothing can be sent once more as it is: it was decided, closed or changed meanwhile, or this person may not. */
const refusedFor = (error: unknown) => [403, 404, 409].includes(statusOf(error) ?? 0);

/** One request on its way at a time: a second press before the answer does nothing. */
function useOnce(take: Take, reload: () => unknown) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ text: string; changed: boolean } | null>(null);
  const sending = useRef(false);
  /** `done` closes the dialog. `stays`: not when it only didn't get through, so that what was typed can be sent again. */
  const run = (work: () => Promise<BuddyInvestigationView>, fallback: string, done: () => void, stays = false) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    runInBackground(
      work().then(
        (next) => {
          sending.current = false;
          setBusy(false);
          done();
          take(next);
        },
        (error: unknown) => {
          sending.current = false;
          setBusy(false);
          if (!stays || refusedFor(error)) done();
          const changed = codeOf(error) === "BUDDY_INVESTIGATION_CHANGED";
          setProblem({ text: sayError(error, fallback), changed });
          // Closed or decided meanwhile: what is on the screen is old. A changed request is loaded when the person asks for it.
          if (!changed && refusedFor(error)) reload();
        }
      )
    );
  };
  return { busy, problem, run, clear: () => setProblem(null) };
}

/** The same chats, dates and days of access, said again before a decision. */
function Scope({ view }: Readonly<{ view: BuddyInvestigationView }>) {
  return (
    <span className="grid gap-2 text-left text-foreground" data-scope>
      <span className="block">
        <span className="font-semibold">{view.chats.length === 1 ? "1 chat" : `${view.chats.length} chats`}:</span>
        {view.chats.map((c) => (
          <span key={c.position} className="block pl-3 wrap-anywhere">
            {c.kind === "GROUP" ? `The group "${c.name}", which ${chatPeople(c)} is or was in` : `The direct chat of ${chatPeople(c)}`}
          </span>
        ))}
      </span>
      <span className="block">
        Only messages of <b>{coveredText(view)}</b>.
      </span>
      <span className="block">
        Access starts with the second approval and ends <b>{view.days === 1 ? "1 day" : `${view.days} days`}</b> later.
      </span>
      <span className="block">
        Only <b>{view.askedBy.name}</b> can read. Every view is logged.
      </span>
    </span>
  );
}
const chatPeople = (c: BuddyInvestigationView["chats"][number]) => (c.people.length ? c.people.map((p) => p.name).join(" and ") : "a person whose data was erased");

function Decide({ view, take, reload, heading }: Readonly<{ view: BuddyInvestigationView; take: Take; reload: () => unknown; heading: RefObject<HTMLHeadingElement | null> }>) {
  const [asking, setAsking] = useState<"APPROVED" | "REFUSED" | null>(null);
  /** Each decision has its own. Kept until it was sent or thrown away, also when the server refused it. */
  const [notes, setNotes] = useState({ APPROVED: "", REFUSED: "" });
  const note = asking ? notes[asking] : "";
  const setNote = (text: string) => asking && setNotes((all) => ({ ...all, [asking]: text }));
  const [noteMissing, setNoteMissing] = useState(false);
  const { busy, problem, run, clear } = useOnce(take, reload);
  // An approver who can't decide gets the server's sentence where the two buttons would be.
  const canPress = view.mayDecide && !view.cantDecide;
  const couldPress = useRef(canPress);
  // The buttons went away with a new reading of the request, and took the focus with them.
  useEffect(() => {
    if (couldPress.current && !canPress && (!document.activeElement || document.activeElement === document.body)) heading.current?.focus();
    couldPress.current = canPress;
  }, [canPress, heading]);
  // What the person was shown when the dialog opened, and no other.
  const seen = useRef(view.scopeHash);
  const ask = (decision: "APPROVED" | "REFUSED") => {
    seen.current = view.scopeHash;
    setNoteMissing(false);
    clear();
    setAsking(decision);
  };
  const guard = useCloseGuard(note, () => {
    setNote("");
    setAsking(null);
  });
  const send = () => {
    const written = note.trim();
    if (asking === "REFUSED" && !written) return setNoteMissing(true);
    const body: BuddyInvestigationDecisionInput = asking === "REFUSED" ? { decision: "REFUSED", scopeHash: seen.current, note: written } : { decision: "APPROVED", scopeHash: seen.current, ...(written ? { note: written } : {}) };
    run(() => api.decide(view.id, body), "The decision was not saved. Try again.", () => setAsking(null), true);
  };
  return (
    <>
      {problem && asking === null && problem.text !== view.cantDecide && (
        <Trouble
          text={problem.text}
          again="Open it again"
          retry={
            problem.changed
              ? () => {
                  clear();
                  reload();
                }
              : undefined
          }
        />
      )}
      {(view.mayDecide || view.youAsApprover || view.cantDecide) && (
        <Section title="Your decision">
          {view.cantDecide ? (
            <div data-cant-decide>
              <Note icon={Info} variant="info">{view.cantDecide}</Note>
            </div>
          ) : (
            <>
              <p>Read the reason and what it covers. Approving does not let you read the chats.</p>
              <p className="text-xs text-muted-foreground">One refusal closes the request.</p>
            </>
          )}
          {view.youAsApprover && (
            <p data-you-as-approver>
              You have been an approver since {shortDay(view.youAsApprover.approverSince)}
              {view.youAsApprover.chosenBy ? `, chosen by ${view.youAsApprover.chosenBy.name}` : ""}.
            </p>
          )}
          {canPress && (
            <>
              <p className="font-medium">{OWN_SIGN_IN_ONLY}</p>
              <div className="flex flex-wrap gap-2">
                <Button className="min-h-[44px]" disabled={busy || Boolean(problem?.changed)} onClick={() => ask("APPROVED")}>
                  <Check aria-hidden="true" /> Approve
                </Button>
                <Button variant="outline" className="min-h-[44px] text-destructive-ink" disabled={busy || Boolean(problem?.changed)} onClick={() => ask("REFUSED")}>
                  <X aria-hidden="true" /> Refuse
                </Button>
              </div>
            </>
          )}
        </Section>
      )}
      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && !busy && guard.close()}>
        <AlertDialogContent
          className="max-h-[90dvh] overflow-y-auto"
          onCloseAutoFocus={(e) => {
            // After a decision the buttons are gone.
            if (!canPress) {
              e.preventDefault();
              heading.current?.focus();
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{asking === "REFUSED" ? "Refuse this request?" : "Approve this request?"}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>
                <Scope view={view} />
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="grid gap-1 text-sm font-semibold">
            {asking === "REFUSED" ? "Reason for refusing" : "Note (optional)"}
            <Textarea className="font-normal" value={note} maxLength={L.noteMax} aria-invalid={noteMissing || undefined} onChange={(e) => (setNote(e.target.value), setNoteMissing(false))} />
          </label>
          {noteMissing && <p role="alert" className="text-sm font-medium text-destructive-ink">Say why you refuse.</p>}
          {asking === "REFUSED" && <p className="text-sm">One refusal closes the request. {view.askedBy.name} sees your reason and can ask again.</p>}
          {problem && <Trouble text={problem.text} />}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                send();
              }}
            >
              {asking === "REFUSED" ? "Refuse request" : "Approve"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {guard.dialog}
    </>
  );
}

function Stop({ view, take, reload, heading }: Readonly<{ view: BuddyInvestigationView; take: Take; reload: () => unknown; heading: RefObject<HTMLHeadingElement | null> }>) {
  const [asking, setAsking] = useState(false);
  const { busy, problem, run } = useOnce(take, reload);
  const running = view.state === "APPROVED";
  // Closed for the asker already, so there is nothing left for them to stop. Others still can, and a damaged request keeps the button: stopping it lets go of the chats.
  const offered = view.mayStop && !view.closedBecause;
  return (
    <>
      {problem && <Trouble text={problem.text} />}
      {offered && (
        <Button variant="outline" className="min-h-[44px] justify-self-start text-destructive-ink" disabled={busy} onClick={() => setAsking(true)}>
          <Square aria-hidden="true" /> Stop now
        </Button>
      )}
      <AlertDialog open={asking} onOpenChange={(open) => !open && !busy && setAsking(false)}>
        <AlertDialogContent
          onCloseAutoFocus={(e) => {
            if (!offered) {
              e.preventDefault();
              heading.current?.focus();
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{running ? "Stop access now?" : "Stop this request?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {running ? "Nobody can open these chats after this." : "It can't be approved after this."} It can't be undone. To read the chats, ask again and get two new approvals.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{running ? "Keep it open" : "Keep it"}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                run(() => api.stop(view.id), "It was not stopped. Try again.", () => setAsking(false));
              }}
            >
              Stop now
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Closing({ view, take, reload }: Readonly<{ view: BuddyInvestigationView; take: Take; reload: () => unknown }>) {
  const [text, setText] = useState("");
  const [asking, setAsking] = useState(false);
  const [missing, setMissing] = useState(false);
  const { busy, problem, run } = useOnce(take, reload);
  const written = text.trim();
  const note = view.log.find((e) => e.what === "CLOSED");
  if (view.closing) {
    return (
      <Section title="Closing note">
        <p className="whitespace-pre-wrap wrap-anywhere">{view.closing}</p>
        {note && <p className="text-xs text-muted-foreground">{note.by.name}, {whenText(note.at)}</p>}
      </Section>
    );
  }
  if (!view.mayClose) return null;
  return (
    <Section title="Closing note">
      <label className="grid gap-1 font-semibold">
        What was found and what happens next
        <Textarea className="font-normal" value={text} maxLength={L.closingMax} aria-describedby="closing-hint" aria-invalid={missing || undefined} onChange={(e) => (setText(e.target.value), setMissing(false))} />
      </label>
      <p id="closing-hint" className="text-xs text-muted-foreground">Up to 2,000 characters. You can save it once. It can't be changed.</p>
      {missing && <p role="alert" className="font-medium text-destructive-ink">Write what was found and what happens next.</p>}
      {problem && <Trouble text={problem.text} />}
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={busy} onClick={() => (written ? setAsking(true) : setMissing(true))}>
        Save closing note
      </Button>
      <AlertDialog open={asking} onOpenChange={(open) => !open && !busy && setAsking(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save this note for good?</AlertDialogTitle>
            <AlertDialogDescription>It can't be changed afterwards.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                run(() => api.close(view.id, { text: written }), "The note was not saved. Try again.", () => setAsking(false));
              }}
            >
              Save note
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  );
}

const Note = ({ icon: Icon, variant, children }: Readonly<{ icon: typeof Lock; variant: "info" | "warning" | "destructive"; children: ReactNode }>) => (
  <Alert variant={variant}>
    <Icon />
    <AlertDescription>{children}</AlertDescription>
  </Alert>
);

function waitingLine(view: BuddyInvestigationView): ReactNode {
  if (view.approvals >= L.approvals) return <Note icon={Hourglass} variant="info"><b>Another approval is needed.</b> Nothing can be opened yet.</Note>;
  if (view.mayDecide && !view.cantDecide) return null;
  return <Note icon={Hourglass} variant="info"><b>{view.approvals === 1 ? "Waiting for one more approval." : "Waiting for two approvals."}</b> Nothing can be opened yet.</Note>;
}

/** Open, or over. A damaged request says so on its own, not that its time is up. */
function approvedLine(view: BuddyInvestigationView, damaged: boolean): ReactNode {
  const ends = view.accessEndsAt && whenText(view.accessEndsAt);
  // Not over: this person waits, and the line above says until when.
  if (view.waitsUntil) return null;
  if (view.paused) return <Note icon={Clock} variant="warning"><b>Paused.</b> {pausedText(view.paused)} The time goes on: access ends {ends}.</Note>;
  if (view.open) return <Note icon={Clock} variant="warning"><b>Access ends {ends}.</b> Every page and file {view.mine ? "you open" : `${view.askedBy.name} opens`} is logged.</Note>;
  if (damaged) return null;
  // Neither over nor stopped: the server says why nothing opens any more.
  if (view.closedBecause) return <Note icon={Lock} variant="warning"><b>Access is closed.</b> {view.closedBecause} A new request needs two new approvals.</Note>;
  const over = ends && Date.parse(view.accessEndsAt!) <= Date.now() ? `Access ended on ${ends}.` : "Access has ended.";
  return <Note icon={Lock} variant="info">{over} The chats can't be opened again. A new request needs two new approvals.</Note>;
}

function standingLine(view: BuddyInvestigationView, damaged: boolean): ReactNode {
  if (view.state === "WAITING") return waitingLine(view);
  if (view.state === "APPROVED") return approvedLine(view, damaged);
  const by = view.endedBy ? ` by ${view.endedBy.name}` : "";
  if (view.state === "REFUSED") return <Note icon={Ban} variant="info">Refused{by}. Nothing was opened.</Note>;
  if (view.state === "STOPPED") return <Note icon={Ban} variant="info">Stopped{by}{view.endedAt ? ` on ${whenText(view.endedAt)}` : ""}. The chats can't be opened again.</Note>;
  return <Note icon={Lock} variant="info">The request lapsed. It was not decided in time.</Note>;
}

const isDamaged = (view: BuddyInvestigationView) => view.logDamaged || view.log.some((e) => e.what === "SCOPE_WRONG");

/** Where it stands, in one sentence. */
function Standing({ view }: Readonly<{ view: BuddyInvestigationView }>) {
  const damaged = isDamaged(view);
  const line = standingLine(view, damaged);
  return (
    <>
      {damaged && (
        <Alert variant="destructive" role="alert">
          <ShieldAlert />
          <AlertDescription>
            <b>This request no longer matches what was approved.</b> Nothing can be opened.
            {view.log.some((e) => e.what === "SCOPE_WRONG") && " The super admins have been told."}
            {view.logMissing.length > 0 && ` Missing from the log: entry ${view.logMissing.join(", ")}.`}
          </AlertDescription>
        </Alert>
      )}
      {view.waitsUntil && (
        <Note icon={Clock} variant="warning">
          {waitsText(view.waitsUntil)}
        </Note>
      )}
      {line}
    </>
  );
}

/** The days that were asked for, and what became of them. */
function accessText(view: BuddyInvestigationView): string {
  if (!view.accessEndsAt) return `${view.days}, from the second approval`;
  if (view.state === "STOPPED" && view.endedAt) return `${view.days}, ended early on ${shortDay(view.endedAt)}`;
  const end = shortDay(view.accessEndsAt);
  if (view.open || view.waitsUntil || view.paused) return `${view.days}, until ${end}`;
  // Nobody wrote down when: only that it was before its time.
  return view.closedBecause || isDamaged(view) ? `${view.days}, closed early, before ${end}` : `${view.days}, ended ${end}`;
}

function Covers({ view }: Readonly<{ view: BuddyInvestigationView }>) {
  const openable = view.mine && view.open;
  return (
    <Section title="What it covers">
      {openable && view.chats.some((c) => c.result === "FOUND") && <p className="font-medium">{OWN_SIGN_IN_ONLY}</p>}
      <ul className="grid min-w-0">
        {view.chats.map((c) => {
          const Icon = c.kind === "GROUP" ? Users : MessageSquare;
          const result = c.result && BUDDY_INVESTIGATION_RESULT_TEXT[c.result];
          return (
            <li key={c.position} className="flex min-w-0 flex-wrap items-center gap-3 border-b border-border py-2.5">
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
                <span className="block font-semibold">{c.kind === "GROUP" ? `Group "${c.name}"` : chatTitle(c)}</span>
                <span className="block text-xs text-muted-foreground">{c.kind === "GROUP" ? `Named with ${chatPeople(c)}` : "Direct chat"}</span>
                {result && <span className="block text-xs font-semibold">{result}</span>}
              </span>
              {openable && c.result === "FOUND" && (
                // On a phone on the left, in a row of its own: the round button for Ask AI floats at the right edge.
                <Button asChild variant="outline" className="min-h-[44px] max-sm:ml-7 max-sm:mr-[40%]">
                  <Link to={readPath(view.id)} state={{ position: c.position }} aria-label={`Open chat: ${chatTitle(c)}`}>
                    Open chat
                  </Link>
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <dl className="grid min-w-0 grid-cols-1 gap-x-4 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-y-2">
        <dt className="text-muted-foreground">Messages from</dt>
        <dd className="font-semibold max-sm:mb-2">{coveredText(view)}</dd>
        <dt className="text-muted-foreground">Days of access</dt>
        <dd className="font-semibold max-sm:mb-2">{accessText(view)}</dd>
        <dt className="text-muted-foreground">Who reads</dt>
        <dd className="font-semibold">Only the person who asked</dd>
      </dl>
    </Section>
  );
}

function Approval({ decision }: Readonly<{ decision: BuddyInvestigationApprovalView }>) {
  const approved = decision.decision === "APPROVED";
  return (
    <li className="flex min-w-0 flex-wrap items-start gap-3 border-b border-border py-2.5 last:border-0">
      <Face name={decision.by.name} />
      <div className="min-w-0 flex-1 basis-40">
        <p className="font-semibold">{decision.by.name}</p>
        <p className="text-xs text-muted-foreground">
          Approver since {shortDay(decision.approverSince)}
          {decision.chosenBy ? `, chosen by ${decision.chosenBy.name}` : ""}
        </p>
        {decision.note && <p className="mt-1 wrap-anywhere">"{decision.note}"</p>}
      </div>
      <p className="flex items-center gap-2 max-sm:basis-full max-sm:pl-12">
        <Pill tone={approved ? "success" : "destructive"}>{approved ? "Approved" : "Refused"}</Pill>
        <span className="text-xs text-muted-foreground">{whenText(decision.at)}</span>
      </p>
    </li>
  );
}

function Approvals({ view }: Readonly<{ view: BuddyInvestigationView }>) {
  const waiting = view.state === "WAITING";
  if (!waiting && !view.decisions.length) return null;
  let next = view.approvals === 1 ? "One more approver" : "Two approvers";
  if (view.approvals >= L.approvals) next = "Another approval is needed";
  return (
    <Section title={view.state === "REFUSED" ? "Approvals" : `Approvals: ${Math.min(view.approvals, L.approvals)} of ${L.approvals}`}>
      <ul className="grid min-w-0">
        {view.decisions.map((d) => (
          <Approval key={d.by.id} decision={d} />
        ))}
        {waiting && (
          <li className="flex min-w-0 flex-wrap items-center gap-3 py-2.5">
            <Face name={null} />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{next}</p>
              {view.lapsesAt && <p className="text-xs text-muted-foreground">The request lapses on {shortDay(view.lapsesAt)}.</p>}
            </div>
            <Pill tone="warning">Waiting</Pill>
          </li>
        )}
      </ul>
    </Section>
  );
}

/** The entries before those of the request, a page for each press. Held here only, like the rest of a record. */
function useOlderEntries(id: string, first: number | null, reload: () => unknown) {
  const [older, setOlder] = useState<BuddyInvestigationLogEntry[]>([]);
  const [before, setBefore] = useState(first);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const sending = useRef(false);
  const more = () => {
    if (sending.current || before === null) return;
    sending.current = true;
    setBusy(true);
    setProblem("");
    runInBackground(
      api.log(id, before).then(
        (page) => {
          sending.current = false;
          setBusy(false);
          setOlder((had) => [...had, ...page.log]);
          setBefore(page.before);
        },
        (error: unknown) => {
          sending.current = false;
          setBusy(false);
          setProblem(sayError(error, "Older entries could not be loaded."));
          // Not for this person any more: what was loaded goes, and the request is asked for again.
          if ([403, 404].includes(statusOf(error) ?? 0)) {
            setOlder([]);
            setBefore(first);
            reload();
          }
        }
      )
    );
  };
  return { older, before, busy, problem, more };
}

function LogEntry({ entry: e, chats }: Readonly<{ entry: BuddyInvestigationLogEntry; chats: BuddyInvestigationView["chats"] }>) {
  const { what, chat } = logText(e, chats);
  return (
    <li className="flex min-w-0 items-start gap-3 border-b border-border py-2.5 last:border-0" data-entry={e.no}>
      <Face name={e.by.name} />
      <div className="min-w-0">
        <p className="font-semibold wrap-anywhere">{what}</p>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {e.by.name} · {chat ? `${chat}, ` : ""}
          {whenText(e.at)}
        </p>
        {e.fileId && <p className="text-xs text-muted-foreground wrap-anywhere">File {e.fileId}</p>}
        {e.changed && <p className="text-xs font-semibold text-destructive-ink">This entry was changed.</p>}
      </div>
    </li>
  );
}

function ViewingLog({ view, reload }: Readonly<{ view: BuddyInvestigationView; reload: () => unknown }>) {
  const { older, before, busy, problem, more } = useOlderEntries(view.id, view.logMore ? view.logBefore : null, reload);
  const end = useRef<HTMLParagraphElement>(null);
  const atEnd = older.length > 0 && before === null;
  // The button that was pressed is gone with the last page.
  useEffect(() => {
    if (atEnd) end.current?.focus({ preventScroll: true });
  }, [atEnd]);
  return (
    <Section title="Viewing log">
      {view.logDamaged && <Trouble text="The log is not as the app wrote it. Entries were changed or removed." />}
      <ul className="grid min-w-0" aria-label="Viewing log">
        {[...view.log, ...older].map((e) => (
          <LogEntry key={e.no} entry={e} chats={view.chats} />
        ))}
      </ul>
      {problem && <Trouble text={problem} />}
      {before !== null && (
        // Not disabled while it loads: that would drop the focus. A second press does nothing.
        <Button variant="outline" className="min-h-[44px] justify-self-start" aria-disabled={busy} onClick={more}>
          {busy ? "Loading…" : "Show older entries"}
        </Button>
      )}
      {atEnd && (
        <p ref={end} tabIndex={-1} className="focus-ring rounded-sm text-xs text-muted-foreground">
          That was the first entry.
        </p>
      )}
    </Section>
  );
}

export function RequestView({ id }: Readonly<{ id: string }>) {
  const meId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();
  const key = [...INVESTIGATIONS_KEY, meId, "one", id];
  const query = useQuery({ queryKey: key, queryFn: () => api.one(id), ...UNKEPT });
  const heading = useRef<HTMLHeadingElement>(null);
  const view = query.data;
  const loaded = Boolean(view);
  useEffect(() => {
    if (loaded) heading.current?.focus({ preventScroll: true });
  }, [loaded]);
  const { refetch } = query;
  // At the end of access the page says so by itself. Looking at a request is not logged.
  // The same when a wait is over.
  const ends = view?.open ? view.accessEndsAt : (view?.waitsUntil ?? null);
  useEffect(() => {
    if (!ends) return;
    const timer = setTimeout(() => runInBackground(refetch()), Math.min(Date.parse(ends) - Date.now() + 1000, 2_000_000_000));
    return () => clearTimeout(timer);
  }, [ends, refetch]);
  const back = (
    <Button asChild variant="ghost" className="min-h-[44px] justify-self-start">
      <Link to="/app/chat/safety?tab=investigations">
        <ArrowLeft aria-hidden="true" /> All requests
      </Link>
    </Button>
  );
  const gone = statusOf(query.error) === 404;
  if (!view || gone) {
    return (
      <div className="grid min-w-0 gap-3">
        {back}
        {query.isPending ? <Loading label="Loading the request" /> : <Trouble text={sayError(query.error, "The request could not be loaded.")} retry={gone ? undefined : () => refetch()} />}
      </div>
    );
  }
  const take: Take = (next) => {
    queryClient.setQueryData(key, next);
    runInBackground(queryClient.invalidateQueries({ queryKey: [...INVESTIGATIONS_KEY, meId, "access"] }));
    if (next.state !== view.state || next.approvals !== view.approvals || next.closing !== view.closing) toast.success("Saved");
  };
  const reload = () => runInBackground(refetch());
  const state = stateOf(view);
  return (
    <div className="grid min-w-0 gap-3">
      {back}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 ref={heading} tabIndex={-1} className="text-2xl font-black tracking-tight outline-hidden wrap-anywhere">{view.title}</h1>
            <p className="text-xs text-muted-foreground">
              Asked by {view.askedBy.name}, {whenText(view.at)}
            </p>
          </div>
        </div>
        <span data-state={view.state}>
          <Pill tone={state.tone}>{state.word}</Pill>
        </span>
      </div>
      <div role="status" className="grid min-w-0 gap-3">
        <Standing view={view} />
      </div>
      {query.isError && <Trouble text={sayError(query.error, "The request could not be loaded.")} retry={() => refetch()} />}
      <Decide view={view} take={take} reload={reload} heading={heading} />
      <Stop view={view} take={take} reload={reload} heading={heading} />
      <Section title="Reason">
        <p className="whitespace-pre-wrap wrap-anywhere">{view.reason}</p>
      </Section>
      <Covers view={view} />
      <Approvals view={view} />
      <ViewingLog key={view.logBefore ?? 0} view={view} reload={reload} />
      <Closing view={view} take={take} reload={reload} />
    </div>
  );
}
