/**
 * WHAT: messages on their way. One at a time for each chat, in the order written. Each has its own clientId for life, so sending it
 * again (after a lost answer) never makes a second message on the server. Kept in memory only.
 */
import type { BuddyFileKind, BuddyFileProblem, BuddyStickerId } from "@timesheet/shared";
import { canRetry, codeOf, fileProblemOf, retryAfterOf, sayError } from "./errors";

export interface OutboxItem {
  clientId: string;
  chatId: number;
  html: string;
  /** Then `html` is "". */
  sticker?: BuddyStickerId;
  replyToSeq?: number;
  threadSeq?: number;
  /** Uploads that go with it, with what is needed to show them meanwhile. */
  files?: { id: string; name: string; kind: BuddyFileKind; bytes: number }[];
  createdAt: string;
  state: "waiting" | "sending" | "failed";
  problem?: string;
  /** Of a failed one: the server would not take a file. */
  refusal?: BuddyFileProblem;
}

/**
 * What became of the first try, for a message box that keeps the message until it is known.
 * "queued": it goes on by itself, or shows as failed under the chat. "refused": it is not in the outbox any more, the box still has it.
 */
export type FirstTry = { kind: "sent" } | { kind: "queued" } | { kind: "refused"; error: unknown };

/** A file was refused, or is being checked again: the person decides, with the message still in front of them. */
const givesBack = (error: unknown) => codeOf(error) === "BUDDY_FILE_REFUSED" || codeOf(error) === "BUDDY_FILES_UNAVAILABLE";

export function newClientId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const WAITS = [1000, 2000, 4000, 8000, 15000];

export function createOutbox<Answer>(deps: {
  send: (item: OutboxItem) => Promise<Answer>;
  sent: (item: OutboxItem, answer: Answer) => void;
  changed: (items: OutboxItem[]) => void;
}) {
  let items: OutboxItem[] = [];
  const busy = new Set<number>();
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  const tries = new Map<number, number>();
  let generation = 0;
  const watchers = new Map<string, (outcome: FirstTry) => void>();
  const settle = (clientId: string, outcome: FirstTry) => {
    const watcher = watchers.get(clientId);
    watchers.delete(clientId);
    watcher?.(outcome);
  };
  /** The line of this chat has stopped: nobody sits and waits for it. */
  const settleChat = (chatId: number) => items.filter((i) => i.chatId === chatId).forEach((i) => settle(i.clientId, { kind: "queued" }));

  const set = (next: OutboxItem[]) => {
    items = next;
    deps.changed(items);
  };
  const patch = (clientId: string, change: Partial<OutboxItem>) => set(items.map((i) => (i.clientId === clientId ? { ...i, ...change } : i)));
  const drop = (clientId: string) => set(items.filter((i) => i.clientId !== clientId));

  function failedSend(item: OutboxItem, error: unknown) {
    const { chatId, clientId } = item;
    if (watchers.has(clientId) && givesBack(error)) {
      tries.delete(chatId);
      drop(clientId);
      settle(clientId, { kind: "refused", error });
    } else if (canRetry(error)) {
      const n = tries.get(chatId) ?? 0;
      tries.set(chatId, n + 1);
      const wait = retryAfterOf(error) ? retryAfterOf(error)! * 1000 : WAITS[Math.min(n, WAITS.length - 1)];
      patch(clientId, { state: "waiting", problem: sayError(error) });
      timers.set(chatId, setTimeout(() => {
        timers.delete(chatId);
        void run(chatId);
      }, wait));
      settleChat(chatId);
    } else {
      patch(clientId, { state: "failed", problem: sayError(error), refusal: fileProblemOf(error) });
      settle(clientId, { kind: "queued" });
    }
  }

  async function run(chatId: number): Promise<void> {
    if (busy.has(chatId) || timers.has(chatId)) return;
    const item = items.find((i) => i.chatId === chatId && i.state !== "failed");
    if (!item) return;
    const mine = generation;
    busy.add(chatId);
    patch(item.clientId, { state: "sending", problem: undefined, refusal: undefined });
    try {
      const answer = await deps.send(item);
      if (mine !== generation) return;
      tries.delete(chatId);
      // It may have been matched already, by the same message arriving over the live connection.
      drop(item.clientId);
      deps.sent(item, answer);
      settle(item.clientId, { kind: "sent" });
    } catch (error) {
      if (mine !== generation || !items.some((i) => i.clientId === item.clientId)) return;
      failedSend(item, error);
    } finally {
      if (mine === generation) {
        busy.delete(chatId);
        if (!timers.has(chatId)) void run(chatId);
      }
    }
  }

  const stopWaiting = (chatId: number) => {
    clearTimeout(timers.get(chatId));
    timers.delete(chatId);
  };

  return {
    items: () => items,
    add(item: Omit<OutboxItem, "state" | "createdAt" | "clientId">, watcher?: (outcome: FirstTry) => void) {
      const full: OutboxItem = { ...item, clientId: newClientId(), createdAt: new Date().toISOString(), state: "waiting" };
      set([...items, full]);
      if (watcher) watchers.set(full.clientId, watcher);
      // Behind one that waits for the connection, it waits too.
      if (timers.has(full.chatId)) settle(full.clientId, { kind: "queued" });
      void run(full.chatId);
      return full;
    },
    retry(clientId: string) {
      const item = items.find((i) => i.clientId === clientId);
      if (!item) return;
      // To the end of the queue: the ones written after it may be there already.
      set([...items.filter((i) => i.clientId !== clientId), { ...item, state: "waiting", problem: undefined }]);
      stopWaiting(item.chatId);
      void run(item.chatId);
    },
    discard(clientId: string) {
      const item = items.find((i) => i.clientId === clientId);
      if (!item) return;
      drop(clientId);
      settle(clientId, { kind: "queued" });
      stopWaiting(item.chatId);
      void run(item.chatId);
    },
    /** Messages kept while Buddy Chat was switched off, or could only be read. With a `problem` they wait for the person. */
    restore(kept: readonly OutboxItem[], problem?: string) {
      set(kept.map((i) => (problem && i.state !== "failed" ? { ...i, state: "failed", problem } : i)));
      for (const chatId of new Set(items.map((i) => i.chatId))) void run(chatId);
    },
    /** Messages that reached the server by another road. */
    arrived(clientIds: readonly string[]) {
      if (items.some((i) => clientIds.includes(i.clientId))) set(items.filter((i) => !clientIds.includes(i.clientId)));
      clientIds.forEach((clientId) => settle(clientId, { kind: "sent" }));
    },
    /** The connection is back: don't sit out the wait. */
    flush() {
      for (const chatId of new Set(items.map((i) => i.chatId))) {
        stopWaiting(chatId);
        void run(chatId);
      }
    },
    clear() {
      generation += 1;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      busy.clear();
      tries.clear();
      watchers.clear();
      set([]);
    }
  };
}
export type Outbox = ReturnType<typeof createOutbox>;
