/** WHAT: what can be done with one private message (priv-11): Reply, Copy text, Report or Delete for both. Nothing else works in a private chat. */
import { Copy, Flag, MoreHorizontal, Reply, Trash2 } from "lucide-react";
import { useRef } from "react";
import { deleteForBoth, type KeptMessage } from "../../../lib/buddy/private";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../ui/dropdown-menu";
import { toast } from "../../ui/toaster";
import { IconButton } from "../parts";

/** As in the menu of normal chats (MessageToolbar.tsx), which is not imported: it brings cards, files and AI with it. */
const MENU_ITEM = "min-h-[36px] gap-2.5 pointer-coarse:min-h-[44px]";

export interface MessageChoices {
  reply?: (message: KeptMessage) => void;
  /** Only of one's own, and only while something can be sent. */
  remove?: (message: KeptMessage) => void;
  /** Only of the other person's. */
  onReport?: (message: KeptMessage) => void;
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Text copied.");
  } catch {
    toast.error("The text could not be copied.");
  }
}

export function MessageMenu({ message, mine, choices, onBusy }: Readonly<{ message: KeptMessage; mine: boolean; choices: MessageChoices; onBusy: (busy: boolean) => void }>) {
  const bar = useRef<HTMLDivElement>(null);
  const chosen = useRef<(() => void) | null>(null);
  const item = (run: () => void) => ({ onSelect: () => { chosen.current = run; } });
  const { reply, remove, onReport } = choices;
  return (
    <div
      ref={bar}
      role="group"
      aria-label="Message actions"
      className={cn("z-10 flex w-fit rounded-lg border border-border bg-popover p-px shadow-sm pointer-coarse:mt-1 pointer-fine:absolute pointer-fine:top-0", mine ? "pointer-fine:right-full pointer-fine:mr-1 pointer-coarse:ml-auto" : "pointer-fine:left-full pointer-fine:ml-1")}
    >
      <DropdownMenu onOpenChange={(open) => open && onBusy(true)}>
        <DropdownMenuTrigger asChild>
          <IconButton icon={MoreHorizontal} label="More" className="h-[32px] w-[32px] pointer-coarse:h-[44px] pointer-coarse:w-[44px]" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          data-buddy-layer
          align={mine ? "end" : "start"}
          className="min-w-[190px]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            bar.current?.closest<HTMLElement>("[data-message]")?.focus({ preventScroll: true });
            onBusy(false);
            // Only now, so that the text box or a dialog gets the focus and keeps it.
            chosen.current?.();
            chosen.current = null;
          }}
        >
          {reply && (
            <DropdownMenuItem className={MENU_ITEM} {...item(() => reply(message))}>
              <Reply aria-hidden="true" /> Reply
            </DropdownMenuItem>
          )}
          <DropdownMenuItem className={MENU_ITEM} {...item(() => runInBackground(copy(message.text ?? "")))}>
            <Copy aria-hidden="true" /> Copy text
          </DropdownMenuItem>
          {((onReport && !mine) || (remove && mine)) && <DropdownMenuSeparator />}
          {onReport && !mine && (
            <DropdownMenuItem className={MENU_ITEM} {...item(() => onReport(message))}>
              <Flag aria-hidden="true" /> Report
            </DropdownMenuItem>
          )}
          {remove && mine && (
            <DropdownMenuItem className={cn(MENU_ITEM, "text-destructive-ink")} {...item(() => remove(message))}>
              <Trash2 aria-hidden="true" /> Delete for both
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function DeleteForBoth({ chatId, userId, name, message, onClose }: Readonly<{ chatId: number; userId: string; name: string; message: KeptMessage | null; onClose: () => void }>) {
  const remove = () => {
    try {
      if (message) deleteForBoth({ chatId, userId }, message);
    } catch {
      toast.error("Messages can't be sent at the moment.");
    }
  };
  return (
    <AlertDialog open={Boolean(message)} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent data-buddy-layer>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this message for both?</AlertDialogTitle>
          <AlertDialogDescription>Deleted here and on {name}'s devices once they connect. They may have kept a copy.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={remove} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete for both</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
