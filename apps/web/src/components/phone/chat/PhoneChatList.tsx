/** WHAT: the list of chats in the phone design. The rows and what they know are ChatList's; this is the head, the chips and the two searches. */
import { Search, ShieldAlert, SlidersHorizontal, SquarePen, UserPlus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { BUDDY_INVESTIGATIONS_PAGE, type BuddyChatSummary } from "@timesheet/shared";
import { useMediaQuery } from "../../../lib/use-media-query";
import { cn } from "../../../lib/utils";
import { NotificationChoices } from "../../buddy/NotificationChoices";
import { Input } from "../../ui/input";
import { Chips } from "../kit";
import { chatsFor, type ChatChip } from "./chat-chips";
import "./chat.css";

interface Ways {
  reviews: boolean;
  count: number;
  investigations: boolean;
  asked: number;
}

function Badge({ count }: Readonly<{ count: number }>) {
  if (!count) return null;
  return <span aria-hidden="true" className="pchat-badge">{count > 99 ? "99+" : count}</span>;
}

/** The reports for reviewers, the requests for approvers, nothing for everybody else. */
function ReviewLink({ ways }: Readonly<{ ways: Ways }>) {
  if (ways.reviews) {
    return (
      <Link to="/app/chat/safety" className="pchat-action focus-ring" aria-label={ways.count ? `Reported messages, ${ways.count} waiting` : "Reported messages"}>
        <ShieldAlert aria-hidden="true" />
        <Badge count={ways.count} />
      </Link>
    );
  }
  if (!ways.investigations) return null;
  return (
    <Link to={BUDDY_INVESTIGATIONS_PAGE} className="pchat-action focus-ring" aria-label={ways.asked ? `Investigations, ${ways.asked} waiting for you` : "Investigations"}>
      <ShieldAlert aria-hidden="true" />
      <Badge count={ways.asked} />
    </Link>
  );
}

const unreadWords = (count: number) => (count === 1 ? "1 chat with new messages" : `${count} chats with new messages`);

export function PhoneChatList({ filter, onFilter, chip, onChip, chats, privateUnread = 0, requests, writable, onNew, onSearch, ways: useWays, children }: Readonly<{
  filter: string;
  onFilter: (value: string) => void;
  chip: ChatChip;
  onChip: (chip: ChatChip) => void;
  chats: readonly BuddyChatSummary[];
  /** Private chats with something new; they are not among `chats`. */
  privateUnread?: number;
  requests: number;
  writable: boolean;
  onNew?: () => void;
  onSearch?: () => void;
  ways: () => Ways;
  children: ReactNode;
}>) {
  const ways = useWays();
  const [choosing, setChoosing] = useState(false);
  // Beside an open chat there is no dark head: it would darken the top bar over both.
  const alone = useMediaQuery("(max-width: 639px)");
  const unread = chatsFor(chats, "unread").length + privateUnread;
  return (
    <section aria-label="Chats" className="pchat-list">
      <header className={cn("pchat-head", alone && "phone-hero")}>
        <div className="min-w-0 flex-1">
          <h1>Chat</h1>
          {unread > 0 && <p>{unreadWords(unread)}</p>}
        </div>
        <Link to="/app/chat/buddies" className="pchat-action focus-ring" aria-label={requests ? `Buddies and requests, ${requests} new` : "Buddies and requests"}>
          <UserPlus aria-hidden="true" />
          <Badge count={requests} />
        </Link>
        <ReviewLink ways={ways} />
        {writable && onSearch && (
          <button type="button" className="pchat-action focus-ring" aria-label="Notifications and privacy" onClick={() => setChoosing(true)}>
            <SlidersHorizontal aria-hidden="true" />
          </button>
        )}
        {onNew && (
          <button type="button" className="pchat-action focus-ring" aria-label="New chat or group" onClick={onNew}>
            <SquarePen aria-hidden="true" />
          </button>
        )}
      </header>
      <div className="pchat-scroll">
        <div className="pchat-chips">
          <Chips
            label="Which chats"
            value={chip}
            onChange={onChip}
            options={[
              { value: "all", label: "All" },
              { value: "unread", label: "Unread", count: unread },
              { value: "groups", label: "Groups" },
              { value: "direct", label: "Direct" }
            ]}
          />
        </div>
        <div className="pchat-find">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input type="search" value={filter} onChange={(e) => onFilter(e.target.value)} placeholder="Find a chat" aria-label="Find a chat by name" className="h-[44px] pl-9" />
          </div>
          {onSearch && (
            <button type="button" className="pchat-messages focus-ring" onClick={onSearch} data-search-messages>
              Search messages
            </button>
          )}
        </div>
        <div className="pchat-rows">{children}</div>
      </div>
      <NotificationChoices open={choosing} onClose={() => setChoosing(false)} />
    </section>
  );
}
