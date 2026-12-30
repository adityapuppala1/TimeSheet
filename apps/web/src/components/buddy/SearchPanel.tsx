/**
 * WHAT: searching messages, in one chat or in all. What is typed stays in memory (lib/buddy/search.ts), never in the address. Found
 * words are marked from the server's `parts`, each drawn as text: nothing somebody typed is ever read as HTML.
 */
import { Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import type { BuddySearchHit } from "@timesheet/shared";
import { dayLabel, timeOf } from "../../lib/buddy/format";
import { useOffline } from "../../lib/buddy/outage";
import { BAD_DAY, daysProblem, runSearch, scopeTo, searchOlder, setForm, useSearch, type SearchForm, type SearchWhen } from "../../lib/buddy/search";
import { useBuddy } from "../../lib/buddy/store";
import { runInBackground } from "../../lib/run-in-background";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Choice } from "./Choice";
import { ChatAvatar, Dots, IconButton } from "./parts";
import { PersonFilter } from "./PersonFilter";

const WHEN: { value: SearchWhen; label: string }[] = [
  { value: "ANY", label: "Any time" },
  { value: "TODAY", label: "Today" },
  { value: "WEEK", label: "Last 7 days" },
  { value: "RANGE", label: "Choose days" }
];
const FILE_KINDS: { value: SearchForm["fileKind"]; label: string }[] = [
  { value: "ANY", label: "Anything" },
  { value: "PICTURE", label: "Pictures" },
  { value: "VIDEO", label: "Videos" },
  { value: "DOCUMENT", label: "Documents" }
];
const WHERE = [{ value: "chat", label: "This chat" }, { value: "all", label: "All chats" }] as const;

/** The first and the last day. What is wrong with a year shows once it has been typed, not at every key. */
function Days({ onChange }: Readonly<{ onChange: (patch: Partial<SearchForm>) => void }>) {
  const from = useSearch((s) => s.form.from);
  const to = useSearch((s) => s.form.to);
  const told = useSearch((s) => s.error);
  const [typed, setTyped] = useState(false);
  const id = useId();
  const found = daysProblem({ when: "RANGE", from, to });
  // After "Search" it stands with the results.
  const problem = told !== found && (typed || found !== BAD_DAY) ? found : null;
  return (
    <div className="col-span-2 grid min-w-0 grid-cols-2 gap-2">
      {([["from", "First day", from], ["to", "Last day", to]] as const).map(([side, label, value]) => (
        <label key={side} className="grid min-w-0 gap-1 text-sm font-semibold">
          {label}
          <Input
            type="date"
            className="h-[44px] font-normal dark:[color-scheme:dark]"
            value={value}
            aria-invalid={problem ? true : undefined}
            aria-describedby={`${id}-problem`}
            onBlur={() => setTyped(true)}
            onChange={(e) => {
              setTyped(false);
              onChange({ [side]: e.target.value });
            }}
          />
        </label>
      ))}
      <p id={`${id}-problem`} role="status" className={problem ? "col-span-2 text-sm font-medium text-destructive-ink" : "sr-only"}>{problem}</p>
    </div>
  );
}

function Filters({ chatId }: Readonly<{ chatId: number | null }>) {
  const { chatId: scope, personId, when, hasLink, fileKind } = useSearch(useShallow(({ form }) => ({ chatId: form.chatId, personId: form.personId, when: form.when, hasLink: form.hasLink, fileKind: form.fileKind })));
  /** A filter changes the results at once, when there are any to change. Not with half a date. */
  const change = (patch: Partial<SearchForm>) => {
    setForm(patch);
    const { asked, form } = useSearch.getState();
    if (asked && !daysProblem(form)) runInBackground(runSearch());
  };
  return (
    <div className="grid min-w-0 grid-cols-2 gap-2">
      {chatId !== null && <Choice label="Where" className="col-span-2" value={scope === null ? "all" : "chat"} options={WHERE} onChange={(to) => scopeTo(to === "all" ? null : chatId)} />}
      <PersonFilter key={scope} chatId={scope} value={personId} onChange={(id) => change({ personId: id })} />
      <Choice label="When" value={when} options={WHEN} onChange={(next) => change({ when: next })} />
      {when === "RANGE" && <Days onChange={change} />}
      <Choice label="Has a file" className="col-span-2" value={fileKind} options={FILE_KINDS} onChange={(next) => change({ fileKind: next })} />
      <label className="col-span-2 flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm font-semibold">
        <input type="checkbox" className="focus-ring h-5 w-5 dark:[color-scheme:dark] accent-[hsl(var(--primary))]" checked={hasLink} onChange={(e) => change({ hasLink: e.target.checked })} />
        Has a link
      </label>
    </div>
  );
}

export function HitText({ parts }: Readonly<{ parts: BuddySearchHit["parts"] }>) {
  return (
    <span className="line-clamp-3 wrap-anywhere text-sm">
      {parts.map((part, i) =>
        part.found ? (
          // The pieces never move, so their place is their key.
          <mark key={i} className="rounded-sm bg-warning/35 font-semibold text-foreground">{part.text}</mark>
        ) : (
          <span key={i}>{part.text}</span>
        )
      )}
    </span>
  );
}

/** The names that the found words don't show already. */
function unshown({ files, parts }: BuddySearchHit): string {
  const excerpt = parts.map((p) => p.text).join("");
  return (files ?? []).map((f) => f.name).filter((name) => !excerpt.includes(name)).join(", ");
}

