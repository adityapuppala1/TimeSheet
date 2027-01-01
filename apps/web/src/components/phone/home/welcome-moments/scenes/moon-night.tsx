/** A clear night under the moon: stars and soft dunes. */
import { starPath } from "../kit";
import { Dots, Land, type SceneProps } from "./shared";

export default function MoonNight({ tone, classic, quiet }: Readonly<SceneProps>) {
  return (
    <g>
      <Dots n={quiet ? 14 : 44} y={-170} h={380} colour="#fff" r={1.3} />
      {!quiet && (
        <g fill={tone.pop}>
          <path d={starPath(28, 40, 7, 4, 0.3)} />
          <path d={starPath(334, 112, 9, 4, 0.3)} />
          <path d={starPath(70, 150, 5, 4, 0.3)} />
        </g>
      )}
      <Land fill={tone.far} classic={classic} y={244} dip={34} />
      <Land fill={tone.far} classic={classic} y={270} dip={-26} shade={0.25} />
    </g>
  );
}
