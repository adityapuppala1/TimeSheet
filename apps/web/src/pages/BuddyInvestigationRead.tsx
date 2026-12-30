/**
 * WHAT: reading the chats of one approved request (/app/chat/safety/investigations/:id). Read only: no composer, reactions, search,
 * cards, AI, export or read marks.
 *
 * EVERY PAGE AND EVERY FILE IS A LINE IN THE LOG, so each follows a press: nothing loads by scrolling, focus, a retry or an address,
 * and nothing is loaded ahead.
 * NOTHING READ IS KEPT. Messages and files are held in this component's state and nowhere else: not in the query cache, not in storage,
 * not in the address or the title. They go when the page closes, when access ends, on any refusal, when the session ends and when
 * somebody else signs in.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowUp, BookOpen, Eye, FileText, Lock, MessageSquareOff, RotateCcw, ShieldAlert, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Link, useLocation, useParams } from "react-router";
import type { BuddyFileView, BuddyInvestigationMessage, BuddyInvestigationPage, BuddyInvestigationView, BuddyPersonView } from "@timesheet/shared";
import { MessageText } from "../components/buddy/MessageRow";
import { Loading, Pill, Trouble } from "../components/buddy/investigations/parts";
import { PageHeader } from "../components/PageHeader";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";
import { DocumentViewer, documentKind, type ViewableDocument } from "../components/ui/document-viewer";
import { codeOf, sayError, statusOf } from "../lib/buddy/errors";
import { sizeText } from "../lib/buddy/files";
import { systemText, timeOf } from "../lib/buddy/format";
import { chatTitle, coveredText, INVESTIGATIONS_KEY, namesText, OWN_SIGN_IN_ONLY, pausedText, requestPath, UNKEPT, waitsText, whenText } from "../lib/buddy/investigations";
import { useOffline } from "../lib/buddy/outage";
import { readBlobRefusal, saveBlob } from "../lib/download";
import { runInBackground } from "../lib/run-in-background";
import { buddyInvestigationsApi as api } from "../services/buddy-investigations-api";
import { onSessionEnded } from "../services/api";
import { useAuthStore } from "../store/auth";

interface Opened {
  messages: BuddyInvestigationMessage[];
  people: Record<string, BuddyPersonView>;
  members: BuddyPersonView[];
  before: number | null;
}
const merged = (had: Opened | undefined, page: BuddyInvestigationPage): Opened => ({
  // Older pages go in front of what is here.
  messages: [...page.messages, ...(had?.messages ?? [])],
  people: { ...had?.people, ...Object.fromEntries(page.people.map((p) => [p.id, p])) },
  members: page.members,
  before: page.before
});

/** The server says no: what is on the screen goes. */
const refuses = (error: unknown) => [401, 403, 404, 409].includes(statusOf(error) ?? 0);

