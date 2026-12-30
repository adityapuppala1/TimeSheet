/** WHAT: one AI request of one screen. It starts with a press, can be stopped, and its answer lives in this screen's memory only: gone when it closes. */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { runInBackground } from "../../../lib/run-in-background";
import { newReceiverOf } from "../../../lib/buddy/ai";
import { useBuddy } from "../../../lib/buddy/store";
import { NO_BUDDY_AI, type BuddyAiCan } from "@timesheet/shared";
import { BUDDY_RECEIVER_KEY } from "./parts";

export type Asked<T> = { state: "idle" } | { state: "running" } | { state: "done"; answer: T } | { state: "failed"; error: unknown };

/** Which helpers this person may use now. The server asks again. */
export const useAiCan = (): BuddyAiCan => useBuddy((s) => s.status?.can.useAi ?? (NO_BUDDY_AI as BuddyAiCan));

export function useAsk<T>() {
  const [asked, setAsked] = useState<Asked<T>>({ state: "idle" });
  const running = useRef<AbortController | null>(null);
  const queryClient = useQueryClient();
  const stop = useCallback(() => {
    running.current?.abort();
    running.current = null;
    setAsked({ state: "idle" });
  }, []);
  useEffect(
    () => () => {
      running.current?.abort();
      running.current = null;
    },
    []
  );
  const ask = useCallback((work: (signal: AbortSignal) => Promise<T>, done?: (answer: T) => void) => {
    running.current?.abort();
    const mine = new AbortController();
    running.current = mine;
    setAsked({ state: "running" });
    // An answer that nobody waits for any more is dropped.
    const last = (next: () => void) => {
      if (running.current !== mine) return;
      running.current = null;
      next();
    };
    runInBackground(
      work(mine.signal).then(
        (answer) =>
          last(() => {
            setAsked({ state: "done", answer });
            done?.(answer);
          }),
        (error: unknown) =>
          last(() => {
            // Refused because the text would go somewhere else by now: the screen names the new place.
            const now = newReceiverOf(error);
            if (now) queryClient.setQueryData(BUDDY_RECEIVER_KEY, now);
            setAsked({ state: "failed", error });
          })
      )
    );
  }, [queryClient]);
  return { asked, ask, stop };
}
