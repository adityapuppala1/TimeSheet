/**
 * WHAT: the page of Private chat once it is open: the list of chats beside the private chat that is chosen, as on the normal page, and "New private
 * chat". On a phone one of the two fills the screen. The address holds the chat's number and nothing else.
 */
import { ArrowLeft, Info, Lock, MessageSquareText, ShieldAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useRulesAsked } from "../../../lib/buddy-shell";
import { keyChanges, retry, showChat, usePrivate, type ChatRef, type KeptMessage, type KeyChanges, type PrivateChat as Chat } from "../../../lib/buddy/private";
import { firstName } from "../../../lib/buddy/format";
import { useOutage } from "../../../lib/buddy/outage";
import { useBuddy } from "../../../lib/buddy/store";
import { usePhoneFrame } from "../../../lib/phone-look";
import { runInBackground } from "../../../lib/run-in-background";
import { useMediaQuery } from "../../../lib/use-media-query";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { BLOCK_TEXT } from "../BlockNotice";
import { ChatList } from "../ChatList";
import { RulesNotice } from "../ChatRules";
import { NewChatSheet } from "../NewChatSheet";
import { IconButton, PersonAvatar } from "../parts";
import { useFillHeight } from "../use-fill-height";
import { ChangedWarning } from "./ChangedWarning";
import { CompareNumbers } from "./CompareNumbers";
import { DeleteForBoth, type MessageChoices } from "./MessageMenu";
import { PickPerson } from "./PickPerson";
import { PrivateTimeline, type KeyNote } from "./PrivateTimeline";
import { ReportPrivate } from "./ReportPrivate";
import { SecurityPanel } from "./SecurityPanel";
import { Note, PrivateStateLines } from "./StateLines";
import { ClosedBox, TextBox } from "./TextBox";

/** Not more often than this is the server asked again for the changes of keys. */
const ASK_AGAIN_MS = 30_000;

const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long" });

/** The server's list, in words. "Asha added a device." only for one that came after the chat was made. */
export function keyNotes(changes: KeyChanges | null, first: string, since: string): KeyNote[] {
  const notes = (changes?.server.events ?? []).flatMap((one): KeyNote[] => {
    if (one.what === "STARTED_AGAIN") return [{ key: one.id, at: one.at, text: `${first} started Private chat again on ${date(one.at)}.`, warn: true }];
    if (one.what === "APPROVED" && one.at > since) return [{ key: one.id, at: one.at, text: `${first} added a device.`, warn: false }];
    return [];
  });
  // The same sentence twice says nothing more.
  return notes.filter((note, at) => notes.findIndex((one) => one.text === note.text) === at);
}

/** Asked when the chat opens, and again when something was looked at anew. Kept here only. */
function useKeyNotes(chat: Chat): KeyNote[] {
  const [changes, setChanges] = useState<KeyChanges | null>(null);
  const asked = useRef({ key: "", at: 0 });
  const { id } = chat.view;
  const { contact } = chat;
  useEffect(() => {
    if (!contact) return;
    if (asked.current.key === contact.key && Date.now() - asked.current.at < ASK_AGAIN_MS) return;
    asked.current = { key: contact.key, at: Date.now() };
    keyChanges(id).then(setChanges, () => undefined);
  }, [id, contact]);
  return keyNotes(changes, firstName(chat.view.person.name), chat.view.createdAt);
}

/** Under the name: how far the other person is known to be who they say. */
function Subtitle({ chat, onCompare }: Readonly<{ chat: Chat; onCompare: () => void }>) {
  const { contact } = chat;
  let icon = <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  let words = "Private chat";
  let compare = false;
  if (contact?.state === "CHANGED" || contact?.state === "DIFFERS") {
    icon = <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />;
    words = contact.state === "CHANGED" ? "Private chat. Security number changed." : "Private chat. The numbers didn't match.";
  } else if (contact?.state === "SAME" && contact.pin?.comparedAt) {
    icon = <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />;
    words = "Private chat. You compared security numbers.";
  } else if (contact) {
    icon = <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />;
    words = "You haven't compared security numbers yet";
    compare = true;
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 text-sm" data-compared={contact?.state ?? "UNKNOWN"}>
      <p className="flex min-w-0 items-center gap-1.5">
        {icon}
        <span className="min-w-0 wrap-anywhere">{words}</span>
      </p>
      {compare && (
        <button type="button" className="focus-ring min-h-[24px] rounded-sm font-bold underline pointer-coarse:min-h-[44px]" onClick={onCompare}>
          Compare
        </button>
      )}
    </div>
  );
}

