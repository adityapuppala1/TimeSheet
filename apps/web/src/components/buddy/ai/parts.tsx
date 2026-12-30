/** WHAT: small pieces of the AI help screens: where the text goes, what went wrong, and lines while the answer is written. */
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, RotateCcw, ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { buddyReceiverText, type BuddyAiReceiver } from "@timesheet/shared";
import type { AiProblem } from "../../../lib/buddy/ai";
import { sayError } from "../../../lib/buddy/errors";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { buddyChatApi } from "../../../services/buddy-chat-api";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";

export const BUDDY_RECEIVER_KEY = ["buddy", "ai", "receiver"] as const;

/**
 * Where the text goes, as the server says. `receiver` is null until that is known, and there is no button that sends anything until then: the button hands on
 * the one that is on the screen, and the server refuses when it is another by now.
 */
export function useReceiver(wanted = true) {
  const { data, isError, error, isFetching, refetch } = useQuery({ queryKey: BUDDY_RECEIVER_KEY, queryFn: buddyChatApi.aiReceiver, staleTime: 60_000, retry: false, enabled: wanted });
  return { receiver: (!isError && data) || null, isError, error, looking: isFetching, look: () => runInBackground(refetch()) };
}

/** Said before anything is sent. */
export function Receiver({ className, id }: Readonly<{ className?: string; id?: string }>) {
  const { receiver, isError, error, looking, look } = useReceiver();
  let text = "Looking up where the text goes…";
  if (receiver) text = buddyReceiverText(receiver);
  else if (isError && !looking) text = `It could not be found out where the text goes. ${sayError(error)}`;
  return (
    <>
      <p id={id} role="status" className={cn("text-xs text-muted-foreground", className)} data-receiver>{text}</p>
      {isError && (
        <Button type="button" variant="outline" className="justify-self-start" disabled={looking} onClick={look}>
          <RotateCcw aria-hidden="true" /> Look again
        </Button>
      )}
    </>
  );
}

export function ProblemNote({ problem, onAgain, again = "Try again", children }: Readonly<{ problem: AiProblem; onAgain: (receiver: BuddyAiReceiver) => void; again?: string; children?: ReactNode }>) {
  const { receiver } = useReceiver(problem.again);
  const Icon = problem.gone ? ShieldAlert : CircleAlert;
  return (
    <div className="grid gap-2">
      <div role="alert" className="flex items-start gap-2 rounded-md border border-border bg-muted p-3 text-sm" data-ai-problem>
        <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", !problem.gone && "text-destructive-ink")} aria-hidden="true" />
        <p className="min-w-0"><b>{problem.title}</b> {problem.text}</p>
      </div>
      {problem.again && <Receiver />}
      <div className="flex flex-wrap gap-2">
        {problem.again && receiver && (
          <Button type="button" variant="outline" onClick={() => onAgain(receiver)}>
            <RotateCcw aria-hidden="true" /> {again}
          </Button>
        )}
        {children}
      </div>
    </div>
  );
}

export const Lines = ({ count = 1 }: Readonly<{ count?: number }>) => (
  <div aria-hidden="true" className="grid gap-4">
    {Array.from({ length: count }, (_, i) => (
      <div key={i} className="grid gap-1.5">
        <Skeleton className="h-3.5 w-[94%] motion-reduce:animate-none" />
        <Skeleton className="h-3.5 w-[70%] motion-reduce:animate-none" />
      </div>
    ))}
  </div>
);
