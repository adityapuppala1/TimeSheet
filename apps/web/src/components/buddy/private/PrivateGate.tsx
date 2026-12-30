/**
 * WHAT: what Private chat shows in each state of lib/buddy/private/store.ts. This file is loaded only when somebody opens the page, and the library
 * for the keys only when the state needs it. The screens of the steps 7 and 8 stand in files of their own: SetUp, Join and PrivateChat.
 */
import { AppWindow, Globe, HardDrive, TriangleAlert, UserRoundCheck, Info, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useParams } from "react-router";
import type { BuddyPrivateStop } from "@timesheet/shared";
import { openPrivate, removeDevice, useHere as takeHere, usePrivate, type PrivatePhase } from "../../../lib/buddy/private";
import { runInBackground } from "../../../lib/run-in-background";
import { useAuthStore } from "../../../store/auth";
import { AppLoader } from "../../ui/app-loader";
import { Button } from "../../ui/button";
import { failureText, Notice, TrialLine } from "./CompareNumbers";
import { Join, JoinRequest } from "./Join";
import { PrivateChat } from "./PrivateChat";
import { SetUp } from "./SetUp";
import { signOutHere } from "./StartAgain";

export function PrivateGate() {
  const phase = usePrivate((s) => s.phase);
  const userId = useAuthStore((s) => s.user?.id);
  const chatId = Number(useParams().chatId) || null;
  // Not when the phase changes: signing out closes it, and that must not open it again.
  useEffect(() => {
    if (userId) runInBackground(openPrivate());
  }, [userId]);
  // Once it is open, the chat says for itself what is so, under its header.
  if (phase === "OPEN") {
    return (
      <div data-testid="private-chat">
        <JoinRequest />
        <PrivateChat chatId={chatId} />
      </div>
    );
  }
  return (
    <div className="grid gap-3" data-testid="private-chat">
      <Lines />
      <Part phase={phase} />
    </div>
  );
}

const STOPPED: Record<BuddyPrivateStop, string> = {
  SETTING: "Private chat is switched off. You can still read what is on this device.",
  PLAN: "Private chat is no longer in your plan. You can still read what is on this device.",
  TRIAL_ENDED: "The trial of Private chat has ended. You can still read what is on this device.",
  TRIAL_FULL: "The trial is full. Up to 25 people can take part. Ask your administrator.",
  PULLED_BACK: "Private chat is not available at the moment. You can still read what is on this device."
};

/** What stands above every private screen but the open chat. */
function Lines() {
  // The set-up screen says itself why nothing can be set up.
  const reading = usePrivate((s) => s.phase === "WAITING");
  const reason = usePrivate((s) => (s.server?.mode === "STOPPED" ? (s.server.reason ?? "SETTING") : null));
  const stopped = usePrivate((s) => s.stopped);
  return (
    <>
      <TrialLine />
      {reading && reason && (
        <Notice tone="info" icon={Info} role="status" className="mx-3">{STOPPED[reason]}</Notice>
      )}
      {stopped && (
        <div className="grid gap-2 px-3">
          <Notice tone="warn" icon={TriangleAlert} role="alert">
            <strong>Private chat is stopped on this device.</strong> The server gave a security key for you that isn't yours. Your messages are still here. Tell your
            administrator.
          </Notice>
          <Button variant="outline" onClick={() => globalThis.location.reload()}>Check again</Button>
        </div>
      )}
    </>
  );
}

function Part({ phase }: Readonly<{ phase: PrivatePhase }>) {
  switch (phase) {
    case "SET_UP":
      return <SetUp />;
    case "WAITING":
      return <Join />;
    case "OPEN":
      return null;
    case "OPENING":
      return <AppLoader label="Opening your private messages" />;
    case "CLOSED":
      return null;
    default:
      return <Closed phase={phase} />;
  }
}

function Closed({ phase }: Readonly<{ phase: Exclude<PrivatePhase, "SET_UP" | "WAITING" | "OPEN" | "OPENING" | "CLOSED"> }>) {
  switch (phase) {
    case "OFF":
      return <Say icon={Info}>Private chat is not available for your account.</Say>;
    case "NOT_SECURE":
      return <Say icon={Globe}>This needs a secure (https) address. Normal chats work as before.</Say>;
    case "NOT_SUPPORTED":
      return <Say icon={Globe}>This browser can't open Private chat. Use a newer one. Normal chats work as before.</Say>;
    case "NOT_REMEMBERED":
      return (
        <Say icon={UserRoundCheck} action={<Button variant="outline" onClick={() => runInBackground(signOutHere())}>Sign out</Button>}>
          Sign in with Remember me on your own computer to use Private chat.
        </Say>
      );
    case "OTHER_TAB":
      return (
        <Say icon={AppWindow} action={<Button onClick={() => runInBackground(takeHere())}>Use it here</Button>}>Private chat is open in another tab.</Say>
      );
    case "LOST":
      return <Say icon={HardDrive} action={<RemoveHere />}>The private messages of this device are gone from this browser. Remove this device, then set it up again.</Say>;
    case "DAMAGED":
      return (
        <Say
          icon={TriangleAlert}
          action={
            <>
              <Button onClick={() => globalThis.location.reload()}>Reload the page</Button>
              <RemoveHere sure />
            </>
          }
        >
          Your private messages can't be opened. Reload the page first. If that doesn't help, remove this device and set it up again.
        </Say>
      );
    case "FAILED":
      return <Failed />;
  }
}

function Failed() {
  // The browser doesn't ask for that part of the app again before a reload.
  const reload = usePrivate((s) => s.problem === "NOT_LOADED");
  return (
    <Say icon={TriangleAlert} action={<Button variant="outline" onClick={() => (reload ? globalThis.location.reload() : runInBackground(openPrivate()))}>{reload ? "Reload the page" : "Try again"}</Button>}>
      Private chat could not be opened.
    </Say>
  );
}

function Say({ icon: Icon, children, action }: Readonly<{ icon: LucideIcon; children: ReactNode; action?: ReactNode }>) {
  return (
    <div className="mx-auto grid w-full max-w-md gap-3 px-3 py-6">
      <div className="flex items-start gap-3 rounded-xl border border-border bg-card p-4">
        <Icon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <p>{children}</p>
      </div>
      {action && <div className="grid gap-2">{action}</div>}
    </div>
  );
}

/** `sure`: something may still be there, so it asks once more. */
function RemoveHere({ sure = false }: Readonly<{ sure?: boolean }>) {
  const here = usePrivate((s) => s.server?.hereId);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  if (!here) return null;
  const remove = async () => {
    setBusy(true);
    setWrong(null);
    try {
      await removeDevice(here);
    } catch (error) {
      // Once it is removed another screen is there, and this one is gone.
      setWrong(failureText(error, "This device could not be removed. Reload the page and try again."));
    } finally {
      setBusy(false);
    }
  };
  if (sure && !asked) return <Button variant="outline" onClick={() => setAsked(true)}>Remove this device</Button>;
  return (
    <div className="grid justify-items-center gap-2">
      {sure && <p className="text-sm">The private messages on this device will be deleted for good.</p>}
      <Button variant="destructive" disabled={busy} onClick={() => runInBackground(remove())}>{sure ? "Delete them and remove this device" : "Remove this device"}</Button>
      {wrong && <p role="alert" className="text-sm text-destructive">{wrong}</p>}
    </div>
  );
}
