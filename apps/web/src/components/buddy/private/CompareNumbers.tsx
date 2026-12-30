/**
 * WHAT: comparing security numbers with the other person of a chat (screen priv-03), and the small pieces the other screens of Private chat share:
 * the number as it is shown and read aloud, the tinted box, the trial line and the sentence for what went wrong.
 *
 * Numbers and keys stay in this component's memory and in the engine: never in a URL, a title, React Query, storage or a log.
 */
import { Check, CircleAlert, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { numbersDiffer, numbersMatch, PrivateRefusal, securityNumberOf, usePrivate, whyOf, type SecurityNumber } from "../../../lib/buddy/private";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog";
import { toast } from "../../ui/toaster";

export const firstName = (name: string) => name.split(" ")[0];

/** The chat's number and its person don't belong together any more: nothing was done, and what was opened about them is closed. */
export const CHAT_CHANGED = "This chat has changed. Open it again.";

/** What a person is told when something they asked for was not done: the server's own sentence, where it gave one. */
export function failureText(error: unknown, otherwise = "That didn't work. Reload the page and try again."): string {
  if (error instanceof PrivateRefusal && error.say) {
    const minutes = Math.ceil((error.retryAfterMs ?? 0) / 60_000);
    const unit = minutes === 1 ? "minute" : "minutes";
    return minutes ? `${error.say} Try again in ${minutes} ${unit}.` : error.say;
  }
  return whyOf(error) === "NO_ANSWER" ? "The server didn't answer. Try again." : otherwise;
}

const TONES = {
  warn: { box: "bg-warning/15", icon: "text-warning-ink" },
  info: { box: "bg-info/12", icon: "text-info-ink" },
  promise: { box: "border border-primary/35 bg-primary/10", icon: "text-primary" }
} as const;

export function Notice({ tone, icon: Icon, children, className, role }: Readonly<{ tone: keyof typeof TONES; icon: LucideIcon; children: ReactNode; className?: string; role?: "status" | "alert" }>) {
  return (
    <div role={role} className={cn("flex items-start gap-3 rounded-lg p-3 text-left text-sm", TONES[tone].box, className)}>
      <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", TONES[tone].icon)} aria-hidden="true" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** On every private screen during the trial. */
export function TrialLine({ className }: Readonly<{ className?: string }>) {
  const trial = usePrivate((s) => Boolean(s.server?.trial));
  if (!trial) return null;
  return (
    <p className={cn("flex items-start gap-2 border-b border-warning/50 bg-warning/15 px-3 py-2 text-left text-sm font-semibold", className)} data-trial>
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" aria-hidden="true" />
      <span>Trial. Not reviewed. Don't write anything secret.</span>
    </p>
  );
}

/**
 * Groups of five digits. A screen reader gets the same groups as a list, each digit by itself and never as "forty-eight thousand"; the drawn ones are hidden
 * from it. `label`: what the number is, said before it.
 */
export function NumberGrid({ number, label, className }: Readonly<{ number: string; label: string; className?: string }>) {
  const groups = number.split(" ");
  return (
    <div className="rounded-lg border border-border bg-muted/40 px-3 py-4" translate="no" data-number>
      <p className="sr-only">
        {label}. {groups.length * 5} digits in {groups.length} groups of 5.
      </p>
      <ol aria-hidden="true" className={cn("mx-auto grid w-fit gap-x-6 gap-y-2 font-mono text-[21px] font-bold leading-tight tabular-nums", className)}>
        {groups.map((group, at) => (
          <li key={at}>{group}</li>
        ))}
      </ol>
      <ul className="sr-only">
        {groups.map((group, at) => (
          <li key={at}>
            Group {at + 1} of {groups.length}: {[...group].join(", ")}.
          </li>
        ))}
      </ul>
      <p className="sr-only">End of number.</p>
    </div>
  );
}

type Held = { is: "LOADING" } | { is: "NOT_SET_UP" } | { is: "FAILED"; say: string } | { is: "NUMBER"; number: SecurityNumber; changed: boolean };

type About = Readonly<{ chatId: number; userId: string; onClose: () => void }>;

function Compare({ chatId, userId, onClose }: About) {
  const chat = usePrivate((s) => s.chats.find((one) => one.view.id === chatId && one.view.person.id === userId));
  const person = chat?.view.person.name ?? "this person";
  const differs = chat?.contact?.state === "DIFFERS";
  const close = useRef(onClose);
  close.current = onClose;
  const [held, setHeld] = useState<Held>({ is: "LOADING" });
  const [asked, setAsked] = useState(0);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  /** "They don't match" was just pressed here. */
  const [stopped, setStopped] = useState(false);
  const first = firstName(person);

  useEffect(() => {
    let gone = false;
    const load = async () => {
      try {
        const number = await securityNumberOf({ chatId, userId });
        if (!gone) setHeld(number ? { is: "NUMBER", number, changed: asked > 0 } : { is: "NOT_SET_UP" });
      } catch (error) {
        if (gone) return;
        if (whyOf(error) === "WRONG_CHAT") {
          toast.error(CHAT_CHANGED, { id: "private-chat-changed" });
          close.current();
        } else setHeld({ is: "FAILED", say: failureText(error, "The number could not be loaded.") });
      }
    };
    runInBackground(load());
    return () => {
      gone = true;
    };
  }, [chatId, userId, asked]);

  const answer = async (match: boolean, key: string) => {
    setBusy(true);
    setWrong(null);
    try {
      await (match ? numbersMatch : numbersDiffer)({ chatId, userId }, key);
      if (match) onClose();
      else setStopped(true);
    } catch (error) {
      // The number on the screen is not the one that counts any more.
      if (whyOf(error) === "WRONG_CHAT") {
        toast.error(CHAT_CHANGED, { id: "private-chat-changed" });
        onClose();
      } else if (match && ["IDENTITY_CHANGED", "NUMBERS_DIFFER"].includes(whyOf(error) ?? "")) {
        setWrong(`${first}'s keys changed while you were comparing. Compare the new number.`);
        setAsked((now) => now + 1);
      } else setWrong(failureText(error));
    } finally {
      setBusy(false);
    }
  };

  const halted = stopped || (differs && held.is !== "LOADING");
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8 leading-snug">Compare security numbers with {first}</DialogTitle>
        <DialogDescription className="text-foreground">
          Put your two screens side by side, or call {first}. You should both see the same number. Don't send it in a chat.
        </DialogDescription>
      </DialogHeader>
      <TrialLine className="rounded-md border sm:hidden" />
      {halted && (
        <Notice tone="warn" icon={CircleAlert} role="alert">
          <p className="font-semibold">This chat is stopped</p>
          <p>The numbers are not the same. Don't write anything here. Check with {first} in person, and tell your administrator.</p>
        </Notice>
      )}
      {held.is === "LOADING" && (
        <p role="status" className="py-8 text-center text-sm text-muted-foreground">
          Getting the number…
        </p>
      )}
      {held.is === "NOT_SET_UP" && <p role="status" className="text-sm">{first} hasn't set up Private chat yet.</p>}
      {held.is === "FAILED" && (
        <div className="grid justify-items-center gap-2 text-sm">
          <p role="alert">{held.say}</p>
          <Button variant="outline" onClick={() => setAsked((now) => now + 1)}>Try again</Button>
        </div>
      )}
      {held.is === "NUMBER" && !stopped && <NumberGrid number={held.number.number} label={`Security number with ${person}`} className="grid-cols-3 sm:grid-cols-4" />}
      {wrong && <p role="alert" className="text-sm text-destructive">{wrong}</p>}
      <DialogFooter>
        {held.is === "NUMBER" && !stopped ? (
          <>
            <Button variant="outline" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => runInBackground(answer(false, held.number.key))}>
              <X aria-hidden="true" /> They don't match
            </Button>
            <Button disabled={busy} onClick={() => runInBackground(answer(true, held.number.key))}>
              <Check aria-hidden="true" /> They match
            </Button>
          </>
        ) : (
          <Button variant="outline" onClick={onClose}>Close</Button>
        )}
      </DialogFooter>
    </>
  );
}

/** A dialog; on a phone it fills the screen. */
export function CompareNumbers({ chatId, userId, open, onClose }: About & Readonly<{ open: boolean }>) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-none max-sm:content-start">
        <Compare key={`${chatId}-${userId}`} chatId={chatId} userId={userId} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}
