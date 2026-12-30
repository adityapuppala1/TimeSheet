/**
 * WHAT: the messages of one chat, with day lines and the "New messages" line. It stays at the newest message while you are there,
 * holds your place while older ones load above, and offers the way back.
 */
import { ArrowDown, MessagesSquare, RotateCcw, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { BUDDY_FILE_PROBLEM_WORDS, type BuddyChatView, type BuddyMessageView } from "@timesheet/shared";
import { discard, jumpDone, jumpNewest, jumpTo, loadNewer, loadOlder, markRead, openChat, retry } from "../../lib/buddy/engine";
import { badgeText } from "../../lib/buddy/unread";
import { continues, dayLabel, hasRead, withinWindow } from "../../lib/buddy/format";
import type { OutboxItem } from "../../lib/buddy/outbox";
import { refusedNames, sizeText } from "../../lib/buddy/files";
import { useOffline } from "../../lib/buddy/outage";
import { useBuddy } from "../../lib/buddy/store";
import { runInBackground } from "../../lib/run-in-background";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { PendingSends } from "./files/PendingSends";
import { MessageRow, MessageSticker, MessageText, type MessageActions, type RowCan } from "./MessageRow";
import { Dots } from "./parts";
import { SummariseMissed } from "./ai/SummaryPanel";
import { useAiCan } from "./ai/use-ask";
import type { Summary } from "./ai/use-summary";
import { useMayMakeTickets } from "./cards/may-make-tickets";

const NEAR_END = 48;

const Line = ({ text, fresh = false, away = false }: { text: string; fresh?: boolean; away?: boolean }) => (
  <div data-line={fresh ? "new" : "day"} data-away={away || undefined} className={`my-2.5 flex items-center gap-2.5 text-xs font-semibold before:h-px before:flex-1 after:h-px after:flex-1 ${fresh ? "text-(--buddy-ink) before:bg-primary/50 after:bg-primary/50" : "text-muted-foreground before:bg-border after:bg-border"}`}>
    {text}
  </div>
);

export function PendingMessage({ item }: Readonly<{ item: OutboxItem }>) {
  const offline = useOffline();
  const writable = useBuddy((s) => Boolean(s.status?.available));
  return (
    <div className="buddy-rise mt-2 flex flex-col items-end" data-pending={item.state}>
      <div className={cn("w-fit max-w-[min(620px,86%)] opacity-80", !item.sticker && "wrap-anywhere rounded-2xl rounded-tr-sm border border-primary/25 bg-primary/10 px-3 py-2")}>
        {item.files?.map((file, at) => (
          <p key={file.id} className="text-sm font-semibold">
            {file.name} <span className="font-normal text-muted-foreground">{sizeText(file.bytes)}</span>
            {item.refusal && refusedNames(item.refusal, item.files!.map((f) => f.name)).includes(at) && <span className="block text-xs font-medium text-destructive-ink">{BUDDY_FILE_PROBLEM_WORDS[item.refusal]}</span>}
          </p>
        ))}
        {item.html && <MessageText html={item.html} />}
        {item.sticker && <MessageSticker id={item.sticker} sentAt={item.createdAt} />}
      </div>
      {item.state === "failed" ? (
        <div className="flex flex-wrap items-center justify-end gap-2 text-sm text-destructive-ink" role="alert">
          <span>Not sent. {item.problem}</span>
          {writable && (
            <Button variant="outline" onClick={() => retry(item.clientId)}>
              <RotateCcw aria-hidden="true" /> Try again
            </Button>
          )}
          <Button variant="ghost" onClick={() => discard(item.clientId)}>
            <X aria-hidden="true" /> Discard
          </Button>
        </div>
      ) : (
        <span className="mt-0.5 text-xs text-muted-foreground">{item.state === "waiting" && (item.problem || offline) ? "Waiting to send" : "Sending…"}</span>
      )}
    </div>
  );
}

export function capsFor(view: BuddyChatView, message: BuddyMessageView, meId: string, writable: boolean, tickets = false, translate = false): RowCan {
  const mine = message.senderId === meId;
  const block = view.sendBlock;
  // A picture has no words to change, translate or make a ticket of.
  const sticker = message.sticker !== undefined;
  const open = writable && !view.left && !view.archived;
  return {
    react: open && (block === null || block === "ADMINS_ONLY"),
    reply: writable && block === null,
    edit: writable && block === null && mine && !sticker && withinWindow(view.editWindow, message.sentAt),
    remove: open && (view.can.deleteAny || (mine && withinWindow(view.deleteWindow, message.sentAt))),
    whoRead: view.readNames && view.kind === "GROUP",
    // Also out of a chat you can only read: the server asks about the chat it goes to.
    forward: writable && message.kind === "TEXT" && !message.unreadable,
    pin: writable && block === null && message.kind === "TEXT",
    // The words of somebody you blocked stay folded, so they go nowhere either.
    makeTicket: tickets && writable && !view.left && !sticker && message.kind === "TEXT" && !message.unreadable && !message.folded,
    translate: translate && writable && !view.left && !sticker && message.kind === "TEXT" && Boolean(message.html) && !message.unreadable && !message.folded,
    report: !mine && message.kind === "TEXT"
  };
}

/** The same answer is the same object, so that a row is drawn again only when what it may do changes. */
export function useStableCaps() {
  const [cache] = useState(() => new Map<string, RowCan>());
  return (can: RowCan) => {
    const key = [can.react, can.reply, can.edit, can.remove, can.whoRead, can.report, can.forward, can.pin, can.makeTicket, can.translate].map(Boolean).join();
    if (!cache.has(key)) cache.set(key, can);
    return cache.get(key)!;
  };
}

/** Is the end of the newest message on screen? */
function endInView(box: HTMLElement) {
  const last = [...box.querySelectorAll<HTMLElement>("[data-seq]")].at(-1);
  return Boolean(last) && last!.offsetTop + last!.offsetHeight <= box.scrollTop + box.clientHeight + 8;
}

/** The newest of these threads whose first message is not on screen, or not loaded. */
function threadOffScreen(box: HTMLElement, news: Record<number, number> = {}): number | null {
  const onScreen = (seq: string) => {
    const el = box.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
    if (!el) return false;
    // Its reply button is at the bottom of the row.
    const bottom = el.offsetTop + el.offsetHeight;
    return bottom >= box.scrollTop && bottom <= box.scrollTop + box.clientHeight + 8;
  };
  const off = Object.entries(news).filter(([seq]) => !onScreen(seq)).sort((a, b) => b[1] - a[1]);
  return off.length ? Number(off[0][0]) : null;
}

/** Where the reader is: following the newest message or on the way to it, or at the message `at`. */
interface Place {
  atEnd: boolean;
  goingToEnd: boolean;
  at: { seq: string; offset: number } | null;
}

const nearEnd = (box: HTMLElement) => box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END;
const hidden = () => document.visibilityState === "hidden";

/** Where a chat opens: at the line when what follows it does not fit, otherwise at the end. True at the end. */
function openAt(box: HTMLElement, line: HTMLElement | null) {
  if (line && line.offsetTop < box.scrollHeight - box.clientHeight) {
    box.scrollTop = Math.max(0, line.offsetTop - 40);
    return false;
  }
  box.scrollTop = box.scrollHeight;
  return true;
}

/** To the end, or to this line when what follows it does not fit. True at the end. */
function showEnd(box: HTMLElement, lineAt: string) {
  const line = box.querySelector<HTMLElement>(lineAt);
  const fits = !line || line.offsetTop >= box.scrollHeight - box.clientHeight;
  box.scrollTop = fits ? box.scrollHeight : Math.max(0, line.offsetTop - 40);
  return fits;
}

/** `covered`: another panel lies over it. Then nobody sees it, as in a hidden tab. */
export function Timeline({ chatId, covered = false, summary, actions }: Readonly<{ chatId: number; covered?: boolean; summary?: Summary; actions: Omit<MessageActions, "jumpTo" | "tapped"> }>) {
  const view = useBuddy((s) => s.views[chatId]);
  const win = useBuddy((s) => s.windows[chatId]);
  const people = useBuddy((s) => s.people);
  const meId = useBuddy((s) => s.meId);
  const writable = useBuddy((s) => Boolean(s.status?.available));
  const tickets = useMayMakeTickets();
  const { translate } = useAiCan();
  const reads = useBuddy((s) => s.reads[chatId]);
  const allPending = useBuddy((s) => s.outbox);
  const pending = allPending.filter((i) => i.chatId === chatId && !i.threadSeq);
  const waitingFiles = useBuddy((s) => s.pending[chatId]?.filter((p) => !p.threadSeq).length ?? 0);

  const scroller = useRef<HTMLDivElement>(null);
  /** In the hidden tab, or under another panel. */
  const isCovered = useRef(covered);
  useLayoutEffect(() => {
    isCovered.current = covered;
  }, [covered]);
  const unseen = useCallback(() => hidden() || isCovered.current, []);
  /** At the newest message, and following it. */
  const atEnd = useRef(true);
  const anchor = useRef<Place["at"]>(null);
  /** The opening (`openId`) it was placed for: at the first unread message, or at the end. */
  const placed = useRef<number | null>(null);
  /** On the way to the newest message, which may still have to load. */
  const goingToEnd = useRef(false);
  /** Where the reader was before a jump that is not done yet. "opening": the chat was opened for it, so nowhere. */
  const cameFrom = useRef<Place | "opening" | null>(null);
  const [away, setAway] = useState(false);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [openRow, setOpenRow] = useState<number | null>(null);
  const news = useBuddy((s) => s.threadNews[chatId]);
  const moreThreads = useBuddy((s) => s.threadMore[chatId]);
  /** A search hit or a notice of this chat, not in a thread. */
  const jump = useBuddy((s) => (s.jump?.chatId === chatId && s.jump.threadSeq === null ? s.jump : null));
  const [unseenThread, setUnseenThread] = useState<number | null>(null);
  /** The newest message there was when the tab was hidden: the line then stands before what came after it. */
  const [awayAfter, setAwayAfter] = useState<number | null>(null);
  // What was held before this opening is not shown yet: its place and its line would be those of last time.
  const [before] = useState(win?.openId ?? 0);
  const opened = Boolean(win && win.openId !== before);

  const messages = (opened && win?.messages) || [];
  const loaded = Boolean(win && opened && !win.loading && !win.error);

  const remember = useCallback(() => {
    const box = scroller.current;
    if (!box) return;
    const first = [...box.querySelectorAll<HTMLElement>("[data-seq]")].find((el) => el.offsetTop + el.offsetHeight > box.scrollTop);
    anchor.current = first ? { seq: first.dataset.seq!, offset: first.offsetTop - box.scrollTop } : null;
  }, []);

  const read = useCallback(() => {
    const box = scroller.current;
    if (!box || !loaded || !view || !atEnd.current || unseen() || win.newerMore || !endInView(box)) return;
    // On the way to a message further back: what is at the end has not been looked at.
    const to = useBuddy.getState().jump;
    if (to?.chatId === chatId && to.threadSeq === null) return;
    // Up to what has arrived here, and no further: the server may know of more.
    if (win.coveredSeq > view.lastReadSeq) runInBackground(markRead(chatId, win.coveredSeq));
  }, [chatId, loaded, view, win, unseen]);

  // After every change: stay at the end, or keep the same message in the same place.
  // It has to run after every draw; the one state it sets is set once, guarded by `placed`.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box || !loaded) return;
    if (goingToEnd.current && !win?.newerMore) {
      goingToEnd.current = false;
      atEnd.current = true;
    }
    if (placed.current !== win!.openId) {
      placed.current = win!.openId;
      setAwayAfter(unseen() ? win!.openedLastSeq : null);
      const line = box.querySelector<HTMLElement>('[data-line="new"]');
      // On the way to a message, or at the first unread one, or at the end.
      atEnd.current = !jump && openAt(box, line);
      cameFrom.current = jump ? "opening" : null;
      setAway(!atEnd.current);
    } else if (atEnd.current && !unseen()) {
      // Not while it can't be seen: nobody sees it, and what arrives must not pass by unread.
      box.scrollTop = box.scrollHeight;
    } else if (anchor.current) {
      const el = box.querySelector<HTMLElement>(`[data-seq="${anchor.current.seq}"]`);
      if (el) box.scrollTop = el.offsetTop - anchor.current.offset;
    }
    remember();
    setUnseenThread(threadOffScreen(box, news));
  });

  // The box gets smaller when the keyboard opens or a reply bar appears.
  useEffect(() => {
    const box = scroller.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current && !unseen()) box.scrollTop = box.scrollHeight;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [unseen]);

  const toNewest = useCallback(() => {
    goingToEnd.current = true;
    cameFrom.current = null;
    runInBackground(jumpNewest(chatId));
  }, [chatId]);

  // Sending always brings you to your message.
  const pendingCount = pending.length + waitingFiles;
  const previousPending = useRef(pendingCount);
  useLayoutEffect(() => {
    if (pendingCount > previousPending.current && scroller.current) {
      atEnd.current = true;
      setAway(false);
      scroller.current.scrollTop = scroller.current.scrollHeight;
      if (win?.newerMore) toNewest();
    }
    previousPending.current = pendingCount;
  }, [pendingCount, toNewest, win?.newerMore]);

  /** Hidden or covered now, or seen again. */
  const turned = useCallback(() => {
    const box = scroller.current;
    if (unseen()) {
      const newest = useBuddy.getState().windows[chatId]?.messages.at(-1)?.seq ?? null;
      // A line that was never reached stays where it is.
      setAwayAfter((now) => (atEnd.current || now === null ? newest : now));
      return;
    }
    // Back again, and it was following the end.
    if (box && atEnd.current && placed.current !== null) {
      if (!showEnd(box, '[data-line="new"][data-away]')) {
        atEnd.current = false;
        setAway(true);
      }
      // The next draw holds this place, not the one from before.
      remember();
    }
    read();
  }, [chatId, read, remember, unseen]);
  const wasCovered = useRef(covered);
  useLayoutEffect(() => {
    if (wasCovered.current === covered) return;
    wasCovered.current = covered;
    turned();
  }, [covered, turned]);

  useEffect(() => {
    read();
    const seen = () => read();
    window.addEventListener("focus", seen);
    document.addEventListener("visibilitychange", turned);
    return () => {
      window.removeEventListener("focus", seen);
      document.removeEventListener("visibilitychange", turned);
    };
  }, [read, turned]);

  /** Where the box stands now: at the end it follows the chat, and what is there counts as read. */
  const takePlace = () => {
    const box = scroller.current;
    if (!box || !win || !loaded) return;
    atEnd.current = nearEnd(box) && !win.newerMore;
    setAway(!atEnd.current);
    remember();
    setUnseenThread(threadOffScreen(box, news));
    if (atEnd.current) read();
  };
  const latestTakePlace = useRef(takePlace);
  useLayoutEffect(() => {
    latestTakePlace.current = takePlace;
  });

  const onScroll = () => {
    const box = scroller.current;
    if (!box || !win || !loaded) return;
    takePlace();
    if (box.scrollTop < 240 && win.olderMore) runInBackground(loadOlder(chatId));
    if (nearEnd(box) && win.newerMore) runInBackground(loadNewer(chatId));
  };

  /** The newest message somebody chose to go to: an earlier one that loads later is no longer wanted. */
  const going = useRef(0);
  const goBack = useCallback(() => {
    const [box, from] = [scroller.current, cameFrom.current];
    cameFrom.current = null;
    // Sent something or went to the newest meanwhile: that counts more.
    if (!box || !from || atEnd.current || goingToEnd.current) return;
    if (from === "opening") return runInBackground(openChat(chatId));
    if (from.goingToEnd) return toNewest();
    atEnd.current = from.atEnd;
    anchor.current = from.at;
    // Not while it can't be seen: coming back shows the end, and what came meanwhile (turned).
    if (from.atEnd && unseen()) return;
    const el = from.at && box.querySelector<HTMLElement>(`[data-seq="${from.at.seq}"]`);
    if (from.atEnd) box.scrollTop = box.scrollHeight;
    else if (el) box.scrollTop = el.offsetTop - from.at!.offset;
    latestTakePlace.current();
  }, [chatId, toNewest, unseen]);
  const goTo = useCallback(
    (seq: number) => {
      const mine = ++going.current;
      cameFrom.current ??= { atEnd: atEnd.current, goingToEnd: goingToEnd.current, at: anchor.current };
      atEnd.current = false;
      goingToEnd.current = false;
      anchor.current = null;
      // Once it is drawn: bring it into view, focus it and mark it for a moment.
      const reveal = () => {
        if (mine !== going.current) return;
        const el = scroller.current?.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
        if (!el) {
          // Older than what this person may see, taken away, or never there: the same words.
          const held = useBuddy.getState().windows[chatId];
          if (held && !held.loading && !held.error) {
            toast.info("This message was not found.");
            goBack();
          }
          cameFrom.current = null;
          return;
        }
        cameFrom.current = null;
        el.scrollIntoView({ block: "center" });
        el.focus({ preventScroll: true });
        setHighlight(seq);
        // A short chat does not scroll, so nothing else would say that this is the end.
        latestTakePlace.current();
        setTimeout(setHighlight, 2000, null);
      };
      runInBackground(jumpTo(chatId, seq).then(() => requestAnimationFrame(reveal)));
    },
    [chatId, goBack]
  );

  // Once the chat stands where it was opened, go on to the message asked for.
  useEffect(() => {
    if (covered || !jump || !loaded || placed.current !== win!.openId) return;
    jumpDone();
    goTo(jump.seq);
  }, [covered, jump, loaded, win, goTo]);

  const toEnd = () => {
    atEnd.current = true;
    setAway(false);
    if (win?.newerMore) toNewest();
    else if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    read();
  };

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const target = event.target as HTMLElement;
    if (!target.matches("[data-message]")) return;
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-message]")];
    const next = all[all.indexOf(target) + (event.key === "ArrowUp" ? -1 : 1)];
    if (!next) return;
    event.preventDefault();
    setFocused(Number(next.dataset.seq));
    next.focus();
  };

  // Stable, so that rows are drawn again only when they change.
  const rowActions = useRef<MessageActions>({ ...actions, jumpTo: goTo, tapped: () => {} });
  useLayoutEffect(() => {
    Object.assign(rowActions.current, actions, { jumpTo: goTo, tapped: (seq: number) => setOpenRow((now) => (now === seq ? null : seq)) });
  });

  const openedRead = win?.openedReadSeq ?? 0;
  const openedLast = win?.openedLastSeq ?? 0;
  const others = (m: BuddyMessageView) => m.senderId !== meId && m.kind === "TEXT";
  const firstAway = awayAfter === null ? undefined : messages.find((m) => m.seq > awayAfter && others(m))?.seq;
  const firstNew = firstAway ?? messages.find((m) => m.seq > openedRead && m.seq <= openedLast && others(m))?.seq;
  const lastMine = [...messages].reverse().find((m) => m.senderId === meId && !m.deleted)?.seq;
  const lastFocusable = [...messages].reverse().find((m) => m.kind === "TEXT")?.seq;
  const stableCaps = useStableCaps();

  return (
    <>
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} onKeyDown={moveFocus} role="log" aria-live="off" aria-label="Messages" tabIndex={0} className="@container focus-ring absolute inset-0 overflow-y-auto overscroll-contain bg-background px-3 py-4 [overflow-anchor:none] sm:px-4">
        {!messages.length && !loaded && !win?.error && <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Dots /> Loading messages…</p>}
        {win?.error && (
          <div className="grid justify-items-center gap-2 text-sm" role="alert">
            <p>{win.error}</p>
            <Button variant="outline" onClick={() => runInBackground(openChat(chatId))}>Try again</Button>
          </div>
        )}
        {loaded && win.olderMore && (
          <Button variant="ghost" className="mx-auto flex" onClick={() => runInBackground(loadOlder(chatId))}>Show earlier messages</Button>
        )}
        {loaded && !messages.length && !pending.length && !waitingFiles && <p className="pt-8 text-center text-sm text-muted-foreground">No messages yet.</p>}
        {view &&
          messages.map((message, i) => {
            const previous = messages[i - 1];
            const newDay = !previous || new Date(previous.sentAt).toDateString() !== new Date(message.sentAt).toDateString();
            const isNew = message.seq === firstNew;
            let readCount: number | null = null;
            if (message.seq === lastMine && message.readCount !== null) {
              readCount = view.readNames && reads ? reads.filter((r) => r.userId !== meId && hasRead(r, message.seq)).length : message.readCount;
            }
            return (
              <Fragment key={message.seq}>
                {newDay && <Line text={dayLabel(message.sentAt)} />}
                {isNew && <Line text="New messages" fresh away={message.seq === firstAway} />}
                {isNew && summary && <SummariseMissed summary={summary} afterSeq={message.seq - 1} />}
                <MessageRow
                  message={message}
                  people={people}
                  meId={meId}
                  direct={view.kind === "DIRECT"}
                  continued={!newDay && !isNew && continues(previous, message)}
                  can={stableCaps(capsFor(view, message, meId, writable, tickets, translate))}
                  actions={rowActions.current}
                  readCount={readCount}
                  highlighted={highlight === message.seq}
                  tabbable={message.seq === (focused ?? lastFocusable)}
                  open={openRow === message.seq}
                  newReplies={news?.[message.seq] !== undefined}
                />
              </Fragment>
            );
          })}
        {(loaded || win?.error) && !win?.newerMore && <PendingSends chatId={chatId} />}
        {(loaded || win?.error) && !win?.newerMore && pending.map((item) => <PendingMessage key={item.clientId} item={item} />)}
      </div>
      {away && loaded && (
        <Button variant="secondary" className="absolute bottom-2 right-3 rounded-full border border-border shadow-md" onClick={toEnd}>
          <ArrowDown aria-hidden="true" /> Jump to newest
          {view && view.unread > 0 ? ` (${badgeText(view.unread)})` : ""}
        </Button>
      )}
    </div>
    {loaded && actions.thread && unseenThread !== null && (
      <div className="flex flex-wrap items-center gap-2 border-t border-border bg-primary/10 px-3 py-1.5 text-sm font-medium" role="status" data-thread-news>
        <MessagesSquare className="h-4 w-4 shrink-0 text-(--buddy-ink)" aria-hidden="true" />
        <span className="min-w-0 flex-1">{moreThreads ? "New replies in threads, some further back" : "New replies in a thread"}</span>
        <Button variant="outline" onClick={() => actions.thread?.(unseenThread)}>Open</Button>
      </div>
    )}
    </>
  );
}
