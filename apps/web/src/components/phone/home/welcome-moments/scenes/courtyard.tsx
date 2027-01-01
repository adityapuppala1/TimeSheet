/** The front of a home: a wall with arches and a tiled floor. */
import { range } from "../kit";
import { Land, type SceneProps } from "./shared";

export default function Courtyard({ tone, classic }: Readonly<SceneProps>) {
  return (
    <g>
      <g fill={tone.pop} opacity="0.13">
        {range(5).map((i) => {
          const x = -46 + i * 96;
          return <path key={i} d={classic ? `M${x} 250v-92q0-46 34-66 34 20 34 66v92z` : `M${x} 250v-118q0-26 34-26t34 26v118z`} />;
        })}
      </g>
      <path d="M-400 250H800" stroke={tone.pop} strokeWidth="6" opacity="0.5" />
      <Land fill={tone.far} classic={false} y={253} shade={0.14} />
      <g stroke="#fff" strokeOpacity="0.22" strokeWidth="1.500" fill="none">
        <path d="M-400 278H800M-400 316H800M-400 374H800" />
        {range(13).map((i) => (
          <path key={i} d={`M${180 + (i - 6) * 30} 253L${180 + (i - 6) * 96} 480`} />
        ))}
      </g>
    </g>
  );
}
