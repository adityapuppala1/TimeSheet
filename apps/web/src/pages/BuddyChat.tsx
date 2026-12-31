/**
 * WHAT: the Buddy Chat page. Three panes on a wide screen, two on a tablet with details sliding over, one at a time on a phone.
 * Each chat has an address (/app/chat/42, with ?panel=details, ?panel=library or ?thread=7, and ?message=9 to go to a message), so links and the back button work.
 */
import { MessageSquareText } from "lucide-react";
import type { BuddySearchHit } from "@timesheet/shared";
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { ChatList } from "../components/buddy/ChatList";
import { Conversation } from "../components/buddy/Conversation";
import { DetailsPanel } from "../components/buddy/DetailsPanel";
import { LibraryPanel } from "../components/buddy/files/LibraryPanel";
import { NewChatSheet } from "../components/buddy/NewChatSheet";
import { SearchPanel } from "../components/buddy/SearchPanel";
import { StatusLines } from "../components/buddy/StatusLines";
import { ThreadPanel } from "../components/buddy/ThreadPanel";
import { useFillHeight } from "../components/buddy/use-fill-height";
import { Button } from "../components/ui/button";
import { goToMessage } from "../lib/buddy/engine";
import { useOutage } from "../lib/buddy/outage";
import { scopeTo } from "../lib/buddy/search";
import { useBuddy } from "../lib/buddy/store";
import { runInBackground } from "../lib/run-in-background";
import { useMediaQuery } from "../lib/use-media-query";
import { usePhoneFrame } from "../lib/phone-look";
import "../components/phone/chat/chat.css";
import { cn } from "../lib/utils";

/** When a pane changes, the focus goes with it (on a phone and for the panel, where the old place is gone). `fromList`: the search was
 *  opened from the list of chats, so the focus goes back there. */
function usePaneFocus(box: RefObject<HTMLDivElement | null>, chatId: number | null, panel: boolean, phone: boolean, searching: boolean, fromList: RefObject<boolean>) {
  const last = useRef({ chatId, panel, searching });
  useEffect(() => {
    const before = last.current;
    last.current = { chatId, panel, searching };
    if (before.chatId === chatId && before.panel === panel) return;
    let target: string | null = null;
    if (panel) target = "[data-panel-title]";
    else if (before.searching && before.chatId === chatId && (chatId === null || fromList.current)) target = "[data-search-messages]";
    else if (before.panel || (phone && chatId)) target = "[data-chat-title]";
    else if (phone && before.chatId) target = `[data-chat-row="${before.chatId}"]`;
    if (!target) return;
    const next = setTimeout(() => {
      // Who has just started a chat is in its text box already.
      if (target === "[data-chat-title]" && document.activeElement?.closest(".tiptap")) return;
      // A message that was just gone to keeps the focus.
      if (!document.activeElement?.closest("[data-message]")) box.current?.querySelector<HTMLElement>(target)?.focus();
    }, 60);
    return () => clearTimeout(next);
  }, [box, chatId, panel, phone, searching, fromList]);
}

/** Where a found message is. With room for three panes the results stay beside the chat. */
function hitPath(hit: BuddySearchHit, wide: boolean) {
  let query = wide ? "?panel=search" : "";
  if (hit.threadSeq !== null) query = `?thread=${hit.threadSeq}`;
  return `/app/chat/${hit.chatId}${query}`;
}

/** Escape, unless the message box or a dialog takes it. */
const closesPanel = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && !(e.target as HTMLElement).closest(".tiptap, [role=dialog], [role=alertdialog]");

/** Which third pane the address asks for. */
function paneOf(chatId: number | null, search: URLSearchParams) {
  const threadSeq = chatId && /^\d+$/.test(search.get("thread") ?? "") ? Number(search.get("thread")) : null;
  const details = chatId !== null && search.get("panel") === "details";
  const searching = search.get("panel") === "search";
  const library = chatId !== null && search.get("panel") === "library";
  return { threadSeq, details, searching, library, panel: searching || details || library || threadSeq !== null };
}

