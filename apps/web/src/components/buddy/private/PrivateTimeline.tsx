/**
 * WHAT: what was said in one private chat, from what is on this device, with the notes between the messages (priv-02, 10, 14). Text is shown as text.
 * Only the newest part is drawn until somebody asks for more, so that a long chat stays quick.
 */
import { ArrowDown, Check, CircleAlert, Clock, History, Lock, MonitorSmartphone, RefreshCw, RotateCcw, Trash2, TriangleAlert, X } from "lucide-react";
import { Fragment, memo, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { discard, repliedTo, retry, usePrivate, type ChatRef, type KeptMessage, type MessageRef, type PrivateChat, type PrivateOutgoing, type PrivateWhy } from "../../../lib/buddy/private";
import { dayLabel, firstName, timeOf } from "../../../lib/buddy/format";
import { useOffline } from "../../../lib/buddy/outage";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { BLOCK_TEXT } from "../BlockNotice";
import { PersonAvatar } from "../parts";
import { MessageMenu, type MessageChoices } from "./MessageMenu";
import { Note } from "./StateLines";

/** How many lines are drawn at first, and how many more at each step back. */
export const AT_ONCE = 100;
const NEAR_END = 48;

/** A change of the other person's keys, in words. */
export interface KeyNote {
  key: string;
  at: string;
  text: string;
  /** A new identity, not only a new device. */
  warn: boolean;
}

/* ---------- Text ---------- */

const LINK = /(https:\/\/[^\s<>"'`]+)/g;
/** Where the dot or bracket begins that stands after an address: it belongs to the sentence. */
function addressEnd(part: string): number {
  let end = part.length;
  while (end > 0 && ".,;:!?)]}".includes(part[end - 1])) end--;
  return end;
}

/** Signs that can't be seen, or that turn the letters around them: with one of them an address can look like another one. */
const UNSEEN = /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/u;

/** As text, never as HTML. Only a whole `https` address can be pressed, and none that may look like another one. `dir` keeps what stands before an address from turning its letters. */
export function PlainText({ text }: Readonly<{ text: string }>) {
  return (
    <p className="whitespace-pre-wrap wrap-anywhere" translate="no">
      {text.split(LINK).map((part, at) => {
        if (at % 2 === 0) return <Fragment key={at}>{part}</Fragment>;
        const address = part.slice(0, addressEnd(part));
        if (UNSEEN.test(address)) return <Fragment key={at}>{part}</Fragment>;
        return (
          <Fragment key={at}>
            <a dir="ltr" href={address} target="_blank" rel="noopener noreferrer" className="focus-ring rounded-sm text-(--buddy-ink) underline">{address}</a>
            {part.slice(address.length)}
          </Fragment>
        );
      })}
    </p>
  );
}

const BUBBLE = "w-fit max-w-full min-w-0 rounded-2xl border px-3 py-2";
const OWN_BUBBLE = cn(BUBBLE, "ml-auto rounded-tr-sm border-primary/25 bg-primary/10");
const OTHER_BUBBLE = cn(BUBBLE, "rounded-tl-sm border-border bg-card");

function Quote({ to, id, meId, name }: Readonly<{ to: ChatRef; id: string; meId: string; name: string }>) {
  const found = repliedTo(to, id);
  const toIt = (event: MouseEvent<HTMLButtonElement>) => {
    const at = event.currentTarget.closest("[role=log]")?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
    at?.scrollIntoView({ block: "center" });
    at?.focus({ preventScroll: true });
  };
  let by = "";
  if (found) by = found.from === meId ? "You" : name;
  return (
    <button type="button" disabled={!found} onClick={toIt} className="focus-ring mb-1.5 block w-full min-w-0 rounded-sm border-l-2 border-primary py-0.5 pl-2 text-left text-sm text-muted-foreground pointer-coarse:min-h-[44px]">
      {found?.text ? (
        <>
          <span className="block font-semibold text-foreground">{by}</span>
          <span className="line-clamp-2 wrap-anywhere" translate="no">{found.text}</span>
        </>
      ) : (
        "Earlier message"
      )}
    </button>
  );
}

/* ---------- One message ---------- */

/** Pointed at with a mouse, reached with the keyboard, or tapped. */
function usePointedAt() {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tapped, setTapped] = useState(false);
  return {
    shown: hovered || focused || busy || tapped,
    setBusy,
    on: {
      onPointerEnter: (e: PointerEvent) => e.pointerType !== "touch" && setHovered(true),
      onPointerLeave: () => setHovered(false),
      onFocus: (e: FocusEvent) => setFocused(e.target.matches(":focus-visible")),
      onBlur: (e: FocusEvent<HTMLElement>) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        setFocused(false);
        setTapped(false);
      },
      onClick: (e: MouseEvent<HTMLElement>) => {
        const target = e.target as HTMLElement;
        const touch = (e.nativeEvent as unknown as { pointerType?: string }).pointerType === "touch" || Boolean(window.matchMedia?.("(pointer: coarse)").matches);
        if (!touch || !e.currentTarget.contains(target) || target.closest("a, button") || window.getSelection()?.isCollapsed === false) return;
        setTapped((now) => !now);
        e.currentTarget.focus({ preventScroll: true });
      }
    }
  };
}

/** Two devices of one person can give the same id to two messages. */
const keyOf = ({ from, device, id }: MessageRef) => `${from}:${device}:${id}`;

interface RowProps {
  to: ChatRef;
  message: KeptMessage;
  meId: string;
  name: string;
  avatarUrl: string | null;
  continued: boolean;
  /** The newest of one's own that the server has. */
  latest: boolean;
  clocks: boolean;
  moved: boolean;
  crossed: boolean;
  tabbable: boolean;
  choices: MessageChoices;
}

const Row = memo(function Row({ to, message, meId, name, avatarUrl, continued, latest, clocks, moved, crossed, tabbable, choices }: Readonly<RowProps>) {
  const pointed = usePointedAt();
  const mine = message.from === meId;
  const first = firstName(name);
  const sent = timeOf(message.sentAt);
  const whose = mine ? "your device's" : "their device's";
  const other = clocks && message.at ? `${whose} clock: ${timeOf(message.at)}` : "";
  return (
    <article
      data-message
      data-id={message.id}
      data-key={keyOf(message)}
      tabIndex={tabbable ? 0 : -1}
      aria-label={`${mine ? "You" : first}, ${sent}`}
      {...pointed.on}
      className={cn("focus-ring relative flex gap-2 rounded-lg", continued ? "mt-0.5" : "mt-2.5", mine && "justify-end")}
    >
      {!mine && <div className="w-[34px] shrink-0">{!continued && <PersonAvatar name={name} url={avatarUrl} className="h-[34px] w-[34px]" />}</div>}
      <div className={cn("min-w-0 max-w-[min(620px,86%)]", mine ? "flex flex-col items-end pointer-fine:max-w-[min(620px,calc(100%-42px))]" : "pointer-fine:max-w-[min(620px,calc(100%-84px))]")}>
        {!mine && !continued && (
          <div className="mb-0.5 text-sm font-bold">
            {first} <span className="font-normal text-muted-foreground">{sent}</span>
          </div>
        )}
        <div className={cn("relative w-fit max-w-full min-w-0", mine && "ml-auto")}>
          <div className={mine ? OWN_BUBBLE : OTHER_BUBBLE}>
            {message.replyTo && <Quote to={to} id={message.replyTo} meId={meId} name={first} />}
            <PlainText text={message.text ?? ""} />
          </div>
          {pointed.shown && <MessageMenu message={message} mine={mine} choices={choices} onBusy={pointed.setBusy} />}
        </div>
        {(mine || other || moved || crossed) && (
          <div className={cn("mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground", mine && "justify-end")}>
            {mine && <span>{sent}</span>}
            {latest && (
              <span className="inline-flex items-center gap-0.5">
                <Check className="h-3.5 w-3.5" aria-hidden="true" /> Sent
              </span>
            )}
            {other && <span>{other}</span>}
            {moved && <span>Arrived in another order</span>}
            {crossed && <span>Written before this message arrived.</span>}
          </div>
        )}
      </div>
    </article>
  );
});

/** A line that stands for a message without its text. */
function Gone({ message, meId, first }: Readonly<{ message: KeptMessage; meId: string; first: string }>) {
  if (message.is === "DELETED") return <Note icon={Trash2}>{message.from === meId ? "You deleted a message." : `${first} deleted a message.`}</Note>;
  if (message.is === "REMOVED") return <Note icon={Trash2}>Removed by the workspace.</Note>;
  if (message.is === "NEWER") {
    return (
      <Note icon={RefreshCw} warn>
        Update TimeSphere to see this message.{" "}
        <button type="button" className="focus-ring min-h-[24px] font-bold underline" onClick={() => globalThis.location.reload()}>Reload</button>
      </Note>
    );
  }
  return (
    <Note icon={TriangleAlert} warn>
      {message.is === "LOST" ? "This message couldn't be opened here. Ask for it again." : "A message didn't belong here."}
    </Note>
  );
}

/* ---------- One's own that the server hasn't confirmed ---------- */

function whyWords(why: PrivateWhy | null, first: string, block: PrivateChat["view"]["sendBlock"]): string {
  switch (why) {
    case "NOT_SET_UP":
      return `${first} hasn't set up Private chat yet.`;
    case "ALL_CLOSED":
      return `${first} has to open Private chat before they get more messages from you.`;
    case "UNCONFIRMED_DEVICE":
      return `The server named a device for ${first} that ${first} has not confirmed. Try again later. If it goes on, ask ${first}.`;
    case "BUDDY_PRIVATE_BLOCKED":
      return BLOCK_TEXT[block ?? "PERSON_UNAVAILABLE"];
    case "NO_ROOM":
      return "This browser has no space left to store it. Free some space on this device, then try again.";
    case "DAMAGED":
      return "Something on this device couldn't be read or written. Reload the page, then try again.";
    default:
      // A changed number and switched off are said above the text box.
      return "";
  }
}

function Unsent({ to, item, first, block, what }: Readonly<{ to: ChatRef; item: PrivateOutgoing; first: string; block: PrivateChat["view"]["sendBlock"]; what: "Not sent" | "Not deleted" }>) {
  const offline = useOffline();
  // While the warning about the other person's number stands, sending again would only stop again: its own buttons come first.
  const held = usePrivate((s) => {
    const state = s.chats.find((chat) => chat.view.id === to.chatId)?.contact?.state;
    return state === "CHANGED" || state === "DIFFERS";
  });
  const remove = (
    <Button variant="ghost" className="min-h-[44px]" onClick={() => runInBackground(discard(item.id))}>
      <X aria-hidden="true" /> {item.maybeSent ? "Remove here" : "Discard"}
    </Button>
  );
  // Behind one that was stopped: it goes when that one is sent again or taken away.
  if (item.state === "WAITING") {
    return (
      <div className="mt-0.5 grid justify-items-end gap-1">
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="h-3.5 w-3.5" aria-hidden="true" /> Waiting for the one before
        </span>
        {remove}
      </div>
    );
  }
  if (item.state !== "STOPPED") {
    const going = what === "Not deleted" ? "Deleting…" : "Sending…";
    return <span className="mt-0.5 text-xs text-muted-foreground">{offline ? "Waiting to send" : going}</span>;
  }
  const why = whyWords(item.why, first, block);
  const again = () => {
    try {
      retry(to);
    } catch {
      // Switched off meanwhile: the line above the chat says so.
    }
  };
  // Never a flat "Not sent" while it may have arrived.
  const unsure = what === "Not sent" ? "It isn't certain that this was sent." : "It isn't certain that this was deleted.";
  const said = item.maybeSent ? unsure : `${what}.`;
  return (
    <div className="mt-0.5 grid justify-items-end gap-1 text-sm" role="alert">
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-destructive-ink">
        <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {said}
      </span>
      {why && <span className="max-w-[min(420px,100%)] text-right text-xs">{why}</span>}
      <span className="flex flex-wrap justify-end gap-2">
        {!held && (
          <Button variant="outline" className="min-h-[44px]" onClick={again}>
            <RotateCcw aria-hidden="true" /> {item.maybeSent ? "Try again" : "Send again"}
          </Button>
        )}
        {remove}
      </span>
    </div>
  );
}

/* ---------- All of it ---------- */

const day = (iso: string) => new Date(iso).toDateString();
const DayLine = ({ text, fresh = false }: { text: string; fresh?: boolean }) => (
  <div data-line={fresh ? "new" : "day"} className={cn("my-2.5 flex items-center gap-2.5 text-xs font-semibold before:h-px before:flex-1 after:h-px after:flex-1", fresh ? "text-(--buddy-ink) before:bg-primary/50 after:bg-primary/50" : "text-muted-foreground before:bg-border after:bg-border")}>
    {text}
  </div>
);

/** The first of the other person's texts that were not read when the chat was opened. */
function firstUnread({ lines, unread, view }: PrivateChat): string | null {
  const theirs = lines.filter((line) => line.line === "MESSAGE" && line.message.is === "TEXT" && line.message.from === view.person.id);
  const first = unread ? theirs.at(-unread) : undefined;
  return first?.line === "MESSAGE" ? keyOf(first.message) : null;
}

const continues = (previous: KeptMessage | null, message: KeptMessage) =>
  previous?.is === "TEXT" && previous.from === message.from && day(previous.sentAt) === day(message.sentAt) && Date.parse(message.sentAt) - Date.parse(previous.sentAt) < 5 * 60_000;

const KeyLine = ({ note }: Readonly<{ note: KeyNote }>) => (
  <Note icon={note.warn ? RotateCcw : MonitorSmartphone} warn={note.warn}>{note.text}</Note>
);

export function PrivateTimeline({ chat, choices, notes }: Readonly<{ chat: PrivateChat; choices: MessageChoices; notes: KeyNote[] }>) {
  const meId = usePrivate((s) => s.server?.me.id ?? "");
  const { view, lines, outgoing } = chat;
  /** Who is on the screen: the same object while it is the same chat, so that rows are drawn again only when they change. */
  const to = useMemo<ChatRef>(() => ({ chatId: view.id, userId: view.person.id }), [view.id, view.person.id]);
  const first = firstName(view.person.name);
  const [count, setCount] = useState(AT_ONCE);
  const [newLine] = useState(() => firstUnread(chat));
  const [focused, setFocused] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const inside = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  /** The height before earlier lines were added above. */
  const before = useRef<number | null>(null);
  const placed = useRef(false);

  const from = Math.max(0, lines.length - count);
  const shown = lines.slice(from);

  // After every draw on purpose; the state is set once, when the chat is first placed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const at = box.current;
    if (!at) return;
    if (before.current !== null) {
      at.scrollTop += at.scrollHeight - before.current;
      before.current = null;
    } else if (!placed.current) {
      placed.current = true;
      const line = at.querySelector<HTMLElement>('[data-line="new"]');
      if (line && line.offsetTop < at.scrollHeight - at.clientHeight) {
        at.scrollTop = Math.max(0, line.offsetTop - 40);
        atEnd.current = false;
      } else at.scrollTop = at.scrollHeight;
      setAway(!atEnd.current);
    } else if (atEnd.current) at.scrollTop = at.scrollHeight;
  });
  // The warning, the keyboard or a reply bar make the box smaller: whoever is at the end stays there, and nothing covers the last message.
  useLayoutEffect(() => {
    const at = box.current;
    if (!at || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) at.scrollTop = at.scrollHeight;
    });
    observer.observe(at);
    observer.observe(inside.current!);
    return () => observer.disconnect();
  }, []);
  // Sending always brings you to your message.
  const waiting = outgoing.length;
  const waited = useRef(waiting);
  useLayoutEffect(() => {
    if (waiting > waited.current && box.current) {
      atEnd.current = true;
      setAway(false);
      box.current.scrollTop = box.current.scrollHeight;
    }
    waited.current = waiting;
  }, [waiting]);

  const earlier = () => {
    before.current = box.current?.scrollHeight ?? null;
    setCount((now) => now + AT_ONCE);
  };
  const onScroll = () => {
    const at = box.current!;
    atEnd.current = at.scrollHeight - at.scrollTop - at.clientHeight < NEAR_END;
    setAway(!atEnd.current);
    if (at.scrollTop < 120 && from > 0 && before.current === null && placed.current) earlier();
  };
  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const target = event.target as HTMLElement;
    if (!target.matches("[data-message]")) return;
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-message]")];
    const next = all[all.indexOf(target) + (event.key === "ArrowUp" ? -1 : 1)];
    if (!next) return;
    event.preventDefault();
    setFocused(next.dataset.key!);
    next.focus();
  };

  const texts = shown.flatMap((line) => (line.line === "MESSAGE" && line.message.is === "TEXT" ? [line.message] : []));
  const lastMine = texts.filter((one) => one.from === meId).at(-1);
  const newest = texts.at(-1);
  const tabbable = focused ?? (newest && keyOf(newest));
  const sending = outgoing.filter((one) => one.kind === "TEXT");
  const deleting = new Map(outgoing.filter((one) => one.kind === "DELETE").map((one) => [one.deletes, one]));
  const leftOut = lines.flatMap((line) => (line.line === "MESSAGE" && line.message.from === meId && line.message.is === "TEXT" ? [line.message] : [])).at(-1)?.leftOut;

  // The changes of keys stand where they happened.
  const pending = [...notes].sort((a, b) => a.at.localeCompare(b.at));
  if (from > 0 && shown.length) {
    const start = shown.find((line) => line.line === "MESSAGE");
    while (pending.length && start?.line === "MESSAGE" && pending[0].at < start.message.sentAt) pending.shift();
  }
  const notesUpTo = (time: string) => {
    const due: ReactNode[] = [];
    while (pending.length && pending[0].at <= time) {
      const note = pending.shift()!;
      due.push(<KeyLine key={note.key} note={note} />);
    }
    return due;
  };

  let day_ = "";
  let previous: KeptMessage | null = null;
  const drawn = shown.map((line) => {
    if (line.line === "EARLIER") {
      previous = null;
      return (
        <Note key={line.key} icon={History}>
          {line.from === meId ? "There are earlier messages from your other device that this device doesn't have." : `There are earlier messages from ${first} that this device doesn't have.`}
        </Note>
      );
    }
    if (line.line === "MISSING") {
      previous = null;
      return (
        <Note key={line.key} icon={TriangleAlert} warn>
          {line.from === meId ? "A message from your other device is missing here." : `A message from ${first} is missing here.`}
        </Note>
      );
    }
    const { message } = line;
    const key = keyOf(message);
    const newDay = day(message.sentAt) !== day_;
    day_ = day(message.sentAt);
    const fresh = key === newLine;
    const continued = !newDay && !fresh && continues(previous, message);
    previous = message;
    const removal = deleting.get(message.id);
    return (
      <Fragment key={key}>
        {notesUpTo(message.sentAt)}
        {newDay && <DayLine text={dayLabel(message.sentAt)} />}
        {fresh && <DayLine text="New messages" fresh />}
        {message.is === "TEXT" ? (
          <Row
            to={to}
            message={message}
            meId={meId}
            name={view.person.name}
            avatarUrl={view.person.avatarUrl}
            continued={continued}
            latest={message === lastMine && !sending.length}
            clocks={line.clocks}
            moved={line.moved}
            crossed={line.crossed}
            tabbable={key === tabbable}
            choices={choices}
          />
        ) : (
          <Gone message={message} meId={meId} first={first} />
        )}
        {removal && message.from === meId && (
          <div className="flex flex-col items-end">
            <Unsent to={to} item={removal} first={first} block={view.sendBlock} what="Not deleted" />
          </div>
        )}
      </Fragment>
    );
  });

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={box} onScroll={onScroll} onKeyDown={moveFocus} role="log" aria-live="off" aria-label="Messages" tabIndex={0} className="@container focus-ring absolute inset-0 overflow-y-auto overscroll-contain bg-background px-3 py-4 [overflow-anchor:none] sm:px-4">
        {/* At the bottom while there are only a few lines. */}
        <div ref={inside} className="flex min-h-full flex-col justify-end">
          {from > 0 ? (
            <Button variant="ghost" className="mx-auto flex min-h-[44px]" onClick={earlier}>Show earlier messages</Button>
          ) : (
            <Note icon={Lock}>Built so that only your devices and {first}'s can open these messages.</Note>
          )}
          {drawn}
          {notesUpTo("9999")}
          {chat.held && (
            <Note icon={Clock} warn>A message from {first} is waiting. It can't be opened yet.</Note>
          )}
          {chat.notReceived > 0 && (
            <Note icon={TriangleAlert} warn>
              {first} hasn't received your last {chat.notReceived === 1 ? "message" : `${chat.notReceived} messages`}.
            </Note>
          )}
          {Boolean(leftOut) && (
            <Note icon={Clock} warn>
              The server said that {leftOut === 1 ? `one of ${first}'s devices` : `${leftOut} of ${first}'s devices`} can't take more messages from you. Your last message went only to their others. {first} has to open Private chat there to get more.
            </Note>
          )}
          {sending.map((item) => (
            <div key={item.id} className="buddy-rise mt-2 flex flex-col items-end" data-pending={item.state}>
              <div className={cn(OWN_BUBBLE, "max-w-[min(620px,86%)]", item.state === "SENDING" && "opacity-80")}>
                {item.replyTo && <Quote to={to} id={item.replyTo} meId={meId} name={first} />}
                <PlainText text={item.text ?? ""} />
              </div>
              <Unsent to={to} item={item} first={first} block={view.sendBlock} what="Not sent" />
            </div>
          ))}
        </div>
      </div>
      {away && (
        <Button
          variant="secondary"
          className="absolute bottom-2 right-3 rounded-full border border-border shadow-md"
          onClick={() => {
            atEnd.current = true;
            setAway(false);
            box.current!.scrollTop = box.current!.scrollHeight;
          }}
        >
          <ArrowDown aria-hidden="true" /> Jump to newest
        </Button>
      )}
    </div>
  );
}
