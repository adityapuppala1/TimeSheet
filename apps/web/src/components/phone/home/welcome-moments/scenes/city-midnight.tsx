/** Midnight over the town: towers with their windows lit. */
import { range } from "../kit";
import { Dots, Land, type SceneProps } from "./shared";

const TOWERS = [96, 62, 128, 78, 54, 112, 70, 136, 84, 60, 104, 74];

export default function CityMidnight({ tone, classic }: Readonly<SceneProps>) {
  return (
    <g>
      <Dots n={40} y={-160} h={360} colour="#fff" r={1.2} />
      {TOWERS.map((h, i) => {
        const x = -76 + i * 44;
        return (
          <g key={x}>
            <path d={`M${x} 250v${-h}h40v${h}z`} fill="#000" opacity="0.34" />
            {classic && i % 3 === 0 && <path d={`M${x + 18} ${250 - h}v-14h4v14z`} fill="#000" opacity="0.34" />}
            {range(Math.floor(h / 22)).map((row) => (
              <path key={row} d={`M${x + 8} ${258 - h + row * 20}h8v9h-8zM${x + 24} ${258 - h + row * 20}h8v9h-8z`} fill={tone.pop} opacity={(i + row) % 3 ? 0.7 : 0.15} />
            ))}
          </g>
        );
      })}
      <Land fill={tone.far} classic={false} shade={0.35} />
    </g>
  );
}
