/** "Delete this document?" and "Cancel your request?": one destructive confirm, pending until the call settles. */
import { useState } from "react";
import { runInBackground } from "../../lib/run-in-background";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";

export interface HrDocumentConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  keepText: string;
  actionText: string;
  busyText: string;
  /** Resolves true when done; false keeps the dialog open so the person can try again. */
  onConfirm: () => Promise<boolean>;
  onClose: () => void;
  onCloseFocus: (e: Event) => void;
}

export function HrDocumentConfirmDialog({ open, title, description, keepText, actionText, busyText, onConfirm, onClose, onCloseFocus }: Readonly<HrDocumentConfirmDialogProps>) {
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      if (await onConfirm()) onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="min-w-0 sm:max-w-md" onCloseAutoFocus={onCloseFocus}>
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={onClose}>
            {keepText}
          </Button>
          <Button type="button" variant="destructive" className="min-h-[44px]" disabled={busy} onClick={() => runInBackground(confirm())}>
            {busy ? busyText : actionText}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
