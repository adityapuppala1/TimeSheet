/**
 * POST /api/buddy/cards: what the links in a chat look like FOR THE PERSON WHO ASKS, at this moment (shared buddy-cards.ts).
 *
 * The question holds kinds and ids, no chat and no sender: the answer depends on the viewer alone. Nothing is kept, here or in a cache, and no
 * title is written to a log.
 */
import { buddyCardsSchema, type BuddyCard, type BuddyCardsAnswer } from "@timesheet/shared";
import { AppError } from "../../../middleware/error.js";
import type { BuddyCaller } from "../gate.js";
import { countCards } from "../limits.js";
import { openCards, type CardViewer } from "./registry.js";

/** The one answer for missing, deleted, not yours and module off. */
const NONE: BuddyCard = { state: "NONE" };

export async function getCards(viewer: CardViewer, caller: BuddyCaller, body: unknown): Promise<BuddyCardsAnswer> {
  if (!caller.settings.linkCards) throw new AppError(403, "Cards for links are switched off for this workspace.", { code: "BUDDY_CARDS_OFF" });
  const { items } = buddyCardsSchema.parse(body);
  await countCards(caller);
  const kinds = [...new Set(items.map((item) => item.kind))];
  const found = new Map(await Promise.all(kinds.map(async (kind) => [kind, await openCards(viewer, kind, [...new Set(items.filter((item) => item.kind === kind).map((item) => item.id))])] as const)));
  return { cards: items.map(({ kind, id }) => found.get(kind)?.get(id) ?? NONE) };
}
