/**
 * The seam between whoever has news and the sending of pushes (outbox.ts), as config/account-change-hook.ts is for open connections: notifications
 * and chat messages are written in two places, and neither needs to load or wait for anything of this. server.ts sets the listener. Without
 * one, or without a key on this server, nothing happens.
 *
 * Told after the row is stored, by the one server that stored it: so exactly one server sends.
 */
import type { PushRequestKind } from "@timesheet/shared";
import type { NotificationCategory } from "../notify.service.js";

/** What a notice asks its reader to decide, when that is one of the kinds a push may name (requests.ts). */
export interface PushRequest {
  kind: PushRequestKind;
  id: string;
}
/** What each of these writes in the `metadata` of its notice. */
const REQUEST_KEYS: readonly [key: string, category: NotificationCategory, kind: PushRequestKind][] = [
  ["leaveRequestId", "leave.requested", "LEAVE"],
  ["wfhRequestId", "leave.requested", "WFH"],
  ["compOffRequestId", "leave.requested", "COMP_OFF"],
  ["overtimeClaimId", "leave.requested", "OVERTIME"],
  ["regularizationRequestId", "leave.requested", "CORRECTION"],
  ["timesheetId", "timesheet.awaiting_review", "TIMESHEET"]
];
/** The category counts as well: the answer to whoever asked carries the same key. */
export function requestOf(category: NotificationCategory, metadata: Record<string, unknown> | undefined): PushRequest | undefined {
  const found = REQUEST_KEYS.find(([key, asked]) => asked === category && typeof metadata?.[key] === "string");
  return found && { kind: found[2], id: metadata![found[0]] as string };
}

export type PushNews =
  | { kind: "notices"; category: NotificationCategory; notices: { id: string; userId: string; request?: PushRequest; link?: string }[] }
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
