/** A still morning: one pale light on the horizon, and nothing else. */
import { Land, type SceneProps } from "./shared";

export default function QuietDawn({ tone, classic }: Readonly<SceneProps>) {
  return (
    <g>
      <circle cx="180" cy="250" r="110" fill="#fff" opacity="0.3" />
      <circle cx="180" cy="250" r="66" fill="#fff" opacity="0.45" />
      <Land fill={tone.far} classic={classic} y={250} dip={8} shade={0.08} />
      <path d="M-400 292H800" stroke="#fff" strokeOpacity="0.5" strokeWidth="1.500" />
    </g>
  );
}