/** What was opened, and the one way to open more of it. */
function useReading(id: string, ends: string | null) {
  const [chats, setChats] = useState<Record<number, Opened>>({});
  const [file, setFile] = useState<ViewableDocument | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ position: number; text: string } | null>(null);
  /** Said by the server, or the clock: nothing more is shown. */
  const [over, setOver] = useState<{ text: string | null; code?: string } | null>(null);
  const [said, setSaid] = useState("");
  /** The request on its way. A wipe ends it, and its answer is thrown away. */
  const going = useRef<AbortController | null>(null);
  const wipe = useCallback(() => {
    going.current?.abort();
    going.current = null;
    setChats({});
    setFile(null);
    setBusy(null);
    setFailed(null);
    setSaid("");
  }, []);
  const end = useCallback(
    (text: string | null, code?: string) => {
      wipe();
      setOver({ text, code });
    },
    [wipe]
  );
  useEffect(() => () => going.current?.abort(), []);
  useEffect(() => onSessionEnded(() => end(null)), [end]);
  // A page kept by the browser for Back would keep what was read.
  useEffect(() => {
    const leave = () => flushSync(wipe);
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [wipe]);
  useEffect(() => {
    // Not open now, for whatever reason: nothing that was read stays, also if it opens again.
    if (!ends) return wipe();
    const check = () => Date.now() >= Date.parse(ends) && end(null);
    check();
    const timer = setTimeout(check, Math.min(Math.max(Date.parse(ends) - Date.now(), 0) + 50, 2_000_000_000));
    // A timer in a tab that was asleep runs late: look when it comes back. Nothing is asked of the server.
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [ends, end, wipe]);

  /** One press, one request. `what` names it while it runs. */
  const ask = <T,>(what: string, work: (signal: AbortSignal) => Promise<T>, done: (answer: T) => void, fail: (text: string) => void) => {
    if (going.current || over || (ends && Date.now() >= Date.parse(ends))) return;
    const mine = new AbortController();
    going.current = mine;
    setBusy(what);
    setFailed(null);
    const current = () => going.current === mine;
    runInBackground(
      work(mine.signal).then(
        (answer) => {
          if (!current()) return;
          going.current = null;
          setBusy(null);
          done(answer);
        },
        async (error: unknown) => {
          const refusal = await readBlobRefusal(error);
          if (!current()) return;
          going.current = null;
          setBusy(null);
          if (refuses(refusal)) end(sayError(refusal), codeOf(refusal));
          else fail(sayError(refusal));
        }
      )
    );
  };
  const open = (position: number) => {
    const before = chats[position]?.before;
    if (before === null) return;
    ask(
      `chat:${position}`,
      (signal) => api.page(id, position, before, signal),
      (page) => {
        setChats((all) => ({ ...all, [position]: merged(all[position], page) }));
        setSaid(page.messages.length === 1 ? "1 message opened." : `${page.messages.length} messages opened.`);
      },
      (text) => setFailed({ position, text })
    );
  };
  const openFile = (position: number, f: BuddyFileView) =>
    ask(
      `file:${f.id}`,
      (signal) => api.file(id, f.id, signal),
      (bytes) => {
        // What the page can't show is saved, the one way to open it.
        if (documentKind(f.name) === "none") return saveBlob(bytes, f.name);
        setFile({ name: f.name, load: () => Promise.resolve(bytes) });
      },
      (text) => setFailed({ position, text })
    );
  return { chats, file, closeFile: () => setFile(null), busy, failed, over, said, open, openFile };
}
type Reading = ReturnType<typeof useReading>;

function Blank({ icon: Icon, title, children }: Readonly<{ icon: typeof Lock; title: string; children: ReactNode }>) {
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <Card className="min-w-0">
      <CardContent className="grid justify-items-center gap-2 p-6 text-center">
        <Icon className="h-8 w-8 text-primary" aria-hidden="true" />
        <h2 ref={heading} className="font-bold">{title}</h2>
        {children}
      </CardContent>
    </Card>
  );
}
const BackToRequest = ({ id, plain = false }: Readonly<{ id: string; plain?: boolean }>) => (
  <Button asChild variant={plain ? "ghost" : "default"} className="min-h-[44px] justify-self-start">
    <Link to={requestPath(id)}>
      <ArrowLeft aria-hidden="true" /> Back to the request
    </Link>
  </Button>
);

/** The day of a message, in the reader's own time, as everywhere in Buddy Chat. */
const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

function FileLine({ file, busy, offline, onOpen }: Readonly<{ file: BuddyFileView; busy: string | null; offline: boolean; onOpen: () => void }>) {
  const opening = busy === `file:${file.id}`;
  const saves = documentKind(file.name) === "none";
  let action = saves ? "Download file" : "Open file";
  if (opening) action = "Opening…";
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-border py-1.5 pl-3 pr-2" data-file={file.id}>
      <span className="flex min-w-0 flex-1 basis-48 items-center gap-2">
        <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0">
          <span className="block font-semibold wrap-anywhere">{file.name}</span>
          <span className="block text-xs text-muted-foreground">{file.withdrawn ? "Removed. It can't be opened." : sizeText(file.bytes)}</span>
        </span>
      </span>
      {!file.withdrawn && (
        <Button variant="outline" className="min-h-[44px]" disabled={busy !== null || offline} aria-label={`${action}: ${file.name}`} onClick={onOpen}>
          {action}
        </Button>
      )}
    </div>
  );
}

function Quote({ reply, people }: Readonly<{ reply: NonNullable<BuddyInvestigationMessage["reply"]>; people: Opened["people"] }>) {
  return (
    <p className="border-l-4 border-border pl-2 text-muted-foreground wrap-anywhere">
      {reply.outside ? (
        <>
          <b>Outside the dates</b>. This is a reply to an older message.
        </>
      ) : (
        <>
          <b>{(reply.senderId && people[reply.senderId]?.name) || "Someone"}:</b> {reply.text ?? "The text was deleted."}
        </>
      )}
    </p>
  );
}

