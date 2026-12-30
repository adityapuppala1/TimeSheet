/** WHAT: "Summarise what I missed" in one open chat: the request, and that its answer goes when a message in it does. */
import { useCallback, useEffect, useRef, useState } from "react";
import type { BuddyAiReceiver, BuddySummary } from "@timesheet/shared";
import { TEXTS_MISSED, textsKnownAgain, watchTexts } from "../../../lib/buddy/engine";
import { useBuddy } from "../../../lib/buddy/store";
import { buddyChatApi } from "../../../services/buddy-chat-api";
import { useAiCan, useAsk } from "./use-ask";

type Done = Extract<BuddySummary, { state: "DONE" }>;
const NONE: Record<number, number> = {};

/** One of the messages it was made of was edited or deleted since, cited or not, loaded here or not; or that can't be told; or the chat is not open to this
 *  person any more. */
function useGone(chatId: number, answer: Done | null): boolean {
  const closed = useBuddy((s) => Boolean(s.missing[chatId]) || Boolean(s.views[chatId]?.left));
  const texts = useBuddy((s) => s.texts[chatId] ?? NONE);
  if (!answer) return false;
  return closed || texts[TEXTS_MISSED] !== undefined || answer.used.some(({ seq, editChangeSeq }) => (texts[seq] ?? 0) > editChangeSeq);
}

export function useSummary(chatId: number) {
  const { asked, ask, stop } = useAsk<BuddySummary>();
  const can = useAiCan().catchUp;
  /** The last message above the line, while the panel is open. */
  const [afterSeq, setAfterSeq] = useState<number | null>(null);
  const [tooFew, setTooFew] = useState(false);
  const answer = asked.state === "done" && asked.answer.state === "DONE" ? asked.answer : null;
  const goneNow = useGone(chatId, answer);
  const [gone, setGone] = useState(false);
  // It does not come back.
  if (goneNow && !gone) setGone(true);

  const start = useCallback(
    (after: number, receiver: BuddyAiReceiver) => {
      textsKnownAgain(chatId);
      setAfterSeq(after);
      setTooFew(false);
      setGone(false);
      ask(
        (signal) => buddyChatApi.summarise({ chatId, afterSeq: after, receiver }, signal),
        (now) => {
          if (now.state !== "TOO_FEW") return;
          setTooFew(true);
          setAfterSeq(null);
        }
      );
    },
    [ask, chatId]
  );
  const close = useCallback(() => {
    stop();
    setGone(false);
    setAfterSeq(null);
  }, [stop]);
  const open = afterSeq !== null;
  useEffect(() => (open ? watchTexts(chatId) : undefined), [open, chatId]);
  // Closed: back to the button, or to what stands in its place.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) document.querySelector<HTMLElement>("[data-summarise]")?.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [open]);
  return { can, open, tooFew, asked, answer: gone ? null : answer, gone, start, again: (receiver: BuddyAiReceiver) => afterSeq !== null && start(afterSeq, receiver), close };
}
export type Summary = ReturnType<typeof useSummary>;