function Hit({ hit, everywhere, onOpen }: Readonly<{ hit: BuddySearchHit; everywhere: boolean; onOpen: (hit: BuddySearchHit) => void }>) {
  const meId = useBuddy((s) => s.meId);
  const chat = useSearch((s) => s.chats[hit.chatId]);
  const sender = useSearch((s) => s.people[hit.senderId ?? ""]);
  const name = hit.senderId === meId ? "You" : (sender?.name ?? "Someone");
  const lead = chat?.kind === "GROUP" ? "In" : "Chat with";
  const where = [everywhere && chat ? `${lead} ${chat.name}` : "", chat?.left ? "You left" : "", hit.threadSeq === null ? "" : "In a thread"].filter(Boolean);
  return (
    <li>
      <button type="button" data-hit={`${hit.chatId}:${hit.seq}`} onClick={() => onOpen(hit)} className="focus-ring grid min-h-[44px] w-full min-w-0 gap-0.5 rounded-lg px-2 py-2 text-left hover:bg-muted">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
          <span className="min-w-0 truncate font-bold">{name}</span>
          <span className="text-xs text-muted-foreground">{dayLabel(hit.sentAt)}, {timeOf(hit.sentAt)}</span>
        </span>
        {where.length > 0 && (
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {everywhere && chat?.kind === "GROUP" && <ChatAvatar chat={chat} className="h-5 w-5 rounded-md text-[8px]" />}
            <span className="truncate">{where.join(" · ")}</span>
          </span>
        )}
        <HitText parts={hit.parts} />
        {unshown(hit) && <span className="line-clamp-2 wrap-anywhere text-xs text-muted-foreground">{unshown(hit)}</span>}
      </button>
    </li>
  );
}

function Results({ onOpen }: Readonly<{ onOpen: (hit: BuddySearchHit) => void }>) {
  const { status, hits, cursor, incomplete, error, older, asked } = useSearch(
    useShallow((s) => ({ status: s.status, hits: s.hits, cursor: s.cursor, incomplete: s.incomplete, error: s.error, older: s.older, asked: s.asked }))
  );
  const count = hits.length === 1 ? "1 message found" : `${hits.length} messages found`;
  let said = "";
  if (status === "ready" && hits.length) said = cursor ? `${count} so far` : count;
  else if (status === "ready") said = cursor ? "Nothing found in the newest messages." : "No messages found.";
  return (
    <div className="grid min-w-0 gap-2">
      {status === "idle" && <p className="text-sm text-muted-foreground">All the words must be in the message. A word is also found by how it begins.</p>}
      {/* Always here: only a change inside a region that was there before is read aloud. */}
      <div role="status" className="grid gap-2 text-sm text-muted-foreground" data-search-said>
        {status === "searching" && <p className="flex items-center gap-2"><Dots /> Searching…</p>}
        {said && <p>{said}</p>}
        {incomplete && <p className="rounded-md bg-warning/15 px-3 py-2 font-medium text-foreground" data-incomplete>Some messages may be missing. Try again in a few minutes.</p>}
      </div>
      {hits.length > 0 && (
        <ul className="-mx-2 grid min-w-0 grid-cols-[minmax(0,1fr)]" aria-label="Search results">
          {hits.map((hit) => (
            <Hit key={`${hit.chatId}:${hit.seq}`} hit={hit} everywhere={asked?.chatId === undefined} onOpen={onOpen} />
          ))}
        </ul>
      )}
      {error && (
        <div className="grid justify-items-start gap-2 text-sm" role="alert">
          <p>{error}</p>
          {status === "error" && asked && <Button variant="outline" onClick={() => runInBackground(runSearch())}>Try again</Button>}
        </div>
      )}
      {status === "ready" && cursor && (
        <Button variant="outline" className="min-h-[44px]" disabled={older} onClick={() => runInBackground(searchOlder())}>{older ? "Searching…" : "Search older messages"}</Button>
      )}
    </div>
  );
}

export function SearchPanel({ chatId, onClose, onOpen }: Readonly<{ chatId: number | null; onClose: () => void; onOpen: (hit: BuddySearchHit) => void }>) {
  const text = useSearch((s) => s.form.text);
  const scope = useSearch((s) => s.form.chatId);
  const offline = useOffline();
  const privately = useBuddy((s) => Boolean(s.status?.privatePossible));
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
  }, []);
  // "This chat" is the chat on screen.
  useEffect(() => {
    if (scope !== null && scope !== chatId) scopeTo(chatId);
  }, [scope, chatId]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    runInBackground(runSearch());
  };
  return (
    <aside aria-label="Search messages" className="flex h-full min-h-0 min-w-0 flex-col bg-card">
      <header className="flex min-h-[60px] items-center justify-between gap-2 border-b border-border px-3">
        <h2 className="font-bold">Search</h2>
        <IconButton icon={X} label="Close search" onClick={onClose} />
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-3 overflow-y-auto overflow-x-hidden p-3">
        <form role="search" className="flex min-w-0 gap-2" onSubmit={submit}>
          <Input ref={box} data-panel-title type="search" value={text} maxLength={200} onChange={(e) => setForm({ text: e.target.value })} placeholder="Words to find" aria-label="Words to find" autoComplete="off" className="h-[44px] min-w-0 flex-1" />
          <Button type="submit" className="h-[44px] shrink-0" disabled={offline || !text.trim()} aria-label="Search">
            <Search className="h-4 w-4" aria-hidden="true" />
          </Button>
        </form>
        {offline && <p className="rounded-md bg-warning/15 px-3 py-2 text-sm font-medium" role="status">You're offline. Search needs a connection.</p>}
        <Filters chatId={chatId} />
        {privately && <p className="text-sm text-muted-foreground">Private chats are not searched.</p>}
        <Results onOpen={onOpen} />
      </div>
    </aside>
  );
}
