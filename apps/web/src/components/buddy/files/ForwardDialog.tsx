/** WHAT: sending a message on to another chat. Its files are not uploaded again; names mentioned stay as text. */
import { useEffect, useState, type FormEvent } from "react";
import { BUDDY_FILE_PROBLEM_WORDS, type BuddyFileProblem, type BuddyMessageView } from "@timesheet/shared";
import { forward, loadList } from "../../../lib/buddy/engine";
import { fileProblemOf, sayError } from "../../../lib/buddy/errors";
import { refusedNames } from "../../../lib/buddy/files";
import { newClientId } from "../../../lib/buddy/outbox";
import { useBuddy } from "../../../lib/buddy/store";
import { runInBackground } from "../../../lib/run-in-background";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { toast } from "../../ui/toaster";
import { ChatAvatar } from "../parts";

const CHECK = "focus-ring h-5 w-5 shrink-0 accent-[hsl(var(--primary))] dark:[color-scheme:dark]";

function Form({ chatId, message, onClose }: Readonly<{ chatId: number; message: BuddyMessageView; onClose: () => void }>) {
  const list = useBuddy((s) => s.list);
  const people = useBuddy((s) => s.people);
  const state = useBuddy((s) => s.listState);
  const more = useBuddy((s) => Boolean(s.cursor));
  const sendFiles = useBuddy((s) => Boolean(s.status?.can.sendFiles));
  const files = sendFiles ? (message.files ?? []).filter((f) => !f.withdrawn) : [];
  const text = Boolean(message.html);
  const [filter, setFilter] = useState("");
  const [to, setTo] = useState<number | null>(null);
  const [withText, setWithText] = useState(true);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [refused, setRefused] = useState<{ why: BuddyFileProblem; ids: string[] } | null>(null);
  // The same one again after a lost answer makes no second message.
  const [clientId] = useState(newClientId);
  useEffect(() => {
    if (state === "idle") runInBackground(loadList());
    else if (filter && more) runInBackground(loadList(true));
  }, [state, filter, more, list.length]);

  const wanted = filter.trim().toLocaleLowerCase();
  const chats = list.filter((c) => !c.left && !c.archived && (!wanted || c.name.toLocaleLowerCase().includes(wanted)));
  const chosen = files.filter((f) => !left.has(f.id));
  const something = chosen.length > 0 || (text && withText);
  const listed = files.length > 1 || (files.length > 0 && text);
  const keepFile = (id: string, on: boolean) => setLeft((now) => new Set(on ? [...now].filter((other) => other !== id) : [...now, id]));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (to === null || !something) return;
    setBusy(true);
    setProblem("");
    setRefused(null);
    runInBackground(
      forward(chatId, message.seq, { clientId, toChatId: to, withText: text && withText, ...(chosen.length && chosen.length < files.length ? { fileIds: chosen.map((f) => f.id) } : {}) }).then(
        () => {
          toast.success(`Forwarded to ${list.find((c) => c.id === to)?.name ?? "the chat"}`);
          onClose();
        },
        (error: unknown) => {
          const why = fileProblemOf(error);
          const at = why ? refusedNames(why, chosen.map((f) => f.name)) : [];
          if (why && at.length) setRefused({ why, ids: at.map((i) => chosen[i].id) });
          // Without a list to mark, the sentence names the file.
          const named = at.length && !listed ? `${at.map((i) => chosen[i].name).join(", ")}: ` : "";
          setProblem(named + sayError(error, "The message was not forwarded."));
          setBusy(false);
        }
      )
    );
  };

  return (
    <form className="grid min-w-0 gap-3" onSubmit={submit}>
      <Input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find a chat by name" placeholder="Find a chat by name" className="h-[44px]" />
      <fieldset className="grid max-h-[min(240px,32dvh)] min-w-0 gap-0.5 overflow-y-auto">
        <legend className="sr-only">Forward to</legend>
        {state === "loading" && <p role="status" className="p-2 text-sm text-muted-foreground">Loading your chats…</p>}
        {state === "error" && <p role="alert" className="p-2 text-sm">Your chats could not be loaded.</p>}
        {state === "ready" && !chats.length && <p role="status" className="p-2 text-sm text-muted-foreground">{wanted ? "No chat has that name." : "No chats yet."}</p>}
        {chats.map((chat) => (
          <label key={chat.id} className="flex min-h-[44px] min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 hover:bg-muted">
            <input type="radio" name="forward-to" className={CHECK} checked={to === chat.id} onChange={() => setTo(chat.id)} />
            <ChatAvatar chat={chat} url={people[chat.otherId ?? ""]?.avatarUrl} className="h-7 w-7 text-[10px]" />
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{chat.name}</span>
            <span className="text-xs text-muted-foreground">{chat.kind === "GROUP" ? "Group" : ""}</span>
          </label>
        ))}
      </fieldset>
      {listed && (
        <fieldset className="grid max-h-[24dvh] min-w-0 gap-0.5 overflow-y-auto border-t border-border pt-2">
          <legend className="text-sm font-semibold">What to forward</legend>
          {text && (
            <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm">
              <input type="checkbox" className={CHECK} checked={withText} onChange={(e) => setWithText(e.target.checked)} /> The message text
            </label>
          )}
          {files.map((file) => (
            <label key={file.id} className="flex min-h-[44px] min-w-0 cursor-pointer items-center gap-2.5 text-sm">
              <input type="checkbox" className={CHECK} checked={!left.has(file.id)} onChange={(e) => keepFile(file.id, e.target.checked)} />
              <span className="min-w-0 wrap-anywhere">
                {file.name}
                {refused?.ids.includes(file.id) && <span className="block text-xs font-medium text-destructive-ink">{BUDDY_FILE_PROBLEM_WORDS[refused.why]}</span>}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {problem && <p role="alert" className="text-sm text-destructive-ink">{problem}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>Cancel</Button>
        <Button type="submit" className="min-h-[44px]" disabled={busy || to === null || !something}>{busy ? "Forwarding…" : "Forward"}</Button>
      </div>
    </form>
  );
}

export function ForwardDialog({ chatId, message, onClose }: Readonly<{ chatId: number; message: BuddyMessageView | null; onClose: () => void }>) {
  return (
    <Dialog open={message !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-buddy-layer className="max-w-md grid-cols-[minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>Forward message</DialogTitle>
          <DialogDescription>Choose a chat. Files are not uploaded again.</DialogDescription>
        </DialogHeader>
        {message && <Form chatId={chatId} message={message} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
