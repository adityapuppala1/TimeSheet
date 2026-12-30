/**
 * WHAT: the dialog "Report this message" of a private chat (screen priv-08). A reviewer can read what is sent from here and nothing else of the chat: the message, and the earlier ones that
 * were ticked one by one. None is ticked at the start.
 *
 * WHAT WAS ON THE SCREEN WHEN IT OPENED IS WHAT GOES. The other person can take the message back meanwhile, and it is still reported.
 */
import { BUDDY_PRIVATE_LIMITS, BUDDY_REPORT_LIMITS, BUDDY_REPORT_REASON_LABELS, buddyReportReasons, type BuddyReportReason } from "@timesheet/shared";
import { Eye, Flag, MessageSquare } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { dayLabel, firstName, timeOf } from "../../../lib/buddy/format";
import { NO_ANSWER, PrivateRefusal, reportable, usePrivate, whyOf, type KeptMessage, type MessageRef, type Reportable } from "../../../lib/buddy/private";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../ui/dialog";
import { Textarea } from "../../ui/textarea";
import { toast } from "../../ui/toaster";
import { TrialLine } from "./CompareNumbers";

const MOST = BUDDY_PRIVATE_LIMITS.reportEarlier;
const TOP = "min-h-[44px] w-full min-w-0 items-center gap-3 rounded-lg border px-3 py-2 text-sm";

function sayWhy(error: unknown): string {
  if (error instanceof PrivateRefusal && error.say) return error.say;
  if (whyOf(error) === "CLOSED") return "Private chat was closed. Open it again to report this message.";
  return whyOf(error) === NO_ANSWER ? "The server didn't answer. Try again." : "The report could not be sent. Try again.";
}

/** Its text, who wrote it and when. Long ones are cut on the screen, and sent whole. */
function Quote({ message, by }: Readonly<{ message: KeptMessage; by: string }>) {
  const day = dayLabel(message.sentAt);
  return (
    <span className="min-w-0 flex-1 wrap-anywhere">
      <span className="line-clamp-4 whitespace-pre-wrap" dir="auto" translate="no">“{message.text}”</span>
      <span className="text-xs text-muted-foreground">{by}, {day === "Today" ? "" : `${day}, `}{timeOf(message.sentAt)}</span>
    </span>
  );
}

function Earlier({ messages, ticked, by, onTick }: Readonly<{ messages: readonly KeptMessage[]; ticked: readonly KeptMessage[]; by: (message: KeptMessage) => string; onTick: (message: KeptMessage, on: boolean) => void }>) {
  const full = ticked.length >= MOST;
  return (
    <fieldset className="grid min-w-0 gap-1">
      <legend className="mb-1 text-sm font-semibold">Also send earlier messages? Tick up to five.</legend>
      {/* The one right before it comes first. */}
      {[...messages].reverse().map((message) => {
        const on = ticked.includes(message);
        return (
          <label key={message.seq} className={cn("flex cursor-pointer border-border has-disabled:cursor-default has-disabled:text-muted-foreground", TOP)}>
            <input type="checkbox" className="focus-ring h-5 w-5 shrink-0 accent-[hsl(var(--primary))]" checked={on} disabled={full && !on} onChange={(e) => onTick(message, e.target.checked)} />
            <Quote message={message} by={by(message)} />
          </label>
        );
      })}
      <p role="status" className="text-xs text-muted-foreground empty:hidden">{full ? "Five are ticked. Untick one to choose another." : ""}</p>
    </fieldset>
  );
}

