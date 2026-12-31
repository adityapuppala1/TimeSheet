/**
 * WHAT: the private chats among the others in the list of chats (priv-02), and the notice "New message from Asha". Both are loaded late by the parts of
 * Buddy Chat that every page has, and only where Private chat is there for the person. What is shown comes from memory and stays there.
 */
import { CircleAlert, Lock } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { useLocation, useMatch, useNavigate } from "react-router";
import { onArrived, usePrivate, type PrivateChat } from "../../../lib/buddy/private";
import { useBuddyShell } from "../../../lib/buddy-shell";
import { firstName, listTime } from "../../../lib/buddy/format";
import { useBuddy } from "../../../lib/buddy/store";
import { badgeText } from "../../../lib/buddy/unread";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { toast } from "../../ui/toaster";
import { PersonAvatar } from "../parts";

export interface PrivateRow {
  key: string;
  name: string;
  /** For the order among the other chats. */
  at: string;
  /** Something new in it; never what. */
  unread: boolean;
  row: ReactNode;
}

const ROW = "focus-ring grid min-h-[58px] w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-muted";

/** The newest line, as it is on this device. */
function preview({ lines, outgoing }: PrivateChat, personId: string): { words: string; notSent?: boolean; own?: boolean } {
  const stopped = outgoing.find((one) => one.state === "STOPPED");
  if (stopped) return { words: stopped.maybeSent ? "Message may not have been sent" : "Message not sent", notSent: true };
  const waiting = outgoing.filter((one) => one.kind === "TEXT").at(-1);
  if (waiting) return { words: waiting.text ?? "", own: true };
  for (let at = lines.length - 1; at >= 0; at--) {
    const line = lines[at];
    if (line.line !== "MESSAGE") continue;
    if (line.message.is === "DELETED") return { words: "Message deleted" };
    if (line.message.is === "REMOVED") return { words: "Removed by the workspace" };
    if (line.message.is === "TEXT") return { words: line.message.text ?? "", own: line.message.from !== personId };
  }
  return { words: "No messages yet" };
}

function Row({ chat, selected, onOpen }: Readonly<{ chat: PrivateChat; selected: boolean; onOpen: () => void }>) {
  const { person, lastMessageAt, id } = chat.view;
  const last = preview(chat, person.id);
  const unread = chat.unread > 0;
  return (
    <button type="button" data-private-row={id} onClick={onOpen} aria-current={selected ? "true" : undefined} className={cn(ROW, selected && "bg-primary/10 hover:bg-primary/10")}>
      <PersonAvatar name={person.name} url={person.avatarUrl} />
      <span className="min-w-0">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={cn("truncate font-semibold", unread && "font-extrabold")}>{person.name}</span>
          <Lock className="h-3.5 w-3.5 shrink-0 text-(--buddy-ink)" aria-hidden="true" />
          <span className="sr-only">Private chat</span>
        </span>
        {last.notSent ? (
          <span className="flex items-center gap-1 text-sm font-semibold text-destructive-ink">
            <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {last.words}
          </span>
        ) : (
          <span className={cn("block truncate text-sm text-muted-foreground", unread && "text-foreground")}>
            {last.own && "You: "}
            <span translate="no">{last.words.slice(0, 200)}</span>
          </span>
        )}
      </span>
      <span className="grid justify-items-end gap-1 text-xs text-muted-foreground">
        <span>{listTime(lastMessageAt)}</span>
        {unread && (
          <span className="grid h-[22px] min-w-[22px] place-items-center rounded-full bg-primary px-1.5 text-xs font-bold text-primary-foreground">
            {badgeText(chat.unread)}
            <span className="sr-only"> unread</span>
          </span>
        )}
      </span>
    </button>
  );
}

/** Before Private chat is open in this tab nothing of it is known: one row that leads there. */
function Closed({ onOpen }: Readonly<{ onOpen: () => void }>) {
  const waiting = useBuddyShell((s) => Boolean(s.private?.waiting));
  return (
    <button type="button" data-private-open onClick={onOpen} className={ROW}>
      <span className="grid h-[38px] w-[38px] place-items-center rounded-full bg-primary/10 text-(--buddy-ink)" aria-hidden="true">
        <Lock className="h-4 w-4" />
      </span>
      <span className="min-w-0">
        <span className="block truncate font-semibold">Private chats</span>
        <span className="block truncate text-sm text-muted-foreground">Open them on this device</span>
      </span>
      {waiting && (
        <span className="h-2 w-2 rounded-full bg-primary">
          <span className="sr-only">Something new</span>
        </span>
      )}
    </button>
  );
}

/** Hands the list its private rows. `canStart`: a new private chat can be made at the moment. */
export function WithPrivateRows({ children }: Readonly<{ children: (rows: PrivateRow[], canStart: boolean) => ReactNode }>) {
  const chats = usePrivate((s) => s.chats);
  const phase = usePrivate((s) => s.phase);
  const stopped = usePrivate((s) => s.server?.mode === "STOPPED");
  const waiting = useBuddyShell((s) => Boolean(s.private?.waiting));
  const navigate = useNavigate();
  const shown = Number(useMatch("/app/chat/private/:chatId")?.params.chatId);
  const onPrivatePage = useLocation().pathname.startsWith("/app/chat/private");
  const open = (to: string) => runInBackground(Promise.resolve(navigate(to)));

  let rows: PrivateRow[] = chats.map((chat) => ({
    key: `private-${chat.view.id}`,
    name: chat.view.person.name,
    at: chat.view.lastMessageAt ?? "",
    unread: chat.unread > 0,
    row: <Row chat={chat} selected={chat.view.id === shown} onOpen={() => open(`/app/chat/private/${chat.view.id}`)} />
  }));
  if (phase !== "OPEN" && !onPrivatePage) rows = [{ key: "private", name: "Private chats", at: "", unread: waiting, row: <Closed onOpen={() => open("/app/chat/private")} /> }];
  return <>{children(rows, !stopped)}</>;
}

/**
 * "New message from Asha", never the text. Whoever looks at that chat hears it, everybody else gets the short notice, which screen readers say too.
 */
export function PrivateArrivals() {
  const navigate = useNavigate();
  const shown = Number(useMatch("/app/chat/private/:chatId")?.params.chatId);
  const latest = useRef({ navigate, shown });
  useEffect(() => {
    latest.current = { navigate, shown };
  });
  useEffect(
    () =>
      onArrived(({ chatId }) => {
        const name = usePrivate.getState().chats.find((chat) => chat.view.id === chatId)?.view.person.name;
        const text = name ? `New message from ${firstName(name)}` : "You have a new message.";
        if (latest.current.shown === chatId && document.visibilityState !== "hidden") {
          useBuddy.setState((s) => ({ announce: { n: s.announce.n + 1, text } }));
          return;
        }
        toast.info(text, { id: `private-${chatId}`, action: { label: "Open", onClick: () => runInBackground(Promise.resolve(latest.current.navigate(`/app/chat/private/${chatId}`))) } });
      }),
    []
  );
  return null;
}
