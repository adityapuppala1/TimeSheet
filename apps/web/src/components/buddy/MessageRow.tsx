/** WHAT: one message: its text or what became of it, reactions, replies, and what can be done with it. */
import { Check, CheckCheck, Pin } from "lucide-react";
import { memo, useState, type FocusEvent, type MouseEvent, type PointerEvent } from "react";
import { isBuddySticker, type BuddyMessageView, type BuddyStickerId } from "@timesheet/shared";
import { fileWords } from "../../lib/buddy/files";
import { nameOf, systemText, timeOf, type People } from "../../lib/buddy/format";
import { useBuddy } from "../../lib/buddy/store";
import { safeBuddyHtml } from "../../lib/safe-html";
import { cn } from "../../lib/utils";
import { Translation } from "./ai/Translation";
import { ItemCards } from "./cards/ItemCards";
import { MessageFiles } from "./files/MessageFiles";
import { useChatSource } from "./files/source";
import { MessageToolbar } from "./MessageToolbar";
import { PersonAvatar } from "./parts";
import { StickerPicture } from "./stickers/pictures";

export interface MessageActions {
  react: (message: BuddyMessageView, emoji: string, on: boolean) => void;
  reply: (message: BuddyMessageView) => void;
  thread?: (rootSeq: number) => void;
  edit: (message: BuddyMessageView) => void;
  remove: (message: BuddyMessageView) => void;
  report: (message: BuddyMessageView) => void;
  whoReacted: (message: BuddyMessageView) => void;
  whoRead: (message: BuddyMessageView) => void;
  forward?: (message: BuddyMessageView) => void;
  pin?: (message: BuddyMessageView, on: boolean) => void;
  makeTicket?: (message: BuddyMessageView) => void;
  jumpTo: (seq: number) => void;
  /** Tapped, on a touch screen: shows what can be done with it, or puts that away. */
  tapped: (seq: number) => void;
}

export interface RowCan {
  react: boolean;
  reply: boolean;
  edit: boolean;
  remove: boolean;
  whoRead: boolean;
  forward?: boolean;
  pin?: boolean;
  makeTicket?: boolean;
  translate?: boolean;
  /** Somebody else's message. Also where nothing can be written: who can read it can report it. */
  report: boolean;
}

/** The "Edited", "Read by 3" line of your own message. */
function readLine(count: number, direct: boolean) {
  if (count === 0) return { icon: Check, text: "Sent" };
  return { icon: CheckCheck, text: direct ? "Read" : `Read by ${count}` };
}

function RemovedText({ message, people, meId }: Readonly<{ message: BuddyMessageView; people: People; meId: string }>) {
  const by = message.deleted?.byId;
  let text = message.senderId === meId ? "You deleted this message" : "Message deleted";
  if (by && by !== message.senderId) {
    const remover = by === meId ? "you" : nameOf(people, by);
    text = `Removed by ${remover}`;
  }
  return <p className="italic text-muted-foreground">{text}</p>;
}

/** The text of a message, made safe once for each text and not again each time the row is drawn. */
export const MessageText = memo(function MessageText({ html }: Readonly<{ html: string | null }>) {
  return <div className="buddy-text prose-sm" dangerouslySetInnerHTML={safeBuddyHtml(html)} />;
});

/** What is newer than this when it is drawn first has just come, and may move. Older messages stand still, also when a chat is opened. */
const JUST_NOW_MS = 10_000;
export function MessageSticker({ id, sentAt, still = false }: Readonly<{ id: BuddyStickerId; sentAt: string; still?: boolean }>) {
  const [fresh] = useState(() => !still && Date.now() - Date.parse(sentAt) < JUST_NOW_MS);
  return <StickerPicture id={id} named className={cn("block h-28 w-28", fresh && "buddy-pop")} />;
}

/** One this version of the app does not know shows as its text. */
const stickerOf = (message: BuddyMessageView) => (!message.deleted && isBuddySticker(message.sticker) ? message.sticker : null);

