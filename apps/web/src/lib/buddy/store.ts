/** WHAT: what this tab holds of Buddy Chat, in memory only. Nothing here is written to the browser's storage. */
import type { BuddyChatSummary, BuddyChatView, BuddyMessageView, BuddyPending, BuddyPersonStatus, BuddyReads, BuddyStatus } from "@timesheet/shared";
import { create } from "zustand";
import type { People } from "./format";
import type { MessageWindow } from "./merge";
import type { OutboxItem } from "./outbox";
import type { LiveState } from "./stream";

export interface ChatWindow extends MessageWindow {
  loading: boolean;
  error: string | null;
  changeSeq: number;
  /** Where the reader had got to when the chat was opened: the "New messages" line stays there. */
  openedReadSeq: number;
  /** The newest message there was at that moment: what arrives while you watch is not under that line. */
  openedLastSeq: number;
  /** Another number each time the chat is opened, once the two above are right: only then is there a place to open it at. */
  openId: number;
  /** Everything up to here is in this window, or a reply in a thread. A message above it may be missing, so it can't count as read. */
  coveredSeq: number;
}

export interface Thread {
  chatId: number;
  rootSeq: number;
  root: BuddyMessageView | null;
  messages: BuddyMessageView[];
  more: boolean;
  /** The last reply of the pages loaded so far: everything up to here is held, and the next page starts after it. */
  heldTo: number;
  error: string | null;
}

/** A message to bring on screen: a search hit or a notice. In memory only. */
export interface Jump {
  chatId: number;
  seq: number;
  /** A reply: the number of the thread's first message. */
  threadSeq: number | null;
}

export interface BuddyState {
  meId: string;
  status: BuddyStatus | null;
  list: BuddyChatSummary[];
  cursor: string | null;
  listState: "idle" | "loading" | "ready" | "error";
  people: People;
  views: Record<number, BuddyChatView>;
  /** A chat that answered 404: not yours, or gone. */
  missing: Record<number, boolean>;
  windows: Record<number, ChatWindow>;
  thread: Thread | null;
  jump: Jump | null;
  /** By chat: there may be more threads with unread replies than the server listed. */
  threadMore: Record<number, boolean>;
  /** Threads with a reply you have not looked at: by chat, then by the number of the first message, the number of the newest reply. */
  threadNews: Record<number, Record<number, number>>;
  /** The newest reply of each thread you have opened. */
  threadSeen: Record<number, Record<number, number>>;
  outbox: OutboxItem[];
  /** By chat: your messages that wait for their files. Only you have them. */
  pending: Record<number, BuddyPending[]>;
  reads: Record<number, BuddyReads["reads"]>;
  /** By chat, then message: the change that last gave it another text, as far as this tab has heard. Infinity: deleted. At 0: something may have been missed
   *  (engine.ts, watchTexts). */
  texts: Record<number, Record<number, number>>;
  typing: Record<number, Record<string, number>>;
  online: ReadonlySet<string>;
  /** Of those online: nobody has used their app for a while. */
  away: ReadonlySet<string>;
  /** Who is on leave today, or has their shift behind them. */
  standing: Record<string, BuddyPersonStatus>;
  presence: boolean;
  connection: LiveState;
  /** Read aloud by screen readers. */
  announce: { n: number; text: string };
}

export const emptyState = (): BuddyState => ({
  meId: "",
  status: null,
  list: [],
  cursor: null,
  listState: "idle",
  people: {},
  views: {},
  missing: {},
  windows: {},
  thread: null,
  jump: null,
  threadMore: {},
  threadNews: {},
  threadSeen: {},
  outbox: [],
  pending: {},
  reads: {},
  texts: {},
  typing: {},
  online: new Set(),
  away: new Set(),
  standing: {},
  presence: false,
  connection: "off",
  announce: { n: 0, text: "" }
});

export const useBuddy = create<BuddyState>(emptyState);
