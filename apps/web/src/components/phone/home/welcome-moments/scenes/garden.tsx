/** A garden: round bushes and small flowers. */
import { Bloom, range, scatter } from "../kit";
import { Land, type SceneProps } from "./shared";

export default function Garden({ tone, classic, quiet }: Readonly<SceneProps>) {
  return (
    <g>
      <g fill="#6fae6a" opacity="0.55">
        {range(9).map((i) => (
          <circle key={i} cx={-30 + i * 53} cy={248 - (i % 2) * 10} r={classic ? 34 - (i % 3) * 5 : 26} />
        ))}
      </g>
      <Land fill="#8cc878" classic={classic} y={250} dip={10} />
      <Land fill="#72b463" classic={classic} y={290} dip={-14} />
      {!quiet &&
        range(14).map((i) => <Bloom key={i} x={scatter(i, 6, 360)} y={262 + scatter(i, 12, 90)} r={5 + (i % 3)} colour={i % 2 ? tone.pop : "#fff"} petals={6} />)}
    </g>
  );
}
