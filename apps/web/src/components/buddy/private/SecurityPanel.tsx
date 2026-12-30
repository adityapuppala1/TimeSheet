/**
 * WHAT: about the security of one private chat (screen priv-06): the security number, both people's devices, the changes of keys as the server tells
 * them beside what this device saw itself, what the server can see, and leaving.
 */
import { RotateCcw, Server, ShieldAlert, ShieldCheck, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { BuddyPrivateDeviceView, BuddyPrivateEventKind } from "@timesheet/shared";
import { keyChanges, securityNumberOf, usePrivate, whyOf, type KeyChanges, type PrivateChat } from "../../../lib/buddy/private";
import { runInBackground } from "../../../lib/run-in-background";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../../ui/sheet";
import { toast } from "../../ui/toaster";
import { CHAT_CHANGED, CompareNumbers, failureText, firstName, Notice, TrialLine } from "./CompareNumbers";
import { dayWords, DeviceIcon, lastOpened, RemoveDevice } from "./Devices";
import { StartAgain } from "./StartAgain";

const Section = ({ title, children }: Readonly<{ title: ReactNode; children: ReactNode }>) => (
  <section className="grid gap-2 border-t border-border pt-4">
    <h3 className="flex items-center gap-2 text-sm font-semibold">{title}</h3>
    {children}
  </section>
);

function Numbers({ contact, first }: Readonly<{ contact: PrivateChat["contact"]; first: string }>) {
  const compared = contact?.state === "SAME" ? contact.pin?.comparedAt : undefined;
  let words = "Not compared yet";
  if (compared) words = `Compared on this device, ${dayWords(compared)}`;
  else if (contact?.state === "DIFFERS") words = "The numbers were not the same. This chat is stopped.";
  else if (contact?.state === "CHANGED") words = `${first}'s keys changed. Compare again.`;
  const Icon = compared ? ShieldCheck : ShieldAlert;
  const since = contact?.pin?.comparedAt ? "you compared numbers" : "you first wrote";
  return (
    <>
      <p className="flex items-start gap-2 text-sm text-muted-foreground">
        <Icon className={compared ? "mt-0.5 h-4 w-4 shrink-0 text-success-ink" : "mt-0.5 h-4 w-4 shrink-0 text-warning-ink"} aria-hidden="true" />
        {words}
      </p>
      {contact?.nameBefore && (
        <p className="text-sm text-muted-foreground wrap-anywhere" data-name-before>
          The name was <span translate="no">{contact.nameBefore}</span> when {since}.
        </p>
      )}
    </>
  );
}

type Shown = { id: string; name: string; main: boolean; words: string };
function DeviceList({ title, devices }: Readonly<{ title: string; devices: Shown[] }>) {
  return (
    <div className="grid gap-2">
      <h4 className="text-sm font-semibold">{title}</h4>
      {devices.length === 0 && <p className="text-sm text-muted-foreground">No devices.</p>}
      <ul className="grid gap-2">
        {devices.map((device) => (
          <li key={device.id} className="flex items-center gap-3">
            <DeviceIcon name={device.name} />
            <div className="min-w-0 flex-1">
              <p className="wrap-anywhere text-sm font-semibold">{device.name}</p>
              <p className="text-xs text-muted-foreground">{device.words}</p>
            </div>
            {device.main && <Badge variant="secondary">Main</Badge>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** `who`: a first name, or null for yourself. */
function changeWords(what: BuddyPrivateEventKind, who: string | null, device: string): string {
  const name = who ?? "You";
  switch (what) {
    case "SET_UP":
      return `${name} set up Private chat: ${device}`;
    case "ASKED":
      return `A device asked to join: ${device}`;
    case "APPROVED":
      return `${name} added a device: ${device}`;
    case "REFUSED":
      return `Not let in: ${device}`;
    case "REMOVED":
      return `${name} removed a device: ${device}`;
    case "STARTED_AGAIN":
      return `${name} started Private chat again`;
  }
}

const SEEN = { KEY: "had another security key", DEVICE_ADDED: "had a new device", DEVICE_GONE: "had one device less" } as const;

/** Where the server's list and what this device saw of the other person don't say the same. */
function differs({ server, here }: KeyChanges): boolean {
  if (!here) return false;
  const named = server.devices.map((one) => one.id).sort().join();
  // A list that is gone for a while, and comes back with the same key, is normal.
  return (server.devices.length > 0 && named !== [...here.devices].sort().join()) || (here.changes.some((one) => one.what === "KEY") && !server.events.some((one) => one.what === "STARTED_AGAIN"));
}

type Row = KeyChanges["server"]["events"][number] & { who: string | null };

/** Two lists, each in the server's order (the newest first), put together without changing either. */
function together(theirs: Row[], mine: Row[]): Row[] {
  const rows: Row[] = [];
  let a = 0;
  let b = 0;
  while (a < theirs.length || b < mine.length) {
    const theirTurn = b >= mine.length || (a < theirs.length && theirs[a].at >= mine[b].at);
    rows.push(theirTurn ? theirs[a++] : mine[b++]);
  }
  return rows;
}

function Changes({ theirs, mine, first }: Readonly<{ theirs: KeyChanges; mine: KeyChanges; first: string }>) {
  const rows = together(
    theirs.server.events.map((one) => ({ ...one, who: first })),
    mine.server.events.map((one) => ({ ...one, who: null }))
  );
  const saw = [...(theirs.here?.changes ?? [])].reverse();
  return (
    <>
      {rows.length === 0 && <p className="text-sm text-muted-foreground">No changes.</p>}
      <ul className="grid gap-1 text-sm">
        {rows.map((row) => (
          <li key={`${row.who}-${row.id}`} className="grid grid-cols-[4.5rem_1fr] gap-2">
            <span className="text-muted-foreground first-letter:uppercase">{dayWords(row.at)}</span>
            <span className="wrap-anywhere">{changeWords(row.what, row.who, row.deviceName)}</span>
          </li>
        ))}
      </ul>
      {saw.length > 0 && (
        <>
          <p className="text-xs font-semibold text-muted-foreground">What this device saw itself</p>
          <ul className="grid gap-1 text-sm">
            {saw.map((change, at) => (
              <li key={at} className="grid grid-cols-[4.5rem_1fr] gap-2">
                <span className="text-muted-foreground first-letter:uppercase">{dayWords(change.at)}</span>
                <span>{first} {SEEN[change.what]}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {differs(theirs) && (
        <Notice tone="warn" icon={TriangleAlert} role="alert">
          The server's list and what this device saw are not the same. Compare security numbers with {first}.
        </Notice>
      )}
    </>
  );
}

const SEES = [
  "Who set up Private chat, on how many devices, their names and when they were last open",
  "Who writes with whom, when, how many messages, from which device, and their rough length",
  "When a device fetched a message, and the network address of every request",
  "That somebody's keys changed, and that somebody blocked somebody",
  "Everything in a message that somebody reports. A reported message can be checked as yours, so you can't deny it"
];

type Lists = { theirs: KeyChanges; mine: KeyChanges };

type About = Readonly<{ chatId: number; userId: string; onClose: () => void }>;

function Panel({ chatId, userId, onClose }: About) {
  const chat = usePrivate((s) => s.chats.find((one) => one.view.id === chatId && one.view.person.id === userId));
  const close = useRef(onClose);
  close.current = onClose;
  const server = usePrivate((s) => s.server);
  const [lists, setLists] = useState<Lists | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  const [comparing, setComparing] = useState(false);
  const [removing, setRemoving] = useState<BuddyPrivateDeviceView | null>(null);
  const [again, setAgain] = useState(false);
  const person = chat?.view.person.name ?? "this person";
  const first = firstName(person);

  // Anew when the devices change.
  const versions = `${server?.deviceVersion}:${server?.identityVersion}`;
  useEffect(() => {
    let gone = false;
    const load = async () => {
      try {
        // First their keys are asked for, so that what this device saw is as new as the server's list.
        await securityNumberOf({ chatId, userId });
        const [theirs, mine] = await Promise.all([keyChanges(chatId), keyChanges(null)]);
        if (!gone) {
          setLists({ theirs, mine });
          setFailed(null);
        }
      } catch (error) {
        if (gone) return;
        if (whyOf(error) === "WRONG_CHAT") {
          toast.error(CHAT_CHANGED, { id: "private-chat-changed" });
          close.current();
        } else setFailed(failureText(error, "The lists could not be loaded."));
      }
    };
    runInBackground(load());
    return () => {
      gone = true;
    };
  }, [chatId, userId, asked, versions]);

  const here = server?.devices.find((one) => one.id === server.hereId);
  const mine = (server?.devices ?? []).filter((one) => one.state === "ACTIVE");
  return (
    <div className="grid content-start gap-4 px-4 pb-6 pt-4">
      <Section title="Security number">
        <Numbers contact={chat?.contact ?? null} first={first} />
        <Button variant="outline" onClick={() => setComparing(true)}>
          <ShieldCheck aria-hidden="true" /> Compare security numbers
        </Button>
      </Section>

      <Section title="Devices">
        {lists && (
          <DeviceList
            title={`${first}'s devices`}
            devices={lists.theirs.server.devices.map((one) => ({ ...one, words: `Added ${dayWords(one.createdAt)}` }))}
          />
        )}
        <DeviceList title="Your devices" devices={mine.map((one) => ({ ...one, words: one.id === server?.hereId ? "This device" : lastOpened(one.lastSeenAt) }))} />
      </Section>

      <Section title="Changes of keys">
        {lists && <Changes {...lists} first={first} />}
        {!lists && !failed && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
        {failed && (
          <div className="grid justify-items-start gap-2 text-sm">
            <p role="alert">{failed}</p>
            <Button variant="outline" onClick={() => setAsked((now) => now + 1)}>Try again</Button>
          </div>
        )}
      </Section>

      <Section
        title={
          <>
            <Server className="h-4 w-4" aria-hidden="true" /> What the server can see
          </>
        }
      >
        <ul className="grid list-disc gap-1 pl-5 text-sm">
          {SEES.map((words) => <li key={words}>{words}</li>)}
        </ul>
        <p className="text-sm">
          <strong>It does not get</strong> the text, what a message replies to, which message was deleted, or whether it was read. It can tell that something without text was
          sent, such as a deletion.
        </p>
        <Notice tone="warn" icon={TriangleAlert}>
          A server that delivers a changed app could read your messages. Until you compare security numbers, a server that cheats could read this chat too.
        </Notice>
        <p className="text-sm text-muted-foreground">Anyone who can use your device while it is unlocked and signed in can read the messages on it.</p>
      </Section>

      <section className="grid gap-2 border-t border-border pt-4">
        {here && (
          <>
            <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => setRemoving(here)}>
              <Trash2 aria-hidden="true" /> Remove this device
            </Button>
            <p className="text-xs text-muted-foreground">
              Deletes the private messages kept on this device. Who you wrote with is kept here as numbers that are not sealed, until you remove it.
            </p>
          </>
        )}
        {server?.mode !== "STOPPED" && (
          <>
            <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => setAgain(true)}>
              <RotateCcw aria-hidden="true" /> Start again
            </Button>
            <p className="text-xs text-muted-foreground">Removes all your devices and their history. Everyone you write to is warned.</p>
          </>
        )}
      </section>

      <CompareNumbers chatId={chatId} userId={userId} open={comparing} onClose={() => setComparing(false)} />
      <RemoveDevice device={removing} onClose={() => setRemoving(null)} />
      <StartAgain open={again} onClose={() => setAgain(false)} />
    </div>
  );
}

/** From the side; on a phone it fills the screen. */
export function SecurityPanel({ chatId, userId, open, onClose }: About & Readonly<{ open: boolean }>) {
  const person = usePrivate((s) => s.chats.find((one) => one.view.id === chatId && one.view.person.id === userId)?.view.person.name) ?? "this person";
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent side="right" className="w-full overflow-y-auto overscroll-contain p-0 sm:w-[360px] sm:max-w-[360px]">
        <header className="sticky top-0 z-10 border-b border-border bg-popover px-4 py-3">
          <SheetTitle className="text-base font-bold">Security</SheetTitle>
          <SheetDescription className="text-xs text-muted-foreground">Private chat with {person}</SheetDescription>
        </header>
        <TrialLine />
        <Panel key={`${chatId}-${userId}`} chatId={chatId} userId={userId} onClose={onClose} />
      </SheetContent>
    </Sheet>
  );
}
