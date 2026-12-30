/**
 * The seam between whoever has news and the sending of pushes (outbox.ts), as config/account-change-hook.ts is for open connections: notifications
 * and chat messages are written in two places, and neither needs to load or wait for anything of this. server.ts sets the listener. Without
 * one, or without a key on this server, nothing happens.
 *
 * Told after the row is stored, by the one server that stored it: so exactly one server sends.
 */
import type { NotificationCategory } from "../notify.service.js";

export type PushNews =
  | { kind: "notices"; category: NotificationCategory; notices: { id: string; userId: string }[] }
  | { kind: "message"; chatId: number; seq: number }
  /** `userId` has something new in Private chat from `senderId`. Never which chat or message. */
  | { kind: "private"; userId: string; senderId: string };

type Listener = (news: PushNews) => void;
let listener: Listener | null = null;

export function setPushListener(fn: Listener | null): void {
  listener = fn;
}

/** Never throws and never waits: what it is called from has already succeeded. */
export function tellPush(news: PushNews): void {
  try {
    listener?.(news);
  } catch {
    console.warn("[push] the listener failed.");
  }
}
