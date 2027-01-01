/** A harvest morning: the sun low over fields in rows. */
import { range } from "../kit";
import { Land, type SceneProps } from "./shared";

export default function MorningField({ tone, classic, quiet }: Readonly<SceneProps>) {
  return (
    <g>
      <circle cx="180" cy="236" r="92" fill="#fff" opacity="0.4" />
      <circle cx="180" cy="244" r="66" fill="#ffd45c" />
      <Land fill={classic ? "#b9cf5a" : "#a9c24c"} classic={classic} y={238} dip={22} />
      <Land fill="#8fae35" classic={classic} y={256} dip={-18} />
      <g stroke="#6f8f24" strokeWidth="3" fill="none" opacity="0.6">
        {range(9).map((i) => (
          <path key={i} d={`M${180 + (i - 4) * 14} 266Q${180 + (i - 4) * 56} 320 ${180 + (i - 4) * 130} 460`} />
        ))}
      </g>
      {!quiet && classic && <path d="M44 96q8-8 16 0 8-8 16 0M288 122q6-6 12 0 6-6 12 0" stroke={tone.warm} strokeWidth="2.500" fill="none" strokeLinecap="round" />}
    </g>
  );
}
