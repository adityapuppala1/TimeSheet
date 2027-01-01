/**
 * WHAT: everything of Buddy Chat that runs on every page once it is on: the engine with its live connection, what screen readers
 * hear about new messages, and the small chat window. Unmounted at sign-out, and started afresh for the next person.
 */
import { useQueryClient } from "@tanstack/react-query";
import { Maximize2, SquarePen, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { BuddyNotice } from "@timesheet/shared";
import { backOnline, goToMessage, isJumpPlace, isReading, jumpDone, onContacts, onNotify, start, stop, unsentCount } from "../../lib/buddy/engine";
import { showNotice } from "../../lib/buddy/notice-toasts";
import { considerNotice, type NoticeLocks } from "../../lib/buddy/notices";
import { useOffline } from "../../lib/buddy/outage";
import { useBuddy, type Jump } from "../../lib/buddy/store";
import { runInBackground } from "../../lib/run-in-background";
import { useBuddyShell, useBuddyStatus, useRulesAsked } from "../../lib/buddy-shell";
import { useMediaQuery } from "../../lib/use-media-query";
import { cn } from "../../lib/utils";
import { useAuthStore } from "../../store/auth";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { toast } from "../ui/toaster";
import { ChatList } from "./ChatList";
import { ChatRules } from "./ChatRules";
import { Conversation } from "./Conversation";
import { BUDDY_CONTACTS_KEY } from "./keys";
import { NewChatSheet } from "./NewChatSheet";
import { IconButton } from "./parts";
import { StatusLines } from "./StatusLines";
import { ThreadPanel } from "./ThreadPanel";
import { useAboveKeyboard } from "./use-fill-height";
import { LatePrivateArrivals } from "./private/late";

function Announcer() {
  const announce = useBuddy((s) => s.announce);
  return (
    <div className="sr-only" role="status" aria-live="polite" data-buddy-announce>
      <span key={announce.n}>{announce.text}</span>
    </div>
  );
}

const placeOf = (notice: BuddyNotice) => `/app/chat/${notice.chatId}` + (notice.threadSeq === null ? "" : `?thread=${notice.threadSeq}`);

function goToNotice(notice: BuddyNotice, open: (path: string) => unknown) {
  goToMessage(notice);
  runInBackground(Promise.resolve(open(placeOf(notice))));
}

/** A message somebody was on the way to is given up when they leave the place where it would appear. */
function useJumpGivenUp() {
  const jump = useBuddy((s) => s.jump);
  const { pathname, search } = useLocation();
  const reached = useRef<Jump | null>(null);
  useEffect(() => {
    if (!jump) return;
    if (isJumpPlace(jump, pathname, search)) reached.current = jump;
    else if (reached.current === jump) jumpDone();
  }, [jump, pathname, search]);
}

/** The short notice for a direct message or a mention. The server decides whether there is one; one window shows it. */
function useNotices(meId: string | undefined) {
  const navigate = useNavigate();
  const go = useRef(navigate);
  useEffect(() => {
    go.current = navigate;
  });
  useEffect(() => {
    if (!meId) return;
    const show = (notice: BuddyNotice) => {
      // Not after a sign-out meanwhile.
      if (useAuthStore.getState().user?.id === meId) showNotice(notice, () => goToNotice(notice, go.current));
    };
    return onNotify((chatId, seq) =>
      runInBackground(
        considerNotice({
          meId,
          chatId,
          seq,
          reading: () => isReading(chatId),
          fetch: buddyChatApi.notice,
          locks: navigator.locks as unknown as NoticeLocks | undefined,
          show
        })
      )
    );
  }, [meId]);
}

function Dock() {
  const navigate = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const [chatId, setChatId] = useState<number | null>(null);
  const [thread, setThread] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const above = useAboveKeyboard(box, useMediaQuery("(max-width: 639px)"));
  const writable = useBuddy((s) => Boolean(s.status?.available));
  const rules = useRulesAsked();
  const close = () => useBuddyShell.setState({ dockOpen: false });
  const expand = () => {
    close();
    runInBackground(Promise.resolve(navigate(chatId ? `/app/chat/${chatId}` : "/app/chat")));
  };
  const closeThread = () => {
    setThread(null);
    box.current?.focus();
  };
  const open = (id: number) => {
    setThread(null);
    setChatId(id);
  };
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => before?.focus();
  }, []);

  let body;
  // "Read the rules" in an open chat brings them here, and the chat is there again afterwards.
  if (chatId && rules !== "SHOW") {
    const covered = thread !== null;
    body = (
      <>
        {/* It stays under the thread, so that its summary, a reply in progress and the place in it are not lost. */}
        <div className={cn("flex min-h-0 flex-1 flex-col", covered && "invisible absolute inset-0")} data-covered={covered || undefined}>
          <Conversation key={chatId} chatId={chatId} covered={covered} onBack={() => setChatId(null)} onThread={setThread} onExpand={expand} onClose={close} />
        </div>
        {covered && <ThreadPanel key={`${chatId}:${thread}`} chatId={chatId} rootSeq={thread} onClose={closeThread} />}
      </>
    );
  } else {
    body = (
      <>
        <div className="flex items-center gap-1 border-b border-border py-1.5 pl-3 pr-2">
          <h2 className="min-w-0 flex-1 truncate font-bold">Buddy Chat</h2>
          {writable && rules === null && <IconButton icon={SquarePen} label="New chat or group" onClick={() => setAdding(true)} />}
          <IconButton icon={Maximize2} label="Open the full page" onClick={expand} />
          <IconButton icon={X} label="Close the chat window" onClick={close} />
        </div>
        {rules === "SHOW" ? <ChatRules /> : <><StatusLines /><ChatList compact onOpen={open} /></>}
      </>
    );
  }
  return (
    <div
      ref={box}
      {...above}
      role="dialog"
      data-buddy-layer
      aria-label="Buddy Chat window"
      tabIndex={-1}
      onKeyDown={(e) => {
        // Menus and the message box take Escape first.
        if (e.key === "Escape" && !e.defaultPrevented && !(e.target as HTMLElement).closest(".tiptap")) close();
      }}
      className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-card sm:inset-auto sm:bottom-4 sm:right-4 sm:h-[min(600px,calc(100dvh-5rem))] sm:w-[390px] sm:rounded-xl sm:border sm:border-border sm:shadow-2xl"
    >
      {body}
      <NewChatSheet open={adding} onClose={() => setAdding(false)} onOpened={open} />
    </div>
  );
}

