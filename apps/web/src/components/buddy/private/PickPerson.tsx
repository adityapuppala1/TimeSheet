/**
 * WHAT: "New private chat" (priv-13): one colleague. Somebody who is not ready gets no chat, and the same sentence whatever the reason. Nothing of the
 * list is kept after it is closed.
 */
import { Lock, Search, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import type { BuddyPrivatePeople } from "@timesheet/shared";
import { findPeople, openChatWith, PrivateRefusal, usePrivate } from "../../../lib/buddy/private";
import { firstName } from "../../../lib/buddy/format";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { PersonAvatar } from "../parts";
import { TrialLine } from "./StateLines";

type Found = BuddyPrivatePeople["people"][number];

/** null while it is asked for. */
function usePeople(open: boolean, text: string) {
  const [found, setFound] = useState<BuddyPrivatePeople | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!open) return;
    let late = false;
    const wait = setTimeout(
      () => {
        setFailed(false);
        findPeople(text).then(
          (next) => !late && setFound(next),
          () => !late && setFailed(true)
        );
      },
      text ? 300 : 0
    );
    return () => {
      late = true;
      clearTimeout(wait);
    };
  }, [open, text, tries]);
  return { found, failed, again: () => setTries((n) => n + 1) };
}

const about = ({ person, ready }: Found, has: boolean) => {
  let state = ready ? "Has set up Private chat" : "Hasn't set up Private chat yet";
  if (has) state = "You have a private chat";
  return [person.designation, state].filter(Boolean).join(". ");
};

function Row({ one, chat, chosen, onChoose, onOpen }: Readonly<{ one: Found; chat?: number; chosen: boolean; onChoose: () => void; onOpen: (chatId: number) => void }>) {
  const words = (
    <>
      <PersonAvatar name={one.person.name} url={one.person.avatarUrl} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{one.person.name}</span>
        <span className="block truncate text-xs text-muted-foreground">{about(one, chat !== undefined)}</span>
      </span>
    </>
  );
  const row = "flex min-h-[56px] w-full items-center gap-3 rounded-lg border border-transparent px-2 text-left";
  if (chat !== undefined) {
    return (
      <button type="button" className={cn(row, "focus-ring hover:bg-muted")} onClick={() => onOpen(chat)}>
        {words}
        <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-bold text-(--buddy-ink)">Open</span>
      </button>
    );
  }
  return (
    <label className={cn(row, "cursor-pointer hover:bg-muted has-focus-visible:ring-2 has-focus-visible:ring-ring", chosen && "border-primary/50 bg-primary/10")}>
      {words}
      <input type="radio" name="private-person" checked={chosen} onChange={onChoose} className="h-5 w-5 shrink-0" style={{ accentColor: "hsl(var(--primary))" }} />
    </label>
  );
}

export function PickPerson({ open, onClose, onOpened }: Readonly<{ open: boolean; onClose: () => void; onOpened: (chatId: number) => void }>) {
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  const chats = usePrivate((s) => s.chats);
  const stopped = usePrivate((s) => s.stopped || s.server?.mode === "STOPPED");
  const { found, failed, again } = usePeople(open, text.trim());

  useEffect(() => {
    if (open) return;
    setText("");
    setChosen(null);
    setWrong("");
  }, [open]);

  const start = async () => {
    if (!chosen?.ready) return;
    setBusy(true);
    setWrong("");
    try {
      onOpened(await openChatWith(chosen.person.id));
    } catch (error) {
      setWrong((error instanceof PrivateRefusal && error.say) || "The chat could not be started.");
    } finally {
      setBusy(false);
    }
  };
  const chatOf = (id: string) => chats.find((chat) => chat.view.person.id === id)?.view.id;

  return (
    <Sheet open={open} onOpenChange={(value) => !value && onClose()}>
      <SheetContent data-buddy-layer className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="p-4 pr-14 text-left">
          <SheetTitle>New private chat</SheetTitle>
          <SheetDescription className="sr-only">Choose one person. Groups can't be private.</SheetDescription>
        </SheetHeader>
        <TrialLine />
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input type="search" value={text} maxLength={100} autoComplete="off" onChange={(e) => setText(e.target.value)} placeholder="Find a colleague by name" aria-label="Find a colleague by name" className="h-[44px] pl-9" />
          </div>
          <p className="text-xs text-muted-foreground" aria-hidden="true">Choose one person. Groups can't be private.</p>
          {!found && !failed && <p role="status" className="text-sm text-muted-foreground">Searching…</p>}
          {failed && (
            <div role="alert" className="grid justify-items-start gap-2 text-sm">
              <p>People could not be loaded.</p>
              <Button variant="outline" onClick={again}>Try again</Button>
            </div>
          )}
          {found && !found.people.length && <p role="status" className="text-sm text-muted-foreground">Nobody found by that name.</p>}
          <ul className="grid gap-0.5" aria-label="Colleagues">
            {found?.people.map((one) => (
              <li key={one.person.id}>
                <Row one={one} chat={chatOf(one.person.id)} chosen={chosen?.person.id === one.person.id} onChoose={() => setChosen(one)} onOpen={onOpened} />
              </li>
            ))}
          </ul>
          {found?.more && <p className="text-xs text-muted-foreground">There are more. Type a name to find them.</p>}
          <div role="status">
            {chosen && !chosen.ready && (
              <p className="flex items-start gap-2 rounded-lg bg-warning/15 px-3 py-2 text-sm">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                <span className="min-w-0 wrap-anywhere">
                  <b>{firstName(chosen.person.name)} hasn't set up Private chat yet.</b> You can write once they have. Ask them in a normal chat.
                </span>
              </p>
            )}
          </div>
          {wrong && <p role="alert" className="text-sm text-destructive-ink">{wrong}</p>}
        </div>
        <div className="flex gap-2 border-t border-border p-4 sm:justify-end">
          <Button variant="outline" className="min-h-[44px] max-sm:flex-1" onClick={onClose}>Cancel</Button>
          <Button className="min-h-[44px] max-sm:flex-1" disabled={busy || stopped || !chosen?.ready} onClick={() => runInBackground(start())}>
            <Lock aria-hidden="true" /> Start chat
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
