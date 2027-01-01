/** What the scenes share. A scene is drawn in the same 360 x 320 as the things on it, with the horizon at y = 250 and room far beyond. */
import { at, PARTY, range, scatter, swag, type Tone } from "../kit";

export interface SceneProps {
  tone: Tone;
  /** The Classic look: round hills and a few more things. Professional keeps to a level horizon. */
  classic: boolean;
  /** A solemn day: nothing but the land and the light. */
  quiet: boolean;
  /** The main drawing hangs its own flags. */
  ownFlags?: boolean;
}

/** The land from the horizon down, as far as any screen goes. */
export function Land({ fill, classic, y = 250, dip = 14, shade = 0 }: Readonly<{ fill: string; classic: boolean; y?: number; dip?: number; shade?: number }>) {
  const edge = classic ? `M-400 ${y}q100 ${-dip} 200 0t200 0 200 0 200 0 200 0 200 0` : `M-400 ${y}H800`;
  const d = `${edge}V1400H-400z`;
  return (
    <g>
      <path d={d} fill={fill} />
      {shade > 0 && <path d={d} fill="#000" opacity={shade} />}
    </g>
  );
}

export const Dots = ({ n, y, h, colour, r = 1.6, salt = 1 }: Readonly<{ n: number; y: number; h: number; colour: string; r?: number; salt?: number }>) => (
  <g fill={colour}>
    {range(n).map((i) => (
      <circle key={i} cx={-40 + scatter(i, salt, 440)} cy={y + scatter(i, salt + 4, h)} r={r * (0.6 + (i % 3) * 0.35)} opacity={0.4 + (i % 4) * 0.15} />
    ))}
  </g>
);

/** Flags on a string, no writing and no flag of any country. */
export function Flags({ y, drop, colours }: Readonly<{ y: number; drop: number; colours: readonly string[] }>) {
  return (
    <g transform={`translate(0 ${y})`}>
      <path d={`M0 0Q180 ${drop * 2} 360 0`} stroke="#6b7280" strokeWidth="1.200" fill="none" />
      {range(14).map((i) => {
        const [x, dy] = swag(i, 14, drop);
        return <path key={i} className="wm-pop" style={at(i * 0.04)} d={`M${x - 9} ${dy}h18l-9 17z`} fill={colours[i % colours.length]} />;
      })}
    </g>
  );
}

export const PARTY_FLAGS = PARTY;
