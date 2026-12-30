/** WHAT: start a chat with one person, or a group with several, chosen by name or in one step (GroupStart.tsx). */
import { useEffect, useState } from "react";
import { BUDDY_CHAT_LIMITS, type BuddyAdders, type BuddyPersonView, type BuddySenders } from "@timesheet/shared";
import { wantBoxFocus } from "../../lib/buddy/box-focus";
import { took } from "../../lib/buddy/engine";
import { sayError } from "../../lib/buddy/errors";
import { useBuddy } from "../../lib/buddy/store";
import { runInBackground } from "../../lib/run-in-background";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { AddersChoice, SendersChoice } from "./details/GroupRights";
import { GroupStart, StartButtons, useGroupSources, type StartFrom } from "./GroupStart";
import { PeoplePicker } from "./PeoplePicker";

export function NewChatSheet({ open, onClose, onOpened }: Readonly<{ open: boolean; onClose: () => void; onOpened: (chatId: number) => void }>) {
  const canGroup = useBuddy((s) => Boolean(s.status?.can.createGroups));
  const max = useBuddy((s) => s.status?.limits?.maxGroupSize ?? null);
  const [chosen, setChosen] = useState<BuddyPersonView[]>([]);
  const [name, setName] = useState("");
  const [senders, setSenders] = useState<BuddySenders>("EVERYONE");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [adders, setAdders] = useState<BuddyAdders>("ADMINS");
  /** Everybody from a department and so on, instead of people one by one. */
  const [from, setFrom] = useState<StartFrom | null>(null);
  /** The name that was filled in here: it goes again with the list it came from, one that somebody typed stays. */
  const [suggested, setSuggested] = useState("");
  /** The chat that was started here: its text box gets the focus when this has closed. */
  const [started, setStarted] = useState<number | null>(null);
  const { data: sources } = useGroupSources(open && canGroup);
  const group = chosen.length > 1 || (from !== null && chosen.length > 0);
  const over = max === null ? 0 : chosen.length + 1 - max;

  const fromList = (people: BuddyPersonView[], words: string) => {
    setChosen(people);
    setName((now) => (now === "" || now === suggested ? words.slice(0, BUDDY_CHAT_LIMITS.groupNameMax) : now));
    setSuggested(words.slice(0, BUDDY_CHAT_LIMITS.groupNameMax));
  };
  const back = () => {
    setFrom(null);
    fromList([], "");
  };

  useEffect(() => {
    if (open) return setStarted(null);
    setChosen([]);
    setName("");
    setSenders("EVERYONE");
    setAdders("ADMINS");
    setFrom(null);
    setSuggested("");
    setProblem("");
  }, [open]);

  const start = () => {
    setBusy(true);
    setProblem("");
    const request = group ? buddyChatApi.createGroup({ name: name.trim(), userIds: chosen.map((p) => p.id), whoCanSend: senders, whoCanAdd: adders }) : buddyChatApi.direct(chosen[0].id);
    runInBackground(
      request
        .then((view) => {
          took(view);
          setStarted(view.id);
          onClose();
          onOpened(view.id);
        })
        .catch((error: unknown) => setProblem(sayError(error, "The chat could not be started.")))
        .finally(() => setBusy(false))
    );
  };

  return (
    <Sheet open={open} onOpenChange={(value) => !value && onClose()}>
      <SheetContent
        data-buddy-layer
        className="flex w-full flex-col gap-3 overflow-y-auto sm:max-w-md"
        onCloseAutoFocus={
          started === null
            ? undefined
            : (event) => {
                event.preventDefault();
                wantBoxFocus(started);
              }
        }
      >
        <SheetHeader>
          <SheetTitle>{canGroup ? "New chat or group" : "New chat"}</SheetTitle>
          <SheetDescription>{canGroup ? "Choose one person for a chat, or several for a group." : "Choose a person."}</SheetDescription>
        </SheetHeader>
        {from !== null && sources ? (
          <GroupStart key={from} from={from} sources={sources} onBack={back} onChange={fromList} />
        ) : (
          <>
            <PeoplePicker chosen={chosen} onChange={(next) => setChosen(canGroup ? next : next.slice(-1))} />
            {chosen.length === 0 && <StartButtons sources={sources} onStart={setFrom} />}
          </>
        )}
        {group && (
          <div className="grid gap-3 border-t border-border pt-3">
            <label className="grid gap-1 text-sm font-semibold">
              Group name
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={BUDDY_CHAT_LIMITS.groupNameMax} className="h-[44px]" />
            </label>
            <SendersChoice value={senders} onChange={setSenders} />
            <AddersChoice value={adders} onChange={setAdders} />
            {over > 0 && <p role="alert" className="text-sm text-destructive">A group can have {max} people with you. Take out {over} or more.</p>}
          </div>
        )}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <div className="mt-auto flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={start} disabled={busy || chosen.length === 0 || (group && (!name.trim() || over > 0))}>{group ? "Create group" : "Start chat"}</Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