/** ?message=9 (with ?thread=7 for a reply): the message a link leads to. A number the server could not know is left alone. */
function messageOf(search: URLSearchParams): number | null {
  const asked = search.get("message") ?? "";
  return /^[1-9]\d{0,9}$/.test(asked) && Number(asked) <= 2_147_483_647 ? Number(asked) : null;
}

/** Goes to the message of the address, once. Who is not in the chat sees "not found", with this part of the address or without it. */
function useLinkedMessage(chatId: number | null, threadSeq: number | null, search: URLSearchParams, setSearch: ReturnType<typeof useSearchParams>[1]) {
  const asked = messageOf(search);
  // Signing in empties the store, and with it where to go.
  const ready = useBuddy((s) => s.meId !== "");
  useEffect(() => {
    if (!ready || chatId === null || asked === null) return;
    goToMessage({ chatId, seq: asked, threadSeq });
    setSearch(
      (now) => {
        now.delete("message");
        return now;
      },
      { replace: true }
    );
  }, [ready, chatId, threadSeq, asked, setSearch]);
}

/** The third pane: the search, a thread, the details, or nothing. */
interface Library {
  open: boolean;
  show: () => void;
  /** Gone to from the library. */
  onShow: (at: { chatId: number; seq: number; threadSeq: number | null }) => void;
}

function sidePane(chatId: number | null, threadSeq: number | null, details: boolean, search: { onOpen: (hit: BuddySearchHit) => void } | null, onClose: () => void, library: Library) {
  if (search) return <SearchPanel chatId={chatId} onClose={onClose} onOpen={search.onOpen} />;
  if (chatId === null) return null;
  if (library.open) return <LibraryPanel key={chatId} chatId={chatId} onClose={onClose} onShow={library.onShow} />;
  if (threadSeq !== null) return <ThreadPanel key={`${chatId}:${threadSeq}`} chatId={chatId} rootSeq={threadSeq} onClose={onClose} />;
  return details ? <DetailsPanel key={chatId} chatId={chatId} onClose={onClose} onLibrary={library.show} /> : null;
}

/** Below a wide screen it slides over the conversation. */
const sideClass = (phone: boolean, wide: boolean) =>
  cn("min-h-0 min-w-0", !phone && "border-l border-border", !phone && !wide && "absolute inset-y-0 right-0 z-20 w-[340px] max-w-full shadow-2xl motion-safe:animate-in motion-safe:slide-in-from-right");

const columns = (phone: boolean, three: boolean) => {
  if (phone) return "grid-cols-1";
  return three ? "grid-cols-[300px_minmax(0,1fr)_320px]" : "grid-cols-[minmax(240px,300px)_minmax(0,1fr)]";
};

/** In the phone design an open chat or panel has the whole screen (`alone`: nothing else stands beside it), without the top bar. */
function usePhoneDesign(alone: boolean) {
  const frame = usePhoneFrame();
  const full = frame && alone;
  return { full, className: cn(frame && "pchat", full && "pchat-full") };
}

function NothingOpen({ onNew }: Readonly<{ onNew?: () => void }>) {
  return (
    <div className="flex min-h-0 flex-col bg-background">
      <StatusLines />
      <div className="grid flex-1 content-center justify-items-center gap-3 p-6 text-center text-muted-foreground">
        <MessageSquareText className="h-10 w-10" aria-hidden="true" />
        <p>Choose a chat to read it.</p>
        {onNew && <Button onClick={onNew}>New chat or group</Button>}
      </div>
    </div>
  );
}