export function BuddyRuntime() {
  const meId = useAuthStore((s) => s.user?.id);
  const { data: status, refetch } = useBuddyStatus();
  const onPage = useLocation().pathname.startsWith("/app/chat");
  const dockOpen = useBuddyShell((s) => s.dockOpen);
  const privately = useBuddyShell((s) => s.private !== null);

  useNotices(meId);
  useJumpGivenUp();
  const offline = useOffline();
  const queryClient = useQueryClient();

  useEffect(
    () => () => {
      // Chat went away for somebody who is still here, for instance with the role: say what is lost with it.
      const lost = unsentCount();
      const stillHere = Boolean(meId) && useAuthStore.getState().user?.id === meId;
      if (lost && stillHere) toast.error(lost === 1 ? "Buddy Chat is no longer available. One message was not sent." : `Buddy Chat is no longer available. ${lost} messages were not sent.`);
      stop(false, !stillHere);
    },
    [meId]
  );
  // On every page: the details of a direct chat and the small window show the buddies too.
  useEffect(
    () =>
      onContacts(() => {
        runInBackground(queryClient.invalidateQueries({ queryKey: BUDDY_CONTACTS_KEY }));
        runInBackground(queryClient.invalidateQueries({ queryKey: ["buddy", "people"] }));
      }),
    [queryClient]
  );
  const wasOffline = useRef(offline);
  useEffect(() => {
    if (wasOffline.current && !offline) backOnline();
    wasOffline.current = offline;
  }, [offline]);
  useEffect(() => {
    if (meId && status) start({ meId, status, recheck: async () => (await refetch()).data });
  }, [meId, status, refetch]);
  // The page takes over from the small window.
  useEffect(() => {
    if (onPage) useBuddyShell.setState({ dockOpen: false });
  }, [onPage]);

  return (
    <>
      <Announcer />
      {privately && <LatePrivateArrivals />}
      {dockOpen && !onPage && <Dock />}
    </>
  );
}
