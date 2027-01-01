/** What every drawing of a welcome moment shares: its colours, how a motif is described and a few shapes. */
import type { CSSProperties, ReactNode } from "react";

/** A palette as the drawings use it: sky, far ground, near ground, two accents and the ink for words on the sky. */
export interface Tone {
  sky: string;
  far: string;
  near: string;
  pop: string;
  warm: string;
  ink: string;
}

export interface ArtProps {
  tone: Tone;
  /** How far the one thing to touch has got; `steps` when it is done, and in every still picture. */
  step: number;
  year: number;
  /** A solemn day: one light, nothing festive. */
  quiet: boolean;
  /** The other drawings of the design: the main one takes some of them into its own picture. */
  also: ReadonlySet<string>;
  /** The days whose colours are saffron, white and green. */
  national: boolean;
}

export interface Motif {
  /** Where a small one goes when it is not the main drawing. */
  place: "top" | "sky" | "ground";
  /** Drawn in -50..50 both ways, standing on y = 50. */
  Icon: (p: ArtProps) => ReactNode;
  /** The main drawing, in 360 x 280 with its ground at y = 250. Without one the small drawing is made large. */
  Hero?: (p: ArtProps) => ReactNode;
  /** Names that `Hero` draws itself, so they are not drawn a second time. */
  absorbs?: readonly string[];
  /** A small drawing that hangs across the whole width, in 360 x 280. */
  wide?: boolean;
  touch?: { label: string; steps: number };
}

export type MotifSet = Record<string, Motif>;

/** The delay and other numbers of one moving part. */
export const at = (delay: number, more?: Record<string, string | number>) => ({ "--d": `${delay}s`, ...more }) as CSSProperties;

export const range = (n: number) => Array.from({ length: n }, (_, i) => i);

const f = (n: number) => n.toFixed(1);

export const polar = (cx: number, cy: number, r: number, deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
};

export function starPath(x: number, y: number, r: number, points = 5, inner = 0.45): string {
  const at2 = range(points * 2).map((i) => {
    const [px, py] = polar(x, y, i % 2 ? r * inner : r, (i * 180) / points);
    return `${f(px)} ${f(py)}`;
  });
  return `M${at2.join("L")}Z`;
}

/** Numbers that look scattered and are the same every time. */
export const scatter = (i: number, salt: number, span: number) => {
  const n = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return (n - Math.floor(n)) * span;
};

export const PARTY = ["#ff4f81", "#ffc233", "#34c6c0", "#8b6cff", "#52d17c", "#ff8a3d"];

/** A flower head seen from above. */
export function Bloom({ x, y, r, colour, heart = "#ffd23f", petals = 8 }: Readonly<{ x: number; y: number; r: number; colour: string; heart?: string; petals?: number }>) {
  return (
    <g>
      {range(petals).map((i) => {
        const [px, py] = polar(x, y, r * 0.62, (i * 360) / petals);
        return <circle key={i} cx={f(px)} cy={f(py)} r={f(r * 0.46)} fill={colour} />;
      })}
      <circle cx={x} cy={y} r={r * 0.4} fill={heart} />
    </g>
  );
}

/** A marigold: rings of ruffles. */
export function Marigold({ x, y, r, colour = "#ff9a1f" }: Readonly<{ x: number; y: number; r: number; colour?: string }>) {
  return (
    <g>
      <Bloom x={x} y={y} r={r} colour={colour} heart={colour} petals={11} />
      <Bloom x={x} y={y} r={r * 0.66} colour="#ffb930" heart="#ffb930" petals={8} />
      <circle cx={x} cy={y} r={r * 0.24} fill="#e8720c" />
    </g>
  );
}

/** A flame with its glow, its foot at (x, y). */
export function Flame({ x, y, s = 1, delay = 0 }: Readonly<{ x: number; y: number; s?: number; delay?: number }>) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <g className="wm-pop" style={at(delay)}>
        <circle cy="-13" r="26" fill="#ffd75e" opacity="0.18" />
        <circle cy="-12" r="15" fill="#ffd75e" opacity="0.28" />
        <g className="wm-flicker">
          <path d="M0 0c-11-5-9-16 1-30 3 10 13 20 5 27-2 2-4 3-6 3z" fill="#ff9f1c" />
          <path d="M0-1c-5-3-4-9 1-16 1 6 7 10 2 15z" fill="#fff3b0" />
        </g>
      </g>
    </g>
  );
}

/** A clay lamp standing on y = 0. */
export function Diya({ x, y, s = 1, lit, delay = 0 }: Readonly<{ x: number; y: number; s?: number; lit: boolean; delay?: number }>) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <ellipse cy="1" rx="30" ry="4" fill="#000" opacity="0.18" />
      <path d="M-34-18Q-30 0 0 0Q26 0 32-12l12-10-18 4z" fill="#b9532a" />
      <ellipse cx="-4" cy="-18" rx="30" ry="7" fill="#e07a45" />
      <ellipse cx="-4" cy="-18" rx="23" ry="4.500" fill="#7c2f17" />
      <path d="M-24-9q20 8 42 0" stroke="#ffd75e" strokeWidth="2.500" fill="none" strokeDasharray="1 6" strokeLinecap="round" />
      <path d="M24-20q8-1 13-4" stroke="#fff3d6" strokeWidth="3" fill="none" strokeLinecap="round" />
      {lit && <Flame x={37} y={-24} delay={delay} />}
    </g>
  );
}

/** A filled string of flags or leaves hanging across the top: the points it passes through. */
export const swag = (i: number, n: number, drop: number) => {
  const t = (i + 0.5) / n;
  return [t * 360, 4 * drop * t * (1 - t)] as const;
};
