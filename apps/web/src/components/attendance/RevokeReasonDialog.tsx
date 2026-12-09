/**
 * The confirm step for undoing an approval (super admin): cancel approved leave, revoke a day's
 * attendance. A reason is REQUIRED (5–500 characters, trimmed); the confirm button stays disabled
 * until it is valid, and the API answers 422 REVOKE_REASON_REQUIRED as the backstop. The person
 * sees the reason, and it is kept in the audit log.
 */
import { useEffect, useId, useState } from "react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Textarea } from "../ui/textarea";

export const REASON_MIN = 5;
export const REASON_MAX = 500;

/** What is wrong with the reason, or null when it may be sent. Pure; exported for the unit test. */
export function reasonProblem(text: string): string | null {
  const length = text.trim().length;
  if (length < REASON_MIN) return `At least ${REASON_MIN} characters.`;
  if (length > REASON_MAX) return `At most ${REASON_MAX} characters.`;
  return null;
}

export function RevokeReasonDialog({
  open,
  title,
  description,
  confirmLabel,
  pending,
  onConfirm,
  onClose
}: Readonly<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  pending: boolean;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}>) {
  const id = useId();
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (open) setReason("");
  }, [open]);
  const problem = reasonProblem(reason);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="revoke-reason-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <label htmlFor={`${id}-reason`} className="text-sm font-medium">
            Reason (required)
          </label>
          <Textarea
            id={`${id}-reason`}
            rows={3}
            maxLength={REASON_MAX}
            autoFocus
            value={reason}
            aria-describedby={`${id}-hint`}
            aria-invalid={reason.length > 0 && Boolean(problem)}
            onChange={(e) => setReason(e.target.value)}
          />
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            The person sees this reason, and it is kept in the audit log. {reason.length > 0 && problem ? problem : ""}
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" className="min-h-[44px]" onClick={onClose}>
            Keep it
          </Button>
          <Button variant="destructive" className="min-h-[44px]" disabled={Boolean(problem) || pending} onClick={() => onConfirm(reason.trim())}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
