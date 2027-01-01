/** WHAT: one chat: its header, what is being said, who is typing, and the message box or the reason there is none. */
import { ArrowLeft, CircleAlert, Images, Info, Maximize2, Search, X } from "lucide-react";
import { useState } from "react";
import type { BuddyMessageView } from "@timesheet/shared";
import { useRulesAsked } from "../../lib/buddy-shell";
import { pin, react } from "../../lib/buddy/engine";
import { sayError } from "../../lib/buddy/errors";
import { firstName, nameOf } from "../../lib/buddy/format";
import { usePresenceWords } from "../../lib/buddy/status";
import { useBuddy } from "../../lib/buddy/store";
import { runInBackground } from "../../lib/run-in-background";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { usePhoneFrame } from "../../lib/phone-look";
import { SummaryPanel } from "./ai/SummaryPanel";
import { useSummary } from "./ai/use-summary";
import { BlockNotice } from "./BlockNotice";
import { RulesNotice } from "./ChatRules";
import { Composer } from "./Composer";
import { DeleteMessage } from "./DeleteMessage";
import { DropZone } from "./files/AttachTray";
import { ForwardDialog } from "./files/ForwardDialog";
import { MakeTicketSheet } from "./cards/MakeTicketSheet";
import { MessagePeople } from "./MessagePeople";
import { ReportMessage } from "./ReportMessage";
import { ChatAvatar, Dots, IconButton } from "./parts";
import { StatusLines } from "./StatusLines";
import { Timeline } from "./Timeline";
import { useChatOpen, usePeopleShown } from "./use-chat-open";

export function TypingLine({ chatId }: Readonly<{ chatId: number }>) {
  const who = useBuddy((s) => s.typing[chatId]);
  const people = useBuddy((s) => s.people);
  const names = Object.keys(who ?? {}).map((id) => firstName(nameOf(people, id)));
  let text = "";
  if (names.length === 1) text = `${names[0]} is typing`;
  else if (names.length === 2) text = `${names[0]} and ${names[1]} are typing`;
  else if (names.length > 2) text = "Several people are typing";
  return (
    <div className="in-data-short:hidden flex min-h-[22px] items-center gap-2 bg-background px-4 text-sm text-muted-foreground" data-typing>
      {text && <Dots />}
      {text}
    </div>
  );
}

/** A reply in a thread that was not sent shows only in that thread: say so here, with the way to it. */
function LostReply({ chatId, onThread }: Readonly<{ chatId: number; onThread?: (rootSeq: number) => void }>) {
  const root = useBuddy((s) => s.outbox.find((i) => i.chatId === chatId && i.threadSeq && i.state === "failed")?.threadSeq);
  if (!root || !onThread) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border bg-destructive/10 px-3 py-1.5 text-sm font-medium" role="status" data-lost-reply>
      <CircleAlert className="h-4 w-4 shrink-0 text-destructive-ink" aria-hidden="true" />
      <span className="min-w-0 flex-1">A reply in a thread was not sent.</span>
      <Button variant="outline" onClick={() => onThread(root)}>Open the thread</Button>
    </div>
  );
}

export interface ConversationProps {
  chatId: number;
  onBack?: () => void;
  onDetails?: () => void;
  detailsOpen?: boolean;
  /** Searching in this chat. */
  onSearch?: () => void;
  searchOpen?: boolean;
  onThread?: (rootSeq: number) => void;
  /** The chat's library. */
  onLibrary?: () => void;
  libraryOpen?: boolean;
  /** In the small window. */
  onExpand?: () => void;
  onClose?: () => void;
  /** Kept as it is (a reply or an edit in progress, the place in it), while another panel fills the screen of a phone. */
  covered?: boolean;
}

