/**
 * WHAT: AI help in Buddy Chat (docs/superpowers/plans/2026-12-28-buddy-chat-investigations-cards-ai.md, part C): what the four helpers take and
 * answer, their limits, and where their text goes.
 *
 * NOTHING OF IT IS KEPT. An answer goes to the person who asked and is gone with the screen. Everything in an answer that a model wrote is
 * plain text. Who wrote a message and when comes from the server, never from the model.
 */
import { z } from "zod";

/** Each has its own switch: the setting of the same name in buddy-chat.ts. */
export const buddyAiHelpers = ["catchUp", "improveText", "translate", "draftTicket"] as const;
export type BuddyAiHelper = (typeof buddyAiHelpers)[number];
/** Which helpers this person may use now. */
export type BuddyAiCan = Record<BuddyAiHelper, boolean>;
export const NO_BUDDY_AI: Readonly<BuddyAiCan> = { catchUp: false, improveText: false, translate: false, draftTicket: false };
export const BUDDY_AI_SWITCHES = { catchUp: "aiCatchUp", improveText: "aiImproveText", translate: "aiTranslate", draftTicket: "aiDraftTicket" } as const satisfies Record<BuddyAiHelper, string>;

export const BUDDY_AI_LIMITS = {
  /** Requests of one person, all helpers together. */
  perHour: 20,
  perDay: 100,
  /** Fewer new messages than this are read faster than a summary. */
  summaryMin: 5,
  summaryMessages: 300,
  summaryChars: 40_000,
  summaryPoints: 8,
  messagesPerPoint: 3,
  /** Before the chosen message, for a ticket draft. */
  ticketBefore: 20,
  ticketHours: 2,
  textChars: 8000
} as const;

export const buddyTextWays = ["SHORTER", "CLEARER", "POLITER"] as const;
export type BuddyTextWay = (typeof buddyTextWays)[number];
export const buddyLanguages = ["English", "Hindi", "Tamil", "Telugu", "Spanish", "French"] as const;
export type BuddyLanguage = (typeof buddyLanguages)[number];

const id = z.number("Choose a chat.").int().min(1).max(2_147_483_647);
const seq = z.number("Choose a message.").int().min(1).max(2_147_483_647);

/** Where the text goes: see BuddyAiReceiver below. */
export const buddyAiPlaces = ["SERVER", "OWN_NETWORK", "OUTSIDE"] as const;
const providerNames = z.array(z.string().max(300)).max(200);
/** What the screen named when the button was pressed, as GET /api/buddy/ai/receiver answered it. The text goes there or nowhere. */
const receiver = z.strictObject({ place: z.enum(buddyAiPlaces), names: providerNames, near: providerNames }, "Reload the page and try again.");

/** POST /api/buddy/ai/catch-up. `afterSeq`: the last message above the line "New messages". */
export const buddySummarySchema = z.strictObject({ chatId: id, afterSeq: z.number("Choose a message.").int().min(0).max(2_147_483_647), receiver });
/** POST /api/buddy/ai/improve */
export const buddyImproveSchema = z.strictObject({
  text: z.string("Write something first.").trim().min(1, "Write something first.").max(BUDDY_AI_LIMITS.textChars, `Use ${BUDDY_AI_LIMITS.textChars} characters or fewer.`),
  how: z.enum(buddyTextWays, "Choose what to change."),
  receiver
});
/** POST /api/buddy/ai/translate */
export const buddyTranslateSchema = z.strictObject({ chatId: id, seq, language: z.enum(buddyLanguages, "Choose a language."), receiver });
/** POST /api/buddy/ai/ticket-draft */
export const buddyTicketDraftSchema = z.strictObject({ chatId: id, seq, receiver });
export type BuddySummaryRequest = z.infer<typeof buddySummarySchema>;
export type BuddyImproveRequest = z.infer<typeof buddyImproveSchema>;
export type BuddyTranslateRequest = z.infer<typeof buddyTranslateSchema>;
export type BuddyTicketDraftRequest = z.infer<typeof buddyTicketDraftSchema>;

/** A message a point of the summary comes from. All of it as the server read it. */
export interface BuddySummarySource {
  seq: number;
  threadSeq: number | null;
  sender: string;
  sentAt: string;
}
export type BuddySummary =
  /** Fewer than `summaryMin`: no model was asked. */
  | { state: "TOO_FEW" }
  | {
      state: "DONE";
      /** How many messages were read, and when the first of them was sent. */
      messages: number;
      fromAt: string;
      /** There were more: only the newest were read. */
      newestOnly: boolean;
      points: { text: string; from: BuddySummarySource[] }[];
      /** Every message that was read, cited or not, with its `editChangeSeq` at that time (BuddyMessageView). When one of them is edited or deleted, the
       *  summary has to go. */
      used: { seq: number; editChangeSeq: number }[];
    };
export interface BuddyImproved {
  text: string;
}
export interface BuddyTranslated {
  text: string;
  language: BuddyLanguage;
}
/** For the form "Make a ticket". Nothing is created. */
export interface BuddyTicketDraft {
  title: string;
  description: string;
  /** What was read. */
  messages: number;
  fromAt: string;
  toAt: string;
}

/**
 * GET /api/buddy/ai/receiver: where the text goes. With several AI providers, one after another is asked until one answers, so all of them count.
 *   SERVER       a model on this server
 *   OWN_NETWORK  a model at an address of the workspace's own network
 *   OUTSIDE      at least one of them is a service outside
 */
export type BuddyAiPlace = (typeof buddyAiPlaces)[number];
export interface BuddyAiReceiver {
  place: BuddyAiPlace;
  /** Of an OUTSIDE place the services outside, otherwise all. */
  names: string[];
  /** Of an OUTSIDE place the models on this server or in the own network that can get the text as well. Otherwise empty. */
  near: string[];
}
/** Of a 409: `details.receiver` is where the text would go now. */
export const BUDDY_AI_RECEIVER_CHANGED = "BUDDY_AI_RECEIVER";
const sameNames = (a: readonly string[], b: readonly string[]) => {
  const [one, other] = [new Set(a), new Set(b)];
  return one.size === other.size && [...one].every((name) => other.has(name));
};
/** Whether the sentence on the screen is still true. The order in which they are asked is no part of it. */
export const isSameReceiver = (a: BuddyAiReceiver, b: BuddyAiReceiver): boolean => a.place === b.place && (a.place === "SERVER" || (sameNames(a.names, b.names) && sameNames(a.near, b.near)));
/** Whether the screen named this one provider. */
export function namesProvider(shown: BuddyAiReceiver, one: { place: BuddyAiPlace; name: string }): boolean {
  if (shown.place === "SERVER") return one.place === "SERVER";
  if (shown.place === "OWN_NETWORK") return one.place !== "OUTSIDE" && shown.names.includes(one.name);
  return (one.place === "OUTSIDE" ? shown.names : shown.near).includes(one.name);
}
const oneOf = (names: readonly string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : (names[0] ?? "an AI service"));
/** One sentence, the same on every screen. */
export function buddyReceiverText({ place, names, near }: BuddyAiReceiver): string {
  const list = oneOf(names);
  if (place === "SERVER") return "The text goes to the AI model on this server. It does not leave it.";
  if (place === "OWN_NETWORK") return `The text goes to the AI model at ${list}, inside your own network.`;
  const inside = near.length > 0 ? `, or to the AI model at ${oneOf(near)}, inside your own network` : "";
  return `The text goes to ${list}, an AI service outside your workspace${inside}. Names of colleagues, email addresses and long numbers are replaced first where they are recognised.`;
}
