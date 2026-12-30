/**
 * WHAT: "What you missed": the button on the line "New messages", and the panel with the points. Beside the messages where there is room, otherwise a sheet
 * over their lower part, which folds up when somebody goes to a message.
 *
 * Every point leads to its messages. Who wrote them and when is from the server; the point itself was written by a model and is shown as plain text.
 */
import { CornerDownRight, Info, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BUDDY_AI_LIMITS, type BuddySummary, type BuddySummarySource } from "@timesheet/shared";
import { aiProblem } from "../../../lib/buddy/ai";
import { goToMessage } from "../../../lib/buddy/engine";
import { firstName, timeOf } from "../../../lib/buddy/format";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { IconButton } from "../parts";
import { Lines, ProblemNote, Receiver, useReceiver } from "./parts";
import type { Summary } from "./use-summary";

const FAILED = "The summary didn't work.";
const REMOVED = "The summary was removed.";
const GONE = { response: { status: 409, data: { code: "BUDDY_AI_GONE" } } };

/** On the line "New messages", in a narrow chat below it. */
export function SummariseMissed({ summary, afterSeq }: Readonly<{ summary: Summary; afterSeq: number }>) {
  const { receiver } = useReceiver(summary.can);
  if (!summary.can) return null;
  return (
    <div className="mb-2 grid justify-items-center gap-1 text-center" data-summary-start>
      {summary.tooFew ? (
        <p role="status" tabIndex={-1} data-summarise className="flex items-center gap-2 rounded-full bg-muted px-3.5 py-1.5 text-sm font-semibold">
          <Info className="h-4 w-4 shrink-0" aria-hidden="true" /> You can read these faster
        </p>
      ) : (
        <>
          {receiver && (
            <Button variant="outline" disabled={summary.open} onClick={() => summary.start(afterSeq, receiver)} data-summarise aria-describedby="buddy-summary-receiver">
              <Sparkles aria-hidden="true" /> Summarise what I missed
            </Button>
          )}
          <Receiver id="buddy-summary-receiver" className="max-w-[460px]" />
        </>
      )}
    </div>
  );
}

const newest = `the newest ${BUDDY_AI_LIMITS.summaryMessages} messages`;
const about = (name: string, answer: Extract<BuddySummary, { state: "DONE" }> | null) => (answer ? `${name}, ${answer.messages} messages from ${timeOf(answer.fromAt)}` : name);

function Points({ answer, onGo }: Readonly<{ answer: Extract<BuddySummary, { state: "DONE" }>; onGo: (source: BuddySummarySource) => void }>) {
  return (
    <>
      {answer.newestOnly && (
        <p className="flex items-start gap-2 rounded-md bg-warning/10 p-2.5 text-sm">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {answer.messages === BUDDY_AI_LIMITS.summaryMessages ? `Only ${newest} were used.` : `There were too many. Only the newest ${answer.messages} messages were used.`}
        </p>
      )}
      <ul className="grid gap-3.5">
        {answer.points.map((point, i) => (
          <li key={i} className="grid gap-1.5">
            <span className="wrap-anywhere whitespace-pre-line">{point.text}</span>
            <span className="flex flex-wrap gap-1.5">
              {point.from.map((source) => (
                <button
                  key={source.seq}
                  type="button"
                  onClick={() => onGo(source)}
                  className="focus-ring inline-flex min-h-[32px] max-w-full items-center gap-1 rounded-full border border-border bg-background px-2.5 text-sm font-semibold hover:bg-muted pointer-coarse:min-h-[44px]"
                >
                  <CornerDownRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="sr-only">Go to the message by </span>
                  <span className="truncate">{firstName(source.sender)}, {timeOf(source.sentAt)}</span>
                </button>
              ))}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">AI can be wrong. Open the messages to check.</p>
      <p className="text-sm text-muted-foreground">Only you see this. It is not saved.</p>
    </>
  );
}

function Body({ summary, onGo }: Readonly<{ summary: Summary; onGo: (source: BuddySummarySource) => void }>) {
  const { asked, answer, gone } = summary;
  if (gone || asked.state === "failed") {
    const problem = aiProblem(gone || asked.state !== "failed" ? GONE : asked.error, FAILED, REMOVED);
    return (
      <ProblemNote problem={problem} onAgain={summary.again} again={problem.gone ? "Summarise again" : undefined}>
        <Button variant="ghost" onClick={summary.close}>Close</Button>
      </ProblemNote>
    );
  }
  if (answer) return <Points answer={answer} onGo={onGo} />;
  return (
    <>
      <p role="status" className="text-sm text-muted-foreground">Summarising the new messages</p>
      <Lines count={3} />
      <Button variant="outline" className="justify-self-start" onClick={summary.close}>Cancel</Button>
    </>
  );
}

/** `onThread`: opens the thread a message is in. */
export function SummaryPanel({ chatId, name, summary, onThread }: Readonly<{ chatId: number; name: string; summary: Summary; onThread?: (rootSeq: number) => void }>) {
  const title = useRef<HTMLHeadingElement>(null);
  const [folded, setFolded] = useState(false);
  useEffect(() => title.current?.focus({ preventScroll: true }), []);
  const go = ({ seq, threadSeq }: BuddySummarySource) => {
    setFolded(true);
    goToMessage({ chatId, seq, threadSeq });
    if (threadSeq !== null) onThread?.(threadSeq);
  };
  return (
    <aside
      aria-label="Summary of new messages"
      data-summary
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        summary.close();
      }}
      className={cn(
        "flex flex-col border-t border-border bg-card",
        // Folded it stands under the message box and covers nothing.
        !folded && "absolute inset-x-0 bottom-0 z-20 max-h-[76%] rounded-t-2xl shadow-2xl motion-safe:animate-in motion-safe:slide-in-from-bottom",
        "@min-[640px]:static @min-[640px]:max-h-none @min-[640px]:w-[320px] @min-[640px]:shrink-0 @min-[640px]:animate-none @min-[640px]:rounded-none @min-[640px]:border-l @min-[640px]:border-t-0 @min-[640px]:shadow-none"
      )}
    >
      <header className="flex min-h-[60px] items-center gap-2 border-b border-border py-1.5 pl-3 pr-2">
        <div className="min-w-0 flex-1">
          <h3 ref={title} tabIndex={-1} className="font-bold focus:outline-hidden">What you missed</h3>
          <p className="truncate text-sm text-muted-foreground">{about(name, summary.answer)}</p>
        </div>
        {folded && <Button variant="outline" className="@min-[640px]:hidden" onClick={() => setFolded(false)}>Show</Button>}
        <IconButton icon={X} label="Close the summary" onClick={summary.close} />
      </header>
      <div className={cn("content-start gap-3 overflow-y-auto overscroll-contain p-3", folded ? "hidden @min-[640px]:grid" : "grid")}>
        <Body summary={summary} onGo={go} />
      </div>
      <p role="status" className="sr-only">{summary.answer ? `The summary is ready. ${summary.answer.points.length} points.` : ""}</p>
    </aside>
  );
}
