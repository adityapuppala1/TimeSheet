/**
 * WHAT: Buddy Chat's stickers. The server takes only what is on this list, and the pictures are drawn in apps/web/src/components/buddy/stickers/.
 *
 * A sticker is a message whose text is "Sticker: <name>", written by the server, with the id beside it. So the search, a report, a download of what
 * somebody wrote and a program that knows no stickers all have its name. IDS STAY: messages hold them. A sticker that leaves the list is shown as its text.
 */
export const BUDDY_STICKERS = [
  { id: "thank-you", name: "Thank you" },
  { id: "well-done", name: "Well done" },
  { id: "yes", name: "Yes" },
  { id: "great-idea", name: "Great idea" },
  { id: "high-five", name: "High five" },
  { id: "good-luck", name: "Good luck" },
  { id: "congratulations", name: "Congratulations" },
  { id: "happy-birthday", name: "Happy birthday" },
  { id: "good-morning", name: "Good morning" },
  { id: "good-night", name: "Good night" },
  { id: "coffee-break", name: "Coffee break" },
  { id: "on-my-way", name: "On my way" },
  { id: "all-done", name: "All done" },
  { id: "sorry", name: "Sorry" }
] as const satisfies readonly { id: string; name: string }[];
export type BuddyStickerId = (typeof BUDDY_STICKERS)[number]["id"];

export const BUDDY_STICKER_IDS = BUDDY_STICKERS.map((sticker) => sticker.id);
export const isBuddySticker = (id: unknown): id is BuddyStickerId => BUDDY_STICKERS.some((sticker) => sticker.id === id);
export const buddyStickerName = (id: BuddyStickerId): string => BUDDY_STICKERS.find((sticker) => sticker.id === id)!.name;
