/**
 * WHAT: what can be done with one message. It stands beside the bubble, over its free side, and on a touch screen in its own line
 * under it, so it never covers text. Drawn only for the message that is pointed at, focused or tapped.
 */
import { Eye, Flag, Forward, Languages, MessagesSquare, MoreHorizontal, Pencil, Pin, PinOff, Reply, SmilePlus, Ticket, Trash2, Users } from "lucide-react";
import { useRef, useState } from "react";
import type { BuddyMessageView } from "@timesheet/shared";
import { cn } from "../../lib/utils";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Popover, PopoverAnchor, PopoverContent } from "../ui/popover";
import type { MessageActions, RowCan } from "./MessageRow";
import { EmojiPicker } from "./EmojiPicker";
import { IconButton } from "./parts";


const SMALL = "h-[32px] w-[32px] pointer-coarse:h-[44px] pointer-coarse:w-[44px]";
/** In a narrow chat there is room for "More" only, beside the bubble. On touch it has a line of its own. */
const WITH_ROOM = "hidden @min-[480px]:grid pointer-coarse:grid";
/** Not on a touch screen: there it is in the menu only. */
const WITH_MOUSE = "hidden @min-[480px]:grid pointer-coarse:hidden";
export const MENU_ITEM = "min-h-[36px] gap-2.5 pointer-coarse:min-h-[44px]";

const entries = (message: BuddyMessageView, mine: boolean, can: RowCan, actions: MessageActions, pick: () => void, translate?: () => void) => [
  { show: can.react, icon: SmilePlus, label: "Add a reaction", run: pick },
  { show: can.reply, icon: Reply, label: "Reply", run: () => actions.reply(message) },
  { show: Boolean(actions.thread) && can.reply, icon: MessagesSquare, label: "Reply in thread", run: () => actions.thread?.(message.seq) },
  { show: Boolean(can.forward && actions.forward), icon: Forward, label: "Forward", run: () => actions.forward?.(message) },
  { show: Boolean(can.makeTicket && actions.makeTicket), icon: Ticket, label: "Make a ticket", run: () => actions.makeTicket?.(message) },
  { show: Boolean(can.translate && translate), icon: Languages, label: "Translate", run: () => translate?.() },
  { show: Boolean(can.pin && actions.pin), icon: message.pinned ? PinOff : Pin, label: message.pinned ? "Unpin" : "Pin", run: () => actions.pin?.(message, !message.pinned) },
  { show: can.edit, icon: Pencil, label: "Edit", run: () => actions.edit(message) },
  { show: message.reactions.length > 0, icon: Users, label: "Who reacted", run: () => actions.whoReacted(message) },
  { show: mine && can.whoRead, icon: Eye, label: "Who has read it", run: () => actions.whoRead(message) },
  { show: can.report, icon: Flag, label: "Report", run: () => actions.report(message) },
  { show: can.remove, icon: Trash2, label: "Delete", run: () => actions.remove(message) }
];

export function MessageToolbar({ message, mine, can, actions, onTranslate, onBusy }: Readonly<{
  message: BuddyMessageView;
  mine: boolean;
  can: RowCan;
  actions: MessageActions;
  onTranslate?: () => void;
  /** The menu or the emoji list is open: the bar has to stay. */
  onBusy: (busy: boolean) => void;
}>) {
  const [picking, setPicking] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const chosen = useRef<(() => void) | null>(null);
  const pick = () => {
    onBusy(true);
    setPicking(true);
  };
  const menu = entries(message, mine, can, actions, pick, onTranslate).filter((e) => e.show);
  if (!menu.length) return null;
  /** Back to the message: the bar itself may be gone by then. */
  const toMessage = (event: Event) => {
    event.preventDefault();
    bar.current?.closest<HTMLElement>("[data-message]")?.focus({ preventScroll: true });
    onBusy(false);
  };
  return (
    <Popover open={picking} onOpenChange={setPicking}>
      <PopoverAnchor asChild>
        <div
          ref={bar}
          role="group"
          aria-label="Message actions"
          className={cn(
            "z-10 flex w-fit rounded-lg border border-border bg-popover p-px shadow-sm pointer-coarse:mt-1",
            "pointer-fine:absolute pointer-fine:top-0",
            mine ? "pointer-fine:right-full pointer-fine:mr-1 pointer-coarse:ml-auto" : "pointer-fine:left-full pointer-fine:ml-1"
          )}
        >
          {can.react && <IconButton icon={SmilePlus} label="Add a reaction" aria-expanded={picking} className={cn(SMALL, WITH_ROOM)} onClick={pick} />}
          {can.reply && <IconButton icon={Reply} label="Reply" className={cn(SMALL, WITH_ROOM)} onClick={() => actions.reply(message)} />}
          {can.makeTicket && actions.makeTicket && <IconButton icon={Ticket} label="Make a ticket" className={cn(SMALL, WITH_MOUSE)} onClick={() => actions.makeTicket?.(message)} />}
          <DropdownMenu
            onOpenChange={(open) => {
              if (open) onBusy(true);
            }}
          >
            <DropdownMenuTrigger asChild>
              <IconButton icon={MoreHorizontal} label="More" className={SMALL} />
            </DropdownMenuTrigger>
            <DropdownMenuContent data-buddy-layer
              align={mine ? "end" : "start"}
              className="min-w-[190px]"
              onCloseAutoFocus={(event) => {
                toMessage(event);
                // Only now, so that the message box, a dialog or the emoji list gets the focus and keeps it.
                chosen.current?.();
                chosen.current = null;
              }}
            >
              {menu.map((entry) => (
                <DropdownMenuItem key={entry.label} className={cn(MENU_ITEM, entry.label === "Delete" && "text-destructive-ink")} onSelect={() => { chosen.current = entry.run; }}>
                  <entry.icon aria-hidden="true" /> {entry.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </PopoverAnchor>
      <PopoverContent data-buddy-layer className="w-[min(340px,calc(100vw-2rem))] p-2" align={mine ? "end" : "start"} onCloseAutoFocus={toMessage}>
        <EmojiPicker onPick={(emoji) => { setPicking(false); if (!message.reactions.some((r) => r.emoji === emoji && r.mine)) actions.react(message, emoji, true); }} />
      </PopoverContent>
    </Popover>
  );
}
