/**
 * WHAT: cards for TimeSphere links in Buddy Chat, POST /api/buddy/cards (docs/superpowers/plans/2026-12-28-buddy-chat-investigations-cards-ai.md,
 * part B; server: services/buddy/cards/).
 *
 * THE VIEWER'S BROWSER finds the links in text it already shows and asks for the items. The server never looks for links in messages, and
 * never puts a title, a key or a status into a message, a notice, an email, the search table, a live event or a log.
 *
 * ONE ANSWER FOR "NO": an item that does not exist, was deleted, belongs to a project the viewer is not in, or whose module is off for them is
 * `{ state: "NONE" }`, always the same bytes. Whoever asks learns nothing about which of these it is.
 */
import { z } from "zod";
import type { TicketStatus } from "./index.js";

export const BUDDY_CARD_LIMITS = { perRequest: 20, perMessage: 3, perMinute: 60, keptSeconds: 60 } as const;

/** Nothing of HR, pay, leave, timesheets, hiring, reports or administration: a link to those stays a plain link. */
export const buddyCardKinds = ["ticket", "project", "sprint"] as const;
export type BuddyCardKind = (typeof buddyCardKinds)[number];

/** As the database writes them: an id in capital letters is not an id. */
export const BUDDY_ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** POST /buddy/cards. The answer has one card for each item, in the same order. */
export const buddyCardsSchema = z.strictObject({
  items: z
    .array(z.strictObject({ kind: z.enum(buddyCardKinds, "Choose a kind of item."), id: z.string().regex(BUDDY_ITEM_ID, "This is not the id of an item.") }))
    .min(1, "Ask for at least one item.")
    .max(BUDDY_CARD_LIMITS.perRequest, `Ask for ${BUDDY_CARD_LIMITS.perRequest} items or fewer.`)
});
export type BuddyCardsInput = z.input<typeof buddyCardsSchema>;
export type BuddyCardItem = BuddyCardsInput["items"][number];

export type BuddyCard =
  | { state: "NONE" }
  | { state: "OPEN"; kind: "ticket"; key: string; title: string; status: TicketStatus; assignee: string | null; dueAt: string | null }
  | { state: "OPEN"; kind: "project"; name: string; key: string }
  /** Days, as YYYY-MM-DD. */
  | { state: "OPEN"; kind: "sprint"; name: string; status: "PLANNED" | "ACTIVE" | "COMPLETED"; startDate: string; endDate: string };
export interface BuddyCardsAnswer {
  cards: BuddyCard[];
}