export const MessageBubble = memo(function MessageBubble({ message, people, meId, actions }: Readonly<{ message: BuddyMessageView; people: People; meId: string; actions: Pick<MessageActions, "jumpTo" | "forward"> }>) {
  const [unfolded, setUnfolded] = useState(false);
  const mine = message.senderId === meId;
  const source = useChatSource(message.chatId);
  const sticker = stickerOf(message);
  const bubble = cn("w-fit max-w-full min-w-0 wrap-anywhere rounded-2xl border border-border bg-card px-3 py-2", mine ? "ml-auto rounded-tr-sm border-primary/25 bg-primary/10" : "rounded-tl-sm", message.mentionsMe && !mine && "border-warning/60 bg-warning/10");
  if (message.deleted) return <div className={bubble}><RemovedText message={message} people={people} meId={meId} /></div>;
  if (message.folded && !unfolded) {
    return (
      <button type="button" className={cn(bubble, "focus-ring min-h-[44px] text-left text-muted-foreground")} onClick={() => setUnfolded(true)}>
        Message from someone you blocked. <span className="font-semibold underline">Show</span>
      </button>
    );
  }
  return (
    <div className={sticker && !message.reply ? cn("w-fit", mine && "ml-auto") : bubble}>
      {message.reply && (
        <button type="button" disabled={message.reply.gone} onClick={() => actions.jumpTo(message.reply!.seq)} className="focus-ring mb-1.5 block w-full min-w-0 rounded-sm border-l-2 border-primary py-0.5 pl-2 text-left text-sm text-muted-foreground pointer-coarse:min-h-[44px]">
          {message.reply.gone ? (
            "Earlier message"
          ) : (
            <>
              <span className="block font-semibold text-foreground">{nameOf(people, message.reply.senderId, meId)}</span>
              <span className="line-clamp-2">{message.reply.text || fileWords(message.reply.files) || "Message"}</span>
            </>
          )}
        </button>
      )}
      {sticker && <MessageSticker id={sticker} sentAt={message.sentAt} still={mine} />}
      {message.unreadable && (
        <p className="italic text-muted-foreground">{message.editedLater ? "This message was changed after you left." : "This message can't be opened."}</p>
      )}
      {!message.unreadable && !sticker && (
        <>
          {message.files && (
            <MessageFiles files={message.files} source={source} by={nameOf(people, message.senderId, meId)} at={message.sentAt} onForward={actions.forward ? () => actions.forward!(message) : undefined} />
          )}
          {(!message.files || message.html) && (
            <div className={message.files ? "mt-1.5" : undefined}>
              <MessageText html={message.html} />
            </div>
          )}
          <ItemCards html={message.html} />
        </>
      )}
    </div>
  );
});

function Reactions({ reactions, disabled, onToggle }: Readonly<{ reactions: BuddyMessageView["reactions"]; disabled: boolean; onToggle: (emoji: string, on: boolean) => void }>) {
  const animated = useBuddy((s) => Boolean(s.status?.can.stickers));
  /** Those that were there when the message was drawn first stand still; what comes after pops up once. */
  const [before] = useState(() => new Set(reactions.map((r) => `${r.emoji} ${r.count}`)));
  return reactions.map((r) => (
    <button
      key={r.emoji}
      type="button"
      disabled={disabled}
      aria-pressed={r.mine}
      aria-label={`${r.emoji} ${r.count}`}
      onClick={() => onToggle(r.emoji, !r.mine)}
      className="focus-ring mt-1 inline-flex min-h-[32px] items-center gap-1 rounded-full border border-border bg-card px-2.5 text-sm font-semibold text-foreground pointer-coarse:min-h-[44px] aria-pressed:border-primary aria-pressed:bg-primary/10"
    >
      <span key={r.count} className={cn("inline-block", animated && !before.has(`${r.emoji} ${r.count}`) && "buddy-pop")}>{r.emoji}</span> {r.count}
    </button>
  ));
}

const byTouch = (event: MouseEvent) => (event.nativeEvent as unknown as { pointerType?: string }).pointerType === "touch" || Boolean(window.matchMedia?.("(pointer: coarse)").matches);

/** A tap on the message itself: not on a link or button in it, not to select text, and not in the menu, which is drawn elsewhere. */
function isTap(event: MouseEvent) {
  const target = event.target as HTMLElement;
  return byTouch(event) && event.currentTarget.contains(target) && !target.closest("a, button") && Boolean(window.getSelection()?.isCollapsed);
}

/** Pointed at with a mouse, or reached with the keyboard. A click alone does not keep the bar. */
function usePointedAt() {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  return {
    shown: hovered || focused || busy,
    setBusy,
    on: {
      onPointerEnter: (e: PointerEvent) => e.pointerType !== "touch" && setHovered(true),
      onPointerLeave: () => setHovered(false),
      onFocus: (e: FocusEvent) => setFocused(e.target.matches(":focus-visible")),
      onBlur: (e: FocusEvent<HTMLElement>) => !e.currentTarget.contains(e.relatedTarget) && setFocused(false)
    }
  };
}

/** "Edited", and for your own message when it went and who has read it. */
function SentLine({ message, mine, status }: Readonly<{ message: BuddyMessageView; mine: boolean; status: ReturnType<typeof readLine> | null }>) {
  return (
    <span className="mt-0.5 inline-flex items-center gap-1">
      {message.editedAt && !message.deleted && <span>Edited</span>}
      {mine && <span>{timeOf(message.sentAt)}</span>}
      {status && (
        <span className="inline-flex items-center gap-0.5">
          <status.icon className="h-3.5 w-3.5" aria-hidden="true" /> {status.text}
        </span>
      )}
    </span>
  );
}