export function BuddyChatPage() {
  const navigate = useNavigate();
  const params = useParams();
  const [search, setSearch] = useSearchParams();
  const chatId = /^\d+$/.test(params.chatId ?? "") ? Number(params.chatId) : null;
  const { threadSeq, details, searching, library, panel } = paneOf(chatId, search);
  useLinkedMessage(chatId, threadSeq, search, setSearch);
  const phone = useMediaQuery("(max-width: 639px)");
  const wide = useMediaQuery("(min-width: 1280px)");
  const writable = useBuddy((s) => Boolean(s.status?.available));
  const [adding, setAdding] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // The page says itself that the server is away, and goes on working.
  useEffect(() => {
    useOutage.setState({ chatPageOpen: true });
    return () => useOutage.setState({ chatPageOpen: false });
  }, []);

  const go = (to: string) => runInBackground(Promise.resolve(navigate(to)));
  const open = (id: number) => go(`/app/chat/${id}`);
  const closePanel = () => setSearch({}, { replace: true });

  const fromList = useRef(false);
  usePaneFocus(box, chatId, panel, phone, searching, fromList);

  /** The search panel, for one chat, or from the list for all. */
  const openSearch = (scope: number | null) => {
    fromList.current = scope === null;
    scopeTo(scope);
    setSearch({ panel: "search" });
  };
  const openHit = (hit: BuddySearchHit) => {
    goToMessage(hit);
    go(hitPath(hit, wide));
  };

  const showLibrary = () => setSearch({ panel: "library" });
  /** From the library to the message: the panel stays where there is room for it beside the chat. */
  const showAt = (at: { seq: number; threadSeq: number | null }) => {
    if (at.threadSeq !== null) setSearch({ thread: String(at.threadSeq) });
    else if (!wide) closePanel();
  };
  const side = sidePane(chatId, threadSeq, details, searching ? { onOpen: openHit } : null, closePanel, { open: library, show: showLibrary, onShow: showAt });
  const showList = !phone || (chatId === null && !side);
  const design = usePhoneDesign(phone && !showList);
  const fill = useFillHeight(box, design.full);
  /** On a phone a panel takes the whole screen. The chat stays under it, so that a reply in progress and the place in it are not lost. */
  const covered = phone && chatId !== null && Boolean(side);
  // Only one that was on screen: a link straight to a panel loads no more than the panel needs.
  const [kept, setKept] = useState<number | null>(null);
  if (!covered && kept !== chatId) setKept(chatId);

  return (
    <div
      ref={box}
      {...fill}
      className={cn("relative grid min-h-0 w-full grid-rows-[minmax(0,1fr)] overflow-hidden bg-card", columns(phone, wide && Boolean(side)), design.className)}
      onKeyDown={(e) => {
        if (side && closesPanel(e)) closePanel();
      }}
    >
      {showList && (
        <div className={cn("flex min-h-0 min-w-0 flex-col", !phone && "border-r border-border")}>
          {chatId === null && phone && <StatusLines />}
          <div className="min-h-0 flex-1">
            <ChatList selected={chatId ?? undefined} onOpen={open} onNew={() => setAdding(true)} onSearch={() => openSearch(null)} />
          </div>
        </div>
      )}
      {chatId !== null && (!covered || kept === chatId) && (
        <div className={cn("flex min-h-0 min-w-0 flex-col", covered && "invisible absolute inset-0")} data-covered={covered || undefined}>
          <Conversation
            key={chatId}
            chatId={chatId}
            covered={covered}
            onBack={phone ? () => go("/app/chat") : undefined}
            onDetails={() => (details ? closePanel() : setSearch({ panel: "details" }))}
            detailsOpen={details}
            onSearch={() => (searching ? closePanel() : openSearch(chatId))}
            searchOpen={searching}
            onThread={(seq) => setSearch({ thread: String(seq) })}
            onLibrary={() => (library ? closePanel() : showLibrary())}
            libraryOpen={library}
          />
        </div>
      )}
      {chatId === null && !phone && <NothingOpen onNew={writable ? () => setAdding(true) : undefined} />}
      {side && <div className={sideClass(phone, wide)}>{side}</div>}
      <NewChatSheet open={adding} onClose={() => setAdding(false)} onOpened={open} />
    </div>
  );
}