/** What was stopped by a changed number goes, once the person has said that the numbers match. */
function retryAfterCompare(to: ChatRef) {
  const { chatId } = to;
  const chat = usePrivate.getState().chats.find((one) => one.view.id === chatId);
  const waited = chat?.outgoing.some((one) => one.why === "IDENTITY_CHANGED" || one.why === "NUMBERS_DIFFER");
  if (!waited || chat?.contact?.state !== "SAME" || !chat.contact.pin?.comparedAt) return;
  try {
    retry(to);
  } catch {
    // Switched off meanwhile: the line above the chat says so.
  }
}

/** Why there is no text box, or null. */
function closedBecause(chat: Chat, switchedOff: boolean): string | null {
  const state = chat.contact?.state;
  if (switchedOff || chat.unlisted) return "Messages can't be sent.";
  if (state === "CHANGED" || state === "DIFFERS") return "You can't write until you have dealt with this. New messages wait too.";
  if (!chat.view.ready) return "You can't write yet.";
  return chat.view.sendBlock ? BLOCK_TEXT[chat.view.sendBlock] : null;
}

function Conversation({ chat, onBack }: Readonly<{ chat: Chat; onBack?: () => void }>) {
  const { id, person } = chat.view;
  const rulesFirst = useRulesAsked() !== null;
  const first = firstName(person.name);
  const switchedOff = usePrivate((s) => s.stopped || s.server?.mode === "STOPPED");
  const [comparing, setComparing] = useState(false);
  const [details, setDetails] = useState(false);
  const [replyTo, setReplyTo] = useState<KeptMessage | null>(null);
  const [removing, setRemoving] = useState<KeptMessage | null>(null);
  const [reporting, setReporting] = useState<KeptMessage | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const notes = useKeyNotes(chat);
  const closed = closedBecause(chat, switchedOff);
  const changed = chat.contact?.state === "CHANGED" || chat.contact?.state === "DIFFERS";

  useEffect(() => {
    showChat(id).catch(() => undefined);
    return () => {
      showChat(null).catch(() => undefined);
    };
  }, [id]);
  const phone = Boolean(onBack);
  // In the phone design a chat that has the screen to itself is the page: its name is the heading.
  const Title = usePhoneFrame() && phone ? "h1" : "h2";
  useEffect(() => {
    if (phone) title.current?.focus();
  }, [id, phone]);

  // The same object until it changes, so that rows are drawn again only then. What can be read can be reported, also where nothing can be sent.
  const choices = useMemo<MessageChoices>(() => ({ onReport: setReporting, ...(closed ? {} : { reply: setReplyTo, remove: setRemoving }) }), [closed]);
  const closeCompare = () => {
    setComparing(false);
    retryAfterCompare({ chatId: id, userId: person.id });
  };

  return (
    <section aria-label={`Private chat with ${person.name}`} className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-card" data-private-conversation={id}>
      <header className="in-data-short:hidden flex min-h-[60px] items-center gap-2 border-b border-border px-2 py-1.5">
        {onBack && <IconButton icon={ArrowLeft} label="Back to chats" onClick={onBack} />}
        <PersonAvatar name={person.name} url={person.avatarUrl} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <Lock className="h-4 w-4 shrink-0 text-(--buddy-ink)" aria-hidden="true" />
            {/* Given the focus by code only, for screen readers: no ring. */}
            <Title ref={title} tabIndex={-1} className="truncate font-bold outline-hidden">{person.name}</Title>
          </div>
          <Subtitle chat={chat} onCompare={() => setComparing(true)} />
          {chat.contact?.nameBefore && (
            <p className="text-sm text-muted-foreground wrap-anywhere" data-name-before>
              This person's name was <span translate="no">{chat.contact.nameBefore}</span> before.
            </p>
          )}
        </div>
        <IconButton icon={Info} label="Details" onClick={() => setDetails(true)} />
      </header>
      <PrivateStateLines />
      <PrivateTimeline chat={chat} choices={choices} notes={notes} />
      {changed && chat.contact && (
        <>
          {chat.contact.state === "CHANGED" && <Note icon={TriangleAlert} warn>{first}'s security number changed.</Note>}
          <ChangedWarning key={chat.contact.key} chatId={id} userId={person.id} name={first} contact={chat.contact} onCompare={() => setComparing(true)} />
        </>
      )}
      {!chat.view.ready && !changed && (
        <p role="status" className="flex items-start gap-2 border-t border-border px-3 py-2 text-sm">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {first} hasn't set up Private chat yet. You can write once they have.
        </p>
      )}
      {closed && <ClosedBox>{closed}</ClosedBox>}
      {!closed && rulesFirst && <RulesNotice />}
      {!closed && !rulesFirst && (
        <TextBox chatId={id} userId={person.id} name={first} replyTo={replyTo} replyName={replyTo && replyTo.from !== person.id ? "yourself" : first} onDone={() => setReplyTo(null)} />
      )}
      <DeleteForBoth chatId={id} userId={person.id} name={first} message={removing} onClose={() => setRemoving(null)} />
      {reporting && <ReportPrivate chatId={id} userId={person.id} message={reporting} open onClose={() => setReporting(null)} />}
      <CompareNumbers chatId={id} userId={person.id} open={comparing} onClose={closeCompare} />
      <SecurityPanel chatId={id} userId={person.id} open={details} onClose={() => setDetails(false)} />
    </section>
  );
}

function NothingChosen({ words, onBack }: Readonly<{ words: string; onBack?: () => void }>) {
  return (
    <div className="flex min-h-0 min-w-0 flex-col bg-background">
      <PrivateStateLines />
      <div className="grid flex-1 content-center justify-items-center gap-3 p-6 text-center text-muted-foreground">
        <MessageSquareText className="h-10 w-10" aria-hidden="true" />
        <p>{words}</p>
        {onBack && <Button variant="outline" onClick={onBack}>Back to chats</Button>}
      </div>
    </div>
  );
}

export function PrivateChat({ chatId }: Readonly<{ chatId: number | null }>) {
  const chat = usePrivate((s) => s.chats.find((one) => one.view.id === chatId));
  const writable = useBuddy((s) => Boolean(s.status?.available));
  const navigate = useNavigate();
  const location = useLocation();
  const phone = useMediaQuery("(max-width: 639px)");
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const fill = useFillHeight(box);
  const go = (to: string) => runInBackground(Promise.resolve(navigate(to)));

  // "New private chat" leads here and says so beside the address, not in it.
  const asked = (location.state as { pick?: number } | null)?.pick;
  useEffect(() => {
    if (asked) setPicking(true);
  }, [asked]);
  // What is written is kept while the server is away, and goes on by itself: the page is not covered.
  useEffect(() => {
    useOutage.setState({ chatPageOpen: true });
    return () => useOutage.setState({ chatPageOpen: false });
  }, []);

  const back = () => go("/app/chat/private");
  let right = null;
  if (chat) right = <Conversation key={chat.view.id} chat={chat} onBack={phone ? back : undefined} />;
  else if (chatId !== null) right = <NothingChosen words="This chat was not found." onBack={phone ? back : undefined} />;
  else if (!phone) right = <NothingChosen words="Choose a chat to read it." />;
  const showList = !phone || chatId === null;

  return (
    <div ref={box} {...fill} className={cn("grid min-h-0 w-full grid-rows-[minmax(0,1fr)] overflow-hidden bg-card", phone ? "grid-cols-1" : "grid-cols-[minmax(240px,300px)_minmax(0,1fr)]")}>
      {showList && (
        <div className={cn("flex min-h-0 min-w-0 flex-col", !phone && "border-r border-border")}>
          {phone && <PrivateStateLines />}
          <div className="min-h-0 flex-1">
            <ChatList
              onOpen={(id) => go(`/app/chat/${id}`)}
              onNew={() => setAdding(true)}
              onSearch={() => go("/app/chat?panel=search")}
            />
          </div>
        </div>
      )}
      {right}
      <NewChatSheet open={adding && writable} onClose={() => setAdding(false)} onOpened={(id) => go(`/app/chat/${id}`)} />
      <PickPerson
        open={picking}
        onClose={() => setPicking(false)}
        onOpened={(id) => {
          setPicking(false);
          go(`/app/chat/private/${id}`);
        }}
      />
    </div>
  );
}
