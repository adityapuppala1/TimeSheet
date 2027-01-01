/** Fireworks, the clock at twelve and the year. */
import { at, PARTY, polar, range, type ArtProps, type MotifSet } from "../kit";

function Burst({ x, y, r, colour, delay = 0 }: Readonly<{ x: number; y: number; r: number; colour: string; delay?: number }>) {
  const n = r > 30 ? 16 : 12;
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="wm-burst" style={at(delay)}>
        {range(n).map((i) => {
          const [ax, ay] = polar(0, 0, r * 0.42, (i * 360) / n);
          const [bx, by] = polar(0, 0, r * (i % 2 ? 0.8 : 1), (i * 360) / n);
          return (
            <g key={i}>
              <path d={`M${ax} ${ay}L${bx} ${by}`} stroke={colour} strokeWidth={Math.max(2, r / 16)} strokeLinecap="round" />
              <circle cx={bx * 1.16} cy={by * 1.16} r={Math.max(1.4, r / 26)} fill="#fff" />
            </g>
          );
        })}
        <circle r={r * 0.16} fill="#fff" />
      </g>
    </g>
  );
}

const SHOTS: ReadonlyArray<readonly [number, number, number]> = [
  [64, 76, 46], [292, 64, 52], [180, 34, 34], [40, 176, 30], [322, 168, 34], [120, 40, 24], [250, 196, 26]
];

const Shots = ({ from, n }: Readonly<{ from: number; n: number }>) => (
  <g>
    {SHOTS.slice(from, from + n).map(([x, y, r], i) => (
      <Burst key={`${x},${y}`} x={x} y={y} r={r} colour={PARTY[(from + i) % 6]} delay={i * 0.35} />
    ))}
  </g>
);

/** The year, written in sparks. */
function Year({ year, y, size }: Readonly<{ year: number; y: number; size: number }>) {
  const words = { x: 180, y, textAnchor: "middle" as const, fontSize: size, fontWeight: 800, className: "wm-figure" };
  return (
    <g className="wm-pop" style={at(0.5)}>
      <text {...words} fill="none" stroke="#ffb020" strokeOpacity="0.35" strokeWidth={size / 5} strokeLinejoin="round">{year}</text>
      <text {...words} fill="#ffe08a">{year}</text>
      <text {...words} fill="none" stroke="#fff" strokeWidth={size / 22} strokeDasharray={`0 ${size / 9}`} strokeLinecap="round">{year}</text>
    </g>
  );
}

function Clock({ r, sweep }: Readonly<{ r: number; sweep: boolean }>) {
  return (
    <g>
      <circle r={r + r * 0.12} fill="#ffc93c" />
      <circle r={r} fill="#fffaf0" />
      {range(12).map((i) => {
        const [ax, ay] = polar(0, 0, r * 0.76, i * 30);
        const [bx, by] = polar(0, 0, r * 0.9, i * 30);
        return <path key={i} d={`M${ax} ${ay}L${bx} ${by}`} stroke="#14203a" strokeWidth={i % 3 ? r / 34 : r / 14} strokeLinecap="round" />;
      })}
      <path d={`M0 0V${-r * 0.48}`} stroke="#14203a" strokeWidth={r / 11} strokeLinecap="round" />
      <g className={sweep ? "wm-sweep" : undefined}>
        <path d={`M0 0V${-r * 0.7}`} stroke="#e5383b" strokeWidth={r / 18} strokeLinecap="round" />
      </g>
      <circle r={r / 11} fill="#14203a" />
    </g>
  );
}

function ClockHero({ step, year }: Readonly<ArtProps>) {
  return (
    <g>
      <Shots from={0} n={step > 0 ? 7 : 3} />
      <g transform="translate(180 106)">
        <Clock r={54} sweep />
      </g>
      <Year year={year} y={240} size={76} />
    </g>
  );
}

const newyear: MotifSet = {
  firework: {
    place: "sky",
    wide: true,
    Icon: () => (
      <g>
        <Burst x={52} y={62} r={40} colour="#ff4f81" delay={0.4} />
        <Burst x={314} y={44} r={32} colour="#ffc233" delay={0.9} />
        <Burst x={296} y={118} r={20} colour="#34c6c0" delay={1.4} />
      </g>
    ),
    Hero: ({ step }) => (
      <g>
        <Shots from={0} n={2 + step * 2} />
        <Burst x={180} y={132} r={78} colour="#ffc233" delay={0.2} />
      </g>
    ),
    touch: { label: "Light a rocket", steps: 3 }
  },
  clock: {
    place: "sky",
    Icon: () => (
      <g className="wm-pop">
        <Clock r={32} sweep />
      </g>
    ),
    Hero: ClockHero,
    touch: { label: "Set off the fireworks", steps: 1 }
  },
  "year-number": {
    place: "sky",
    Icon: ({ year }) => (
      <g transform="translate(-180 0)">
        <Year year={year} y={12} size={36} />
      </g>
    ),
    Hero: (p) =>
      p.also.has("clock") ? (
        <ClockHero {...p} />
      ) : (
        <g>
          <Shots from={0} n={p.step > 0 ? 7 : 3} />
          <Year year={p.year} y={180} size={112} />
        </g>
      ),
    absorbs: ["clock", "firework"],
    touch: { label: "Set off the fireworks", steps: 1 }
  }
};

export default newyear;
