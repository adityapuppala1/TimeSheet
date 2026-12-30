/**
 * WHAT: searching Buddy Chat, POST /api/buddy/search (docs/superpowers/plans/2026-12-27-buddy-chat-search-reports.md; server: services/buddy/search/).
 *
 * POST, THOUGH IT CHANGES NOTHING: what somebody looks for must not stand in an address, where browsers, proxies and logs keep it. For the
 * same reason don't put the words into the address of the page.
 *
 * WHAT IS FOUND: messages with ALL the words. A word is found by its beginning, from two written letters on ("proj" finds "project"), and a
 * single letter only as a whole word. Capital and small letters are the same. A name mentioned in a message is part of its text.
 *
 * WHERE: the chats the person is in, and of a group they left the part they may still read. Deleted messages, texts that were edited
 * after they left, and in groups the messages of people they blocked are never in the answer.
 */
import { z } from "zod";
import type { BuddyFileNote, BuddyPersonView } from "./buddy-messages.js";

export const BUDDY_SEARCH_LIMITS = { textMax: 200, page: 50, perMinute: 60, excerptLetters: 240 } as const;

const moment = z.iso.datetime({ offset: true, message: "Choose a date." });
/** POST /buddy/search. `from` and `to` are moments: for whole days send the beginning of the first and of the day AFTER the last one, in the
 *  person's own time zone. `personId`: messages this person wrote. */
export const buddySearchSchema = z
  .strictObject({
    text: z.string().trim().min(1, "Write what you are looking for.").max(BUDDY_SEARCH_LIMITS.textMax, `Use ${BUDDY_SEARCH_LIMITS.textMax} characters or fewer.`),
    chatId: z.number().int().min(1).max(2_147_483_647).optional(),
    personId: z.string().min(1).max(191).optional(),
    from: moment.optional(),
    to: moment.optional(),
    hasLink: z.literal(true).optional(),
    /** Messages with such a file. DOCUMENT: everything but pictures and video. */
    fileKind: z.enum(["PICTURE", "VIDEO", "DOCUMENT"], "Choose a kind of file.").optional(),
    cursor: z.string().max(80).optional(),
    limit: z.number().int().min(10).max(BUDDY_SEARCH_LIMITS.page).default(20)
  })
  .refine((q) => q.from === undefined || q.to === undefined || new Date(q.from) < new Date(q.to), { path: ["to"], message: "Choose a day that is not before the first one." });
export type BuddySearchInput = z.input<typeof buddySearchSchema>;

export interface BuddySearchHit {
  chatId: number;
  seq: number;
  senderId: string | null;
  sentAt: string;
  editedAt: string | null;
  /** Part of a thread: open the chat at `threadSeq` and the thread at this message. */
  threadSeq: number | null;
  hasLink: boolean;
  /** Absent when there are none. Their names are searched like words of the message. */
  files?: BuddyFileNote[];
  /** A piece of the message around the first word that was found, as plain text in its order. Show `found` ones marked. NEVER put `text` into HTML
   *  by hand: it is what somebody typed. */
  parts: { text: string; found: boolean }[];
}
export interface BuddySearchChat {
  id: number;
  kind: "DIRECT" | "GROUP";
  name: string;
  /** Of a direct chat. */
  otherId: string | null;
  /** They are no longer in it. */
  left: boolean;
  /** As in BuddyChatSummary. */
  pictureId: string | null;
}
/** The newest first. */
export interface BuddySearchAnswer {
  hits: BuddySearchHit[];
  /** Every chat and person named in `hits`. */
  chats: BuddySearchChat[];
  people: BuddyPersonView[];
  /** Send it back with the same search for older hits. null: nothing more. A page can have few hits, or none, and still have a cursor: each
   *  request does a fixed amount of work. Then offer "Search older messages". */
  cursor: string | null;
  /** Some messages, or the new text of some edited ones, are not in the search index yet and were not all looked at. Say "Some messages may be missing. Try again in a few minutes." */
  incomplete: boolean;
}
