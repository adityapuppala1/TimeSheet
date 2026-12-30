/**
 * WHAT: the messages held on this device for one chat: a sorted run of them, with what lies before and after.
 * A message is replaced only by the same or a newer version (changeSeq), so a late event can't bring back old text.
 */
import type { BuddyMessageView } from "@timesheet/shared";

/** The most messages drawn for one chat. Loading past it drops them from the other end, so the page stays fast. */
export const WINDOW_MAX = 400;

export interface MessageWindow {
  messages: BuddyMessageView[];
  olderMore: boolean;
  newerMore: boolean;
}

/** A thread reply lives in its thread, unless the thread's first message is from before the reader's history. */
export const inTimeline = (message: BuddyMessageView, fromSeq: number) => message.threadSeq === null || message.threadSeq <= fromSeq;

export function mergeBySeq(held: readonly BuddyMessageView[], incoming: readonly BuddyMessageView[]): BuddyMessageView[] {
  const bySeq = new Map(held.map((m) => [m.seq, m]));
  for (const message of incoming) {
    const old = bySeq.get(message.seq);
    if (!old || message.changeSeq >= old.changeSeq) bySeq.set(message.seq, message);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

export function trimWindow(win: MessageWindow, keep: "newest" | "oldest", max = WINDOW_MAX): MessageWindow {
  if (win.messages.length <= max) return win;
  return keep === "newest" ? { ...win, messages: win.messages.slice(-max), olderMore: true } : { ...win, messages: win.messages.slice(0, max), newerMore: true };
}

/** New and changed messages from /changes or a catch-up. What lies outside the run is left to be loaded when scrolled to. */
export function applyChanges(win: MessageWindow, changes: readonly BuddyMessageView[], fromSeq: number): MessageWindow {
  const first = win.messages[0]?.seq ?? 0;
  const last = win.messages.at(-1)?.seq ?? 0;
  const wanted = changes.filter((m) => {
    if (!inTimeline(m, fromSeq)) return false;
    if (m.seq < first) return !win.olderMore;
    if (m.seq > last) return !win.newerMore;
    return true;
  });
  if (!wanted.length) return win;
  return trimWindow({ ...win, messages: mergeBySeq(win.messages, wanted) }, "newest");
}
