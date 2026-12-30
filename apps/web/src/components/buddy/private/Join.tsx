/**
 * WHAT: letting a new device in (screen priv-05). `Join` is the new device while it waits. `JoinRequest` is every other device of the person: the main one
 * compares, the others say that somebody asked. "They match" is needed on BOTH.
 */
import { Check, CircleAlert, Clock, ShieldX, Smartphone, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { joinDiffers, joining, joinMatches, usePrivate, whyOf, type JoiningNumber } from "../../../lib/buddy/private";
import { runInBackground } from "../../../lib/run-in-background";
import { useAuthStore } from "../../../store/auth";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../ui/dialog";
import { failureText, Notice, NumberGrid, TrialLine } from "./CompareNumbers";
import { StartAgain } from "./StartAgain";

export const DEVICES_OF_THE_PROFILE = "/app/profile?tab=account&private-devices";

/**
 * What the next screen has to know of this one and the engine can't say, in memory only: that "They don't match" was pressed here, and when this browser
 * asked to join (a request that is over after a day looks like a refusal otherwise). By person, so that the next one of this browser learns nothing.
 */
export const joinMemory: { refused: string | null; asked: { user: string; at: number } | null } = { refused: null, asked: null };

/** The number both sides show. null while the other side's keys are not there yet: asked again every few seconds. */
function useJoiningNumber(device: string | undefined) {
  const [held, setHeld] = useState<{ device: string; number: JoiningNumber | null; failed: string | null } | null>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!device) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const number = await joining(device);
        if (gone) return;
        setHeld({ device, number, failed: null });
        if (!number) timer = setTimeout(() => runInBackground(load()), 3000);
      } catch (error) {
        if (!gone) setHeld({ device, number: null, failed: failureText(error, "The number could not be loaded.") });
      }
    };
    runInBackground(load());
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [device, asked]);
  const mine = held?.device === device ? held : null;
  return { number: mine?.number ?? null, failed: mine?.failed ?? null, again: () => { setHeld(null); setAsked((now) => now + 1); } };
}

