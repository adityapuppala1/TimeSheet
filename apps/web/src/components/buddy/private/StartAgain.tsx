/**
 * WHAT: "Start again" (screen priv-12), and showing once more that it is you: what setting up and starting again both ask for.
 *
 * THERE IS NO WAY ROUND IT. The server decides what it takes (`details.needs`); this only asks. What was typed stays in the field's state until the
 * answer has come, and goes nowhere else.
 */
import { CircleAlert, Info, RotateCcw, ShieldAlert, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { BUDDY_PRIVATE_CODES, type BuddyPrivateAgain, type BuddyPrivateDeviceInput } from "@timesheet/shared";
import { PrivateRefusal, startAgain, whyOf } from "../../../lib/buddy/private";
import { runInBackground } from "../../../lib/run-in-background";
import { signOut } from "../../../lib/sign-out";
import { parseUserAgent } from "../../../lib/user-agent";
import { authApi } from "../../../services/api";
import { useAuthStore } from "../../../store/auth";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { failureText, Notice } from "./CompareNumbers";

/** "Chrome on Windows": what the other devices and the contacts call this one. */
export function deviceName(userAgent = navigator.userAgent): string {
  const { browser, os, device } = parseUserAgent(userAgent);
  let where = os;
  if (os === "iOS") where = device === "tablet" ? "iPad" : "iPhone";
  const name = where ? `${browser.replace(/ [\d.]+$/, "")} on ${where}` : browser.replace(/ [\d.]+$/, "");
  return name.trim().slice(0, 60) || "This browser";
}

export async function signOutHere(): Promise<void> {
  await signOut({ endSession: authApi.logout, clearLocal: () => useAuthStore.getState().logout() });
}

/**
 * Sends `send` with the password or the code, when something was typed. `needs`: what the server said it takes, once it has said so.
 */
export function useProof(send: (input: BuddyPrivateDeviceInput) => Promise<unknown>) {
  const [needs, setNeeds] = useState<BuddyPrivateAgain | null>(null);
  /** With the kind of field it was typed into. */
  const [typed, setTyped] = useState({ value: "", isCode: false });
  const { value } = typed;
  const [useCode, setUseCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  /** Something was typed and not taken: only then is the field wrong. Before that the sentence is a question. */
  const [refused, setRefused] = useState(false);
  const code = needs === "CODE" || useCode;
  const setValue = (now: string) => setTyped({ value: now, isCode: code });
  const submit = async () => {
    setBusy(true);
    setWrong(null);
    setRefused(false);
    try {
      let proof: { password?: string; code?: string } = {};
      if (value) proof = code ? { code: value.trim() } : { password: value };
      await send({ name: deviceName(), ...proof });
    } catch (error) {
      const asked = error instanceof PrivateRefusal && whyOf(error) === BUDDY_PRIVATE_CODES.SIGN_IN_AGAIN ? (error.details.needs as BuddyPrivateAgain) : null;
      if (asked) setNeeds(asked);
      setWrong(failureText(error));
      setRefused(Boolean(value));
      // Only what was sent goes. What was typed meanwhile stays, but not a password in the field for a code, which shows what stands in it.
      setTyped((now) => ((asked === "CODE" && !now.isCode) || now.value === value ? { value: "", isCode: false } : now));
    } finally {
      setBusy(false);
    }
  };
  return { needs, value, setValue, code, setUseCode, busy, wrong, refused, submit };
}
export type Proof = ReturnType<typeof useProof>;

/** The field and what was wrong with it. An account that has neither signs in again. */
export function ProofField({ proof }: Readonly<{ proof: Proof }>) {
  const id = useId();
  const { needs, value, setValue, code, setUseCode, wrong, refused } = proof;
  // It appears because the server asked, after the person pressed the button: that is where they go on.
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (needs && needs !== "FRESH") field.current?.focus();
  }, [needs, code]);
  if (needs === "FRESH") {
    return (
      <div className="grid justify-items-start gap-2">
        <p role="alert" className="text-sm">{wrong}</p>
        <Button type="button" variant="outline" onClick={() => runInBackground(signOutHere())}>Sign out and sign in again</Button>
      </div>
    );
  }
  return (
    <div className="grid gap-1.5 text-left">
      <Label htmlFor={id}>{code ? "Code from your authenticator app" : "Your password"}</Label>
      <Input
        id={id}
        ref={field}
        key={code ? "code" : "password"}
        type={code ? "text" : "password"}
        inputMode={code ? "numeric" : undefined}
        autoComplete={code ? "one-time-code" : "current-password"}
        value={value}
        maxLength={code ? 40 : 200}
        aria-describedby={wrong ? `${id}-wrong` : undefined}
        aria-invalid={refused || undefined}
        onChange={(event) => setValue(event.target.value)}
      />
      {wrong && <p id={`${id}-wrong`} role="alert" className={refused ? "text-sm text-destructive" : "text-sm"}>{wrong}</p>}
      {needs !== "CODE" && needs !== "PASSWORD" && (
        <Button type="button" variant="link" className="h-auto min-h-[24px] justify-self-start p-0 text-xs font-medium" onClick={() => { setUseCode(!code); setValue(""); }}>
          {code ? "Use your password instead" : "Or a code from your second step, if you use one"}
        </Button>
      )}
    </div>
  );
}

const POINTS = [
  [Trash2, "All your devices are removed, with the private messages on them. Nobody can bring them back."],
  [ShieldAlert, "You get a new security number, and this device becomes your main device."],
  [CircleAlert, "Everyone you write to is warned. They can't write to you until they have dealt with it. People who had compared numbers with you must compare again."]
] as const;

function Form({ onClose }: Readonly<{ onClose: () => void }>) {
  const proof = useProof(async (input) => {
    await startAgain(input);
    onClose();
  });
  const send = (event: FormEvent) => {
    event.preventDefault();
    runInBackground(proof.submit());
  };
  return (
    <form className="grid gap-4" onSubmit={send}>
      <DialogHeader>
        <DialogTitle className="pr-8 leading-snug">Start again with Private chat?</DialogTitle>
        <DialogDescription className="sr-only">What starting again does.</DialogDescription>
      </DialogHeader>
      <ul className="grid gap-3 text-sm">
        {POINTS.map(([Icon, words]) => (
          <li key={words} className="flex items-start gap-3">
            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
            <span>{words}</span>
          </li>
        ))}
      </ul>
      <Notice tone="info" icon={Info}>Only lost one device? Remove that one instead. Your other devices keep their messages.</Notice>
      <ProofField proof={proof} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="destructive" disabled={proof.busy || proof.needs === "FRESH"}>
          <RotateCcw aria-hidden="true" /> Start again
        </Button>
      </DialogFooter>
    </form>
  );
}

export function StartAgain({ open, onClose }: Readonly<{ open: boolean; onClose: () => void }>) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <Form onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}
