/**
 * The phone Home on the person's own birthday or work anniversary: its words, its colours and what this device has already
 * shown. All pure (tests/unit/my-day.test.ts); the drawing is in components/phone/home/my-day/.
 */
import type { MyDayOccasion } from "@timesheet/shared";

type Occasion = Pick<MyDayOccasion, "kind" | "years">;

const WORDS = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];

export const firstNameOf = (name: string | null | undefined): string => String(name ?? "").trim().split(/\s+/)[0] ?? "";

const yearsOf = (o: Occasion) => Math.max(1, o.years ?? 1);
const yearWord = (n: number) => (n === 1 ? "year" : "years");

/** "Five years", "12 years". */
export function yearsInWords(o: Occasion): string {
  const n = yearsOf(o);
  return `${WORDS[n] ?? n} ${yearWord(n)}`;
}

/** The heading of Home: "Happy birthday, Maya", "Five years today, Maya". Never an age. */
export function myDayHeading(o: Occasion, name: string | null | undefined): string {
  const first = firstNameOf(name);
  const what = o.kind === "BIRTHDAY" ? "Happy birthday" : `${yearsInWords(o)} today`;
  return first ? `${what}, ${first}` : what;
}

/** What the fireworks write and Home shows large, with the small line above it. */
export function bigWords(o: Occasion, name: string | null | undefined): { small: string; big: string } {
  if (o.kind === "ANNIVERSARY") return { small: "Together for", big: `${yearsOf(o)} ${yearWord(yearsOf(o))}` };
  const first = firstNameOf(name);
  return first ? { small: "Happy birthday", big: first } : { small: "Happy", big: "Birthday" };
}

/** What the rockets spell: the first name, or the number of years. */
export function skyWord(o: Occasion, name: string | null | undefined): { word: string; fallback: string } {
  if (o.kind === "ANNIVERSARY") return { word: String(yearsOf(o)), fallback: "Years" };
  return { word: firstNameOf(name) || "Birthday", fallback: "Birthday" };
}

export function lightLabel(o: Occasion): string {
  if (o.kind === "BIRTHDAY") return "Blow out the candles";
  const n = yearsOf(o);
  return n === 1 ? "Light your first year" : `Light your ${(WORDS[n] ?? String(n)).toLowerCase()} years`;
}

export const wishesLabel = (n: number) => (n === 1 ? "1 wish" : `${n} wishes`);

/** The words under the drawing. */
export function underWords(o: MyDayOccasion, blown: boolean): string {
  const count = o.wishCount;
  if (o.design === "balloons" && count > 0) return `${wishesLabel(count)} from your team. Tap a ${o.kind === "BIRTHDAY" ? "balloon" : "lantern"} to open one.`;
  if (o.design === "candles" && blown && count > 0) return `${o.line} The team left you ${wishesLabel(count)}.`;
  return o.line;
}

export interface Palette {
  /** Confetti, balloons, flags, candles and sparks. */
  party: readonly [string, string, string, string, string];
  sponge: string;
  tier: string;
  stripe: string;
  ribbon: string;
  ribbonDark: string;
  /** Behind the envelope: white words stand on it. */
  cover: string;
}

const PALETTES: readonly Palette[] = [
  { party: ["#f0567a", "#ffb020", "#23b5a8", "#6c7cff", "#ff7f50"], sponge: "#8a4a3b", tier: "#f78fa7", stripe: "#f0567a", ribbon: "#23b5a8", ribbonDark: "#1a8f86", cover: "#c13f52" },
  { party: ["#7b61ff", "#ff6fb5", "#ffc93c", "#2bc4e0", "#5fd38d"], sponge: "#6f4a8e", tier: "#b9a4ff", stripe: "#7b61ff", ribbon: "#6c7cff", ribbonDark: "#4b59cf", cover: "#5340b0" },
  { party: ["#ff8a3d", "#ffd23f", "#ee4266", "#3bceac", "#5b8def"], sponge: "#a4562b", tier: "#ffb36b", stripe: "#e8663d", ribbon: "#ee4266", ribbonDark: "#b92d4c", cover: "#a8471f" },
  { party: ["#1fb58f", "#9bdb4d", "#ffb020", "#3f8efc", "#f9637c"], sponge: "#7a5233", tier: "#8fe0c0", stripe: "#1fa385", ribbon: "#3f8efc", ribbonDark: "#2a6ac4", cover: "#176b60" },
  { party: ["#3f8efc", "#8ad4ff", "#ffcf33", "#f0567a", "#8e7dff"], sponge: "#5d4037", tier: "#9cc9ff", stripe: "#3f8efc", ribbon: "#f0567a", ribbonDark: "#bd3a5b", cover: "#1f5f99" },
  { party: ["#e5383b", "#ffba08", "#b5179e", "#4cc9f0", "#80ed99"], sponge: "#8c2f39", tier: "#ffc2d1", stripe: "#b5179e", ribbon: "#b5179e", ribbonDark: "#83107a", cover: "#872a67" }
];

export const paletteOf = (variation: number): Palette => PALETTES[variation % PALETTES.length];
/** The second half of the variations draws other details: toppings, candles, pattern. */
export const detailOf = (variation: number): 0 | 1 => (Math.floor(variation / PALETTES.length) % 2) as 0 | 1;

/** The card's words: the greeting without its opening sentence, which the card's title already says. */
export function cardWords(note: string, name: string): string {
  const [first = "", ...rest] = note.split(/(?<=[.!?])\s+/);
  return rest.length > 0 && first.includes(firstNameOf(name) || first) ? rest.join(" ") : note;
}

/** "{year}" in a holiday's greeting is the year of the holiday. */
export const holidayWords = (text: string, date: string): string => text.replaceAll("{year}", date.slice(0, 4));

/** What this device has already shown of one person's occasion on one day. */
export type Seen = "new" | "shown" | "done";

export const seenKey = (userId: string, kind: string, date: string) => `my-day:${userId}:${kind}:${date}`;

export function readSeen(key: string): Seen {
  try {
    const v = window.localStorage.getItem(key);
    return v === "shown" || v === "done" ? v : "new";
  } catch {
    return "new";
  }
}

export function writeSeen(key: string, seen: Exclude<Seen, "new">): void {
  try {
    window.localStorage.setItem(key, seen);
  } catch {
    /* storage unavailable: the moment plays again next time, which is harmless */
  }
}