function ReportForm({ held, name, onClose }: Readonly<{ held: Reportable; name: string; onClose: () => void }>) {
  const [ticked, setTicked] = useState<readonly KeptMessage[]>([]);
  const [reason, setReason] = useState<BuddyReportReason | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const group = useId();
  const by = (message: KeptMessage) => (message.from === held.message.from ? name : "You");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!reason) return setProblem("Choose a reason.");
    setBusy(true);
    setProblem(null);
    runInBackground(
      held.send(ticked, { reason, ...(note.trim() ? { note: note.trim() } : {}) }).then(
        () => {
          toast.success("Report sent.");
          onClose();
        },
        (error: unknown) => {
          setProblem(sayWhy(error));
          setBusy(false);
        }
      )
    );
  };
  return (
    <form className="grid min-w-0 gap-3" onSubmit={submit} noValidate data-report-private>
      <div className="grid min-w-0 gap-1">
        <h3 className="text-sm font-semibold">The message</h3>
        <div className={cn("flex border-primary", TOP)}>
          <MessageSquare className="h-4 w-4 shrink-0" aria-hidden="true" />
          <Quote message={held.message} by={name} />
        </div>
      </div>
      {held.earlier.length > 0 && <Earlier messages={held.earlier} ticked={ticked} by={by} onTick={(message, on) => setTicked((now) => (on ? [...now, message] : now.filter((one) => one !== message)))} />}
      <fieldset className="grid min-w-0">
        <legend className="mb-1 text-sm font-semibold">Reason</legend>
        {buddyReportReasons.map((value) => (
          <label key={value} className="flex min-h-[40px] cursor-pointer items-center gap-2.5 text-sm pointer-coarse:min-h-[44px]">
            <input type="radio" name={group} className="focus-ring h-5 w-5 shrink-0 accent-[hsl(var(--primary))]" checked={reason === value} onChange={() => setReason(value)} />
            {BUDDY_REPORT_REASON_LABELS[value]}
          </label>
        ))}
      </fieldset>
      <label className="grid min-w-0 gap-1 text-sm font-semibold">
        Note (optional)
        <Textarea className="min-h-[60px] font-normal" value={note} maxLength={BUDDY_REPORT_LIMITS.noteMax} onChange={(e) => setNote(e.target.value)} />
      </label>
      {problem && <p className="text-sm font-medium text-destructive-ink" role="alert">{problem}</p>}
      <div className="grid gap-2 sm:flex sm:justify-end">
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>Cancel</Button>
        <Button type="submit" className="min-h-[44px]" disabled={busy}>
          <Flag aria-hidden="true" /> {busy ? "Sending…" : "Send report"}
        </Button>
      </div>
    </form>
  );
}

function Report({ chatId, userId, message, onClose }: Readonly<{ chatId: number; userId: string; message: MessageRef; onClose: () => void }>) {
  // Once. What comes in afterwards changes nothing here.
  const [held] = useState(() => reportable({ chatId, userId }, message));
  const person = usePrivate((s) => s.chats.find((one) => one.view.id === chatId)?.view.person.name) ?? "This person";
  return (
    <>
      <TrialLine className="-mx-6 -mt-6 pl-4 pr-12 sm:hidden" />
      <DialogHeader className="text-left">
        <DialogTitle>Report this message</DialogTitle>
      </DialogHeader>
      {held ? (
        <>
          <DialogDescription className="flex items-start gap-2.5 rounded-lg bg-info/12 px-3 py-2.5 text-left text-sm text-foreground">
            <Eye className="mt-0.5 h-4 w-4 shrink-0 text-info-ink" aria-hidden="true" />
            <span className="min-w-0">
              <strong className="font-semibold">Reviewers will be able to read this message. The rest of the chat stays private.</strong> Nobody in the chat is told. There are two of you, so a reviewer will know you reported it.
            </span>
          </DialogDescription>
          <ReportForm held={held} name={firstName(person)} onClose={onClose} />
        </>
      ) : (
        <>
          <DialogDescription className="text-left text-sm text-foreground">The text of this message is not on this device any more, so it can't be reported from here.</DialogDescription>
          <Button variant="outline" className="min-h-[44px] justify-self-end" onClick={onClose}>Close</Button>
        </>
      )}
    </>
  );
}

/** `userId`: the other person of the chat, whose message it is. `message`: the one that was chosen, with its device. On a phone it fills the screen. */
export function ReportPrivate({ chatId, userId, message, open, onClose }: Readonly<{ chatId: number; userId: string; message: MessageRef; open: boolean; onClose: () => void }>) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent data-buddy-layer className="max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-none max-sm:content-start sm:max-w-[620px]">
        <Report key={`${chatId} ${message.device} ${message.id}`} chatId={chatId} userId={userId} message={message} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}