export function Conversation({ chatId, onBack, onDetails, detailsOpen, onSearch, searchOpen, onThread, onLibrary, libraryOpen, onExpand, onClose, covered = false }: Readonly<ConversationProps>) {
  const view = useBuddy((s) => s.views[chatId]);
  const missing = useBuddy((s) => s.missing[chatId]);
  const people = useBuddy((s) => s.people);
  const writable = useBuddy((s) => Boolean(s.status?.available));
  const rulesFirst = useRulesAsked() !== null;
  const presence = usePresenceWords(view?.otherId);
  // Only when everybody in it is asked about, else it would be too few.
  const onlineCount = useBuddy((s) => (view && view.memberIds.length === view.memberCount ? view.memberIds.filter((id) => id !== s.meId && s.online.has(id)).length : 0));
  const [replyTo, setReplyTo] = useState<BuddyMessageView | null>(null);
  const [editing, setEditing] = useState<BuddyMessageView | null>(null);
  const [deleting, setDeleting] = useState<BuddyMessageView | null>(null);
  const [reporting, setReporting] = useState<BuddyMessageView | null>(null);
  const [asking, setAsking] = useState<{ message: BuddyMessageView; what: "reacted" | "read" } | null>(null);
  const [forwarding, setForwarding] = useState<BuddyMessageView | null>(null);
  const [ticketFrom, setTicketFrom] = useState<BuddyMessageView | null>(null);
  const sendFiles = useBuddy((s) => Boolean(s.status?.can.sendFiles));
  const summary = useSummary(chatId);
  // In the phone design a chat that has the screen to itself is the page: its name is the heading.
  const Title = usePhoneFrame() && onBack ? "h1" : "h2";
  useChatOpen(chatId, covered);
  usePeopleShown(!covered && view ? view.memberIds : [], true);

  if (missing) {
    return (
      <div className="grid flex-1 content-center justify-items-center gap-3 p-6 text-center">
        <p>This chat was not found.</p>
        {onBack && <Button variant="outline" onClick={onBack}>Back to chats</Button>}
      </div>
    );
  }

  const done = () => {
    setReplyTo(null);
    setEditing(null);
  };
  const subtitle = () => {
    if (!view) return "";
    if (view.kind === "DIRECT") return presence || (people[view.otherId ?? ""]?.designation ?? "");
    if (view.memberCount === null) return "You left this group";
    const members = `${view.memberCount} ${view.memberCount === 1 ? "member" : "members"}`;
    return onlineCount ? `${members}, ${onlineCount} online` : members;
  };

  return (
    <DropZone chatId={chatId} on={Boolean(sendFiles && view && writable && !view.sendBlock && !editing)} className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
    <section aria-label={view ? `Chat with ${view.name}` : "Chat"} className="@container flex h-full min-h-0 min-w-0 flex-1 flex-col bg-card" data-direct={view?.kind === "DIRECT" || undefined}>
      <header className="in-data-short:hidden flex min-h-[60px] items-center gap-2 border-b border-border px-2 py-1.5">
        {onBack && <IconButton icon={ArrowLeft} label="Back to chats" onClick={onBack} data-back />}
        {view && <ChatAvatar chat={view} url={people[view.otherId ?? ""]?.avatarUrl} personId={view.otherId} />}
        <div className="min-w-0 flex-1">
          <Title className="truncate font-bold" tabIndex={-1} data-chat-title>{view?.name ?? "Loading…"}</Title>
          <p className="truncate text-sm text-muted-foreground">{subtitle()}</p>
        </div>
        {onSearch && <IconButton icon={Search} label="Search in this chat" aria-pressed={searchOpen} onClick={onSearch} />}
        {onLibrary && <IconButton icon={Images} label="Library: pictures, videos, files and links" aria-pressed={libraryOpen} onClick={onLibrary} className="max-sm:hidden" />}
        {onDetails && <IconButton icon={Info} label="Details" aria-pressed={detailsOpen} onClick={onDetails} />}
        {onExpand && <IconButton icon={Maximize2} label="Open the full page" onClick={onExpand} />}
        {onClose && <IconButton icon={X} label="Close the chat window" onClick={onClose} />}
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col @min-[640px]:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <StatusLines />
          <Timeline
            key={chatId}
            chatId={chatId}
            covered={covered}
            summary={summary}
            actions={{
              react: (message, emoji, on) => runInBackground(react(chatId, message.seq, emoji, on).catch((error: unknown) => toast.error(sayError(error)))),
              reply: (message) => {
                setEditing(null);
                setReplyTo(message);
              },
              thread: onThread,
              edit: (message) => {
                setReplyTo(null);
                setEditing(message);
              },
              remove: setDeleting,
              report: setReporting,
              forward: setForwarding,
              makeTicket: setTicketFrom,
              pin: (message, on) => runInBackground(pin(chatId, message.seq, on).catch((error: unknown) => toast.error(sayError(error)))),
              whoReacted: (message) => setAsking({ message, what: "reacted" }),
              whoRead: (message) => setAsking({ message, what: "read" })
            }}
          />
          <LostReply chatId={chatId} onThread={onThread} />
          <TypingLine chatId={chatId} />
          {view && !writable && <p className="border-t border-border bg-muted/50 p-3 text-center text-sm">Messages can't be sent at the moment.</p>}
          {view && writable && view.sendBlock && <BlockNotice view={view} />}
          {view && writable && !view.sendBlock && rulesFirst && <RulesNotice />}
          {view && writable && !view.sendBlock && !rulesFirst && (
            <Composer key={`${chatId}:${editing?.seq ?? "new"}`} chatId={chatId} placeholder={`Message ${view.name}`} replyTo={replyTo} editing={editing} onDone={done} />
          )}
        </div>
        {summary.open && <SummaryPanel chatId={chatId} name={view?.name ?? ""} summary={summary} onThread={onThread} />}
      </div>

      <DeleteMessage chatId={chatId} message={deleting} onClose={() => setDeleting(null)} />
      <ReportMessage chatId={chatId} message={reporting} onClose={() => setReporting(null)} />
      <ForwardDialog chatId={chatId} message={forwarding} onClose={() => setForwarding(null)} />
      {ticketFrom && view && <MakeTicketSheet key={ticketFrom.seq} view={view} message={ticketFrom} onClose={() => setTicketFrom(null)} />}
      {asking && (
        <MessagePeople chatId={chatId} message={asking.message} what={asking.what} onClose={() => setAsking(null)} />
      )}
    </section>
    </DropZone>
  );
}
