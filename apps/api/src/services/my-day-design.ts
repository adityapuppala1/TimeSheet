/**
 * Which design a person's Home wears on their own day. Pure: the same answer on every device all day.
 *
 *   - The combinations of design and variation are shuffled by workspace and date and handed out in turn, so no two celebrants
 *     of a day get the same one while combinations last, and neighbours never get the same design.
 *   - Never last year's design, with nothing stored: the four designs are two pairs, and a person's pair for an occasion
 *     changes with the year. Who else joined or left since does not matter.
 */
import { createHash } from "node:crypto";
import { MY_DAY_DESIGNS, MY_DAY_VARIATIONS, type MyDayDesign } from "@timesheet/shared";
import type { CelebrationKind } from "./celebration-messages.js";

/** One pop-over design and one that stays on Home in each. */
const PAIRS: ReadonlyArray<readonly MyDayDesign[]> = [
  ["candles", "sky"],
  ["card", "balloons"]
];

export interface Celebrant {
  userId: string;
  kind: CelebrationKind;
}

export interface Look {
  design: MyDayDesign;
  variation: number;
}

/** A stable number from words: 32 bits of SHA-256. */
export function seedOf(...parts: string[]): number {
  return createHash("sha256").update(parts.join("\u0000")).digest().readUInt32BE(0);
}

/** Fisher-Yates driven by the seed, so the order is the same wherever it is worked out. */
function shuffled<T>(list: readonly T[], seed: string): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = seedOf(seed, String(i)) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const ALL_LOOKS: readonly Look[] = MY_DAY_DESIGNS.flatMap((design) => Array.from({ length: MY_DAY_VARIATIONS }, (_, variation) => ({ design, variation })));

function pairFor(workspace: string, who: Celebrant, year: number): readonly MyDayDesign[] {
  return PAIRS[(seedOf(workspace, who.userId, who.kind) + year) % PAIRS.length];
}

/**
 * One look per celebrant, in the order given. The order must be stable through the day (oldest account first), so that
 * somebody added later does not change anybody else's.
 */
export function assignLooks(celebrants: readonly Celebrant[], workspace: string, date: string): Look[] {
  const deck = shuffled(ALL_LOOKS, `${workspace}|${date}`);
  const year = Number(date.slice(0, 4));
  const used = new Set<Look>();
  let previous: MyDayDesign | null = null;
  return celebrants.map((who, i) => {
    const pair = pairFor(workspace, who, year);
    const allowed = deck.filter((look) => pair.includes(look.design) && look.design !== previous);
    const look = allowed.find((l) => !used.has(l)) ?? allowed[i % allowed.length];
    used.add(look);
    previous = look.design;
    return look;
  });
}

const LINE_MAX = 120;
export const PLAIN_LINE = "The whole team is glad you are here.";

/** The first sentence of the greeting that is not its opening "Happy …, Name!", which the heading already says. */
export function greetingLine(note: string, firstName: string): string {
  const sentences = note.split(/(?<=[.!?])\s+/).filter(Boolean);
  const opens = sentences.length > 1 && (sentences[0].includes(firstName) || /^happy\b/i.test(sentences[0]));
  const line = sentences[opens ? 1 : 0] ?? "";
  return line && line.length <= LINE_MAX ? line : PLAIN_LINE;
}
