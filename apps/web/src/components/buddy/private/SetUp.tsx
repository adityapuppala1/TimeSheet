/**
 * WHAT: "Set up on this device" (screen priv-01), and asking to join when there is an identity. Also what stands there instead after this browser was
 * removed or not let in (priv-14), and every case in which it can't be done (section 4 of the plan).
 *
 * NOTHING IS SET UP BY ITSELF, and nothing without the server's own check of who is asking (StartAgain.tsx, `useProof`).
 */
import { ArrowLeft, CalendarX, Clock, Lock, RotateCcw, ShieldX, Smartphone, TriangleAlert, Users } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { BUDDY_PRIVATE_LIMITS, BUDDY_PRIVATE_TRIAL_LIMITS, type BuddyPrivateStop } from "@timesheet/shared";
import { setUp, usePrivate } from "../../../lib/buddy/private";
import { runInBackground } from "../../../lib/run-in-background";
import { parseUserAgent } from "../../../lib/user-agent";
import { useAuthStore } from "../../../store/auth";
import { Button } from "../../ui/button";
import { Notice } from "./CompareNumbers";
import { DEVICES_OF_THE_PROFILE, joinMemory } from "./Join";
import { ProofField, StartAgain, useProof } from "./StartAgain";

const PROMISE =
  "Private chat is built so that only your devices and the other person's devices can open these messages. TimeSphere's server passes them on, and gets the text only of a message that somebody reports.";
const LIMITS = [
  "In a browser, the server also delivers the app itself. Somebody who controls the server could deliver a changed app that reads your messages. Private chat protects against people who read the database or the backups, not against that.",
  "Private chat may be used for real only after an independent outside team has reviewed it.",
  "Until you compare security numbers with a person, a server that cheats could read that chat.",
  "Anyone who can use your device while it is unlocked and signed in can read the messages on it."
];
/** Why nothing can be set up while it is STOPPED. */
const STOPPED: Record<BuddyPrivateStop, { title: string; words: string }> = {
  SETTING: { title: "Private chat is switched off.", words: "No new device can be set up." },
  PLAN: { title: "Private chat is no longer in your plan.", words: "No new device can be set up." },
  TRIAL_ENDED: { title: "The trial of Private chat has ended.", words: "No new device can be set up." },
  TRIAL_FULL: { title: "The trial is full.", words: `Up to ${BUDDY_PRIVATE_TRIAL_LIMITS.peopleMax} people can take part. Ask your administrator.` },
  PULLED_BACK: { title: "Private chat is not available at the moment.", words: "No new device can be set up." }
};
const GONE = {
  REFUSED: {
    icon: ShieldX,
    tone: "warn",
    title: "This device was not let in.",
    words: "Nothing was kept here. If this is your device, try once more. If the numbers differ again, tell your administrator.",
    button: "Try once more"
  },
  EXPIRED: { icon: Clock, tone: "info", title: "This request has ended.", words: "A new device has to be let in within one day.", button: "Ask again" },
  REMOVED: { icon: ShieldX, tone: "warn", title: "This device was removed from Private chat.", words: "Not you? Tell your administrator.", button: "Set up again" }
} as const;

/** Why this browser stopped being a device a moment ago. */
function goneWhy(ended: "REMOVED" | "REFUSED" | null, user: string): keyof typeof GONE | null {
  if (joinMemory.refused === user) return "REFUSED";
  if (ended !== "REFUSED") return ended;
  const asked = joinMemory.asked?.user === user ? joinMemory.asked.at : null;
  return asked !== null && Date.now() - asked >= BUDDY_PRIVATE_LIMITS.waitingHours * 3_600_000 ? "EXPIRED" : "REFUSED";
}

/** Asks the browser not to delete what is stored. false: it said no. Firefox asks the person, who may never answer, so nothing waits long for it. */
async function mayBeKept(): Promise<boolean> {
  const asked = navigator.storage?.persist?.().catch(() => true);
  if (!asked) return true;
  return Promise.race([asked, new Promise<boolean>((done) => setTimeout(() => done(true), 2000))]);
}

function Gone({ why, onAgain }: Readonly<{ why: keyof typeof GONE; onAgain: () => void }>) {
  const { icon, tone, title, words, button } = GONE[why];
  return (
    <div className="mx-auto grid w-full max-w-md gap-3 px-3 py-4">
      <Notice tone={tone} icon={icon} role="status">
        <p>
          <strong>{title}</strong> {words}
        </p>
      </Notice>
      <Button variant={why === "EXPIRED" ? "default" : "outline"} onClick={onAgain}>{button}</Button>
    </div>
  );
}

function Safari() {
  const [how, setHow] = useState(false);
  const { browser, os } = parseUserAgent(navigator.userAgent);
  if (!browser.startsWith("Safari") || !["iOS", "macOS"].includes(os)) return null;
  return (
    <div className="grid gap-2">
      <Notice tone="warn" icon={TriangleAlert}>
        Safari can delete this site's data if you don't visit for 7 days. Add TimeSphere to your Home Screen to keep it.
      </Notice>
      <Button type="button" variant="outline" aria-expanded={how} onClick={() => setHow(!how)}>How to add it</Button>
      {how && (
        <p role="status" className="text-sm">
          On iPhone and iPad, press Share, then "Add to Home Screen". On a Mac, choose File, then "Add to Dock". On an iPhone that is a device of its own.
        </p>
      )}
    </div>
  );
}

