/** A night of lamps: houses with lit windows and soft points of light. */
import { range } from "../kit";
import { Dots, Land, type SceneProps } from "./shared";

export default function NightLamps({ tone, classic, quiet }: Readonly<SceneProps>) {
  // On a light sky the houses take the colour of the festival; black would look like offices.
  const dusk = tone.ink.toUpperCase().startsWith("#F");
  return (
    <g>
      <Dots n={quiet ? 12 : 36} y={-150} h={330} colour={tone.warm} r={2} />
      {range(9).map((i) => {
        const x = -44 + i * 52;
        const h = 44 + ((i * 29) % 40);
        return (
          <g key={i}>
            <path d={`M${x} 250v${-h}l22-${classic ? 18 : 12} 22 ${classic ? 18 : 12}v${h}z`} fill={dusk ? "#000" : tone.pop} opacity={dusk ? 0.28 : 0.22} />
            {!quiet && <path d={`M${x + 9} ${262 - h}h8v10h-8zM${x + 27} ${262 - h}h8v10h-8z`} fill={tone.warm} opacity="0.75" />}
          </g>
        );
      })}
      <Land fill={tone.far} classic={false} shade={0.22} />
      <path d="M-400 251H800" stroke={tone.pop} strokeWidth="2.500" opacity="0.6" />
    </g>
  );
}
