/**
 * WHAT: the short notice for a new message while another page is open, and what a person chooses about it
 * (docs/superpowers/plans/2026-12-27-buddy-chat-search-reports.md; server: services/buddy/notices/).
 *
 * WHAT A BROWSER DOES
 *   1. The live event `message` carries `notify: true` when it is a direct message or mentions this person. Nothing else is worth asking about.
 *   2. Is that chat open on the screen and this window in use? Then stop: there is nothing to tell.
 *   3. Ask GET /buddy/chats/:chatId/messages/:seq/notice. The server decides everything else: muted, blocked, read meanwhile, deleted, outside
 *      working hours, and the person's own choice. `notice: null` means: show nothing. Don't say why.
 *   4. Show the notice for a few seconds. Several open windows each get the event: let one of them show it (navigator.locks, or BroadcastChannel).
 * After a break in the connection no notices are made up for what was missed: the badge shows it.
 */
import { z } from "zod";
import type { BuddyQuietRule } from "./buddy-chat.js";
import type { BuddyPersonView } from "./buddy-messages.js";

export const buddyOutsideHoursChoices = ["WORKSPACE", "HOLD", "SEND"] as const;
/** WORKSPACE: as the workspace has it. HOLD: nothing outside my working hours. SEND: always. */
export type BuddyOutsideHours = (typeof buddyOutsideHoursChoices)[number];

/** PUT /buddy/choices: only what changes. */
export const buddyChoicesSchema = z
  .strictObject({ notices: z.boolean().optional(), showText: z.boolean().optional(), outsideHours: z.enum(buddyOutsideHoursChoices, "Choose what happens outside your working hours.").optional(), emailMentions: z.boolean().optional(), hideReads: z.boolean().optional(), hideStatus: z.boolean().optional() })
  .refine((body) => Object.values(body).some((value) => value !== undefined), "Nothing to change.");
export type BuddyChoicesInput = z.input<typeof buddyChoicesSchema>;

export interface BuddyChoices {
  /** Short notices inside the app. The badge counts either way. */
  notices: boolean;
  /** Show the beginning of the message in a notice. */
  showText: boolean;
  outsideHours: BuddyOutsideHours;
  /** One email when a mention stays unread for an hour. */
  emailMentions: boolean;
  /** Nobody sees what I have read, and I don't see what others have read. Nobody is told that it is so. */
  hideReads: boolean;
  /** Nobody sees whether I am online, away, on leave or after my shift, or that I am typing. Nobody is told that it is so. */
  hideStatus: boolean;
}
export const BUDDY_DEFAULT_CHOICES: Readonly<BuddyChoices> = { notices: true, showText: false, outsideHours: "WORKSPACE", emailMentions: true, hideReads: false, hideStatus: false };

/** GET and PUT /buddy/choices */
export interface BuddyChoicesView {
  choices: BuddyChoices;
  workspace: {
    /** False: no notice shows text, whatever the person chose. Show the switch off and say that the workspace does not allow it. */
    showText: boolean;
    /** What WORKSPACE means now. */
    outsideHours: BuddyQuietRule;
    /** False: the workspace sends no such emails. Hide the switch. */
    emailMentions: boolean;
    /** False: nobody sees read receipts. Hide the switch. */
    readReceipts: boolean;
    /** False: nobody sees online status. Hide the switch. */
    onlineStatus: boolean;
  };
}

export interface BuddyNotice {
  chatId: number;
  seq: number;
  /** Part of a thread: lead there. */
  threadSeq: number | null;
  why: "DIRECT" | "MENTION";
  sender: BuddyPersonView;
  /** Of a group. null for a direct chat. */
  chatName: string | null;
  /** The beginning as plain text, only when the workspace and the person both allow it. null: "Asha sent you a message", or "Asha mentioned you". */
  text: string | null;
}
/** GET /buddy/chats/:chatId/messages/:seq/notice */
export interface BuddyNoticeAnswer {
  notice: BuddyNotice | null;
}
