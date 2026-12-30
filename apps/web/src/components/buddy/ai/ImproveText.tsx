/**
 * WHAT: "Improve my text" in the message box: shorter, clearer or more polite. The suggestion takes the place of the text in the box; "Undo" brings the old
 * one back. Nothing is sent: the person presses Send. A text that changed while the AI worked is never replaced: then the suggestion waits below the box.
 */
import type { Editor } from "@tiptap/react";
import { Sparkles, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import { BUDDY_AI_LIMITS, type BuddyAiReceiver, type BuddyImproved, type BuddyTextWay } from "@timesheet/shared";
import { aiProblem, hasStyles, markedText, suggestionDoc } from "../../../lib/buddy/ai";
import { buddyChatApi } from "../../../services/buddy-chat-api";
import { Button } from "../../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { Dots, IconButton } from "../parts";
import { ProblemNote, Receiver, useReceiver } from "./parts";
import { useAsk } from "./use-ask";

const WAYS: readonly { how: BuddyTextWay; label: string }[] = [
  { how: "SHORTER", label: "Shorter" },
  { how: "CLEARER", label: "Clearer" },
  { how: "POLITER", label: "More polite" }
];

/** One for each message box. */
export function useImprove(editor: Editor | null) {
  const { asked, ask, stop } = useAsk<BuddyImproved>();
  /** What the suggestion replaced, while it stands in the box unchanged. */
  const [before, setBefore] = useState<object | null>(null);
  /** A suggestion for a text that changed in the meantime. */
  const [waiting, setWaiting] = useState<object | null>(null);
  const [how, setHow] = useState<BuddyTextWay>("SHORTER");
  const busy = asked.state === "running";
  const lock = (on: boolean) => {
    if (editor && !editor.isDestroyed) editor.setEditable(!on, false);
  };
  // What was typed after the suggestion must not go with "Undo".
  useEffect(() => {
    if (!editor || !before) return;
    // Not "update": a draft from another device comes in without one.
    const changed = ({ transaction }: { transaction: { docChanged: boolean } }) => transaction.docChanged && setBefore(null);
    editor.on("transaction", changed);
    return () => {
      editor.off("transaction", changed);
    };
  }, [editor, before]);
  const use = (suggestion: object) => {
    if (!editor || editor.isDestroyed) return;
    const old = editor.getJSON();
    editor.commands.setContent(suggestion);
    editor.commands.focus("end");
    setWaiting(null);
    setBefore(old);
  };
  const improve = (way: BuddyTextWay, receiver: BuddyAiReceiver) => {
    if (!editor || editor.isDestroyed || busy) return;
    const old = JSON.stringify(editor.getJSON());
    const { text: marked, mentions } = markedText(editor);
    setHow(way);
    setBefore(null);
    setWaiting(null);
    lock(true);
    ask(
      async (signal) => {
        try {
          return await buddyChatApi.improve({ text: marked, how: way, receiver }, signal);
        } finally {
          lock(false);
        }
      },
      ({ text }) => {
        if (editor.isDestroyed) return;
        const suggestion = suggestionDoc(text, mentions);
        if (JSON.stringify(editor.getJSON()) === old) use(suggestion);
        else setWaiting(suggestion);
      }
    );
  };
  const undo = () => {
    if (!editor || editor.isDestroyed || !before) return;
    editor.commands.setContent(before);
    editor.commands.focus("end");
    setBefore(null);
    stop();
  };
  /** The box was sent, or the suggestion is not wanted. */
  const drop = () => {
    setBefore(null);
    setWaiting(null);
    stop();
  };
  return { asked, busy, how, suggested: before !== null, waiting: waiting !== null, improve, use: () => waiting && use(waiting), undo, stop, drop };
}
export type Improve = ReturnType<typeof useImprove>;

export function ImproveButton({ editor, improve, disabled }: Readonly<{ editor: Editor; improve: Improve; disabled: boolean }>) {
  const [open, setOpen] = useState(false);
  const { receiver } = useReceiver(open);
  const letters = editor.getText().trim().length;
  let no = "";
  if (letters === 0) no = "Write something first.";
  else if (letters > BUDDY_AI_LIMITS.textChars) no = `This text is too long for AI help. Use ${BUDDY_AI_LIMITS.textChars.toLocaleString()} characters or fewer.`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton icon={Sparkles} label="Improve my text with AI" disabled={disabled || improve.busy} />
      </PopoverTrigger>
      <PopoverContent data-buddy-layer className="grid w-[min(300px,calc(100vw-2rem))] gap-1 p-2" align="start" side="top">
        <p className="px-2 pt-1 text-sm font-bold">Improve my text</p>
        {no ? (
          <p role="status" className="px-2 pb-1 text-sm">{no}</p>
        ) : (
          <>
            {receiver && WAYS.map(({ how, label }) => (
              <Button
                key={how}
                variant="ghost"
                className="min-h-[44px] justify-start"
                onClick={() => {
                  setOpen(false);
                  improve.improve(how, receiver);
                }}
              >
                {label}
              </Button>
            ))}
            {hasStyles(editor.getJSON()) && <p className="px-2 text-xs text-muted-foreground">Bold text, lists and links become plain text.</p>}
          </>
        )}
        <Receiver className="px-2 pb-1" />
      </PopoverContent>
    </Popover>
  );
}

/** Under the box: writing, added, or what went wrong. */
export function ImproveLine({ improve }: Readonly<{ improve: Improve }>) {
  const { asked, busy, suggested, waiting } = improve;
  if (asked.state === "failed") {
    return (
      <div className="mt-1.5">
        <ProblemNote problem={aiProblem(asked.error, "The suggestion didn't work.", "The suggestion was removed.")} onAgain={(receiver) => improve.improve(improve.how, receiver)}>
          <Button variant="ghost" onClick={improve.stop}>Close</Button>
        </ProblemNote>
      </div>
    );
  }
  if (waiting) {
    return (
      <div role="status" className="mt-1 flex flex-wrap items-center gap-x-2 text-sm" data-improve="waiting">
        <span className="min-w-0 flex-1">Your text changed in the meantime, so it was left as it is.</span>
        <Button variant="outline" onClick={improve.use}>Use the suggestion</Button>
        <Button variant="ghost" onClick={improve.drop}>Keep my text</Button>
      </div>
    );
  }
  if (!busy && !suggested) return null;
  return (
    <div role="status" className="mt-1 flex flex-wrap items-center gap-x-2 text-sm" data-improve={busy ? "running" : "added"}>
      {busy && <Dots />}
      <span className="min-w-0 flex-1">{busy ? "AI is working on your text" : "AI suggestion added. Check it before you send."}</span>
      {busy ? (
        <Button variant="ghost" onClick={improve.stop}>Cancel</Button>
      ) : (
        <Button variant="ghost" onClick={improve.undo}>
          <Undo2 aria-hidden="true" /> Undo
        </Button>
      )}
    </div>
  );
}
