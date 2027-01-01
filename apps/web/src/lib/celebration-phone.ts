/**
 * The phone design's celebration cards: the words, the person's colour, the swipe row's place and the
 * confetti's physics. All pure (tests/unit/celebration-phone.test.ts); the cards are in
 * components/phone/self/PhoneCelebrations.tsx.
 */
import type { CelebrationPageItem } from "../components/attendance/Celebrations";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

type Occasion = Pick<CelebrationPageItem, "kind" | "years" | "date">;

function occasionName(item: Occasion): string {
  if (item.kind === "BIRTHDAY") return "Birthday";
  const n = item.years ?? 0;
  if (n < 1) return "Work anniversary";
  return `${n} ${n === 1 ? "year" : "years"}`;
}

/** "Birthday today", "5 years on 4 January", "Birthday was on 29 December". Never an age. */
export function plainOccasion(item: Occasion, today: string): string {
  const what = occasionName(item);
  if (item.date === today) return `${what} today`;
  const day = `${Number(item.date.slice(8, 10))} ${MONTHS[Number(item.date.slice(5, 7)) - 1] ?? ""}`;
  return item.date < today ? `${what} was on ${day}` : `${what} on ${day}`;
}

/** Cover hues that sit well behind a portrait in every look. */
export const PERSON_HUES = [212, 168, 262, 336, 24, 192, 288, 142] as const;

/** The same person always gets the same colour. */
export function personHue(userId: string): number {
  let sum = 0;
  for (const ch of userId) sum = (sum * 31 + (ch.codePointAt(0) ?? 0)) % 100_003;
  return PERSON_HUES[sum % PERSON_HUES.length];
}

/** Which card of the swipe row is showing. At the very end it is the last one, which cannot reach the left edge. */
export function slideAt(scrollLeft: number, step: number, max: number, count: number): number {
  if (count < 2 || step <= 0) return 0;
  if (scrollLeft >= max - 2) return count - 1;
  return Math.min(count - 1, Math.max(0, Math.round(scrollLeft / step)));
}

export type BurstKind = CelebrationPageItem["kind"];
export type PieceShape = "paper" | "streamer" | "dot" | "star" | "spark";

export interface BurstPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  size: number;
  shape: PieceShape;
  color: string;
}

export const BURST_MS = 2800;

const PARTY = ["#f0567a", "#ffb020", "#23b5a8", "#6c7cff", "#b264e8"];
const GOLD = ["#e0a100", "#f6c945", "#b98200", "#9fb0c4", "#ffe08a"];
const PARTY_SHAPES: PieceShape[] = ["paper", "paper", "streamer", "dot"];
const GOLD_SHAPES: PieceShape[] = ["star", "spark", "dot"];

const pick = <T,>(list: readonly T[], r: number): T => list[Math.min(list.length - 1, Math.floor(r * list.length))];

/** A birthday rains from above the card; an anniversary bursts out of the medal at (width / 2, originY). */
export function makeBurst(kind: BurstKind, width: number, originY: number, random: () => number = Math.random, count = 70): BurstPiece[] {
  return Array.from({ length: count }, (_, i) => {
    const party = kind === "BIRTHDAY";
    const angle = (i / count) * Math.PI * 2 + random() * 0.3;
    const speed = 0.12 + random() * 0.22;
    return {
      x: party ? random() * width : width / 2,
      y: party ? -10 - random() * 140 : originY,
      vx: party ? (random() - 0.5) * 0.06 : Math.cos(angle) * speed,
      vy: party ? 0.07 + random() * 0.1 : Math.sin(angle) * speed - 0.08,
      phase: random() * Math.PI * 2,
      size: 6 + random() * 6,
      shape: pick(party ? PARTY_SHAPES : GOLD_SHAPES, random()),
      color: pick(party ? PARTY : GOLD, random())
    };
  });
}

/** Where every piece is `t` ms in. Once `done`, nothing is drawn again. */
export function burstFrame(kind: BurstKind, pieces: BurstPiece[], t: number, height: number) {
  const party = kind === "BIRTHDAY";
  // The burst slows as it opens, then sinks; the rain keeps falling and sways.
  const reach = party ? t : 520 * (1 - Math.exp(-t / 520));
  const sink = party ? 0.00006 : 0.00009;
  const positions = pieces.map((p) => ({
    x: p.x + p.vx * reach + (party ? Math.sin(p.phase + t / 260) * 9 : 0),
    y: p.y + p.vy * reach + sink * t * t,
    angle: p.phase + t * (party ? 0.005 : 0.0022)
  }));
  const alpha = Math.max(0, Math.min(1, (BURST_MS - t) / 700));
  const done = t >= BURST_MS || positions.every((p) => p.y > height + 20);
  return { positions, alpha, done };
}
