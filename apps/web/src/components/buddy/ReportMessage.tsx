/** WHAT: reporting a message: a reason, an optional note, and what happens with it. Nobody in the chat is told. */
import { useState, type FormEvent } from "react";
import { BUDDY_REPORT_LIMITS, BUDDY_REPORT_REASON_LABELS, buddyReportReasons, type BuddyMessageView, type BuddyReportReason } from "@timesheet/shared";
import { sayError } from "../../lib/buddy/errors";
import { useBuddy } from "../../lib/buddy/store";
import { runInBackground } from "../../lib/run-in-background";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

function ReportForm({ chatId, message, onClose }: Readonly<{ chatId: number; message: BuddyMessageView; onClose: () => void }>) {
  const direct = useBuddy((s) => s.views[chatId]?.kind === "DIRECT");
  const [reason, setReason] = useState<BuddyReportReason | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!reason) return setProblem("Choose a reason.");
    setBusy(true);
    setProblem(null);
    runInBackground(
      buddyChatApi.report(chatId, message.seq, { reason, ...(note.trim() ? { note: note.trim() } : {}) }).then(
        ({ again }) => {
          toast.success(again ? "You already reported this message. It is still waiting." : "Report sent.");
          onClose();
        },
        (error: unknown) => {
          setProblem(sayError(error, "The report could not be sent. Try again."));
          setBusy(false);
        }
      )
    );
  };
  return (
    <form className="grid min-w-0 gap-3" onSubmit={submit} noValidate>
      <fieldset className="grid min-w-0">
        <legend className="mb-1 text-sm font-semibold">Reason</legend>
        {buddyReportReasons.map((value) => (
          <label key={value} className="flex min-h-[40px] cursor-pointer items-center gap-2.5 text-sm pointer-coarse:min-h-[44px]">
            <input type="radio" name="reason" className="focus-ring h-5 w-5 shrink-0 accent-[hsl(var(--primary))]" checked={reason === value} onChange={() => setReason(value)} />
            {BUDDY_REPORT_REASON_LABELS[value]}
          </label>
        ))}
      </fieldset>
      <label className="grid min-w-0 gap-1 text-sm font-semibold">
        Note (optional)
        <Textarea className="font-normal" value={note} maxLength={BUDDY_REPORT_LIMITS.noteMax} onChange={(e) => setNote(e.target.value)} />
      </label>
      {direct && <p className="text-sm text-muted-foreground">There are two people in this chat, so a reviewer will know that you reported it.</p>}
      {problem && <p className="text-sm font-medium text-destructive-ink" role="alert">{problem}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>Cancel</Button>
        <Button type="submit" className="min-h-[44px]" disabled={busy}>{busy ? "Sending…" : "Send report"}</Button>
      </div>
    </form>
  );
}

export function ReportMessage({ chatId, message, onClose }: Readonly<{ chatId: number; message: BuddyMessageView | null; onClose: () => void }>) {
  return (
    <Dialog open={Boolean(message)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-buddy-layer className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Report this message</DialogTitle>
          <DialogDescription>Nobody in the chat is told. A reviewer sees this message and up to {BUDDY_REPORT_LIMITS.earlier} before it.</DialogDescription>
        </DialogHeader>
        {message && <ReportForm key={message.seq} chatId={chatId} message={message} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
