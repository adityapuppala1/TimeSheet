/** WHAT: the chats: Favourites, Groups, Direct messages, filtered by name. */
import { Bell, BellOff, CircleAlert, Lock, Search, ShieldAlert, SquarePen, UserPlus } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { BUDDY_INVESTIGATIONS_PAGE, type BuddyChatSummary } from "@timesheet/shared";
import { useBuddyShell } from "../../lib/buddy-shell";
import { loadList } from "../../lib/buddy/engine";
import { listTime, previewText } from "../../lib/buddy/format";
import { showsInvestigations, useInvestigationsAccess } from "../../lib/buddy/investigations";
import { useBuddy } from "../../lib/buddy/store";
import { badgeText } from "../../lib/buddy/unread";
import { runInBackground } from "../../lib/run-in-background";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NotificationChoices } from "./NotificationChoices";
import { ChatAvatar, IconButton, PresenceWords } from "./parts";
import { usePeopleShown } from "./use-chat-open";
import { useReportsWaiting } from "./use-reports-waiting";
import { LatePrivateRows } from "./private/late";
import type { PrivateRow } from "./private/PrivateList";

const named = (name: string, filter: string) => name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase());

/** The private chats stand among the direct messages, by the time of their newest one. */
function withPrivate(sections: ReturnType<typeof sectionsOf>, rows: PrivateRow[], filter: string) {
  const own = rows.filter((row) => named(row.name, filter));
  const all = sections.map((section) => ({ title: section.title, items: section.chats.map((chat) => ({ chat, row: undefined as PrivateRow | undefined, at: chat.lastMessageAt ?? "" })) }));
  if (own.length) {
    const found = all.find((section) => section.title === "Direct messages");
    const direct = found ?? { title: "Direct messages", items: [] };
    if (!found) all.push(direct);
    const items = [...direct.items, ...own.map((row) => ({ chat: undefined, row, at: row.at }))];
    direct.items = items.sort((a, b) => b.at.localeCompare(a.at)) as typeof direct.items;
  }
  return all;
}

export function sectionsOf(chats: readonly BuddyChatSummary[], filter: string) {
  const wanted = filter.trim().toLocaleLowerCase();
  const shown = wanted ? chats.filter((c) => c.name.toLocaleLowerCase().includes(wanted)) : chats;
  const newest = [...shown].sort((a, b) => (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? ""));
  return [
    { title: "Favourites", chats: newest.filter((c) => c.favourite) },
    { title: "Groups", chats: newest.filter((c) => !c.favourite && c.kind === "GROUP") },
    { title: "Direct messages", chats: newest.filter((c) => !c.favourite && c.kind === "DIRECT") }
  ].filter((s) => s.chats.length > 0);
}

/** What stands in place of the newest message. */
function secondLine(chat: { left: boolean; archived: boolean; hasDraft: boolean; id: number }, selected?: number): string | null {
  if (chat.left) return "You left";
  if (chat.archived) return "Archived";
  return chat.hasDraft && chat.id !== selected ? "Draft saved" : null;
}

