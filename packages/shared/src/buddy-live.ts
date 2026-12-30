/**
 * WHAT: Buddy Chat's live connection and catching up (server: apps/api/src/services/buddy/live/, docs/API.md).
 *
 * THE STREAM, GET /buddy/stream, is server-sent events read with fetch and the usual Authorization header; a token in the address is
 * never accepted. Every event is one line `data: <JSON of BuddyLiveEvent>` and an empty line. Lines beginning with ":" are heartbeats,
 * one every BUDDY_LIVE.heartbeatSeconds: nothing at all for twice that long means the connection is dead, so open a new one.
 *
 * IT CARRIES IDS AND NUMBERS, never text or names. What an event is about is read from the usual addresses, which ask again who may
 * see it. An event can come late or after what it tells of was already loaded: compare the numbers.
 *
 * AFTER EVERY `ready`, ask POST /buddy/catch-up. The stream tells only what happens from then on.
 */
import { z } from "zod";
import type { BuddyChatList, BuddyMessageView, BuddyPersonView, BuddyUnread } from "./buddy-messages.js";

export const BUDDY_LIVE = {
  heartbeatSeconds: 25,
  /** Open connections of one person. One more closes the oldest. */
  streamsPerPerson: 3,
  /** Say "typing" again at most this often while somebody goes on typing, and stop showing it after `typingShownSeconds`. */
  typingEverySeconds: 3,
  typingShownSeconds: 6,
  /** Without a key, a click or a touch in any window of the app for this long, a browser says `idle`. */
  awayAfterMinutes: 10,
  viewChatsMax: 5,
  viewPeopleMax: 100,
  catchUpChatsMax: 50,
  /** Messages in one catch-up answer, over all its chats. */
  catchUpMessagesMax: 200
} as const;

/** Why the server ends a connection. */
export type BuddyByeReason =
  /** The access token is about to run out: get a new one, then connect again. */
  | "TOKEN"
  /** This person may not use the live connection any more: ask GET /buddy/status, and connect again only when it says `available`. */
  | "REFUSED"
  /** The person opened more than BUDDY_LIVE.streamsPerPerson. Do not connect again by yourself: wait until this window is used. */
  | "REPLACED"
  /** The server stops, or can't reach its database. Connect again after a few seconds, with a random part. */
  | "SERVER";

export type BuddyLiveEvent =
  /** `streamId`: names this connection for POST /buddy/stream/view. `presence`: whether online status and typing are on. */
  | { kind: "ready"; streamId: string; presence: boolean }
  /** `seq` is new in the chat. `notify`: a direct message or a mention of this person, so a short notice may be due (buddy-notices.ts). */
  | { kind: "message"; chatId: number; seq: number; notify?: true }
  /** `seq` is different: edited, deleted, another reaction, another reply in its thread. */
  | { kind: "change"; chatId: number; seq: number }
  /** Somebody read up to `seq`: ask GET .../reads if it is shown. */
  | { kind: "receipt"; chatId: number; seq: number }
  /** The chat itself: name, description, who can send, archived, its people or their roles. */
  | { kind: "chat"; chatId: number }
  /** You are in this chat from now on. */
  | { kind: "added"; chatId: number }
  /** You are no longer in this chat. Drop what you hold of it and ask for it again: you may still read its older messages. */
  | { kind: "removed"; chatId: number }
  /** You read up to `seq` on another device. */
  | { kind: "read"; chatId: number; seq: number }
  /** Your draft changed. */
  | { kind: "draft"; chatId: number }
  /** You muted the chat, or made it a favourite. */
  | { kind: "mine"; chatId: number }
  /** Of your own: an upload was checked, or a message that waits for its files was sent or could not be. Ask GET .../pending, and GET .../files/:id for
   *  an upload you did not send yet. */
  | { kind: "files"; chatId: number }
  /** Your buddies, requests or blocks changed. */
  | { kind: "contact" }
  /** Something of Private chat waits for you or changed: ask GET /buddy/private/state, and GET /buddy/private/inbox where it is open. Never which chat. */
  | { kind: "private" }
  | { kind: "typing"; chatId: number; userId: string }
  /** Of the people in this connection's view, everybody known to be online now. It replaces the list before. Somebody who is not in it
   *  is "not known to be online"; never show them as offline or away because of it. `away`: the ones of them who have not used the app for
   *  BUDDY_LIVE.awayAfterMinutes in any of their windows. Absent when there is none. */
  | { kind: "online"; userIds: string[]; away?: string[] }
  /** The last event of a connection. */
  | { kind: "bye"; reason: BuddyByeReason };

