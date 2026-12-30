/**
 * WHAT: what the screens of Private chat show. In memory only: never persisted, never in React Query or the store of the normal chats, and emptied in
 * the same step in which the person signs out. The engine writes it, everybody else only reads.
 */
import type { BuddyPrivateChatView, BuddyPrivateState } from "@timesheet/shared";
import { create } from "zustand";
import type { Contact } from "./olm";
import type { PrivateLine } from "./order";
import type { PrivateProblemCode } from "./problem";

export type PrivatePhase =
  /** Nothing was opened, or it was closed. */
  | "CLOSED"
  /** "Opening your private messages" */
  | "OPENING"
  /** Not there for this person. */
  | "OFF"
  /** "This needs a secure (https) address." */
  | "NOT_SECURE"
  /** This browser can't do what is needed. */
  | "NOT_SUPPORTED"
  /** "Sign in with Remember me on your own computer to use Private chat." */
  | "NOT_REMEMBERED"
  /** This browser is not one of the person's devices: `setUp`. With `server.hasIdentity` it asks to join. `ended` says whether it was one until now. */
  | "SET_UP"
  /** It has asked to join, and gets nothing yet: `joining`, `joinMatches`, `joinDiffers`. */
  | "WAITING"
  /** "Private chat is open in another tab": `useHere`. */
  | "OTHER_TAB"
  | "OPEN"
  /** The server knows this device, but what was stored in the browser is gone. `removeDevice(server.hereId)`, then set up again. */
  | "LOST"
  /** What is stored here doesn't open. That can be a passing fault of the browser: suggest a reload first, and only then `removeDevice(server.hereId)`. */
  | "DAMAGED"
  /** `problem` says why. NOT_LOADED: "Reload the page." Everything else: `openPrivate` again. */
  | "FAILED";

/** Why a message was not sent, or why something can't be done: of problem.ts, of the server (BUDDY_PRIVATE_CODES), or one of these.
 *  NOT_SET_UP: "Asha hasn't set up Private chat yet." ALL_CLOSED: "Asha has to open Private chat before they get more messages from you." The server doesn't say why, and it can be another
 *  reason than a device that was closed for long. NO_ROOM: this browser has no space left to write the message down. `retry` once there is some. */
export type PrivateWhy = PrivateProblemCode | "NOT_SET_UP" | "ALL_CLOSED" | "NO_ROOM" | (string & {});

export interface PrivateOutgoing {
  id: string;
  kind: "TEXT" | "DELETE";
  text: string | null;
  replyTo: string | null;
  /** Of a DELETE: the message it is about. */
  deletes: string | null;
  at: string;
  /** SENDING: goes on by itself, also after an outage. STOPPED: "Not sent", because of `why`. WAITING: behind a stopped one. `retry` sends all of them, and nothing else does. `discard`
   *  takes one away. */
  state: "SENDING" | "WAITING" | "STOPPED";
  /** Of a STOPPED one only. */
  why: PrivateWhy | null;
  /** A request with it has left, so the server may have it, whatever it answered. After `discard` the other person sees "deleted" if it reached them, and nothing if it didn't. */
  maybeSent: boolean;
}

export interface PrivateChat {
  /** `view.person.id` is always the person of the first day: a chat never changes hands on this device. */
  view: BuddyPrivateChatView;
  /** The server doesn't list this chat, or names somebody else for it. What is here can be read, and nothing can be sent. */
  unlisted: boolean;
  /** null: not asked for yet, or the person has not set up. NEW: not written to yet. CHANGED and DIFFERS: nothing goes in or out. */
  contact: Contact | null;
  lines: PrivateLine[];
  /** One's own that the server hasn't confirmed, oldest first. They stand under `lines`. */
  outgoing: PrivateOutgoing[];
  unread: number;
  /** "A message from Asha is waiting. It can't be opened yet." */
  held: PrivateProblemCode | null;
  /** "Asha hasn't received your last 2 messages." */
  notReceived: number;
}

export interface PrivateStore {
  phase: PrivatePhase;
  problem: PrivateWhy | null;
  /** In SET_UP: this browser was a device a moment ago, and was removed or refused. */
  ended: "REMOVED" | "REFUSED" | null;
  /** In WAITING: "They match" was pressed here, and the main device has not said so yet. */
  accepted: boolean;
  /** The last answer of GET /state: the mode, the trial, the person's devices. */
  server: BuddyPrivateState | null;
  /** The server gave a security key for you that isn't yours. What is here can be read, and nothing goes in or out until an honest answer comes. `checkAgain` asks. */
  stopped: boolean;
  /** false: "This browser may delete your messages when it closes." null: not known. */
  kept: boolean | null;
  /** Copies wait for this device in a chat that the server doesn't list: "Messages are waiting that can't be put into a chat." */
  stray: boolean;
  /** Newest first. */
  chats: PrivateChat[];
  unread: number;
}

export const emptyStore = (): PrivateStore => ({ phase: "CLOSED", problem: null, ended: null, accepted: false, server: null, stopped: false, kept: null, stray: false, chats: [], unread: 0 });
export const usePrivate = create<PrivateStore>(() => emptyStore());
