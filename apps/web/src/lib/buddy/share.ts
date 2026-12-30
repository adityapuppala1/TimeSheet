/**
 * WHAT: one live connection for all tabs of one person in one browser. The tab holding the Web Lock reads the stream and passes each
 * event on; when it closes, the lock moves to another tab, which opens its own. Each tab says what it shows, and the holder sends
 * the union. Without Web Locks or BroadcastChannel every tab opens its own.
 *
 * A tab that joins later is told what it missed: that the connection is ready, and who is online. A tab that closes says "gone"; one
 * that dies without a word is forgotten after a while, because every tab repeats what it shows.
 */
import { BUDDY_LIVE, type BuddyLiveEvent } from "@timesheet/shared";
import type { LiveState } from "./stream";

export interface TabView {
  chatIds: number[];
  userIds: string[];
  /** So many of them, from the first one on, are the people of a chat that is open. */
  open?: number;
  /** Nobody has used this tab for a while. */
  idle?: true;
}
type Note =
  /** `to`: for this tab only. */
  | { t: "event"; event: BuddyLiveEvent; to?: string }
  | { t: "state"; state: LiveState }
  | { t: "view"; tab: string; view: TabView }
  | { t: "gone"; tab: string }
  | { t: "hello"; tab: string }
  | { t: "used" };

interface Channel {
  postMessage(data: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}
interface Locks {
  request(name: string, options: { signal: AbortSignal }, callback: () => Promise<void>): Promise<unknown>;
}

/** How often a tab repeats what it shows. Browsers slow the timers of a hidden tab down to one a minute. */
const REPEAT_MS = 30_000;
const SILENT_MS = 150_000;

/** The person is away only when none of their tabs is used. The people of open chats go before those of a list, should there be too many. */
export function unionView(all: Iterable<TabView>): TabView {
  let idle = true;
  const views = [...all];
  const chats = new Set<number>();
  const users = new Set(views.flatMap((view) => view.userIds.slice(0, view.open ?? 0)));
  for (const view of views) {
    view.chatIds.forEach((id) => chats.add(id));
    view.userIds.forEach((id) => users.add(id));
    idle &&= Boolean(view.idle);
  }
  return { chatIds: [...chats].slice(0, BUDDY_LIVE.viewChatsMax), userIds: [...users].slice(0, BUDDY_LIVE.viewPeopleMax), ...(idle && { idle }) };
}

export function shareStream(options: {
  /** One per person, so two accounts never share. */
  key: string;
  tabId: string;
  run: (signal: AbortSignal, emit: { event: (e: BuddyLiveEvent) => void; state: (s: LiveState) => void }) => Promise<void>;
  event: (event: BuddyLiveEvent) => void;
  state: (state: LiveState) => void;
  /** Only the holder of the connection tells the server what is on screen. */
  sendView: (streamId: string, view: TabView) => void;
  locks?: Locks;
  channel?: (name: string) => Channel;
}) {
  const { locks, channel: makeChannel, tabId } = options;
  const channel = locks && makeChannel ? makeChannel(options.key) : null;
  const abort = new AbortController();
  const views = new Map<string, { view: TabView; heard: number }>();
  /** The last of each, for a tab that joins later. */
  let ready: BuddyLiveEvent | null = null;
  let online: BuddyLiveEvent | null = null;
  let own: TabView = { chatIds: [], userIds: [] };
  let holder = false;
  let streamId: string | null = null;
  let state: LiveState = "connecting";
  let sent = "";

  const post = (note: Note) => channel?.postMessage(note);
  const pushView = () => {
    if (!holder || !streamId) return;
    const union = unionView([own, ...[...views.values()].map((v) => v.view)]);
    const text = `${streamId} ${JSON.stringify(union)}`;
    if (text === sent) return;
    sent = text;
    options.sendView(streamId, union);
  };
  const sayOwn = () => {
    if (!holder) post({ t: "view", tab: tabId, view: own });
  };
  const emit = {
    event: (event: BuddyLiveEvent) => {
      if (event.kind === "ready") {
        streamId = event.streamId;
        sent = "";
        ready = event;
        online = null;
      }
      if (event.kind === "online") online = event;
      post({ t: "event", event });
      options.event(event);
      if (event.kind === "ready") pushView();
    },
    state: (next: LiveState) => {
      state = next;
      if (next !== "live") streamId = ready = online = null;
      post({ t: "state", state });
      options.state(next);
    }
  };

  /** What a tab says to the holder of the connection. */
  const hearTab = (note: Note) => {
    if (note.t === "view") {
      views.set(note.tab, { view: note.view, heard: Date.now() });
      pushView();
    } else if (note.t === "gone") {
      views.delete(note.tab);
      pushView();
    } else if (note.t === "hello") {
      post({ t: "state", state });
      for (const event of [ready, online]) if (event) post({ t: "event", event, to: note.tab });
    }
  };
  /** What the holder says to the others. */
  const hearHolder = (note: Note) => {
    if (note.t === "event" && (!note.to || note.to === tabId)) options.event(note.event);
    else if (note.t === "state") options.state(note.state);
  };
  const repeat = () => {
    sayOwn();
    if (!holder) return;
    for (const [tab, { heard }] of views) if (Date.now() - heard > SILENT_MS) views.delete(tab);
    pushView();
  };
  const leave = () => post({ t: "gone", tab: tabId });
  // Back from the browser's back/forward cache: it said "gone" when it went in, and missed everything since.
  const comeBack = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    post({ t: "hello", tab: tabId });
    sayOwn();
  };
  let timer: ReturnType<typeof setInterval> | undefined;

  if (channel) {
    channel.onmessage = ({ data }) => {
      const note = data as Note;
      if (holder) hearTab(note);
      else hearHolder(note);
      if (note.t === "used") window.dispatchEvent(new Event("buddy-used"));
    };
    timer = setInterval(repeat, REPEAT_MS);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", comeBack);
    // A new holder asks everybody what they show.
    post({ t: "hello", tab: tabId });
    locks!
      .request(options.key, { signal: abort.signal }, async () => {
        if (abort.signal.aborted) return;
        holder = true;
        post({ t: "state", state: "connecting" });
        await options.run(abort.signal, emit);
      })
      .catch(() => undefined);
  } else {
    holder = true;
    options.run(abort.signal, emit).catch(() => undefined);
  }

  return {
    setView(view: TabView) {
      own = view;
      if (holder) pushView();
      else sayOwn();
    },
    /** Again, to a holder that has just taken over. */
    sayView: sayOwn,
    /** This tab is being used: a connection paused as "replaced" may be opened again, here or in the tab that holds it. */
    used() {
      post({ t: "used" });
      window.dispatchEvent(new Event("buddy-used"));
    },
    holds: () => holder,
    streamId: () => streamId,
    stop() {
      leave();
      clearInterval(timer);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", comeBack);
      abort.abort();
      channel?.close();
    }
  };
}
export type SharedStream = ReturnType<typeof shareStream>;
