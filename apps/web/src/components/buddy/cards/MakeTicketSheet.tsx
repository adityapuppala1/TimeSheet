/**
 * WHAT: a ticket from one message. The ticket is made the ordinary way, POST /api/tickets, with the rights of the person who makes it. Then, if
 * they want, a message with its link is sent in the chat, as any message of theirs.
 *
 * TWO STEPS, AND THE FIRST ONE STAYS: a link that could not be posted never costs the ticket, and "Try again" posts the link only, with the same
 * clientId, so it is there once.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { BuddyChatView, BuddyMessageView } from "@timesheet/shared";
import { asMe, post } from "../../../lib/buddy/engine";
import { sayError, statusOf } from "../../../lib/buddy/errors";
import { nameOf } from "../../../lib/buddy/format";
import { newClientId } from "../../../lib/buddy/outbox";
import { useBuddy } from "../../../lib/buddy/store";
import { descriptionOf, fits, linkMessage, plainText } from "../../../lib/buddy/ticket-from-message";
import { runInBackground } from "../../../lib/run-in-background";
import { pickableTicketTypes, taskLikeType } from "../../../lib/ticket-draft";
import { useFaceStatus } from "../../../lib/use-face-status";
import { projectApi, ticketApi, ticketTypeApi } from "../../../services/api";
import { TicketDraft } from "../ai/TicketDraft";
import { FaceVerificationDialog } from "../../FaceVerificationDialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Textarea } from "../../ui/textarea";
import { toast } from "../../ui/toaster";

const TITLE = { min: 3, max: 255 } as const;
const FIELD = "grid gap-1 text-sm font-semibold";
const SELECT = "focus-ring h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-2 font-normal";

/** Without an answer the ticket may be there all the same. */
function mayExist(error: unknown): boolean {
  const status = statusOf(error);
  return status === undefined || status >= 500 || status === 408;
}
function sayNotCreated(error: unknown): string {
  if (mayExist(error)) return "The server gave no clear answer. Look in Tickets whether the ticket is there before you try again.";
  return sayError(error, "The ticket could not be created.");
}

interface Made {
  id: string;
  key: string;
}

/** Before another try after one without a clear answer. */
function AskAgain({ open, onOpenChange, onAgain }: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void; onAgain: () => void }>) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-buddy-layer>
        <AlertDialogHeader>
          <AlertDialogTitle>Create the ticket again?</AlertDialogTitle>
          <AlertDialogDescription>The ticket may already exist, because the server gave no clear answer the last time. Look in Tickets first. If it is there, this makes a second one.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onAgain}>Create again</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The ticket is there, its link is not. */
function LinkFailed({ made, problem, busy, onAgain, onClose }: Readonly<{ made: Made; problem: string; busy: boolean; onAgain: () => void; onClose: () => void }>) {
  return (
    <>
      <div role="alert" className="grid gap-1 rounded-md border border-border bg-muted p-3 text-sm" data-link-failed>
        <p className="font-semibold">Ticket {made.key} was created.</p>
        <p>The link could not be posted in the chat. {problem}</p>
      </div>
      <div className="mt-auto flex justify-end gap-2 pt-2">
        <Button variant="ghost" onClick={onClose}>Close</Button>
        <Button onClick={onAgain} disabled={busy} autoFocus>Try again</Button>
      </div>
    </>
  );
}