const COLUMN = "min-w-0 pointer-coarse:max-w-[min(620px,86%)]";
/** With a mouse there is always room beside the bubble for its actions: three or four of them, or only "More" in a narrow chat. */
const OWN = "flex flex-col items-end pointer-fine:max-w-[calc(100%-42px)]";
const OWN_ROOM = ["pointer-fine:@min-[480px]:max-w-[min(620px,calc(100%-108px))]", "pointer-fine:@min-[480px]:max-w-[min(620px,calc(100%-140px))]"];
const OTHERS = "pointer-fine:max-w-[calc(100%-84px)]";
const OTHERS_ROOM = ["pointer-fine:@min-[480px]:max-w-[min(620px,calc(100%-150px))]", "pointer-fine:@min-[480px]:max-w-[min(620px,calc(100%-182px))]"];
const columnOf = (mine: boolean, four: boolean) => {
  const at = four ? 1 : 0;
  return mine ? cn(COLUMN, OWN, OWN_ROOM[at]) : cn(COLUMN, OTHERS, OTHERS_ROOM[at]);
};

function ThreadButton({ message, fresh, onOpen }: Readonly<{ message: BuddyMessageView; fresh: boolean; onOpen?: (rootSeq: number) => void }>) {
  if (!message.thread || !onOpen) return null;
  return (
    <button type="button" onClick={() => onOpen(message.seq)} className="focus-ring inline-flex min-h-[32px] items-center rounded-sm px-1 text-sm font-semibold text-(--buddy-ink) pointer-coarse:min-h-[44px]">
      {message.thread.count} {message.thread.count === 1 ? "reply" : "replies"}
      {fresh && <span className="ml-1.5 rounded-full bg-primary px-1.5 text-[11px] leading-5 text-primary-foreground" data-new-replies>new</span>}
    </button>
  );
}

const SystemRow = ({ message, people, meId }: Readonly<{ message: BuddyMessageView; people: People; meId: string }>) => (
  <div data-seq={message.seq} className="py-1 text-center text-xs text-muted-foreground">
    {message.system ? systemText(message.system, people, meId) : ""}
  </div>
);

export const MessageRow = memo(function MessageRow({ message, people, meId, continued, direct, can, actions, readCount, highlighted, tabbable, open, newReplies = false }: Readonly<{
  message: BuddyMessageView;
  people: People;
  meId: string;
  continued: boolean;
  direct: boolean;
  can: RowCan;
  actions: MessageActions;
  /** Only on the newest message of your own. */
  readCount: number | null;
  highlighted: boolean;
  tabbable: boolean;
  /** Tapped: its actions are shown. */
  open: boolean;
  /** Its thread has a reply not looked at. */
  newReplies?: boolean;
}>) {
  const pointed = usePointedAt();
  const [translating, setTranslating] = useState(false);
  if (message.kind === "SYSTEM") {
    return <SystemRow message={message} people={people} meId={meId} />;
  }
  const mine = message.senderId === meId;
  const sender = message.senderId ? people[message.senderId] : undefined;
  const name = nameOf(people, message.senderId, meId);
  const gone = Boolean(message.deleted);
  const status = mine && !gone && readCount !== null ? readLine(readCount, direct) : null;
  const toggle = (emoji: string, on: boolean) => actions.react(message, emoji, on);
  return (
    <article
      data-seq={message.seq}
      data-message
      tabIndex={tabbable ? 0 : -1}
      aria-label={`${mine ? "You" : name}, ${timeOf(message.sentAt)}`}
      onClick={(event) => !gone && isTap(event) && actions.tapped(message.seq)}
      {...pointed.on}
      className={cn("focus-ring relative flex gap-2 rounded-lg", continued ? "mt-0.5" : "mt-2.5", mine && "justify-end", highlighted && "bg-warning/20")}
    >
      {!mine && <div className="w-[34px] shrink-0">{!continued && <PersonAvatar name={name} url={sender?.avatarUrl} className="h-[34px] w-[34px]" />}</div>}
      <div className={columnOf(mine, Boolean(can.makeTicket))}>
        {!mine && !continued && (
          <div className="mb-0.5 text-sm font-bold">
            {name} <span className="font-normal text-muted-foreground">{timeOf(message.sentAt)}</span>
          </div>
        )}
        <div className={cn("relative w-fit max-w-full min-w-0", mine && "ml-auto")}>
          <MessageBubble message={message} people={people} meId={meId} actions={actions} />
          {!gone && (pointed.shown || open) && <MessageToolbar message={message} mine={mine} can={can} actions={actions} onTranslate={() => setTranslating(true)} onBusy={pointed.setBusy} />}
        </div>
        {translating && can.translate && !gone && <Translation message={message} onClose={() => setTranslating(false)} />}
        <div className={cn("flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground", mine && "justify-end")}>
          <Reactions reactions={message.reactions} disabled={!can.react} onToggle={toggle} />
          <ThreadButton message={message} fresh={newReplies} onOpen={actions.thread} />
          {message.pinned && !gone && (
            <span className="inline-flex items-center gap-0.5" data-pinned>
              <Pin className="h-3.5 w-3.5" aria-hidden="true" /> Pinned
            </span>
          )}
          {(mine || message.editedAt) && <SentLine message={message} mine={mine} status={status} />}
        </div>
      </div>
    </article>
  );
});
