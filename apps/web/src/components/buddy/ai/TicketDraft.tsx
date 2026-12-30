/** WHAT: in "Make a ticket": a title and a description suggested from the discussion. They go into the form's two boxes; the person checks and saves.
 *  What was typed while it was made stays: then the suggestion waits beside it. */
import { Sparkles, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BuddyAiReceiver, BuddyMessageView, BuddyTicketDraft } from "@timesheet/shared";
import { aiProblem } from "../../../lib/buddy/ai";
import { timeOf } from "../../../lib/buddy/format";
import { buddyChatApi } from "../../../services/buddy-chat-api";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Lines, ProblemNote, Receiver, useReceiver } from "./parts";
import { useAiCan, useAsk } from "./use-ask";

type Texts = Pick<BuddyTicketDraft, "title" | "description">;
const same = (a: Texts, b: Texts) => a.title === b.title && a.description === b.description;
const span = ({ messages, fromAt, toAt }: BuddyTicketDraft) =>
  messages === 1 ? `From 1 message, ${timeOf(fromAt)}` : `From ${messages} messages, ${timeOf(fromAt)} to ${timeOf(toAt)}`;

export function TicketDraft({ message, now, onTexts }: Readonly<{ message: BuddyMessageView; now: Texts; onTexts: (texts: Texts) => void }>) {
  const can = useAiCan().draftTicket;
  const { asked, ask, stop } = useAsk<BuddyTicketDraft>();
  /** What the suggestion replaced, once it is in the boxes. */
  const [before, setBefore] = useState<Texts | null>(null);
  const { receiver } = useReceiver(can);
  const boxes = useRef(now);
  useEffect(() => {
    boxes.current = now;
  });
  if (!can) return null;
  const use = ({ title, description }: Texts) => {
    setBefore(boxes.current);
    onTexts({ title, description });
  };
  const suggest = (shown: BuddyAiReceiver) => {
    const typed = now;
    setBefore(null);
    ask(
      (signal) => buddyChatApi.draftTicket({ chatId: message.chatId, seq: message.seq, receiver: shown }, signal),
      (draft) => {
        if (same(boxes.current, typed)) use(draft);
      }
    );
  };
  const undo = () => {
    if (before) onTexts(before);
    setBefore(null);
    stop();
  };
  const box = "grid gap-1.5 rounded-md border border-border bg-muted/50 p-3 text-sm";
  if (asked.state === "failed") {
    return <ProblemNote problem={aiProblem(asked.error, "The suggestion didn't work.", "The suggestion was removed.")} onAgain={suggest} />;
  }
  if (asked.state === "running") {
    return (
      <div className={box}>
        <p role="status">Reading the discussion</p>
        <Lines />
        <Button type="button" variant="ghost" className="justify-self-start" onClick={stop}>Cancel</Button>
      </div>
    );
  }
  if (asked.state === "done" && !before) {
    const { title, description } = asked.answer;
    return (
      <div className={box} role="status" data-ticket-draft="waiting">
        <p className="font-semibold">You changed the text in the meantime, so it was left as it is.</p>
        <p className="wrap-anywhere"><b>{title}</b></p>
        <p className="max-h-40 overflow-y-auto wrap-anywhere whitespace-pre-line">{description}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => use(asked.answer)}>Use the suggestion</Button>
          <Button type="button" variant="ghost" onClick={stop}>Keep my text</Button>
        </div>
      </div>
    );
  }
  if (asked.state === "done") {
    return (
      <div className={box} role="status" data-ticket-draft>
        <p className="flex flex-wrap items-center gap-2 font-semibold">
          <Sparkles className="h-4 w-4 shrink-0 text-(--buddy-ink)" aria-hidden="true" /> Suggested from the discussion <Badge variant="secondary">AI draft</Badge>
        </p>
        <p>Check the text below before you save. Nothing is created yet.</p>
        <p className="text-muted-foreground">{span(asked.answer)}</p>
        {same(now, asked.answer) && (
          <Button type="button" variant="ghost" className="justify-self-start" onClick={undo}>
            <Undo2 aria-hidden="true" /> Undo
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className={box}>
      {receiver && (
        <Button type="button" variant="outline" className="justify-self-start" onClick={() => suggest(receiver)} aria-describedby="ticket-draft-receiver">
          <Sparkles aria-hidden="true" /> Suggest from the discussion
        </Button>
      )}
      <p className="text-xs text-muted-foreground">Reads this message, its thread and up to 20 messages before it.</p>
      <Receiver id="ticket-draft-receiver" />
    </div>
  );
}
