/** A winter night: the moon, firs and snow on the ground and in the air. */
import { at, range, scatter } from "../kit";
import { Dots, Land, type SceneProps } from "./shared";

const Fir = ({ x, h }: Readonly<{ x: number; h: number }>) => (
  <g transform={`translate(${x} 252)`}>
    <path d={`M0 ${-h}l${h * 0.22} ${h * 0.35}h${-h * 0.1}l${h * 0.22} ${h * 0.35}h${-h * 0.1}l${h * 0.22} ${h * 0.3}h${-h * 0.92}l${h * 0.22} ${-h * 0.3}h${-h * 0.1}l${h * 0.22} ${-h * 0.35}h${-h * 0.1}z`} fill="#000" opacity="0.3" />
    <path d={`M0 ${-h}l${h * 0.12} ${h * 0.2}q${-h * 0.12} ${h * 0.06} ${-h * 0.24} 0z`} fill="#fff" opacity="0.8" />
  </g>
);

export default function WinterNight({ tone, classic, quiet }: Readonly<SceneProps>) {
  return (
    <g>
      <circle cx="304" cy="44" r="26" fill="#f4f7f5" opacity="0.92" />
      <circle cx="294" cy="38" r="23" fill={tone.sky} />
      <Dots n={22} y={-120} h={240} colour="#fff" r={1.3} />
      <Fir x={10} h={104} />
      <Fir x={56} h={70} />
      <Fir x={318} h={94} />
      <Fir x={362} h={66} />
      <Land fill="#e8eff4" classic={classic} y={248} dip={20} />
      <Land fill="#fff" classic={classic} y={276} dip={-16} />
      {!quiet && (
        <g fill="#fff">
          {range(30).map((i) => (
            <g key={i} className="wm-fall" style={at(scatter(i, 2, 1.8))}>
              <circle cx={scatter(i, 8, 360)} cy={scatter(i, 3, 220)} r={1.4 + (i % 3) * 0.8} opacity="0.85" />
            </g>
          ))}
        </g>
      )}
    </g>
  );
}
