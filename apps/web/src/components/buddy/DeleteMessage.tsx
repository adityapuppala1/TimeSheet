/** WHAT: the question before a message is deleted, in the chat and in a thread. */
import type { BuddyMessageView } from "@timesheet/shared";
import { remove } from "../../lib/buddy/engine";
import { sayError } from "../../lib/buddy/errors";
import { useBuddy } from "../../lib/buddy/store";
import { runInBackground } from "../../lib/run-in-background";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { toast } from "../ui/toaster";

export function DeleteMessage({ chatId, message, onClose }: Readonly<{ chatId: number; message: BuddyMessageView | null; onClose: () => void }>) {
  const meId = useBuddy((s) => s.meId);
  return (
    <AlertDialog open={Boolean(message)} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent data-buddy-layer>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this message?</AlertDialogTitle>
          <AlertDialogDescription>{message?.senderId === meId ? "The text is removed for everyone. Others see that a message was deleted." : "The text is removed for everyone, and the group sees that you removed it."}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => message && runInBackground(remove(chatId, message.seq).catch((error: unknown) => toast.error(sayError(error))))}>Delete message</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
