/** The caller's performance access (menus and the waiting count), and the autosave of a draft. */
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { HR_PERF_AUTOSAVE_MS, type HrPerfSaved } from "@timesheet/shared";
import { HR_PERF_ACCESS_KEY, hrPerfApi } from "../services/hr-perf-api";
import { useAuthStore } from "../store/auth";
import { serverMessage } from "./payroll";
import { runInBackground } from "./run-in-background";
import { isStale } from "./hr-perf";
import { useHrmsStatus } from "./use-hrms";

export function usePerfAccess() {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  const entitled = Boolean(useHrmsStatus()?.entitled.core);
  return useQuery({ queryKey: HR_PERF_ACCESS_KEY, queryFn: hrPerfApi.access, enabled: signedIn && entitled, staleTime: 60_000, retry: false });
}

export type SaveState = "idle" | "dirty" | "saving" | "saved" | "conflict" | "failed";

const SAVED_ELSEWHERE = "This was saved somewhere else, for example in another tab.";

/**
 * Saves a draft a moment after the last key, one save at a time (plan D21). After a lost race nothing more is sent and
 * the text stays on screen. `flush` saves what is waiting and answers with the version to act on.
 */
export function useAutosave<T>(options: Readonly<{ initial: T; version: number; save: (value: T, version: number) => Promise<HrPerfSaved>; onSaved?: (value: T, saved: HrPerfSaved) => void }>) {
  const [value, setValue] = useState<T>(options.initial);
  const [state, setState] = useState<SaveState>("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef(options);
  latest.current = options;
  const box = useRef({ value: options.initial, version: options.version, dirty: false, conflict: false, timer: undefined as ReturnType<typeof setTimeout> | undefined, running: null as Promise<void> | null });

  const send = useCallback((): Promise<void> => {
    const b = box.current;
    if (b.running) return b.running.then(() => send());
    if (!b.dirty || b.conflict) return Promise.resolve();
    const sending = b.value;
    b.dirty = false;
    setState("saving");
    const run = latest.current
      .save(sending, b.version)
      .then((saved) => {
        b.version = saved.version;
        latest.current.onSaved?.(sending, saved);
        setProblem(null);
        setState(b.dirty ? "dirty" : "saved");
      })
      .catch((error: unknown) => {
        b.dirty = true;
        b.conflict = isStale(error);
        setProblem(serverMessage(error, "Your changes are not saved yet. Try again."));
        setState(b.conflict ? "conflict" : "failed");
        throw error;
      })
      .finally(() => {
        b.running = null;
      });
    b.running = run;
    return run;
  }, []);

  const change = useCallback(
    (next: T | ((now: T) => T)) => {
      const b = box.current;
      b.value = typeof next === "function" ? (next as (now: T) => T)(b.value) : next;
      b.dirty = true;
      setValue(b.value);
      if (b.conflict) return;
      setState("dirty");
      clearTimeout(b.timer);
      b.timer = setTimeout(() => runInBackground(send().catch(() => undefined)), HR_PERF_AUTOSAVE_MS);
    },
    [send]
  );

  const flush = useCallback(async () => {
    clearTimeout(box.current.timer);
    await send();
    return box.current.version;
  }, [send]);

  // Only this editor's own save moves the version on. A newer one from anywhere else is somebody else's text: stop
  // saving, so that it is not overwritten, and keep what was typed here.
  useEffect(() => {
    const b = box.current;
    if (b.running || b.conflict || options.version <= b.version) return;
    b.conflict = true;
    clearTimeout(b.timer);
    setProblem(SAVED_ELSEWHERE);
    setState("conflict");
  }, [options.version, state]);

  // Leaving the screen sends what is waiting; closing the tab asks first.
  useEffect(() => {
    const b = box.current;
    const warn = (e: BeforeUnloadEvent) => {
      if (b.dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      clearTimeout(b.timer);
      if (b.dirty) runInBackground(send().catch(() => undefined));
    };
  }, [send]);

  return { value, change, state, problem, flush };
}
