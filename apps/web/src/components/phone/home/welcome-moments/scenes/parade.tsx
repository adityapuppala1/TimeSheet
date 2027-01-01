/** A day of the public square: flags on strings and a broad road. No flag of any country, no writing. */
import { range } from "../kit";
import { Flags, Land, PARTY_FLAGS, type SceneProps } from "./shared";

export default function Parade({ tone, classic, quiet, ownFlags }: Readonly<SceneProps>) {
  const national = tone.warm === "#138808";
  const colours = national ? [tone.pop, "#ffffff", tone.warm] : PARTY_FLAGS;
  return (
    <g>
      {!quiet && !ownFlags && <Flags y={-6} drop={20} colours={colours} />}
      <g fill="#000" opacity="0.14">
        {range(13).map((i) => (
          <circle key={i} cx={-30 + i * 35} cy={classic ? 244 - (i % 2) * 8 : 246} r="17" />
        ))}
      </g>
      <Land fill={tone.far} classic={false} shade={0.1} />
      <Land fill="#7b8491" classic={classic} y={268} dip={6} />
      <path d="M-400 300H800" stroke="#fff" strokeWidth="5" strokeDasharray="30 22" opacity="0.7" />
    </g>
  );
}