const chatId = z.number().int().min(1).max(2_147_483_647);
/** GET /buddy/stream. `again=1` when a connection that worked before is opened again; it is only counted. */
export const buddyStreamQuery = z.object({ again: z.literal("1").optional() });
/** POST /buddy/stream/view: what this connection's window shows. It replaces the view before; typing and online status come only for it.
 *  `userIds`: whose online status is shown. People you share no chat with, and who are not your buddies, are left out.
 *  409 BUDDY_STREAM_GONE: the connection is closed, or another server holds it. Go on without typing and online status, and say it again
 *  after the next `ready`; do not open a new connection because of it.
 *  `idle`: nobody has used this browser for BUDDY_LIVE.awayAfterMinutes. Say the view again when that changes. */
export const buddyViewSchema = z.strictObject({
  streamId: z.uuid("This connection has no valid id."),
  chatIds: z.array(chatId).max(BUDDY_LIVE.viewChatsMax, `Name ${BUDDY_LIVE.viewChatsMax} chats or fewer.`),
  userIds: z.array(z.string().min(1).max(191)).max(BUDDY_LIVE.viewPeopleMax, `Name ${BUDDY_LIVE.viewPeopleMax} people or fewer.`),
  idle: z.boolean().optional()
});
/** POST /buddy/people/status: who of these is on leave today, or after their shift. The same people as for the view of a connection; all others are left
 *  out without a word. Ask when the list of people on the screen changes, and again every few minutes. */
export const buddyPeopleStatusSchema = z.strictObject({ userIds: z.array(z.string().min(1).max(191)).max(BUDDY_LIVE.viewPeopleMax, `Name ${BUDDY_LIVE.viewPeopleMax} people or fewer.`) });
export type BuddyPersonStatus =
  /** `until`: the day they are back, YYYY-MM-DD, when it is near. null: only that they are on leave. Never what kind of leave, or why. */
  | { userId: string; state: "LEAVE"; until: string | null }
  | { userId: string; state: "SHIFT_ENDED" };
/** Somebody who is not named is not known to be either; it says nothing about them. */
export interface BuddyPeopleStatus {
  people: BuddyPersonStatus[];
}
/** POST /buddy/stream/typing */
export const buddyTypingSchema = z.strictObject({ chatId });
/** POST /buddy/catch-up: the chats held on this device, each with the `changeSeq` it got last. */
export const buddyCatchUpSchema = z.strictObject({
  chats: z.array(z.strictObject({ chatId, changeSeq: z.number().int().min(0).max(2_147_483_647) })).max(BUDDY_LIVE.catchUpChatsMax, `Name ${BUDDY_LIVE.catchUpChatsMax} chats or fewer.`)
});
export type BuddyViewInput = z.input<typeof buddyViewSchema>;
export type BuddyTypingInput = z.input<typeof buddyTypingSchema>;
export type BuddyCatchUpInput = z.input<typeof buddyCatchUpSchema>;

export interface BuddyCatchUpChat {
  chatId: number;
  /** New and changed messages, thread replies included, oldest change first: the same as GET .../changes. */
  messages: BuddyMessageView[];
  /** Use it for the next request. */
  changeSeq: number;
  /** There is more than fitted. Ask GET .../changes when the chat is shown, or drop what you hold and load its newest page. */
  more: boolean;
}
/** The answer of POST /buddy/catch-up. */
export interface BuddyCatchUp {
  /** Only the chats in which something changed. */
  chats: BuddyCatchUpChat[];
  /** Chats of the request you are no longer in. Drop what you hold of them and ask again. */
  closed: number[];
  people: BuddyPersonView[];
  /** The first page of GET /buddy/chats. */
  list: BuddyChatList;
  unread: BuddyUnread;
}
