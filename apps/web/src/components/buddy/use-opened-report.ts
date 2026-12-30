/**
 * WHAT: the one report that is open on the safety page. The server records every request for a report, so each one follows a press:
 * `open` is for buttons only. An address (?report=...), Back, a reload or a refreshed cache never asks; the page then offers to open it.
 * That is also why it is not held in the query cache, which asks again by itself.
 */
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import type { BuddyReportView } from "@timesheet/shared";
import { runInBackground } from "../../lib/run-in-background";
import { buddyChatApi } from "../../services/buddy-chat-api";

export interface OpenedReport {
  id: string;
  /** What the address named when it was pressed: until it changes, the new report is shown already. */
  from: string | null;
  report: BuddyReportView | null;
  error: unknown;
}

/** `selected`: the report the address names. `select`: puts one into the address. */
export function useOpenedReport(selected: string | null, select: (id: string) => unknown) {
  const { key } = useLocation();
  const [opened, setOpened] = useState<OpenedReport | null>(null);
  /** The request that counts. */
  const asked = useRef<{ id: string; busy: boolean; failed: boolean } | null>(null);
  /** The report on its way into the address after a press. */
  const going = useRef<string | null>(null);

  const load = useCallback((id: string, from: string | null) => {
    if (asked.current?.id === id && asked.current.busy) return;
    const mine = { id, busy: true, failed: false };
    asked.current = mine;
    setOpened((now) => (now?.id === id ? { ...now, error: null } : { id, from, report: null, error: null }));
    const finish = (change: Partial<OpenedReport>) => {
      mine.busy = false;
      mine.failed = Boolean(change.error);
      if (asked.current === mine) setOpened((now) => (now ? { ...now, ...change } : now));
    };
    runInBackground(buddyChatApi.openReport(id).then((report) => finish({ report }), (error: unknown) => finish({ error: error ?? new Error("No answer.") })));
  }, []);

  // Any other way to an address closes what was open. After a press it is the one that was pressed.
  useLayoutEffect(() => {
    const pressed = going.current !== null && going.current === selected;
    going.current = null;
    if (pressed) return;
    asked.current = null;
    setOpened(null);
    // Every step through the history has its own key, also to the same report.
  }, [key, selected]);

  /** Pressed in the list or on "Open this report". One that is open already stays as it is. */
  const open = (id: string) => {
    if (asked.current?.id === id && !asked.current.failed) return;
    if (selected !== id) {
      going.current = id;
      select(id);
    }
    load(id, selected);
  };
  /** The answer to a decision. */
  const take = (report: BuddyReportView) => setOpened((now) => (now?.id === report.id ? { ...now, report } : now));
  const here = opened && (opened.id === selected || opened.from === selected);
  return { opened: here ? opened : null, open, reload: (id: string) => load(id, selected), take };
}
