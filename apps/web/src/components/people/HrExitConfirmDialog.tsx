/**
 * A small confirmation for an exit action: it names the consequence, sends once (the button is disabled while
 * sending) and shows the server's message in place on a refusal. Radix returns focus to the opener on close.
 */
import { useEffect, useRef, useState } from "react";
import { runInBackground } from "../../lib/run-in-background";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";

export interface HrExitConfirmDialogProps {
  open: boolean;
  title: string;
  /** Names the consequence ("Their access ends after 14 Feb 2027."). */
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  /** Resolves null on success (the dialog closes), else the message to show. */
  onConfirm: () => Promise<string | null>;
  onClose: () => void;
}

export function HrExitConfirmDialog({ open, title, description, confirmLabel, cancelLabel, destructive = false, onConfirm, onClose }: Readonly<HrExitConfirmDialogProps>) {
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const problemRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (problem) problemRef.current?.focus();
  }, [problem]);

  const close = () => {
    setProblem(null);
    onClose();
  };
  const confirm = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setProblem(null);
    try {
      const result = await onConfirm();
      if (result === null) close();
      else setProblem(result);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sending && close()}>
      <DialogContent className="min-w-0 sm:max-w-md">
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="break-words">{description}</DialogDescription>
        </DialogHeader>
        {problem && (
          <p ref={problemRef} tabIndex={-1} role="alert" className="text-sm text-destructive outline-none">
            {problem}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={close}>
            {cancelLabel}
          </Button>
          <Button type="button" variant={destructive ? "destructive" : "default"} className="min-h-[44px]" disabled={sending} onClick={() => runInBackground(confirm())}>
            {sending ? "Sending..." : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