export function MakeTicketSheet({ view, message, onClose }: Readonly<{ view: BuddyChatView; message: BuddyMessageView; onClose: () => void }>) {
  const people = useBuddy((s) => s.people);
  const meId = useBuddy((s) => s.meId);
  const client = useQueryClient();
  const [title, setTitle] = useState("");
  const [chosenProject, setProject] = useState("");
  const [chosenType, setType] = useState("");
  const [assigneeId, setAssignee] = useState("");
  const [description, setDescription] = useState(() => plainText(message.html));
  const [withLink, setWithLink] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [made, setMade] = useState<Made | null>(null);
  const [faceOpen, setFaceOpen] = useState(false);
  /** One try had no clear answer: from then on another one is asked about first. */
  const [unsure, setUnsure] = useState(false);
  const [askAgain, setAskAgain] = useState(false);
  const [clientId] = useState(newClientId);
  /** At once, before the next draw: a double click makes one ticket. */
  const running = useRef(false);

  const projects = useQuery({ queryKey: ["projects"], queryFn: () => projectApi.list() });
  const list = (projects.data ?? []) as { id: string; name: string }[];
  const projectId = chosenProject || (list.length === 1 ? list[0].id : "");
  const types = useQuery({ queryKey: ["ticket-types"], queryFn: () => ticketTypeApi.list() });
  const typeList = pickableTicketTypes(types.data ?? []);
  const type = chosenType || taskLikeType(typeList);
  const members = useQuery({ queryKey: ["project-assignments", projectId], queryFn: () => projectApi.assignments(projectId), enabled: Boolean(projectId) });
  const face = useFaceStatus();
  /** Nobody can write here (blocked, admins only, archived): then there is no link to offer. */
  const canPost = view.sendBlock === null;
  const tooLong = !fits(description);
  const ready = title.trim().length >= TITLE.min && Boolean(projectId) && type !== "" && !tooLong;

  const once = (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProblem("");
    runInBackground(
      work().finally(() => {
        running.current = false;
        setBusy(false);
      })
    );
  };

  const postLink = async (ticket: Made) => {
    try {
      await post({ chatId: message.chatId, clientId, html: linkMessage(ticket.id), ...(message.threadSeq === null ? {} : { threadSeq: message.threadSeq }) });
      toast.success(`Ticket ${ticket.key} created`, { description: "The link is in the chat." });
      onClose();
    } catch (error) {
      setMade(ticket);
      setProblem(sayError(error, "That did not work."));
    }
  };

  const create = (faceVerificationId?: string) =>
    once(async () => {
      let ticket: Made;
      try {
        const body = { projectId, type, title: title.trim(), description: descriptionOf(description, message), assigneeId: assigneeId || undefined, ...(faceVerificationId ? { faceVerificationId } : {}) };
        ticket = await asMe(() => ticketApi.create(body, true));
      } catch (error) {
        // Another person signed in on this browser: this text is none of theirs.
        if (useBuddy.getState().meId !== meId) return onClose();
        if (mayExist(error)) {
          setUnsure(true);
          runInBackground(client.invalidateQueries({ queryKey: ["tickets"] }));
        }
        setProblem(sayNotCreated(error));
        // The workspace asks for a face check since this page was loaded.
        if (statusOf(error) === 428) setFaceOpen(true);
        return;
      }
      runInBackground(client.invalidateQueries({ queryKey: ["tickets"] }));
      if (withLink && canPost) return postLink(ticket);
      toast.success(`Ticket ${ticket.key} created`);
      onClose();
    });

  const go = () => {
    if (face.data?.requiredForTicket) setFaceOpen(true);
    else create();
  };
  const submit = () => {
    if (!ready || running.current) return;
    if (unsure) setAskAgain(true);
    else go();
  };
  const close = () => {
    if (!running.current) onClose();
  };

  /** Back to the message: the button that opened this is gone by now. */
  const toMessage = (event: Event) => {
    event.preventDefault();
    document.querySelector<HTMLElement>(`[data-message][data-seq="${message.seq}"]`)?.focus({ preventScroll: true });
  };

  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      {/* A click beside it does not throw away what was typed. */}
      <SheetContent data-buddy-layer className="flex w-full flex-col gap-3 overflow-y-auto sm:max-w-md" onInteractOutside={(event) => event.preventDefault()} onCloseAutoFocus={toMessage}>
        <SheetHeader>
          <SheetTitle>Make a ticket</SheetTitle>
          <SheetDescription>From a message by {message.senderId === meId ? "you" : nameOf(people, message.senderId)}</SheetDescription>
        </SheetHeader>
        {made ? (
          <LinkFailed made={made} problem={problem} busy={busy} onAgain={() => once(() => postLink(made))} onClose={close} />
        ) : (
          <form
            className="flex flex-1 flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <TicketDraft message={message} now={{ title, description }} onTexts={(texts) => { setTitle(texts.title); setDescription(texts.description); }} />
            <label className={FIELD}>
              Title
              <Input value={title} onChange={(e) => setTitle(e.target.value)} required minLength={TITLE.min} maxLength={TITLE.max} autoFocus autoComplete="off" className="h-[44px] font-normal" />
            </label>
            <label className={FIELD}>
              Project
              <select value={projectId} onChange={(e) => { setProject(e.target.value); setAssignee(""); }} required className={SELECT}>
                <option value="">{projects.isPending ? "Loading…" : "Choose a project"}</option>
                {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            {projects.isError && <p role="alert" className="text-sm text-destructive-ink">The projects could not be loaded. Close this and try again.</p>}
            <label className={FIELD}>
              Type
              <select value={type} onChange={(e) => setType(e.target.value)} required className={SELECT}>
                {!type && <option value="">{types.isPending ? "Loading…" : "Choose a type"}</option>}
                {typeList.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
              </select>
            </label>
            {types.isError && <p role="alert" className="text-sm text-destructive-ink">The ticket types could not be loaded. Close this and try again.</p>}
            <label className={FIELD}>
              Assign to
              <select value={assigneeId} onChange={(e) => setAssignee(e.target.value)} disabled={!projectId} className={SELECT}>
                <option value="">Nobody yet</option>
                {(members.data ?? []).map((m) => <option key={m.userId} value={m.userId}>{m.user.name}</option>)}
              </select>
            </label>
            <div className="grid gap-1">
              <label className={FIELD}>
                Description
                <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={6} className="font-normal" aria-describedby="ticket-from-chat-readers" />
              </label>
              <p id="ticket-from-chat-readers" className="text-sm text-muted-foreground">People who can open this project will read this text. A link back to the message is added. It opens only for people in this chat.</p>
              {tooLong && <p role="alert" className="text-sm text-destructive-ink">This text is too long for a ticket. Shorten it.</p>}
            </div>
            {canPost ? (
              <label className="flex min-h-[44px] items-center gap-2.5 text-sm">
                <input type="checkbox" checked={withLink} onChange={(e) => setWithLink(e.target.checked)} className="focus-ring h-5 w-5 shrink-0 accent-(--buddy-ink)" />
                Post a link to the ticket in the chat
              </label>
            ) : (
              <p className="text-sm text-muted-foreground">You can't write in this chat, so no link is posted.</p>
            )}
            {problem && <p role="alert" className="text-sm text-destructive-ink">{problem}</p>}
            <div className="mt-auto flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={close} disabled={busy}>Cancel</Button>
              <Button type="submit" disabled={!ready || busy}>{busy ? "Creating…" : "Create ticket"}</Button>
            </div>
          </form>
        )}
      </SheetContent>
      <AskAgain open={askAgain} onOpenChange={setAskAgain} onAgain={go} />
      <FaceVerificationDialog open={faceOpen} onOpenChange={setFaceOpen} context="TICKET" actionLabel="create the ticket" onVerified={(id) => { setFaceOpen(false); create(id); }} />
    </Sheet>
  );
}