function Message({ message: m, people, reading, position, offline }: Readonly<{ message: BuddyInvestigationMessage; people: Opened["people"]; reading: Reading; position: number; offline: boolean }>) {
  if (m.kind === "SYSTEM") {
    return (
      <li className="border-b border-border py-2 text-center text-xs text-muted-foreground" data-seq={m.seq}>
        {m.system ? systemText(m.system, people, "") : ""} · {timeOf(m.sentAt)}
      </li>
    );
  }
  let text: ReactNode = null;
  if (m.deleted) text = <p className="italic text-muted-foreground">The text was deleted.</p>;
  else if (m.unreadable) text = <p className="italic text-muted-foreground">This message can't be opened.</p>;
  else if (m.html) text = <MessageText html={m.html} />;
  return (
    <li className="grid min-w-0 gap-1 border-b border-border py-2.5" data-seq={m.seq}>
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <b className="wrap-anywhere">{(m.senderId && people[m.senderId]?.name) || "A person whose data was erased"}</b>
        <span className="text-xs text-muted-foreground">{timeOf(m.sentAt)}</span>
        {m.editedAt && !m.deleted && <Pill tone="muted">Edited</Pill>}
        {m.deleted && <Pill tone="muted">Deleted</Pill>}
        {m.threadSeq !== null && m.threadSeq !== m.seq && <Pill tone="muted">In a thread</Pill>}
      </p>
      {m.reply && <Quote reply={m.reply} people={people} />}
      <div className="min-w-0 wrap-anywhere">{text}</div>
      {!m.deleted && m.files.map((f) => <FileLine key={f.id} file={f} busy={reading.busy} offline={offline} onOpen={() => reading.openFile(position, f)} />)}
      {m.reactions.length > 0 && <p className="text-xs text-muted-foreground" aria-label="Reactions">{m.reactions.map((r) => `${r.emoji} ${r.count}`).join("   ")}</p>}
    </li>
  );
}

function Messages({ id, opened, reading, position, offline }: Readonly<{ id: string; opened: Opened; reading: Reading; position: number; offline: boolean }>) {
  const busy = reading.busy === `chat:${position}`;
  const box = useRef<HTMLDivElement>(null);
  // The first page: to the messages, the button that was pressed is gone.
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  // The oldest page: its button is gone too.
  const hadMore = useRef(opened.before !== null);
  useEffect(() => {
    if (hadMore.current && opened.before === null) box.current?.focus({ preventScroll: true });
    hadMore.current = opened.before !== null;
  }, [opened.before]);
  const days: { day: string; messages: BuddyInvestigationMessage[] }[] = [];
  for (const m of opened.messages) {
    const day = dayOf(m.sentAt);
    if (days.at(-1)?.day !== day) days.push({ day, messages: [] });
    days.at(-1)!.messages.push(m);
  }
  if (!opened.messages.length && opened.before === null) {
    return (
      <Blank icon={MessageSquareOff} title="No messages in these dates">
        <p className="text-sm text-muted-foreground">The chat exists, but nothing was written in these dates.</p>
        <BackToRequest id={id} />
      </Blank>
    );
  }
  return (
    <>
      <details className="rounded-lg border border-border bg-card px-4">
        <summary className="focus-ring flex min-h-[44px] cursor-pointer items-center gap-2 rounded-sm text-sm font-semibold">
          <Users className="h-4 w-4" aria-hidden="true" />
          {opened.members.length === 1 ? "1 person was" : `${opened.members.length} people were`} in this chat in these dates
        </summary>
        <p className="pb-3 text-sm wrap-anywhere">{namesText(opened.members.map((p) => p.name))}</p>
      </details>
      <Card className="min-w-0">
        <CardContent ref={box} tabIndex={-1} className="focus-ring grid min-w-0 gap-1 p-4 text-sm">
          {opened.before !== null && (
            <div className="grid justify-items-center gap-1 pb-2 text-center">
              <Button variant="outline" className="min-h-[44px]" disabled={reading.busy !== null || offline} onClick={() => reading.open(position)}>
                <ArrowUp aria-hidden="true" /> {busy ? "Opening…" : "Open 50 older messages"}
              </Button>
              <span className="text-xs text-muted-foreground">{busy ? "Writing to the log first." : "Opening them adds a line to the log."}</span>
            </div>
          )}
          {days.map(({ day, messages }) => (
            <section key={`${day}:${messages[0].seq}`} aria-label={day} className="min-w-0">
              <h2 className="py-1 text-center text-xs font-semibold text-muted-foreground">{day}</h2>
              <ol className="min-w-0">
                {messages.map((m) => (
                  <Message key={m.seq} message={m} people={opened.people} reading={reading} position={position} offline={offline} />
                ))}
              </ol>
            </section>
          ))}
          <p className="pt-2 text-center text-xs text-muted-foreground">End of the dates you asked for.</p>
        </CardContent>
      </Card>
    </>
  );
}