/** The answer to the number on the screen. */
function useAnswer(again: () => void) {
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const run = async (work: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setWrong(null);
    try {
      await work();
      return true;
    } catch (error) {
      if (["DEVICE_CHANGED", "IDENTITY_CHANGED"].includes(whyOf(error) ?? "")) {
        setWrong("The keys are not the ones you compared. Nothing was accepted. Compare again.");
        again();
      } else setWrong(failureText(error));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, wrong, run };
}

function Halves({ loaded, wide = false }: Readonly<{ loaded: ReturnType<typeof useJoiningNumber>; wide?: boolean }>) {
  if (loaded.failed) {
    return (
      <div className="grid justify-items-center gap-2 text-sm">
        <p role="alert">{loaded.failed}</p>
        <Button variant="outline" onClick={loaded.again}>Try again</Button>
      </div>
    );
  }
  if (!loaded.number) return <p role="status" className="py-8 text-center text-sm text-muted-foreground">Getting the number…</p>;
  const groups = loaded.number.number.split(" ");
  return (
    <div className={wide ? "grid gap-3 sm:grid-cols-2" : "grid gap-3"}>
      {["First half", "Second half"].map((half, at) => (
        <div key={half} className="grid content-start gap-1">
          <p className="text-xs font-semibold" aria-hidden="true">{half}</p>
          <NumberGrid number={groups.slice(at * 6, at * 6 + 6).join(" ")} label={half} className={wide ? "grid-cols-3 sm:grid-cols-4" : "grid-cols-3"} />
        </div>
      ))}
    </div>
  );
}

export function Join() {
  const server = usePrivate((s) => s.server);
  const accepted = usePrivate((s) => s.accepted);
  const user = useAuthStore((s) => s.user?.id) ?? "";
  const here = server?.devices.find((one) => one.id === server.hereId);
  const noMain = Boolean(server?.hasIdentity) && !server?.devices.some((one) => one.main);
  const loaded = useJoiningNumber(here?.id);
  const answer = useAnswer(loaded.again);
  const [again, setAgain] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  useEffect(() => {
    if (here) joinMemory.asked = { user, at: Date.parse(here.createdAt) };
  }, [user, here]);
  const compared = loaded.number?.compared;

  const differ = async () => {
    if (!compared) return;
    // Before: the next screen is there while this is still running.
    joinMemory.refused = user;
    if (!(await answer.run(() => joinDiffers(compared)))) joinMemory.refused = null;
  };
  return (
    <div className="mx-auto grid w-full max-w-md gap-3 px-3 pb-6">
      <div>
        <h1 ref={title} tabIndex={-1} className="focus-ring rounded-sm text-2xl font-bold">Join Private chat</h1>
        {here && <p className="text-sm text-muted-foreground">This device: {here.name}</p>}
      </div>
      {noMain ? (
        <Notice tone="warn" icon={CircleAlert} role="status">
          Your main device was removed, so no new device can be added until you start again.
        </Notice>
      ) : (
        <>
          <p className="text-sm">
            <strong>Open Private chat on your main device and compare.</strong> Press "They match" on both.
          </p>
          <Halves loaded={loaded} />
          {answer.wrong && <p role="alert" className="text-sm text-destructive">{answer.wrong}</p>}
          <p role="status" className={accepted ? "text-sm font-medium" : "sr-only"}>
            {accepted && "You said they match. Waiting for your main device."}
          </p>
          {compared && (
            <div className="grid gap-2">
              {!accepted && (
                <Button disabled={answer.busy} onClick={() => runInBackground(answer.run(() => joinMatches(compared)))}>
                  <Check aria-hidden="true" /> They match
                </Button>
              )}
              <Button variant="outline" className="text-destructive hover:text-destructive" disabled={answer.busy} onClick={() => runInBackground(differ())}>
                <X aria-hidden="true" /> They don't match
              </Button>
            </div>
          )}
        </>
      )}
      <Notice tone="info" icon={Smartphone}>
        Until both say yes, this device gets no messages. It starts empty: messages from before today stay on your other devices.
      </Notice>
      {server?.mode !== "STOPPED" && (
        <Button variant="link" className="justify-self-center" onClick={() => setAgain(true)}>Lost your main device? Start again</Button>
      )}
      <StartAgain open={again} onClose={() => setAgain(false)} />
    </div>
  );
}

export function JoinRequest() {
  const server = usePrivate((s) => s.server);
  const navigate = useNavigate();
  const waiting = server?.devices.find((one) => one.state === "WAITING" && one.id !== server.hereId);
  const main = Boolean(server?.devices.find((one) => one.id === server.hereId)?.main);
  const [later, setLater] = useState<string | null>(null);
  /** What was just decided here, and about which device. */
  const [done, setDone] = useState<{ name: string; let: boolean } | null>(null);
  const open = main && Boolean(waiting) && waiting?.id !== later && !done;
  const loaded = useJoiningNumber(open ? waiting?.id : undefined);
  const answer = useAnswer(loaded.again);
  const compared = loaded.number?.compared;

  const decide = async (match: boolean) => {
    if (!compared || !waiting) return;
    const { name } = waiting;
    if (await answer.run(() => (match ? joinMatches : joinDiffers)(compared))) setDone({ name, let: match });
  };

  if (done) {
    return (
      <div className="grid gap-2 px-3 pb-3" data-testid="join-done">
        <Notice tone={done.let ? "info" : "warn"} icon={done.let ? Check : ShieldX} role="status">
          {done.let ? (
            <p>
              <strong>{done.name} can join.</strong> It gets messages once "They match" is pressed there too.
            </p>
          ) : (
            <p>
              <strong>{done.name} was not let in.</strong> The numbers were not the same. Not your device? Change your password and tell your administrator.
            </p>
          )}
        </Notice>
        <Button variant="outline" onClick={() => setDone(null)}>Done</Button>
      </div>
    );
  }
  if (!waiting) return null;
  if (!main || later === waiting.id) {
    return (
      <div className="grid gap-2 px-3 pb-3" data-testid="join-asked">
        <Notice tone="warn" icon={main ? Clock : TriangleAlert} role="status">
          <p>
            <strong>A device asked to join Private chat in your name.</strong> Not you? Tell your administrator.
          </p>
        </Notice>
        <Button variant="outline" onClick={() => (main ? setLater(null) : runInBackground(Promise.resolve(navigate(DEVICES_OF_THE_PROFILE))))}>
          {main ? "Compare numbers" : "Show devices"}
        </Button>
      </div>
    );
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && setLater(waiting.id)}>
      <DialogContent className="max-w-3xl max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-none max-sm:content-start">
        <DialogTitle className="pr-8 leading-snug">{waiting.name} wants to join. Do both show this number?</DialogTitle>
        <DialogDescription className="sr-only">Compare the number with the one on the new device, digit by digit.</DialogDescription>
        <TrialLine className="rounded-md border sm:hidden" />
        <Halves loaded={loaded} wide />
        <Notice tone="warn" icon={TriangleAlert}>
          <strong>Not you? Press "They don't match" and tell your administrator.</strong> We also sent you an email.
        </Notice>
        {answer.wrong && <p role="alert" className="text-sm text-destructive">{answer.wrong}</p>}
        <DialogFooter>
          <Button variant="outline" className="text-destructive hover:text-destructive" disabled={!compared || answer.busy} onClick={() => runInBackground(decide(false))}>
            <X aria-hidden="true" /> They don't match
          </Button>
          <Button disabled={!compared || answer.busy} onClick={() => runInBackground(decide(true))}>
            <Check aria-hidden="true" /> They match
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
