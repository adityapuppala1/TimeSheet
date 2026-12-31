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
import { PhoneChatList } from "../phone/chat/PhoneChatList";
import { chatsFor, type ChatChip } from "../phone/chat/chat-chips";
import { usePhoneFrame } from "../../lib/phone-look";
import { useReportsWaiting } from "./use-reports-waiting";
import { LatePrivateRows } from "./private/late";
import type { PrivateRow } from "./private/PrivateList";

const named = (name: string, filter: string) => name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase());

/** The private chats stand among the direct messages, by the time of their newest one. */
function withPrivate(sections: { title: string; chats: BuddyChatSummary[] }[], rows: PrivateRow[], filter: string, into = "Direct messages") {
  const own = rows.filter((row) => named(row.name, filter));
  const all = sections.map((section) => ({ title: section.title, items: section.chats.map((chat) => ({ chat, row: undefined as PrivateRow | undefined, at: chat.lastMessageAt ?? "" })) }));
  if (own.length) {
    const found = all.find((section) => section.title === into);
    const direct = found ?? { title: into, items: [] };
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

/** On a phone: the favourites, then everything else by the time of its newest message. */
function phoneSectionsOf(chats: readonly BuddyChatSummary[], filter: string) {
  const [favourites, rest] = [sectionsOf(chats.filter((c) => c.favourite), filter), sectionsOf(chats.filter((c) => !c.favourite), filter)];
  const others = rest.flatMap((s) => s.chats).sort((a, b) => (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? ""));
  return [...favourites, ...(others.length ? [{ title: "Chats", chats: others }] : [])];
}

/** What stands in place of the newest message. */
function secondLine(chat: { left: boolean; archived: boolean; hasDraft: boolean; id: number }, selected?: number): string | null {
  if (chat.left) return "You left";
  if (chat.archived) return "Archived";
  return chat.hasDraft && chat.id !== selected ? "Draft saved" : null;
}

/** The private chats a chip lets through: none under "Groups". */
export function privateFor(rows: PrivateRow[], chip: ChatChip): PrivateRow[] {
  if (chip === "groups") return [];
  return chip === "unread" ? rows.filter((row) => row.unread) : rows;
}

/** Says up how many private chats have something new: the head and the chip stand outside of the late part. */
function TellUnread({ count, to }: Readonly<{ count: number; to: (count: number) => void }>) {
  useEffect(() => to(count), [count, to]);
  return null;
}

/** For reviewers the way to the reports, for approvers the way to the requests. */
function useReviewWays() {
  const waiting = useReportsWaiting(false);
  const reviews = Boolean(waiting.data?.mayReview || waiting.data?.needsReviewer);
  // An approver who reviews no reports needs a way to the requests too, also while investigations are switched off: the records stay readable. The server says for whom there are any.
  const access = useInvestigationsAccess(!waiting.isPending && !reviews);
  return { reviews, count: waiting.data?.waiting ?? 0, investigations: !reviews && showsInvestigations(access.data), asked: access.data?.waiting ?? 0 };
}

/** Searching the messages, one's own notification choices, and for reviewers the way to the reports. */
function Tools({ onSearch, writable }: Readonly<{ onSearch: () => void; writable: boolean }>) {
  const [choosing, setChoosing] = useState(false);
  const { reviews, count, investigations, asked } = useReviewWays();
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
      {investigations && (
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
  const [chip, setChip] = useState<ChatChip>("all");
  const phone = usePhoneFrame() && !compact;
  // Not in the small window.
  const privately = useBuddyShell((s) => s.private !== null) && !compact;
  const navigate = useNavigate();
  const [privateUnread, setPrivateUnread] = useState(0);

  usePeopleShown(list.map((chat) => chat.otherId));
  useEffect(() => {
    if (meId) runInBackground(loadList());
  }, [meId, writable]);

  // The filter and the chips look at what is loaded, so they load the rest first.
  const narrowed = Boolean(filter.trim()) || (phone && chip !== "all");
  useEffect(() => {
    if (narrowed && more) runInBackground(loadList(true));
  }, [narrowed, more, list.length]);

  const notSent = new Set(outbox.filter((i) => i.state === "failed").map((i) => i.chatId));
  const sections = phone ? phoneSectionsOf(chatsFor(list, chip), filter) : sectionsOf(list, filter);
  const newPrivate = () => runInBackground(Promise.resolve(navigate("/app/chat/private", { state: { pick: Date.now() } })));
  /** `rows`: the private chats. */
  const listed = (rows: PrivateRow[]): ReactNode => {
    const all = withPrivate(sections, phone ? privateFor(rows, chip) : rows, filter, phone ? "Chats" : "Direct messages");
    const none = !list.length && !rows.length;
    const nothing = phone && chip !== "all" && !filter.trim() ? "Nothing here at the moment." : "No chat has that name.";
    return (
      <>
        {state === "ready" && none && <p className="p-2 text-sm text-muted-foreground">No chats yet.</p>}
        {state === "ready" && !none && !all.length && <p className="p-2 text-sm text-muted-foreground" role="status">{nothing}</p>}
        {all.map((section) => (
          <div key={section.title}>
            <h2 className={cn("px-2 pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground", phone && all.length === 1 && "sr-only")}>{section.title}</h2>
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
  const start = (rows: PrivateRow[], canStart: boolean) => (
    <>
      <TellUnread count={privateFor(rows, "unread").length} to={setPrivateUnread} />
      {canStart && (
        <Button variant="outline" className="h-[44px] w-full" onClick={newPrivate} data-new-private>
          <Lock aria-hidden="true" /> New private chat
        </Button>
      )}
    </>
  );
  const states = (
    <>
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
      {more && !narrowed && <Button variant="ghost" className="mt-2 w-full" onClick={() => runInBackground(loadList(true))}>Show older chats</Button>}
    </>
  );
  if (phone) {
    return (
      <PhoneChatList filter={filter} onFilter={setFilter} chip={chip} onChip={setChip} chats={list} privateUnread={privately ? privateUnread : 0} requests={requests} onNew={writable ? onNew : undefined} onSearch={onSearch} writable={writable} ways={useReviewWays}>
        {privately && <LatePrivateRows without={null}>{start}</LatePrivateRows>}
        {states}
      </PhoneChatList>
    );
  }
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
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">{states}</div>
    </section>
  );
}