/** Why there is nothing to read. */
function closedText(view: BuddyInvestigationView): { title: string; text: string } {
  if (!view.mine) return { title: "You can't read here", text: "Only the person who asked can read the messages." };
  if (view.logDamaged || view.log.some((e) => e.what === "SCOPE_WRONG")) return { title: "Nothing is shown", text: "This request is not as it was approved, so nothing is shown. The super admins were told." };
  if (view.state === "APPROVED" && view.waitsUntil) return { title: "You can't read here yet", text: waitsText(view.waitsUntil) };
  if (view.paused) return { title: "You can't read here now", text: `${pausedText(view.paused)} The time goes on: access ends ${whenText(view.accessEndsAt!)}.` };
  if (view.state === "WAITING") return { title: "Not approved yet", text: "This request is not approved." };
  if (view.state === "REFUSED" || view.state === "LAPSED") return { title: "Nothing to read", text: "This request was not approved." };
  const ended = view.state === "STOPPED" ? view.endedAt : view.accessEndsAt;
  const past = ended && Date.parse(ended) <= Date.now();
  return { title: "Access has ended", text: past ? `It ended on ${whenText(ended)}.` : "The chats can't be opened now." };
}

/** Instead of the messages, once nothing more is shown here. */
function Ended({ id, view, over }: Readonly<{ id: string; view: BuddyInvestigationView; over: Reading["over"] }>) {
  const why = closedText(view);
  // Refused for the way of signing in, or for who could be signed in as this person: access has not ended.
  const refused = ["BUDDY_INVESTIGATION_SIGN_IN", "BUDDY_INVESTIGATION_NOT_SEPARATE"].includes(over?.code ?? "") ? "You can't read here now" : "Access has ended";
  return (
    <Blank icon={Lock} title={over ? refused : why.title}>
      <p role="alert" className="text-sm text-muted-foreground">
        {over?.text ?? why.text} {(over || why.title === "Access has ended") && "The messages were removed from this page."}
      </p>
      <BackToRequest id={id} />
    </Blank>
  );
}

