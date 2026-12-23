/**
 * The "Archive this …?" confirm used by the ⋯ menus of HR lists (document types, HR templates). Same shape as the policy
 * library's archive confirm: Cancel / Archive, the destructive button last. Restore never asks; only Archive does.
 */
import { useState } from "react";
import { runInBackground } from "../../lib/run-in-background";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";

export function HrArchiveConfirmDialog({
  open,
  title,
  description,
  onConfirm,
  onClose,
  onCloseFocus
}: Readonly<{
  open: boolean;
  title: string;
  description: string;
  /** Runs the archive; the dialog closes when it settles (the caller toasts success or failure). */
  onConfirm: () => Promise<void>;
  onClose: () => void;
  onCloseFocus?: (e: Event) => void;
}>) {
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
      onClose();
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="min-w-0 sm:max-w-md" onCloseAutoFocus={onCloseFocus}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" className="min-h-[44px]" disabled={busy} onClick={() => runInBackground(confirm())}>
            {busy ? "Archiving..." : "Archive"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
