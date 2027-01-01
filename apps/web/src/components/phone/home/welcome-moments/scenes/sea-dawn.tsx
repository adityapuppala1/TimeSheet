/** Dawn on the backwaters: the sun, coconut palms and quiet water. */
import { Land, type SceneProps } from "./shared";

function Palm({ x, h, turn }: Readonly<{ x: number; h: number; turn: number }>) {
  return (
    <g transform={`translate(${x} 244) scale(${turn} 1)`}>
      <path d={`M0 0q-2 ${-h * 0.6} 20 ${-h}`} stroke="#2c5b43" strokeWidth="7" fill="none" strokeLinecap="round" />
      <g transform={`translate(20 ${-h})`} fill="#1f7a4d">
        <path d="M0 0q-22-22-52-6 28-4 52 6zM0 0q-8-34-36-34 24 10 36 34zM0 0q14-34 44-26-28 4-44 26zM0 0q28-20 50 4-24-10-50-4zM0 0q-26 2-36 30 14-22 36-30zM0 0q24 4 32 32-14-22-32-32z" />
        <circle cx="-4" cy="6" r="5" fill="#8a5a2b" />
        <circle cx="6" cy="7" r="5" fill="#8a5a2b" />
      </g>
    </g>
  );
}

export default function SeaDawn({ classic, quiet }: Readonly<SceneProps>) {
  return (
    <g>
      <circle cx="180" cy="216" r="56" fill="#ffd45c" opacity="0.75" />
      <Land fill="#5fb7a8" classic={false} y={214} />
      <path d="M150 226h60M160 238h40M128 252h104" stroke="#ffe9a8" strokeWidth="4" strokeLinecap="round" opacity="0.8" />
      {!quiet && (
        <g>
          <Palm x={6} h={122} turn={1} />
          <Palm x={356} h={108} turn={-1} />
        </g>
      )}
      <Land fill="#3d9b8c" classic={classic} y={270} dip={9} />
      <path d="M26 292h46M280 300h54M60 344h70M240 360h60" stroke="#fff" strokeOpacity="0.4" strokeWidth="3" strokeLinecap="round" />
    </g>
  );
}