/** Searching the messages, one's own notification choices, and for reviewers the way to the reports. */
function Tools({ onSearch, writable }: Readonly<{ onSearch: () => void; writable: boolean }>) {
  const [choosing, setChoosing] = useState(false);
  const waiting = useReportsWaiting(false);
  const count = waiting.data?.waiting ?? 0;
  const reviews = Boolean(waiting.data?.mayReview || waiting.data?.needsReviewer);
  // An approver who reviews no reports needs a way to the requests too, also while investigations are switched off: the records stay readable. The server says for whom there are any.
  const access = useInvestigationsAccess(!waiting.isPending && !reviews);
  const asked = access.data?.waiting ?? 0;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Button variant="outline" className="h-[44px] min-w-0 flex-1 justify-start font-normal text-muted-foreground" onClick={onSearch} data-search-messages>
        <Search aria-hidden="true" /> <span className="truncate">Search messages</span>
      </Button>
      {writable && <IconButton icon={Bell} label="Notifications and privacy" onClick={() => setChoosing(true)} />}
      {reviews && (
        <Link to="/app/chat/safety" className="focus-ring relative grid h-[44px] w-[44px] shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted" aria-label={count ? `Reported messages, ${count} waiting` : "Reported messages"} title="Reported messages">
          <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          {count > 0 && <span aria-hidden="true" className="absolute right-0.5 top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground">{count > 99 ? "99+" : count}</span>}
        </Link>
      )}
      {!reviews && showsInvestigations(access.data) && (
        <Link to={BUDDY_INVESTIGATIONS_PAGE} className="focus-ring relative grid h-[44px] w-[44px] shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted" aria-label={asked ? `Investigations, ${asked} waiting for you` : "Investigations"} title="Investigations">
          <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          {asked > 0 && <span aria-hidden="true" className="absolute right-0.5 top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground">{asked > 99 ? "99+" : asked}</span>}
        </Link>
      )}
      <NotificationChoices open={choosing} onClose={() => setChoosing(false)} />
    </div>
  );
}