function Reader({ id, view, refresh }: Readonly<{ id: string; view: BuddyInvestigationView; refresh: () => unknown }>) {
  const offline = useOffline();
  const location = useLocation();
  const found = view.chats.filter((c) => c.result === "FOUND");
  const [chosen, setChosen] = useState<number | null>(() => (location.state as { position?: number } | null)?.position ?? null);
  const chat = found.find((c) => c.position === chosen) ?? found[0];
  const may = view.mine && view.open && Boolean(view.accessEndsAt);
  const reading = useReading(id, may ? view.accessEndsAt : null);
  const ended = !may || reading.over !== null || Date.parse(view.accessEndsAt!) <= Date.now();
  // What the request says about itself is looked at anew once it ends here. Looking at a request is not logged.
  const over = reading.over !== null;
  useEffect(() => {
    if (over) refresh();
  }, [over, refresh]);
  const header = (
    <>
      <BackToRequest id={id} plain />
      <PageHeader title={chat ? chatTitle(chat) : "Reading"} description={`${view.title}. Messages of ${coveredText(view)}.`} breadcrumb={false} />
    </>
  );
  if (ended) {
    return (
      <>
        {header}
        <Ended id={id} view={view} over={reading.over} />
      </>
    );
  }
  if (!chat) {
    return (
      <>
        {header}
        <Blank icon={MessageSquareOff} title="No chat was found">
          <p className="text-sm text-muted-foreground">None of the chats of this request can be opened.</p>
          <BackToRequest id={id} />
        </Blank>
      </>
    );
  }
  const position = chat.position;
  const opened = reading.chats[position];
  const failed = reading.failed?.position === position ? reading.failed.text : null;
  const busy = reading.busy === `chat:${position}`;
  let body;
  if (opened) {
    body = (
      <>
        {failed && <Trouble text={failed} />}
        <Messages key={position} id={id} opened={opened} reading={reading} position={position} offline={offline} />
      </>
    );
  } else if (failed) {
    body = (
      <Blank icon={ShieldAlert} title="Nothing was opened">
        <p role="alert" className="text-sm text-muted-foreground">{failed}</p>
        <Button className="min-h-[44px]" disabled={reading.busy !== null || offline} onClick={() => reading.open(position)}>
          <RotateCcw aria-hidden="true" /> Try again
        </Button>
      </Blank>
    );
  } else {
    body = (
      <Blank icon={BookOpen} title="Nothing is open yet">
        <p className="max-w-md text-sm text-muted-foreground">The newest 50 messages of the dates open first. Each page you open is written to the log.</p>
        <p className="max-w-md text-sm font-medium">{OWN_SIGN_IN_ONLY}</p>
        <Button className="min-h-[44px]" disabled={reading.busy !== null || offline} onClick={() => reading.open(position)}>
          <BookOpen aria-hidden="true" /> {busy ? "Opening…" : "Open 50 messages"}
        </Button>
        {busy && <p role="status" className="text-xs text-muted-foreground">Writing to the log, then opening.</p>}
      </Blank>
    );
  }
  return (
    <>
      {header}
      <p className="sticky top-16 z-20 flex items-center gap-2 rounded-lg border border-warning/50 bg-card p-3 text-sm font-bold shadow-xs" data-logged>
        <Eye className="h-4 w-4 shrink-0 text-warning-ink" aria-hidden="true" />
        Logged. Access ends {whenText(view.accessEndsAt!)}.
      </p>
      {found.length > 1 && (
        <div role="group" aria-label="Chat" className="flex min-w-0 flex-wrap gap-1 rounded-lg bg-muted p-1">
          {found.map((c) => (
            <button key={c.position} type="button" aria-pressed={c.position === position} data-chat={c.position} onClick={() => setChosen(c.position)} className="focus-ring min-h-[44px] min-w-0 rounded-md px-3 text-sm font-semibold text-muted-foreground wrap-anywhere aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs">
              {chatTitle(c)}
            </button>
          ))}
        </div>
      )}
      <p role="status" className="sr-only">{reading.said}</p>
      {body}
      <DocumentViewer document={reading.file} onClose={reading.closeFile} download={false} />
    </>
  );
}

function Page({ id, meId }: Readonly<{ id: string; meId: string }>) {
  const offline = useOffline();
  const queryClient = useQueryClient();
  const key = [...INVESTIGATIONS_KEY, meId, "one", id];
  // Asked again every minute, so that a stop by somebody else reaches this page. A look at a request is not logged; a page of messages is.
  const query = useQuery({ queryKey: key, queryFn: () => api.one(id), ...UNKEPT, refetchInterval: 60_000 });
  const { refetch } = query;
  const refresh = useCallback(() => runInBackground(refetch()), [refetch]);
  useEffect(() => () => queryClient.removeQueries({ queryKey: [...INVESTIGATIONS_KEY, meId, "one", id] }), [queryClient, meId, id]);
  const gone = [403, 404].includes(statusOf(query.error) ?? 0) || codeOf(query.error) === "BUDDY_INVESTIGATION_NOT_FOUND";
  let body;
  if (query.data && !gone) body = <Reader id={id} view={query.data} refresh={refresh} />;
  else if (query.isPending) body = <Loading label="Loading the request" />;
  else {
    body = (
      <>
        <BackToRequest id={id} plain />
        <Trouble text={sayError(query.error, "The request could not be loaded.")} retry={gone ? undefined : () => refetch()} />
      </>
    );
  }
  return (
    <div className="grid w-full min-w-0 max-w-3xl gap-3">
      {offline && <p className="rounded-md bg-warning/15 px-3 py-2 text-sm font-medium" role="status">You're offline. Nothing can be opened.</p>}
      {body}
    </div>
  );
}

export function BuddyInvestigationReadPage() {
  const { id = "" } = useParams();
  const meId = useAuthStore((s) => s.user?.id);
  // Keyed by the person and the request: another one starts from nothing.
  return meId ? <Page key={`${meId}:${id}`} id={id} meId={meId} /> : null;
}