function Form({ onStartAgain }: Readonly<{ onStartAgain: () => void }>) {
  const navigate = useNavigate();
  const server = usePrivate((s) => s.server);
  const proof = useProof(setUp);
  /** null: the browser was not asked yet. false: it may delete the messages, and the person was told. */
  const [kept, setKept] = useState<boolean | null>(null);
  const [asking, setAsking] = useState(false);
  const noMain = Boolean(server?.hasIdentity) && !server?.devices.some((one) => one.main);
  const full = (server?.devices.filter((one) => one.state === "ACTIVE").length ?? 0) >= BUDDY_PRIVATE_LIMITS.devicesMax;
  const stop = server?.mode === "STOPPED" ? STOPPED[server.reason ?? "SETTING"] : null;
  const go = (to: string) => runInBackground(Promise.resolve(navigate(to)));

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (kept === null) {
      setAsking(true);
      const answer = await mayBeKept();
      setAsking(false);
      setKept(answer);
      if (!answer) return;
    }
    await proof.submit();
  };

  let instead = null;
  if (stop) {
    instead = (
      <Notice tone="info" icon={server?.reason === "TRIAL_FULL" ? Users : CalendarX} role="status">
        <p>
          <strong>{stop.title}</strong> {stop.words}
        </p>
      </Notice>
    );
  } else if (noMain) {
    instead = (
      <div className="grid justify-items-start gap-2">
        <Notice tone="warn" icon={TriangleAlert} role="status">Your main device was removed, so no new device can be added until you start again.</Notice>
        <Button type="button" variant="outline" className="text-destructive hover:text-destructive" onClick={onStartAgain}>
          <RotateCcw aria-hidden="true" /> Start again
        </Button>
      </div>
    );
  } else if (full) {
    instead = (
      <div className="grid justify-items-start gap-2">
        <Notice tone="warn" icon={TriangleAlert} role="status">
          You have {BUDDY_PRIVATE_LIMITS.devicesMax} devices. Remove one to add this one.
        </Notice>
        <Button type="button" variant="outline" onClick={() => go(DEVICES_OF_THE_PROFILE)}>Show devices</Button>
      </div>
    );
  }

  return (
    <div className="mx-auto grid w-full max-w-[640px] gap-4 px-3 pb-6">
      <Button type="button" variant="outline" className="justify-self-start sm:hidden" onClick={() => go("/app/chat")}>
        <ArrowLeft aria-hidden="true" /> Back to chats
      </Button>
      <h1 className="text-2xl font-bold">Set up Private chat</h1>
      <Notice tone="promise" icon={Lock} className="p-4">{PROMISE}</Notice>
      <section className="grid gap-3 rounded-xl border border-border bg-card p-4 shadow-xs" aria-labelledby="private-limits">
        <h2 id="private-limits" className="text-sm font-bold">What it can't do</h2>
        <ul className="grid gap-3 text-sm">
          {LIMITS.map((words) => (
            <li key={words} className="flex items-start gap-3">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" aria-hidden="true" />
              <span>{words}</span>
            </li>
          ))}
        </ul>
      </section>
      <Notice tone="info" icon={Smartphone}>
        <strong>New devices start empty.</strong> Messages from before today stay on your other devices.
      </Notice>
      {instead ?? (
        <form className="grid gap-3" onSubmit={(event) => runInBackground(send(event))}>
          {server?.hasIdentity && (
            <p className="text-sm">You use Private chat on another device already. This one asks to join, and gets nothing until both show the same number.</p>
          )}
          <Safari />
          {kept === false && (
            <Notice tone="warn" icon={TriangleAlert} role="alert">
              <strong>This browser may delete your messages when it closes.</strong>
            </Notice>
          )}
          {proof.needs && (
            <div className="max-w-sm">
              <ProofField proof={proof} />
            </div>
          )}
          {!proof.needs && proof.wrong && <p role="alert" className="text-sm text-destructive">{proof.wrong}</p>}
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button type="submit" disabled={asking || proof.busy || proof.needs === "FRESH"}>
              <Lock aria-hidden="true" /> {kept === false ? "Set up anyway" : "Set up on this device"}
            </Button>
            <Button type="button" variant="outline" onClick={() => go("/app/chat")}>Not now</Button>
          </div>
          <p className="text-xs text-muted-foreground">We may ask for your password again.</p>
        </form>
      )}
      {server?.hasIdentity && !noMain && !stop && (
        <Button type="button" variant="link" className="justify-self-start p-0" onClick={onStartAgain}>Lost your other devices? Start again</Button>
      )}
    </div>
  );
}

export function SetUp() {
  const ended = usePrivate((s) => s.ended);
  const user = useAuthStore((s) => s.user?.id) ?? "";
  const [seen, setSeen] = useState(false);
  const [again, setAgain] = useState(false);
  const why = seen ? null : goneWhy(ended, user);
  const dismiss = () => {
    joinMemory.refused = null;
    joinMemory.asked = null;
    setSeen(true);
  };
  return (
    <>
      {why ? <Gone why={why} onAgain={dismiss} /> : <Form onStartAgain={() => setAgain(true)} />}
      <StartAgain open={again} onClose={() => setAgain(false)} />
    </>
  );
}