export function ChatList({ selected, onOpen, onNew, onSearch, compact = false }: Readonly<{ selected?: number; onOpen: (chatId: number) => void; onNew?: () => void; onSearch?: () => void; compact?: boolean }>) {
  const list = useBuddy((s) => s.list);
  const state = useBuddy((s) => s.listState);
  const more = useBuddy((s) => Boolean(s.cursor));
  const people = useBuddy((s) => s.people);
  const meId = useBuddy((s) => s.meId);
  const writable = useBuddy((s) => Boolean(s.status?.available));
  const requests = useBuddyShell((s) => s.requests);
  const outbox = useBuddy((s) => s.outbox);
  const [filter, setFilter] = useState("");
  // Not in the small window.
  const privately = useBuddyShell((s) => s.private !== null) && !compact;
  const navigate = useNavigate();

  usePeopleShown(list.map((chat) => chat.otherId));
  useEffect(() => {
    if (meId) runInBackground(loadList());
  }, [meId, writable]);

  // The filter looks at what is loaded, so it loads the rest first.
  useEffect(() => {
    if (filter.trim() && more) runInBackground(loadList(true));
  }, [filter, more, list.length]);

  const notSent = new Set(outbox.filter((i) => i.state === "failed").map((i) => i.chatId));
  const sections = sectionsOf(list, filter);
  const newPrivate = () => runInBackground(Promise.resolve(navigate("/app/chat/private", { state: { pick: Date.now() } })));
  /** `rows`: the private chats. */
  const listed = (rows: PrivateRow[]): ReactNode => {
    const all = withPrivate(sections, rows, filter);
    const none = !list.length && !rows.length;
    return (
      <>
        {state === "ready" && none && <p className="p-2 text-sm text-muted-foreground">No chats yet.</p>}
        {state === "ready" && !none && !all.length && <p className="p-2 text-sm text-muted-foreground" role="status">No chat has that name.</p>}
        {all.map((section) => (
          <div key={section.title}>
            <h2 className="px-2 pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{section.title}</h2>
            <ul>{section.items.map((item) => (item.row ? <li key={item.row.key}>{item.row.row}</li> : normal(item.chat!)))}</ul>
          </div>
        ))}
      </>
    );
  };
  const normal = (chat: BuddyChatSummary) => {
    const other = chat.otherId ? people[chat.otherId] : undefined;
    const unread = chat.unread > 0;
    return (
      <li key={chat.id}>
        <button
          type="button"
          data-chat-row={chat.id}
          onClick={() => onOpen(chat.id)}
          aria-current={chat.id === selected ? "true" : undefined}
          className={cn("focus-ring grid min-h-[58px] w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-muted", chat.id === selected && "bg-primary/10 hover:bg-primary/10")}
        >
          <ChatAvatar chat={chat} url={other?.avatarUrl} personId={chat.otherId} />
          <span className="min-w-0">
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className={cn("truncate font-semibold", unread && "font-extrabold")}>{chat.name}</span>
              <PresenceWords id={chat.otherId} brief className="shrink-0 text-xs text-muted-foreground" />
            </span>
            {notSent.has(chat.id) ? (
              <span className="flex items-center gap-1 text-sm font-semibold text-destructive-ink" data-not-sent>
                <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> Message not sent
              </span>
            ) : (
              <span className={cn("block truncate text-sm text-muted-foreground", unread && "text-foreground")}>
                {secondLine(chat, selected) ?? previewText(chat, people, meId)}
              </span>
            )}
          </span>
          <span className="grid justify-items-end gap-1 text-xs text-muted-foreground">
            <span>{listTime(chat.lastMessageAt)}</span>
            {chat.mentions ? (
              <span className="grid h-[22px] min-w-[22px] place-items-center rounded-full bg-warning/25 px-1 text-xs font-bold text-foreground" data-mentions>
                <span aria-hidden="true">@</span>
                <span className="sr-only">
                  {chat.mentions} {chat.mentions === 1 ? "mention of you" : "mentions of you"}
                </span>
              </span>
            ) : null}
            {unread && (
              <span className={cn("grid h-[22px] min-w-[22px] place-items-center rounded-full px-1.5 text-xs font-bold", chat.muted ? "bg-muted text-muted-foreground" : "bg-primary text-primary-foreground")}>
                {badgeText(chat.unread)}
                <span className="sr-only"> unread</span>
              </span>
            )}
            {chat.muted && (
              <>
                <BellOff className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sr-only">Muted</span>
              </>
            )}
          </span>
        </button>
      </li>
    );
  };
  /** Above the filter. `canStart`: false while nothing private can be sent. */
  const start = (_rows: PrivateRow[], canStart: boolean) =>
    canStart ? (
      <Button variant="outline" className="h-[44px] w-full" onClick={newPrivate} data-new-private>
        <Lock aria-hidden="true" /> New private chat
      </Button>
    ) : null;
  return (
    <section aria-label="Chats" className="flex h-full min-h-0 min-w-0 flex-col bg-card">
      <div className="grid gap-2 p-3 pb-2">
        {!compact && (
          <div className="flex items-center gap-1">
            <h1 className="min-w-0 flex-1 truncate text-xl font-bold tracking-tight">Buddy Chat</h1>
            <Link to="/app/chat/buddies" className="focus-ring relative grid h-[44px] w-[44px] place-items-center rounded-lg text-muted-foreground hover:bg-muted" aria-label={requests ? `Buddies and requests, ${requests} new` : "Buddies and requests"} title="Buddies and requests">
              <UserPlus className="h-5 w-5" aria-hidden="true" />
              {requests > 0 && <span aria-hidden="true" className="absolute right-0.5 top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground">{requests}</span>}
            </Link>
            {writable && onNew && <IconButton icon={SquarePen} label="New chat or group" solid onClick={onNew} />}
          </div>
        )}
        {privately && <LatePrivateRows without={null}>{start}</LatePrivateRows>}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a chat by name" aria-label="Find a chat by name" className="h-[44px] pl-9" />
        </div>
        {onSearch && <Tools onSearch={onSearch} writable={writable} />}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        {state === "loading" && !list.length && <p className="p-2 text-sm text-muted-foreground" role="status">Loading your chats…</p>}
        {state === "error" && (
          <div className="grid justify-items-start gap-2 p-2 text-sm">
            <p>Your chats could not be loaded.</p>
            <Button variant="outline" onClick={() => runInBackground(loadList())}>Try again</Button>
          </div>
        )}
        {privately ? (
          <LatePrivateRows without={listed([])}>{listed}</LatePrivateRows>
        ) : (
          listed([])
        )}
        {more && !filter && <Button variant="ghost" className="mt-2 w-full" onClick={() => runInBackground(loadList(true))}>Show older chats</Button>}
      </div>
    </section>
  );
}
